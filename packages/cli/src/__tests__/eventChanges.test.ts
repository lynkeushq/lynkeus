import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { AgentServer } from 'lynkeus-client';
import type { RunCase, RunManifest } from 'lynkeus-protocol';

import { caseCommands } from '../commands/cases.js';
import { commentOf } from '../commands/ciComment.js';
import { driveCommands } from '../commands/drive.js';
import { Device } from '../device/driver.js';
import { changesFrom, compareWithLastPass, keysOf, steady } from '../knowledge/eventChanges.js';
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
