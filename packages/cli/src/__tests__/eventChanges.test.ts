import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTargetOf } from '../cases/flakes.js';
import { test } from 'node:test';

import type { AgentServer } from 'lynkeus-client';
import type { RunCase, RunManifest } from 'lynkeus-protocol';

import { caseCommands } from '../commands/cases.js';
import { commentOf } from '../commands/ciComment.js';
import { driveCommands } from '../commands/drive.js';
import { Device } from '../device/driver.js';
import {
  changesFrom,
  compareWithLastPass,
  describeEventChanges,
  describeFlapping,
  keysOf,
  offlineHosts,
  steady,
  passedCommit,
  usualFailures,
} from '../knowledge/eventChanges.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';
import { FakeApp, VirtualClock } from './goldens/fakeApp.js';

register(caseCommands);
register(driveCommands);

test('ids, dates and long numbers in a name are the same event from one run to the next', () => {
  assert.equal(steady('order_83912 viewed'), 'order_* viewed');
  assert.equal(steady('session 3f2b8c1a-9d4e-4f6a-8b2c-1a2b3c4d5e6f at 2026-11-28T10:00:00Z'), 'session * at *');
  assert.equal(steady('commit 9f219d8d0a1b2c3d step_2 v1'), 'commit * step_2 v1');
  assert.equal(steady('/users/12345/cards/67890\nstack'), '/users/*/cards/*');
});

const line = (events: [string, string][], over: Partial<RunCase['steps'][number]> = {}): Pick<RunCase, 'steps'> => ({
  steps: [{ step: 'x', status: 'passed', ms: 1, events: events.map(([provider, name]) => ({ origin: 'app' as const, provider, name })), ...over }],
});

test('a case is compared by who heard what and by the errors it met', () => {
  const before = keysOf(
    line([
      ['mixpanel', 'Login Succeeded'],
      ['amplitude', 'screen_view_101'],
    ]),
  );
  const now = keysOf(
    line(
      [
        ['amplitude', 'screen_view_202'],
        ['mixpanel', 'Signed In'],
        ['sentry', 'error: TypeError 500'],
      ],
      {
        logs: [
          { at: 1, level: 'error', source: 'js', text: 'Failed request 12345' },
          { at: 1, level: 'warn', source: 'js', text: 'slow' },
        ],
        requests: [{ id: 1, method: 'GET', url: 'https://api.x.io/feed/999?t=1', status: 503 } as never],
      },
    ),
    { own: ['x.io'] },
  );
  assert.deepEqual(changesFrom('sign-in', { ...before, at: '2026-11-28T10:00:00Z', commit: 'abc' }, now), {
    id: 'sign-in',
    lost: ['mixpanel: Login Succeeded'],
    added: ['mixpanel: Signed In'],
    errors: ['GET /feed/* failed: 503', 'log: Failed request *', 'sentry: error: TypeError *'],
    against: { at: '2026-11-28T10:00:00Z', commit: 'abc' },
  });
  assert.equal(changesFrom('x', { ...before, at: 'x' }, before), undefined);
});

test('the ledger compares only passes, each target apart', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-'));
  const run = (target: string, result: RunCase['result'], events: [string, string][]) =>
    compareWithLastPass(root, target, [{ ...line(events), id: 'pay', result } as RunCase], { at: '2026-11-28T10:00:00Z' });
  assert.deepEqual(run('ios', 'passed', [['mp', 'Paid']]), []);
  assert.deepEqual(run('headless', 'passed', []), []);
  assert.deepEqual(run('ios', 'failed', []), [], 'a failure is said by the run itself, and leaves the last pass');
  assert.deepEqual(
    run('ios', 'passed', []).map((c) => c.lost),
    [['mp: Paid']],
  );
});

test('an event that goes and comes back is reported lost once, then it flaps and is left out', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-'));
  const chat: [string, string] = ['chat', 'updateUser'];
  const flapped = new Map<string, number>();
  const run = (...events: [string, string][]) =>
    compareWithLastPass(root, 'ios', [{ ...line(events), id: 'home', result: 'passed' } as RunCase], { at: '2026-12-06T10:00:00Z' }, {}, flapped);
  const kept = () => JSON.parse(fs.readFileSync(path.join(root, '.lynkeus', 'events-baseline.json'), 'utf8')).ios.home;
  const other: [string, string] = ['mp', 'Home'];
  assert.deepEqual(run(other, chat), []);
  assert.deepEqual(
    run(other).map((c) => c.lost),
    [['chat: updateUser']],
    'the first loss of an event that was always there is said',
  );
  assert.deepEqual(run(other, chat), [], 'coming back is not a change');
  assert.deepEqual(kept().flapping, ['chat: updateUser']);
  assert.deepEqual(run(other), [], 'later losses are not');
  assert.deepEqual(run(other, chat), []);
  assert.equal(flapped.get('chat: updateUser'), 3);
  assert.deepEqual(
    run(['mp', 'Other'], chat).map((c) => [c.lost, c.added]),
    [[['mp: Home'], ['mp: Other']]],
    'other events are still compared',
  );
});

test('an event that is new and then gone again is said once, then it flaps and is left out', () => {
  // An SDK call some passes make and others do not: "now also sends", then "no longer sends", every run.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-new-'));
  const chat: [string, string] = ['chat', 'updateUser'];
  const other: [string, string] = ['mp', 'Home'];
  const flapped = new Map<string, number>();
  const run = (...events: [string, string][]) =>
    compareWithLastPass(root, 'ios', [{ ...line(events), id: 'home', result: 'passed' } as RunCase], { at: '2026-12-08T10:00:00Z' }, {}, flapped);
  assert.deepEqual(run(other), []);
  assert.deepEqual(
    run(other, chat).map((c) => c.added),
    [['chat: updateUser']],
    'the first time it is sent is said',
  );
  assert.deepEqual(run(other), [], 'gone right after it was new: it flips, and is no change');
  assert.deepEqual(run(other, chat), []);
  assert.equal(flapped.get('chat: updateUser'), 2);
  // An event that changed once and then stayed is still a change when it changes later.
  assert.deepEqual(run(other, chat), []);
  assert.deepEqual(
    run(chat).map((c) => c.lost),
    [['mp: Home']],
  );
});

test('an event that is new, stays a few passes and goes again comes and goes; long after, its loss is said', () => {
  const chat: [string, string] = ['chat', 'updateUser'];
  const other: [string, string] = ['mp', 'Home'];
  const passes = (steady: number) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-few-'));
    const run = (...events: [string, string][]) =>
      compareWithLastPass(root, 'ios', [{ ...line(events), id: 'home', result: 'passed' } as RunCase], { at: '2026-12-26T10:00:00Z' });
    run(other);
    assert.equal(run(other, chat).length, 1);
    for (let i = 0; i < steady; i++) assert.deepEqual(run(other, chat), []);
    return run(other).map((c) => c.lost);
  };
  assert.deepEqual(passes(2), []);
  assert.deepEqual(passes(8), [['chat: updateUser']]);
});

test('an event that comes and goes in three cases is no change the first time it does in a fourth', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-cases-'));
  const ids = ['a', 'b', 'c'];
  const flapped = new Map<string, number>();
  const run = (cases: string[], ...events: [string, string][]) =>
    compareWithLastPass(
      root,
      'ios',
      cases.map((id) => ({ ...line(events), id, result: 'passed' }) as RunCase),
      { at: '2026-12-26T10:00:00Z' },
      {},
      flapped,
    );
  const chat: [string, string] = ['chat', 'updateUser'];
  const other: [string, string] = ['mp', 'Home'];
  run([...ids, 'd'], other, chat);
  assert.equal(run(ids, other).length, 3);
  assert.deepEqual(run(ids, other, chat), []);
  flapped.clear();
  assert.deepEqual(run(['d'], other), []);
  assert.equal(flapped.get('chat: updateUser'), 1);
  assert.deepEqual(
    run(['d'], chat).map((c) => c.lost),
    [['mp: Home']],
  );
});

test('a baseline kept before ever and flapping existed still compares', () => {
  const old = { events: ['a: x', 'a: y'], errors: [], at: '2026-11-01T10:00:00Z' };
  assert.deepEqual(changesFrom('c', old, { events: ['a: x'], errors: [] })?.lost, ['a: y']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-'));
  fs.mkdirSync(path.join(root, '.lynkeus'));
  fs.writeFileSync(path.join(root, '.lynkeus', 'events-baseline.json'), JSON.stringify({ ios: { home: old } }));
  const out = compareWithLastPass(root, 'ios', [{ ...line([['a', 'x']]), id: 'home', result: 'passed' } as RunCase], { at: '2026-12-06T10:00:00Z' });
  assert.deepEqual(
    out.map((c) => c.lost),
    [['a: y']],
  );
  const after = JSON.parse(fs.readFileSync(path.join(root, '.lynkeus', 'events-baseline.json'), 'utf8')).ios.home;
  assert.deepEqual(after.ever, ['a: x', 'a: y']);
});

test('flapping events are said in one line, a few names and then a count', () => {
  assert.deepEqual(describeFlapping(new Map()), []);
  assert.deepEqual(describeFlapping(new Map([['chat: updateUser', 1]])), [
    '· events that come and go between passes of the same case, not counted as changes: chat: updateUser (1 case)',
  ]);
  const many = new Map([...'abcdef'].map((l, i) => [`p: ${l}`, 10 - i] as [string, number]));
  assert.equal(
    describeFlapping(many)[0],
    '· events that come and go between passes of the same case, not counted as changes: p: a (10 cases), p: b (9 cases), p: c (8 cases), p: d (7 cases) and 2 more',
  );
});

test('a failed request to a third-party host is new only once two passes in a row met it; a listed host never', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-third-'));
  const failing = (...urls: string[]) => ({
    ...line([], { requests: urls.map((url, id) => ({ id, method: 'GET', url, status: 429 }) as never) }),
    id: 'home',
    result: 'passed' as const,
  });
  const hosts = { own: ['api.shop.example'], ignore: ['analytics.example.org'] };
  const run = (...urls: string[]) => compareWithLastPass(root, 'ios', [failing(...urls) as RunCase], { at: '2026-12-05T10:00:00Z' }, hosts);
  assert.deepEqual(run(), []);
  // A geo lookup that fails one pass and not the next never reads as new.
  assert.deepEqual(run('https://geo.example.net/json'), []);
  assert.deepEqual(run(), []);
  assert.deepEqual(run('https://geo.example.net/json', 'https://sdk.analytics.example.org/v1/batch'), []);
  const twice = run('https://geo.example.net/json');
  assert.deepEqual(
    twice.map((c) => c.errors),
    [['third-party: GET geo.example.net/json failed: 429']],
  );
  assert.deepEqual(run('https://geo.example.net/json'), [], 'said once while it lasts');
  // The app's own backend: new at once.
  assert.deepEqual(
    run('https://geo.example.net/json', 'https://api.shop.example/cart').map((c) => c.errors),
    [['GET /cart failed: 429']],
  );
  assert.match(describeEventChanges(twice)[0]!, /new third-party errors \(two passes in a row\): GET geo\.example\.net\/json failed: 429/);
});

test('on a target with no network, another host that got no answer is no error: said once for the run, never per case', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-offline-'));
  const unanswered = (id: string) =>
    ({
      ...line([], {
        requests: [
          { id: 1, method: 'GET', url: 'https://auth.example.io/api/v1/apps/x', status: 0, error: 'network error or aborted' },
          { id: 2, method: 'GET', url: 'https://geo.example.net/json', status: 429 },
          { id: 3, method: 'GET', url: 'http://localhost:3006/api/me', status: 200 },
        ] as never,
      }),
      id,
      result: 'passed' as const,
    }) as RunCase;
  const offline = { own: ['api.shop.example'], offline: true };
  for (let i = 0; i < 3; i++) {
    const changes = compareWithLastPass(root, 'fastsim-ios', [unanswered('a'), unanswered('b')], { at: '2026-12-08T10:00:00Z' }, offline);
    // A real answer that failed (a 429) still counts once two passes met it.
    assert.deepEqual(
      changes.flatMap((c) => c.errors),
      i === 1 ? ['third-party: GET geo.example.net/json failed: 429', 'third-party: GET geo.example.net/json failed: 429'] : [],
    );
  }
  assert.deepEqual(keysOf(unanswered('a'), offline).thirdParty, ['GET geo.example.net/json failed: 429']);
  assert.deepEqual(keysOf(unanswered('a'), {}).thirdParty?.length, 2);
  assert.deepEqual(offlineHosts([unanswered('a'), unanswered('b'), line([]) as RunCase], offline), { hosts: ['auth.example.io'], cases: 2 });
});

test('case run says what a passing case stopped sending, in its answer, run.json, report and PR comment', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-events-run-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' } }));
  fs.mkdirSync(path.join(root, 'cases'));
  const write = (steps: string) => fs.writeFileSync(path.join(root, 'cases', 'code.md'), `---\nid: code\n---\nsteps:\n${steps}`);
  const run = async (out: string) => {
    const app = new FakeApp(new VirtualClock(), { hello: { native: true, commands: ['reset', 'events'] } });
    const device = new Device({ id: 'fake', name: 'Fake', platform: 'ios', type: 'simulator', connected: true }, { server: app as unknown as AgentServer });
    const base: Base = {
      root,
      config: { port: 40_000 + Math.floor(Math.random() * 10_000) },
      attached: true,
      err: () => undefined,
      graph: () => {
        throw new Error('no graph');
      },
      device: async () => device,
    };
    return execute(['case', 'run', '--once', '--out', path.join(root, out)], base);
  };
  write('  - app.call: { command: reset }\n  - app.type: { target: "#name", text: "Ana" }\n  - app.press: "#send"\n');
  const first = await run('one');
  assert.equal(first.code, 0, first.text);
  assert.doesNotMatch(first.text ?? '', /no longer sends/);
  write('  - app.call: { command: reset }\n  - app.type: { target: "#name", text: "Ana" }\n');
  const second = await run('two');
  assert.equal(second.code, 0, second.text);
  assert.match(second.text ?? '', /⚠ code no longer sends app: code_sent .*\(compared with its pass of \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'two', 'run.json'), 'utf8')) as RunManifest;
  assert.deepEqual(
    manifest.eventChanges?.map((c) => c.lost),
    [['app: code_sent']],
  );
  assert.match(fs.readFileSync(path.join(root, 'two', 'report.html'), 'utf8'), /changed since the last pass<\/b><ul><li>⚠ code no longer sends/);
  assert.match(
    commentOf({ lanes: [{ dir: path.join(root, 'two') }], picked: 'x' }),
    /\*\*Also changed while passing\*\*\n\n- code no longer sends app: code_sent/,
  );
});

test('a request that fails in at least half of the passing cases is a usual failure, once there are enough of them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-usual-'));
  // What a run records and what `why` asks for come from the same hello.
  const target = runTargetOf({ platform: 'ios', native: true, commands: ['clock'] })!;
  const passed = (id: string, statuses: number[]) =>
    ({
      id,
      result: 'passed',
      steps: [{ step: 'x', status: 'passed', ms: 1, requests: statuses.map((status) => ({ method: 'GET', url: `http://localhost:3000/api/check`, status })) }],
    }) as unknown as RunCase;
  const keep = (cases: RunCase[]) => compareWithLastPass(root, target, cases, { at: '2026-12-29T00:00:00Z' });
  keep(['a', 'b', 'c', 'd'].map((id) => passed(id, [409])));
  assert.equal(usualFailures(root, target).size, 0);
  keep([passed('e', [409, 500]), passed('f', [])]);
  assert.deepEqual([...usualFailures(root, target)], ['GET /api/check failed: 409']);
  assert.equal(usualFailures(root, 'fastsim-android').size, 0);
  fs.rmSync(root, { recursive: true });
});

test('the commit a case last passed on is kept per target, and only a sha counts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-passed-'));
  const passed = { id: 'pay', result: 'passed', steps: [] } as unknown as RunCase;
  assert.equal(passedCommit(root, 'fastsim-ios', 'pay'), undefined);
  compareWithLastPass(root, 'fastsim-ios', [passed], { at: '2026-12-29T00:00:00Z', commit: 'f2ab98044' });
  assert.equal(passedCommit(root, 'fastsim-ios', 'pay'), 'f2ab98044');
  assert.equal(passedCommit(root, 'fastsim-android', 'pay'), undefined);
  assert.equal(passedCommit(root, undefined, 'pay'), undefined);
  compareWithLastPass(root, 'fastsim-ios', [passed], { at: '2026-12-29T00:00:00Z', commit: '--output=x' });
  assert.equal(passedCommit(root, 'fastsim-ios', 'pay'), undefined);
  fs.rmSync(root, { recursive: true });
});
