import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import type { Element, RequestRecord, Screen } from 'lynkeus-protocol';

import { driveCommands } from '../../commands/drive.js';
import { osCommands } from '../../commands/os.js';
import type { Device } from '../../device/driver.js';
import { type Base, find, register } from '../../registry.js';
import { Fixtures } from '../fixtures.js';
import { parseCase } from '../format.js';
import { dumpLines, keepDumps } from '../onTargets.js';
import {
  argvFor,
  expandSteps,
  fetchFilm,
  fieldHeldBy,
  hoistTarget,
  missingFixtures,
  newSince,
  pathMatches,
  phaseNote,
  phased,
  slowTargetNote,
  type Prepared,
  preparable,
  setupBeforeApp,
  searchSwipe,
  shapeProblems,
  runCase,
  type StepReport,
  stepRoutes,
} from '../runner.js';
import { filmSeconds as filmSecondsOf } from '../film.js';
import { mp4Of } from './mp4.js';
import { FIXTURES } from '../templates.js';

register([...driveCommands, ...osCommands]);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-cases-'));
fs.writeFileSync(path.join(root, 'fixtures.mjs'), FIXTURES);
const fixtures = new Fixtures({ command: 'node fixtures.mjs' }, root);
after(() => fixtures.close());

type Call = { method: string; params: unknown };

// An app with one button that, pressed, shows the points the fixtures hold.
const fakeApp = () => {
  const calls: Call[] = [];
  let shown = 'Hello';
  // The app's requests as it numbers them; a press asks for the points again.
  const requests: RequestRecord[] = [{ id: 1, method: 'GET', url: 'http://x/api/points', status: 200, startedAt: 0 }];
  const screen = () => ({
    route: 'Profile.Main',
    path: ['Profile.Main'],
    commit: 1,
    busy: false,
    window: { w: 390, h: 844 },
    costMs: 1,
    elements: [
      { i: 0, kind: 'button', testId: 'refresh', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 100, h: 40 } },
      { i: 1, kind: 'text', text: shown, enabled: true, depth: 0, frame: { x: 0, y: 50, w: 100, h: 20 } },
    ],
  });
  const server = {
    connected: true,
    call: async (method: string, params: { testId?: string }) => {
      calls.push({ method, params });
      if (method === 'find') return screen().elements.find((e) => e.testId === params.testId) ?? null;
      return null;
    },
  };
  const device = {
    server,
    screen: async () => screen(),
    trace: async () => ({ last: 0, events: [{ seq: 1, t: 0, kind: 'request', method: 'GET', url: 'http://x/api/points', status: 200 }] }),
    requests: async (since?: number) => ({ inFlight: 0, requests: requests.filter((r) => since === undefined || r.id > since) }),
    press: async (params: unknown) => {
      calls.push({ method: 'press', params });
      shown = '25 points';
      requests.push({ id: requests.length + 1, method: 'GET', url: 'http://x/api/points', status: 200, startedAt: 0 });
      return { x: 0, y: 0, mode: 'native' };
    },
    waitFor: async () => ({ waitedMs: 0 }),
    idle: async () => ({ settled: true }),
    swipe: (params: never) => server.call('swipe', params),
    command: async (name: string) => (name === 'events' ? [{ name: 'points_viewed', properties: { points: 25 } }] : {}),
  } as unknown as Device;
  const base: Base = {
    root,
    config: {},
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { base, calls, requests };
};

const config = { refs: { user: 'user_id' }, inspect: 'inspect' };

test('a case prepares the backend, drives the app and reads both', async () => {
  const c = parseCase(
    `---
id: gift
---
setup:
  - create_user: { as: u, name: "Ana" }
steps:
  - app.see: { text: "Hello" }
  - give_points: { user: u, points: 25 }
  - app.press: "#refresh"
  - app.see: { text: "25 points", request: "GET /api/points", event: points_viewed, props: { points: 25 } }
  - app.see: { text: "Hello", absent: true }
  - assert: { user: u, path: points, equals: 25 }
  - assert: { path: name, equals: "Ana" }
`,
    'gift.md',
  );
  const { base, calls } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => [s.status, s.error]),
    Array(8).fill(['passed', undefined]),
  );
  assert.equal(calls.filter((x) => x.method === 'press').length, 1);
});

test('an alias under a parameter cases.refs does not map is read as the id of that name it holds, and a text that only spells like an alias stays', async () => {
  const c = parseCase(
    '---\nid: t\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n  - give_points: { user: u, points: 1 }\n  - give_points: { user_id: "{{u.user_id}}", note: u, points: 1 }\n',
    't.md',
  );
  const sent: Record<string, unknown>[] = [];
  const spying = {
    call: async (command: string, params: Record<string, unknown>) => {
      sent.push(params);
      return command === 'create_user' ? { ok: true, user_id: 'u_1' } : { ok: true };
    },
  } as unknown as Fixtures;
  const report = await runCase(c, { base: fakeApp().base, config: { inspect: 'inspect' }, fixtures: spying });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(sent.slice(1), [
    { user_id: 'u_1', points: 1 },
    { user_id: 'u_1', note: 'u', points: 1 },
  ]);
});

test('cases.refs: a step naming no user gets the latest one, marked implied; user: false sends none; the step names it otherwise', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-refs-'));
  const sent: Record<string, unknown>[] = [];
  const echo = path.join(dir, 'echo.mjs');
  fs.writeFileSync(
    echo,
    "import readline from 'node:readline';\nfor await (const line of readline.createInterface({ input: process.stdin })) { const r = JSON.parse(line); console.log(JSON.stringify({ ok: true, user_id: r.command === 'create_user' ? 'u_' + (globalThis.n = (globalThis.n ?? 0) + 1) : undefined, username: 'name_' + globalThis.n, got: r })); }\n",
  );
  const echoing = new Fixtures({ command: `node ${echo}` }, dir);
  const call = echoing.call.bind(echoing);
  echoing.call = async (...args: Parameters<Fixtures['call']>) => {
    const answer = await call(...args);
    sent.push(answer.got as Record<string, unknown>);
    return answer;
  };
  const c = parseCase(
    '---\nid: refs\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n  - give_points: { points: 5 }\n  - otp: { action: read, phone: "+5215550000", user: false }\n  - give_points: { user: u, points: 1 }\n  - create_user: { as: v }\n  - look: { username: "{{u.username}}" }\n  - send: { to: "{{u.username}}" }\n  - inspect: { username: "{{u.username}}" }\n  - inspect: { phone: "+5215550000" }\n  - inspect: { only: social }\n',
    'refs.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures: echoing });
  echoing.close();
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  const of = (command: string) => sent.filter((r) => r.command === command).map((r) => ({ params: r.params, implied: r.implied }));
  assert.deepEqual(of('give_points'), [
    { params: { points: 5, user_id: 'u_1' }, implied: ['user_id'] },
    { params: { points: 1, user_id: 'u_1' }, implied: undefined },
  ]);
  assert.deepEqual(of('otp'), [{ params: { action: 'read', phone: '+5215550000' }, implied: undefined }]);
  // A user's own detail names that user, not the latest one; passed as anything else, it does not.
  assert.deepEqual(of('look'), [{ params: { username: 'name_1', user_id: 'u_1' }, implied: ['user_id'] }]);
  assert.deepEqual(of('send'), [{ params: { to: 'name_1', user_id: 'u_2' }, implied: ['user_id'] }]);
  // A read by a detail one user alone has is sent with no id: one of a user deleted since would win over it.
  assert.deepEqual(of('inspect'), [
    { params: { username: 'name_1' }, implied: undefined },
    { params: { phone: '+5215550000' }, implied: undefined },
    { params: { only: 'social', user_id: 'u_2' }, implied: ['user_id'] },
  ]);
});

test('without cases.refs, a user inside what a step kept is sent as its id, and one without an id is refused', async () => {
  const sent: Record<string, unknown>[] = [];
  const answering = {
    call: async (_: string, params: Record<string, unknown>) => {
      sent.push(params);
      return { user: { user_id: 'u_7' }, user_id: 'u_7', plan: { name: 'gold' } };
    },
  } as unknown as Fixtures;
  const run = (steps: string) =>
    runCase(parseCase(`---\nid: in\n---\nsteps:\n  - advance: { as: p }\n  - give: ${steps}\n`, 'in.md'), {
      base: fakeApp().base,
      config: {},
      fixtures: answering,
    });
  for (const user of ['p', 'p.user', 'p.user_id']) {
    assert.equal((await run(`{ user: ${user} }`)).result, 'passed');
    assert.deepEqual(sent.at(-1), { user_id: 'u_7' }, user);
  }
  assert.match((await run('{ user: p.plan }')).steps[1]?.error ?? '', /user: p\.plan has no user_id \(it holds name\)/);
  const typo = await run('{ user: p.usr }');
  assert.deepEqual(sent.at(-1), { user: 'p.usr' });
  assert.match((typo.warnings ?? []).join(), /user: p\.usr was sent as that text: `p` kept no usr/);
  await run('{ mail: ana.ruiz }');
  assert.deepEqual(sent.at(-1), { mail: 'ana.ruiz' });
});

test('a wait accepts any of several targets', async () => {
  const c = parseCase('---\nid: alternatives\n---\nsteps:\n  - app.wait: { anyOf: ["Goodbye", "Hello"] }\n', 'alternatives.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  const waitFor = device.waitFor;
  device.waitFor = async (params) => {
    calls.push({ method: 'waitFor', params });
    return waitFor(params);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  const wait = calls.find((x) => x.method === 'waitFor');
  assert.deepEqual(wait?.params, {
    anyOf: [{ text: 'Goodbye' }, { text: 'Hello' }],
    gone: undefined,
    scroll: undefined,
    timeoutMs: 10000,
    since: undefined,
  });
});

test('a wait can ask for its target to be enabled', async () => {
  const c = parseCase('---\nid: enabled\n---\nsteps:\n  - app.wait: { what: "#next", enabled: true }\n', 'enabled.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  const waitFor = device.waitFor;
  device.waitFor = async (params) => {
    calls.push({ method: 'waitFor', params });
    return waitFor(params);
  };
  await runCase(c, { base, config, fixtures });
  const waited = calls.find((x) => x.method === 'waitFor');
  assert.ok(waited, 'no waitFor was sent');
  assert.equal((waited.params as { enabled?: boolean }).enabled, true);
});

test('a wait takes object targets in anyOf, and refuses gone with anyOf', async () => {
  const wait = find('wait')!;
  assert.deepEqual(argvFor(wait, { anyOf: [{ testId: 'a' }, { text: 'b', nth: 1 }, '#c'] }), ['wait', '--anyOf', '#a', '--anyOf', '"b"[1]', '--anyOf', '#c']);
  assert.throws(() => argvFor(wait, { anyOf: [{ x: 1, y: 2 }] }), /string, \{ testId \} or \{ text \}/);
  const c = parseCase('---\nid: objects\n---\nsteps:\n  - app.wait: { anyOf: [{ testId: nope }, { text: Hello }] }\n', 'objects.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  const waitFor = device.waitFor;
  device.waitFor = async (params) => {
    calls.push({ method: 'waitFor', params });
    return waitFor(params);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  const waited = calls.find((x) => x.method === 'waitFor');
  assert.ok(waited, 'no waitFor was sent');
  assert.deepEqual((waited.params as { anyOf: unknown }).anyOf, [{ testId: 'nope' }, { text: 'Hello' }]);
  const gone = parseCase('---\nid: gone\n---\nsteps:\n  - app.wait: { anyOf: ["Hello"], gone: true }\n', 'gone.md');
  const refused = await runCase(gone, { base, config, fixtures });
  assert.equal(refused.result, 'failed');
  assert.match(JSON.stringify(refused.steps), /--gone takes one target/);
});

test('a press names its control by testId, and a type takes a deadline for its field', async () => {
  const c = parseCase('---\nid: named\n---\nsteps:\n  - app.press: { testId: refresh }\n  - app.type: { text: "x", timeoutMs: 200 }\n', 'named.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  (device as unknown as { type: () => Promise<unknown> }).type = async () => ({});
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => [s.status, s.error]),
    Array(2).fill(['passed', undefined]),
  );
  assert.equal(calls.filter((x) => x.method === 'press' && (x.params as { testId?: string }).testId === 'refresh').length, 1);
});

test('a testId written with the # of a target names the same control', async () => {
  const c = parseCase(
    '---\nid: hash\n---\nsteps:\n  - app.see: { testId: "#refresh" }\n  - app.press: { testId: "#refresh", contains: true }\n  - app.press: { testId: "#refresh" }\n',
    'hash.md',
  );
  const { base, calls } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(
    calls.filter((x) => x.method === 'press').map((x) => (x.params as { testId?: string }).testId),
    ['refresh', 'refresh'],
  );
});

test('the first step that fails stops the case and leaves the evidence', async () => {
  const c = parseCase('---\nid: red\n---\nsteps:\n  - app.see: { text: "Goodbye", timeoutMs: 200 }\n  - app.press: "#refresh"\n', 'red.md');
  const { base, calls } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['failed', 'skipped'],
  );
  assert.match(report.steps[0]!.error!, /not on screen: "Goodbye"/);
  assert.match(report.evidence!.screen!, /button #refresh/);
  assert.equal(calls.filter((x) => x.method === 'press').length, 0);
});

test('a wait whose target came just after it ended says so, and blames no request for it', async () => {
  const c = parseCase('---\nid: late\n---\nsteps:\n  - app.wait: { target: "#start", timeoutMs: 100 }\n', 'late.md');
  const { base } = fakeApp();
  const device = await base.device();
  const start = { i: 2, kind: 'button', testId: 'start', enabled: true, depth: 0, frame: { x: 0, y: 90, w: 100, h: 40 } };
  const screen = device.screen.bind(device);
  let reads = 0;
  let ended = false;
  const fake = device as unknown as { screen: () => Promise<unknown>; waitFor: () => Promise<unknown>; requests: () => Promise<unknown> };
  fake.requests = async () => ({ inFlight: 0, requests: [{ id: 2, method: 'GET', url: 'http://x/api/offers', status: 403, startedAt: Date.now() }] });
  fake.screen = async () => {
    const now = (await screen()) as { elements: unknown[] };
    if (ended) reads++;
    // The first looks after the wait still miss it; the evidence, taken last, has it.
    return reads > 1 ? { ...now, elements: [...now.elements, start] } : now;
  };
  fake.waitFor = async () => {
    ended = true;
    throw new Error('Timed out waiting for  {"testId":"start"} (on Profile.Main)');
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.evidence!.screen!, /#start/);
  assert.match(report.steps[0]!.error!, /\(it came just after the wait ended\)/);
  assert.match(report.diagnosis![0]!, /^#start is on screen now: .*longer timeoutMs/);
  assert.doesNotMatch(report.diagnosis!.join('\n'), /is not on screen/);
});

test('app.see and app.event refuse a key they do not read, run or dry run, instead of passing whatever the app shows', async () => {
  const c = parseCase(
    '---\nid: state\n---\nsteps:\n  - app.see: { testId: refresh, disabled: true }\n  - app.event: { name: points_viewed, propz: { points: 25 } }\n',
    'state.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.steps[0]!.error!, /^app\.see has no disabled \(it takes target, testId, text,/);
  assert.match(report.steps[0]!.error!, /app\.wait: \{ target, enabled: true \}/);
  const dry = await runCase(c, { base, config, fixtures, dry: true, continue: true });
  assert.deepEqual(
    dry.steps.map((s) => s.status),
    ['failed', 'failed'],
  );
  assert.match(dry.steps[1]!.error!, /^app\.event has no propz/);
  assert.match(expandSteps(c, {}).join('\n'), /✗ app\.see has no disabled/);
});

test('with continue, the steps after a failed one still run; a failed setup still stops the case', async () => {
  const red = parseCase('---\nid: red\n---\nsteps:\n  - app.see: { text: "Goodbye", timeoutMs: 200 }\n  - app.press: "#refresh"\n', 'red.md');
  const { base, calls } = fakeApp();
  const report = await runCase(red, { base, config, fixtures, continue: true });
  assert.equal(report.result, 'failed');
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['failed', 'passed'],
  );
  assert.equal(calls.filter((x) => x.method === 'press').length, 1);

  const broken = parseCase('---\nid: broken\n---\nsetup:\n  - no_such_fixture: {}\nsteps:\n  - app.press: "#refresh"\n', 'broken.md');
  const stopped = await runCase(broken, { base, config, fixtures, continue: true });
  assert.deepEqual(
    stopped.steps.map((s) => s.status),
    ['failed', 'skipped'],
  );
});

test('a run that asks for routes gets the screens the case went through, not the one the app was left on', async () => {
  const c = parseCase('---\nid: walk\n---\nsteps:\n  - app.press: "#refresh"\n', 'walk.md');
  const { base } = fakeApp();
  const device = await base.device();
  const asked: (number | undefined)[] = [];
  device.trace = async (since?: number) => {
    asked.push(since);
    return {
      last: 7,
      events:
        since === undefined
          ? []
          : [
              // The reset of an app left on Profile.Main reports it once more before the case moves on.
              { seq: 8, t: 0, kind: 'route', route: 'Profile.Main', path: [] },
              { seq: 9, t: 0, kind: 'route', route: 'Home.Main', path: [] },
              { seq: 10, t: 0, kind: 'route', route: 'Settings.Main', path: [] },
            ],
    };
  };
  const report = await runCase(c, { base, config, fixtures, routes: true });
  assert.deepEqual(report.routes, ['Home.Main', 'Settings.Main']);
  assert.equal(asked.at(-1), 7);
});

test('a run that asks for routes keeps the screen each step left the app on, read off the marks steps take anyway', async () => {
  const c = parseCase('---\nid: steps\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: "#refresh"\n  - app.press: "#refresh"\n', 'steps.md');
  const { base } = fakeApp();
  const device = await base.device();
  const events: { seq: number; t: number; kind: 'route'; route: string; path: string[] }[] = [];
  const reached = ['Home.Main', 'Settings.Main'];
  device.trace = async (since?: number) => ({ last: events.length, events: since === undefined ? [] : events.filter((e) => e.seq > since) });
  const press = device.press.bind(device);
  device.press = async (params) => {
    const done = await press(params);
    events.push({ seq: events.length + 1, t: 0, kind: 'route', route: reached[events.length]!, path: [] });
    return done;
  };
  const report = await runCase(c, { base, config, fixtures, routes: true });
  assert.deepEqual(
    report.steps.map((s) => s.route),
    ['Home.Main', 'Home.Main', 'Settings.Main'],
  );
  const plain = await runCase(c, { base, config, fixtures });
  assert.ok(plain.steps.every((s) => s.route === undefined));
});

test('a relaunch starts the app’s trace over, and the screens on both sides of it are kept', async () => {
  const c = parseCase('---\nid: again\n---\nsteps:\n  - app.press: "#refresh"\n  - app.relaunch\n  - app.press: "#refresh"\n', 'again.md');
  const { base } = fakeApp();
  const device = await base.device();
  let events: { seq: number; t: number; kind: 'route'; route: string; path: string[] }[] = [];
  const reach = (route: string) => events.push({ seq: events.length + 1, t: 0, kind: 'route', route, path: [] });
  device.trace = async (since?: number) => ({ last: events.length, events: events.filter((e) => e.seq > (since ?? 0)) });
  const press = device.press.bind(device);
  const routes = ['Home.Main', 'Settings.Main'];
  device.press = async (params) => {
    const done = await press(params);
    reach(routes.shift()!);
    return done;
  };
  const relaunch = async () => {
    events = [];
    (device as unknown as { attachedAt: number }).attachedAt = Date.now() + 1;
  };
  const report = await runCase(c, { base, config, fixtures, routes: 'fresh', relaunch });
  assert.deepEqual(report.routes, ['Home.Main', 'Settings.Main']);
  assert.deepEqual(
    report.steps.map((s) => s.route),
    ['Home.Main', 'Home.Main', 'Settings.Main'],
  );
});

test('a step that only looked keeps the screen it found; one skipped gets none', () => {
  const ran: StepReport[] = [
    { step: 'a', status: 'passed', ms: 0 },
    { step: 'b', status: 'passed', ms: 0 },
    { step: 'c', status: 'passed', ms: 0 },
    { step: 'd', status: 'skipped', ms: 0 },
  ];
  stepRoutes(
    ran,
    [0, undefined, 5],
    [
      { seq: 2, route: 'A' },
      { seq: 4, route: 'B' },
      { seq: 7, route: 'C' },
    ],
  );
  assert.deepEqual(
    ran.map((s) => s.route),
    ['B', 'B', 'C', undefined],
  );
});

test('an optional press of something that is not there is skipped, not failed', async () => {
  const c = parseCase('---\nid: opt\n---\nsteps:\n  - app.press: { target: "#dismiss", optional: true }\n', 'opt.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { waitFor: () => Promise<never> }).waitFor = async () => {
    throw new Error('Timed out');
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped'],
  );
});

test('a press by text: names text even when it is a number, with contains too; a bare number is still an index', async () => {
  const { base, calls } = fakeApp();
  const device = await base.device();
  const cell = { i: 2, kind: 'button', text: 'Day 33', enabled: true, depth: 0, frame: { x: 0, y: 100, w: 100, h: 40 } };
  const plain = { i: 3, kind: 'button', text: '33', enabled: true, depth: 0, frame: { x: 0, y: 150, w: 100, h: 40 } };
  const screenOf = device.screen;
  device.screen = async () => {
    const s = await screenOf();
    return { ...s, elements: [...s.elements, cell, plain] } as Screen;
  };
  const c = parseCase(
    '---\nid: num\n---\nsteps:\n  - app.press: { text: "33", contains: true }\n  - app.press: { target: "33", contains: true }\n  - app.press: { text: "33" }\n  - app.press: 2\n  - app.see: { text: "33" }\n',
    'num.md',
  );
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(
    calls
      .filter((x) => x.method === 'press')
      .map((x) => {
        const p = x.params as { text?: string; i?: number };
        return p.text ?? p.i;
      }),
    ['Day 33', 'Day 33', '33', 2],
  );
});

test('an optional press waits for a target that is there but moving, and says so when it never held still', async () => {
  const c = parseCase('---\nid: opt-moving\n---\nsteps:\n  - app.press: { target: "#refresh", optional: true, timeoutMs: 800 }\n', 'opt-moving.md');
  // An auto-advancing carousel: the app never goes quiet, and the control slides through without ever holding still.
  const { base, calls } = fakeApp();
  const device = await base.device();
  const waits: number[] = [];
  (device as unknown as { idle: () => Promise<unknown> }).idle = async () => ({ commit: 9, idle: false });
  (device as unknown as { waitFor: (p: { timeoutMs: number }) => Promise<never> }).waitFor = async (p) => {
    waits.push(p.timeoutMs);
    throw new Error('Timed out');
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped'],
  );
  assert.deepEqual(waits, [300, 800]);
  assert.equal(calls.filter((x) => x.method === 'press').length, 0);
  assert.match((report.warnings ?? []).join('\n'), /app\.press #refresh \(optional\) was skipped because it kept moving, not because it was absent: .*800 ms/);
  // Once it holds still in the longer wait, it is pressed.
  let tries = 0;
  (device as unknown as { waitFor: () => Promise<unknown> }).waitFor = async () => {
    if (++tries === 1) throw new Error('Timed out');
    return { waitedMs: 400 };
  };
  const pressed = await runCase(c, { base, config, fixtures });
  assert.equal(pressed.result, 'passed', JSON.stringify(pressed.steps));
  assert.equal(calls.filter((x) => x.method === 'press').length, 1);
});

test('an optional press whose target is not in the tree is called absent within a second, even on a screen that keeps changing', async () => {
  const c = parseCase('---\nid: opt-absent\n---\nsteps:\n  - app.press: { target: "#nowhere", optional: true, timeoutMs: 27000 }\n', 'opt-absent.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  const waits: number[] = [];
  (device as unknown as { idle: () => Promise<unknown> }).idle = async () => ({ commit: 9, idle: false });
  (device as unknown as { waitFor: (p: { timeoutMs: number }) => Promise<never> }).waitFor = async (p) => {
    waits.push(p.timeoutMs);
    throw new Error('Timed out');
  };
  const t0 = Date.now();
  const report = await runCase(c, { base, config, fixtures });
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped'],
  );
  assert.deepEqual(waits, [300]);
  assert.equal(calls.filter((x) => x.method === 'press').length, 0);
  assert.match((report.warnings ?? []).join('\n'), /app\.press #nowhere \(optional\) was skipped as absent: not in the app's tree within 1 s/);
});

test('an optional press with a short timeoutMs looks no longer than that on a screen that keeps changing', async () => {
  const c = parseCase('---\nid: opt-short\n---\nsteps:\n  - app.press: { target: "#nowhere", optional: true, timeoutMs: 200 }\n', 'opt-short.md');
  const { base } = fakeApp();
  const device = await base.device();
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const asked: number[] = [];
  (device as unknown as { idle: (p: { timeoutMs: number }) => Promise<unknown> }).idle = async (p) => {
    asked.push(p.timeoutMs);
    await wait(p.timeoutMs);
    return { commit: 9, idle: false };
  };
  (device as unknown as { waitFor: (p: { timeoutMs: number }) => Promise<never> }).waitFor = async (p) => {
    asked.push(p.timeoutMs);
    await wait(p.timeoutMs);
    throw new Error('Timed out');
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.steps[0]!.status, 'skipped');
  assert.deepEqual(asked.slice(0, 2), [200, 50]);
});

test('optional presses of one absent target in a row wait for it once', async () => {
  const press = '  - app.press: { target: "#nowhere", optional: true }\n';
  const c = parseCase(`---\nid: opt-absent-row\n---\nsteps:\n${press.repeat(4)}`, 'opt-absent-row.md');
  const { base } = fakeApp();
  const device = await base.device();
  let waits = 0;
  (device as unknown as { idle: () => Promise<unknown> }).idle = async () => ({ commit: 9, idle: false });
  (device as unknown as { waitFor: () => Promise<never> }).waitFor = async () => {
    waits++;
    throw new Error('Timed out');
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped', 'skipped', 'skipped', 'skipped'],
  );
  assert.equal(waits, 1);
});

test('a press on a target still covered once its wait ran out fails, naming the cover, unless the step says covered: true', async () => {
  const c = (extra: string) => parseCase(`---\nid: covered\n---\nsteps:\n  - app.press: { target: "#refresh", timeoutMs: 300${extra} }\n`, 'covered.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  const sheet: Element = { i: 7, kind: 'view', testId: 'promo-sheet', enabled: true, depth: 1, frame: { x: 0, y: 400, w: 390, h: 444 } };
  const screenOf = device.screen;
  device.screen = async () => {
    const s = await screenOf();
    return { ...s, elements: [{ ...s.elements[0]!, covered: true, coveredBy: 7 }, s.elements[1]!, sheet] };
  };
  const call = device.server.call;
  device.server.call = (async (method: string, params: { testId?: string }) =>
    method === 'find' && params.testId === 'refresh' ? (await device.screen()).elements[0] : call(method, params)) as typeof call;
  const report = await runCase(c(''), { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.steps[0]!.error ?? '', /^#refresh is covered by #promo-sheet at 0,400 390×444: a tap there reaches that instead/);
  assert.equal(calls.filter((x) => x.method === 'press').length, 0);
  const anyway = await runCase(c(', covered: true'), { base, config, fixtures });
  assert.equal(anyway.result, 'passed', JSON.stringify(anyway.steps));
  assert.equal(calls.filter((x) => x.method === 'press').length, 1);
});

test('an optional press is skipped when its one-time control disappears before the native tap', async () => {
  const c = parseCase('---\nid: opt-race\n---\nsteps:\n  - app.press: { target: "#refresh", optional: true }\n', 'opt-race.md');
  const { base } = fakeApp();
  const device = await base.device();
  device.press = async () => {
    throw new Error('No element matches {"testId":"refresh"}');
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped'],
  );
});

test('a macro is the steps a project gave a name to, with what the case passed', async () => {
  const c = parseCase(
    '---\nid: m\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n  - app.enter: { as: u, then: "#refresh" }\n  - app.enter: { as: u }\n',
    'm.md',
  );
  const { base, calls } = fakeApp();
  const macros = {
    'app.enter': [{ assert: { user_id: '{{param.as.user_id}}', path: 'user_id', matches: '^u_' } }, { when: 'then', do: { 'app.press': '{{param.then}}' } }],
  };
  const report = await runCase(c, { base, config: { ...config, macros }, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.equal(calls.filter((x) => x.method === 'press').length, 1);
});

test('a macro parameter that names a part of an alias is that part: as: p.user', async () => {
  // A fixture that answers the user one level down ({ user: { … } }) passes it on without a step to bind it again.
  const c = parseCase(
    `---\nid: nested\n---\nsetup:\n  - exec: { run: "echo '{\\"user\\": {\\"name\\": \\"Hello\\"}}'", as: p }\nsteps:\n  - app.greet: { as: p.user }\n`,
    'nested.md',
  );
  const { base } = fakeApp();
  const macros = { 'app.greet': [{ 'app.see': { text: '{{param.as.name}}', timeoutMs: 100 } }] };
  const report = await runCase(c, { base, config: { ...config, macros }, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
});

test('a step that fails inside a macro is named in the failure, through a macro the macro calls', async () => {
  const c = parseCase('---\nid: m\n---\nsteps:\n  - app.enter: null\n', 'm.md');
  const { base } = fakeApp();
  const macros = {
    'app.enter': [{ 'app.press': '#refresh' }, { 'app.check': null }],
    'app.check': [{ 'app.see': { text: 'Goodbye', timeoutMs: 100 } }],
  };
  const report = await runCase(c, { base, config: { ...config, macros }, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(
    report.steps[0]!.error!,
    /^in app\.enter step 2\/2 app\.check, in app\.check step 1\/1 app\.see text: Goodbye, timeoutMs: 100: .*not on screen: "Goodbye"/,
  );
});

test('each step says where its time went, a macro summing its steps, and a slow one says it in the log', async () => {
  const c = parseCase('---\nid: p\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: { text: "25 points" }\n  - app.again: {}\n', 'p.md');
  const { base } = fakeApp();
  const after = <T>(ms: number, value: T) => new Promise<T>((r) => setTimeout(() => r(value), ms));
  const device = await base.device();
  const tap = device.press.bind(device);
  Object.assign(device, { idle: () => after(30, { idle: true }), press: async (params: never) => after(5, await tap(params)) });
  const slow = { ...base, device: async () => device };
  const macros = { 'app.again': [{ 'app.press': '#refresh' }, { 'app.press': '#refresh' }] };
  const report = await runCase(c, { base: slow as Base, config: { ...config, macros }, fixtures });
  const [press, see, again] = report.steps;
  // In the order they happen; marks and target take no time against a stand-in app that answers at once.
  assert.deepEqual(
    Object.keys(press?.phases ?? {}).filter((p) => p !== 'marks' && p !== 'target' && p !== 'other'),
    ['action', 'settle'],
  );
  assert.ok((press?.phases?.settle ?? 0) >= 25, JSON.stringify(press?.phases));
  assert.ok(
    Object.keys(see?.phases ?? {}).every((p) => p === 'marks' || p === 'look' || p === 'other'),
    JSON.stringify(see?.phases),
  );
  // Two presses, each settling for at least 25 ms, under the one step.
  assert.ok((again?.phases?.settle ?? 0) >= 50, JSON.stringify(again?.phases));
  // What the phases leave of the step is `other`: they add up to its ms.
  for (const step of [press, see, again].filter((s) => s?.phases)) {
    const sum = Object.values(step?.phases ?? {}).reduce((a, b) => a + b, 0);
    assert.equal(sum, step?.ms, JSON.stringify(step));
  }
  assert.deepEqual(phased({ action: 45, target: 3221, settle: 12, marks: 0 }, 5237), { phases: { action: 45, target: 3221, settle: 12, other: 1959 } });
  assert.deepEqual(phased({}, 40), {});
  assert.equal(phaseNote({ ms: 120, phases: { action: 100 } }), '');
  assert.equal(phaseNote({ ms: 548, phases: { target: 66, action: 420, settle: 62 } }), ': target 66 · action 420 · settle 62');
});

test("a step that is neither the app's nor a declared fixture says so", async () => {
  const c = parseCase('---\nid: f\n---\nsteps:\n  - teleport: { to: "moon" }\n', 'f.md');
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.match(report.steps[0]!.error!, /no fixture teleport/);
});

test('a step becomes the argv of the command it names', () => {
  assert.deepEqual(argvFor(find('type')!, { text: 'ana', target: '#search', submit: true }), ['type', 'ana', '#search', '--submit']);
  assert.throws(() => argvFor(find('press')!, { target: 'Favorite', within: { text: 'Issue 902' } }), /within takes a target string .*within: "Issue 902"/);
  assert.deepEqual(argvFor(find('wait')!, { target: '#row-25', scroll: true, timeoutMs: 9000 }), ['wait', '#row-25', '--scroll', '--timeout', '9000']);
  // A `text:` is text: not milliseconds, an index, a point or a route ("Idioma", a capitalized word, is a route bare).
  assert.deepEqual(argvFor(find('wait')!, { text: '33' }), ['wait', '"33"']);
  assert.deepEqual(argvFor(find('wait')!, { text: '120,40' }), ['wait', '"120,40"']);
  assert.deepEqual(argvFor(find('wait')!, { text: 'Count: 0' }), ['wait', 'Count: 0']);
  assert.deepEqual(argvFor(find('wait')!, { text: 'Home' }), ['wait', '"Home"']);
  assert.deepEqual(argvFor(find('wait')!, { text: 'Idioma', timeoutMs: 8000 }), ['wait', '"Idioma"', '--timeout', '8000']);
  assert.deepEqual(argvFor(find('press')!, { target: '#like', within: 'hi from Ana' }), ['press', '#like', '--in', 'hi from Ana']);
  assert.deepEqual(argvFor(find('mock')!, { request: 'POST /pay', lost: true, times: 1 }), ['mock', 'POST /pay', '--lost', '--times', '1']);
  // A body written as a YAML list is data, not a list of targets.
  assert.deepEqual(argvFor(find('mock')!, { route: 'GET /cards', status: 200, body: [{ id: 1 }, { id: 2 }] }), [
    'mock',
    'GET /cards',
    '--status',
    '200',
    '--body',
    '[{"id":1},{"id":2}]',
  ]);
  assert.deepEqual(argvFor(find('swipe')!, { from: '10,20', to: '10,300', durationMs: 300 }), [
    'swipe',
    '--from',
    '10,20',
    '--to',
    '10,300',
    '--duration',
    '300',
  ]);
  assert.deepEqual(argvFor(find('mock')!, 'clear'), ['mock', '--clear']);
  assert.throws(() => argvFor(find('press')!, { target: '#x', sideways: true }), /press has no sideways/);
  assert.deepEqual(argvFor(find('press')!, { testId: 'like', within: 'hi from Ana' }), ['press', '#like', '--in', 'hi from Ana']);
  assert.deepEqual(argvFor(find('type')!, { text: 'ana', testId: 'search' }), ['type', 'ana', '#search']);
  assert.deepEqual(argvFor(find('wait')!, { testId: 'row-25', timeoutMs: 9000 }), ['wait', '#row-25', '--timeout', '9000']);
});

test('what a buffer gained is found whichever end it grows from', () => {
  const a = { name: 'a' };
  const b = { name: 'b' };
  const c = { name: 'c' };
  assert.deepEqual(newSince([a], [a, b, c]), [b, c]);
  assert.deepEqual(newSince([a], [c, b, a]), [b, c]);
  assert.deepEqual(newSince([a, b], [a, b]), []);
  assert.deepEqual(newSince([a, b], [c]), [c]);
});

test('a run that asks for events keeps each with the step that caused it', async () => {
  const c = parseCase('---\nid: ev\n---\nsteps:\n  - app.see: { text: "Hello" }\n  - app.press: "#refresh"\n', 'ev.md');
  const { base } = fakeApp();
  const device = await base.device();
  let buffer: object[] = [];
  (device as unknown as { command: (n: string) => Promise<unknown> }).command = async () => buffer;
  const press = device.press.bind(device);
  (device as unknown as { press: typeof device.press }).press = async (p) => {
    buffer = [{ name: 'refreshed', properties: { by: 'button' } }, ...buffer];
    return press(p);
  };
  const report = await runCase(c, { base, config, fixtures, events: true });
  assert.deepEqual(report.events, [{ name: 'refreshed', props: { by: 'button' }, step: 2, route: 'Profile.Main' }]);
});

test("a host that records SDK calls is not asked for the app's own event list", async () => {
  const c = parseCase('---\nid: ev\n---\nsteps:\n  - app.press: "#refresh"\n', 'ev.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['analytics'] };
  const asked: string[] = [];
  (device as unknown as { command: (n: string) => Promise<unknown> }).command = async (n) => {
    asked.push(n);
    return n === 'analytics' ? [{ sdk: 'mixpanel', name: 'Refreshed' }] : [];
  };
  const report = await runCase(c, { base, config, fixtures, events: true });
  assert.equal(asked.includes('events'), false);
  assert.deepEqual(report.steps.at(-1)?.sent, [{ provider: 'mixpanel', name: 'Refreshed', via: 'sdk' }]);
});

test('each app step gets what the backend told its analytics while it ran', async () => {
  const c = parseCase('---\nid: sv\n---\nsteps:\n  - app.press: "#refresh"\n', 'sv.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['analytics'] };
  (device as unknown as { command: (n: string) => Promise<unknown> }).command = async () => [];
  const asked: Record<string, unknown>[] = [];
  const server = {
    call: async (name: string, params: Record<string, unknown>) => {
      asked.push({ name, ...params });
      return { events: [{ event: 'SignInCompleted', payload: { outcome: 'ok' } }] };
    },
  } as unknown as typeof fixtures;
  const report = await runCase(c, {
    base,
    config: { ...config, serverEvents: { fixture: 'backend_events', provider: 'mixpanel' } },
    fixtures: server,
    events: true,
  });
  assert.equal(asked[0]?.name, 'backend_events');
  assert.equal(typeof asked[0]?.since, 'string');
  assert.deepEqual(report.steps.at(-1)?.sent, [{ provider: 'mixpanel', name: 'SignInCompleted', props: { outcome: 'ok' }, via: 'server' }]);
});

test('a backend that stops telling its events holds a case once, not at every step, and the case says so', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-server-events-'));
  fs.writeFileSync(path.join(dir, 'server.mjs'), 'process.stdin.resume();\n');
  const server = new Fixtures({ command: 'exec node server.mjs', timeoutMs: 60_000 }, dir);
  const c = parseCase('---\nid: sv\n---\nsteps:\n  - app.press: "#refresh"\n  - app.press: "#refresh"\n  - app.press: "#refresh"\n', 'sv.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['analytics'] };
  (device as unknown as { command: (n: string) => Promise<unknown> }).command = async () => [];
  const report = await runCase(c, {
    base,
    config: { ...config, serverEvents: { fixture: 'backend_events' } },
    fixtures: server,
    events: true,
    serverEventsMs: 300,
  });
  server.close();
  assert.equal(report.result, 'passed');
  assert.equal(report.warnings?.filter((w) => /backend_events: .*did not answer within 300 ms/.test(w)).length, 1);
});

test('an assert whose backend hangs blames the fixtures command, not the app, and lets go of the connection', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-assert-hangs-'));
  fs.writeFileSync(
    path.join(dir, 'server.mjs'),
    "import readline from 'node:readline';\nfor await (const line of readline.createInterface({ input: process.stdin })) if (JSON.parse(line).command !== 'inspect') console.log('{\"ok\":true}');\n",
  );
  const server = new Fixtures({ command: 'exec node server.mjs', timeoutMs: 60_000 }, dir);
  t.after(() => server.close());
  const c = parseCase('---\nid: hang\n---\nsteps:\n  - assert: { path: user.name, present: true }\n', 'hang.md');
  const report = await runCase(c, { base: fakeApp().base, config: { ...config, stepCeilingMs: 400 }, fixtures: server });
  assert.match(
    report.steps[0]?.error ?? '',
    /^assert .*: the fixtures command did not answer within 400 ms \(the step ceiling, cases\.stepCeilingMs\), asked inspect; the step was given up$/,
  );
  assert.doesNotMatch(report.steps[0]?.error ?? '', /app or its host/);
  // The next case's first fixture does not wait behind the one that hangs.
  const from = Date.now();
  await server.call('create_user', {});
  assert.ok(Date.now() - from < 10_000);
});

test('what the app puts in the way of a step is dealt with before it, unless the step is about it', async () => {
  const { base, calls } = fakeApp();
  const interruptions = [{ see: '#refresh', unless: 'refresh', do: [{ 'app.press': '#refresh' }] }];
  const c = parseCase('---\nid: t\n---\nsteps:\n  - app.see: { testId: refresh }\n  - app.see: { text: "25 points" }\n', 't.md');
  const report = await runCase(c, { base, config: { ...config, interruptions }, fixtures });
  assert.equal(report.result, 'passed');
  assert.equal(calls.filter((call) => call.method === 'press').length > 0, true);
});

test('what shows up during or right after any wait is dealt with before the next step, unless the wait named it', async () => {
  const interruptions = [{ see: '#refresh', do: [{ 'app.press': '#refresh' }] }];
  // A wait of a fixed time never looked for interruptions before.
  for (const wait of ['app.wait: 20']) {
    const { base, calls } = fakeApp();
    const c = parseCase(`---\nid: t\n---\nsteps:\n  - ${wait}\n`, 't.md');
    const report = await runCase(c, { base, config: { ...config, interruptions }, fixtures });
    assert.equal(report.result, 'passed', JSON.stringify(report.steps));
    assert.equal(calls.filter((call) => call.method === 'press').length, 1, wait);
  }
  // A wait for the interruption itself is about it: left alone at every look, however long it took to come up.
  const { base, calls } = fakeApp();
  const c = parseCase('---\nid: t\n---\nsteps:\n  - app.wait: { target: "#refresh", timeoutMs: 500 }\n', 't.md');
  const report = await runCase(c, {
    base,
    config: { ...config, interruptions: [{ see: '#refresh', unless: 'nothing', do: [{ 'app.press': '#refresh' }] }] },
    fixtures,
  });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.equal(calls.filter((call) => call.method === 'press').length, 0);
});

test('a failing step says what the interruptions did during it: one that ran, one left alone by its unless', async () => {
  const interruptions = [{ see: '#refresh', unless: 'points', do: [{ 'app.press': '#refresh' }] }];
  {
    const { base } = fakeApp();
    const c = parseCase('---\nid: t\n---\nsteps:\n  - app.see: { text: "Gone", timeoutMs: 50 }\n', 't.md');
    const report = await runCase(c, { base, config: { ...config, interruptions }, fixtures });
    assert.match(report.steps[0]?.error ?? '', /\(cases\.interruptions\[0\] \(#refresh\) came up during this step and ran app\.press\)/);
  }
  {
    const { base, calls } = fakeApp();
    const c = parseCase('---\nid: t\n---\nsteps:\n  - app.see: { text: "no points", timeoutMs: 50 }\n', 't.md');
    const report = await runCase(c, { base, config: { ...config, interruptions }, fixtures });
    assert.equal(calls.filter((call) => call.method === 'press').length, 0);
    assert.match(report.steps[0]?.error ?? '', /left alone: this step's words match its unless \/points\//);
  }
});

test('an interruption the case has just answered itself is left alone while the case waits for the request that sends', async () => {
  const run = async (unless: string) => {
    const { base, calls } = fakeApp();
    const c = parseCase(`---\nid: pin\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "GET /api/points", timeoutMs: 400 }\n`, 'pin.md');
    const interruptions = [{ see: { text: 'hell', contains: true as const }, unless, do: [{ 'app.press': '#refresh' }] }];
    await runCase(c, { base, config: { ...config, interruptions }, fixtures });
    return calls.filter((x) => x.method === 'press').length;
  };
  assert.equal(await run('refresh'), 1, 'only the case pressed');
  assert.ok((await run('something else')) > 1, 'the interruption pressed too');
});

test("an interruption's unless reads what a step shows, not the route or the request it waits for", async () => {
  const interruptions = [{ see: '#refresh', unless: 'pin', do: [{ 'app.press': '#refresh' }] }];
  {
    // The route is the app's own name: waiting for Profile.ChangePin with a lock in front still clears the lock.
    const { base, calls } = fakeApp();
    const c = parseCase('---\nid: t\n---\nsteps:\n  - app.wait: { what: Profile.ChangePin, timeoutMs: 50 }\n', 't.md');
    await runCase(c, { base, config: { ...config, interruptions }, fixtures });
    assert.ok(
      calls.some((call) => call.method === 'press'),
      'the interruption ran',
    );
  }
  {
    // A request's path is the backend's: a passcode lock in front of a wait for /pin_verifications is still in the way.
    const { base, calls } = fakeApp();
    const c = parseCase('---\nid: t\n---\nsteps:\n  - app.wait: { request: "POST /api/pin_verifications", timeoutMs: 50 }\n', 't.md');
    await runCase(c, { base, config: { ...config, interruptions }, fixtures });
    assert.ok(
      calls.some((call) => call.method === 'press'),
      'the interruption ran',
    );
  }
  {
    const { base, calls } = fakeApp();
    const c = parseCase('---\nid: t\n---\nsteps:\n  - app.see: { testId: pin-key-1, timeoutMs: 50 }\n', 't.md');
    await runCase(c, { base, config: { ...config, interruptions }, fixtures });
    assert.equal(calls.filter((call) => call.method === 'press').length, 0);
  }
});

test("a flow's failing step is named in the case's failure, as a macro's is", async () => {
  const { runsCommands } = await import('../../commands/runs.js');
  register(runsCommands);
  const { base } = fakeApp();
  const flows = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flow-'));
  fs.writeFileSync(
    path.join(flows, 'keypad.json'),
    JSON.stringify({ name: 'keypad', steps: [{ press: { testId: 'refresh' } }, { waitFor: { target: { testId: 'refresh' }, gone: true } }] }),
  );
  const device = await base.device();
  (device as unknown as { waitFor: () => Promise<never> }).waitFor = async () => {
    throw new Error('still there after 10000 ms');
  };
  const c = parseCase('---\nid: t\n---\nsteps:\n  - app.pin: {}\n', 't.md');
  const report = await runCase(c, {
    base,
    config: { ...config, flows, macros: { 'app.pin': [{ 'app.run': { flow: 'keypad.json' } }] } },
    fixtures,
  });
  assert.match(report.steps[0]?.error ?? '', /^in app\.pin step 1\/1 app\.run .*, in keypad\.json step 2\/2 waitFor \{.*\}: still there after 10000 ms/);
});

test('a request wait clears what the app puts in the way while it waits: the request comes only once that is answered', async () => {
  const { base, calls } = fakeApp();
  const c = parseCase('---\nid: t\n---\nsteps:\n  - app.wait: { request: "GET /api/points", timeoutMs: 1500 }\n', 't.md');
  const report = await runCase(c, { base, config: { ...config, interruptions: [{ see: '#refresh', do: [{ 'app.press': '#refresh' }] }] }, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.ok(calls.some((call) => call.method === 'press'));
});

test('contains finds a testID by part with testId, and a text that only a testID holds points there', async () => {
  const { base, calls } = fakeApp();
  const c = parseCase(
    '---\nid: t\n---\nsteps:\n  - app.see: { testId: efres, contains: true }\n  - app.press: { testId: efres, contains: true }\n  - app.see: { text: efres, contains: true, timeoutMs: 50 }\n',
    't.md',
  );
  const report = await runCase(c, { base, config, fixtures, continue: true });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'passed', 'failed'],
    JSON.stringify(report.steps),
  );
  assert.deepEqual((calls.find((call) => call.method === 'press')?.params as { testId?: string })?.testId, 'refresh');
  assert.match(report.steps[2]!.error!, /a text matches text only, and #refresh holds it in a testID: `\{ testId: "efres", contains: true \}`/);
});

test('a dry run names the step nobody answers and the argument a command does not take', async () => {
  const { base } = fakeApp();
  const c = parseCase('---\nid: t\n---\nsteps:\n  - app.teleport: somewhere\n  - app.clock: { sideways: 1 }\n  - app.clock: { advanceMs: 1000 }\n', 't.md');
  const report = await runCase(c, { base, config, fixtures, dry: true });
  assert.equal(report.result, 'failed');
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['failed', 'failed', 'passed'],
  );
});

test('a step kept to a device is skipped on a host, and one kept to the host runs there', async () => {
  const { base, calls } = fakeApp();
  const c = parseCase(
    '---\nid: t\n---\nsteps:\n  - on: device\n    do:\n      - app.press: "#nowhere"\n  - on: headless\n    do: { app.press: "#refresh" }\n  - app.see: { text: "25 points" }\n',
    't.md',
  );
  assert.equal(c.steps[0]!.on, 'device');
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped', 'passed', 'passed'],
  );
  assert.equal(calls.filter((call) => call.method === 'press').length, 1);
});

test('on: ios is a Simulator or phone, never a host that reports ios; platform:ios is either; nested blocks need both', async () => {
  const { base, calls } = fakeApp();
  const device = await base.device();
  // The headless host reports the platform it lays out for.
  (device as unknown as { server: { hello: unknown } }).server.hello = { platform: 'ios', native: false, commands: [] };
  const c = parseCase(
    `---
id: t
---
steps:
  - on: ios
    do: { app.press: "#nowhere" }
  - on: platform:ios
    do:
      - on: headless
        do: { app.press: "#refresh" }
      - on: device
        do: { app.press: "#nowhere" }
  - app.see: { text: "25 points" }
`,
    't.md',
  );
  assert.deepEqual(
    c.steps.map((s) => s.on),
    ['ios', 'platform:ios&headless', 'platform:ios&device', undefined],
  );
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped', 'passed', 'skipped', 'passed'],
  );
  assert.equal(calls.filter((call) => call.method === 'press').length, 1);
});

test('a dry run refuses an unknown on condition and a broken block inside a macro, and takes a nested one', async () => {
  const { base } = fakeApp();
  const macros = {
    'app.scan': [{ on: 'device', do: [{ on: 'ios', do: [{ exec: 'xcrun simctl help' }] }] }],
    'app.broken': [{ on: 'device', do: [{ on: 'ios', 'app.press': '#x' }] }],
  };
  const c = parseCase('---\nid: t\n---\nsteps:\n  - app.scan\n  - app.broken\n  - on: simulator\n    do: { app.back: null }\n', 't.md');
  const report = await runCase(c, { base, config: { ...config, macros }, fixtures, dry: true });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'failed', 'failed'],
  );
  assert.match(report.steps[1]!.error ?? '', /app\.broken\[0\]\.do\[0\] has `do` without|must be one step/);
  assert.match(report.steps[2]!.error ?? '', /^on: simulator is no condition/);
});

test('a step the host cannot do stops the case without failing it', async () => {
  const c = parseCase(
    `---
id: stores
---
steps:
  - app.see: { text: "Hello" }
  - app.call: { command: stores }
  - app.see: { text: "25 points" }
`,
    'stores.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { command: (n: string) => Promise<unknown> }).command = async (name) => {
    throw new Error(`Unknown method ${name}`);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'unsupported');
  assert.deepEqual(
    report.steps.map((s) => [s.status, s.error]),
    [
      ['passed', undefined],
      ['unsupported', 'this host has no stores'],
      ['skipped', undefined],
    ],
  );
  assert.equal(report.evidence, undefined);
});

test('a keychain a device keeps to itself is unsupported there, not an app command it forgot', async () => {
  const c = parseCase('---\nid: session\n---\nsteps:\n  - app.call: { command: keychain, params: { set: { token: abc } } }\n', 'session.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { command: (n: string) => Promise<unknown> }).command = async (name) => {
    throw new Error(`Unknown method ${name}`);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'unsupported');
  assert.equal(report.steps[0]?.error, 'this host has no keychain');
});

test('an app command a release bundle never registered says why with the step', async () => {
  const c = parseCase('---\nid: sign-in\n---\nsteps:\n  - app.call: { command: signIn }\n', 'sign-in.md');
  const { base } = fakeApp();
  const device = await base.device();
  const why =
    '(this is a release bundle, __DEV__ is false, as on Lynkeus FastSim: if the app registers signIn inside if (__DEV__), that never ran here; call qa.register without the guard, it does nothing until Lynkeus connects)';
  (device as unknown as { command: (n: string) => Promise<unknown> }).command = async (name) => {
    throw new Error(`Unknown method ${name} ${why}`);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.steps[0]?.error ?? '', /^the app registered no command signIn; registered: /);
  assert.ok(report.steps[0]?.error?.endsWith(why), report.steps[0]?.error);
});

test('the fixtures server says what it answers, and a case that names anything else is caught', async () => {
  const described = await fixtures.describe();
  assert.ok(described?.commands.includes('create_user'));
  const c = parseCase(
    `---
id: gift
---
setup:
  - create_user: { as: u }
  - grant_badge: { user: u }
steps:
  - app.see: { text: "Hello" }
  - assert: { user: u, path: points, equals: 0 }
`,
    'gift.md',
  );
  assert.deepEqual(missingFixtures(c, config, described?.commands ?? []), ['grant_badge']);
  assert.deepEqual(missingFixtures(c, { ...config, inspect: 'look' }, described?.commands ?? []), ['grant_badge', 'look']);
});

test('a fixtures server that does not describe itself is left unchecked', async () => {
  fs.writeFileSync(path.join(root, 'old.mjs'), FIXTURES.replace("command === 'lynkeus.describe'", 'false'));
  const old = new Fixtures({ command: 'node old.mjs' }, root);
  try {
    assert.equal(await old.describe(), undefined);
  } finally {
    old.close();
  }
});

test('a press by part of a text scrolls to it, as one by the whole text does; with scroll: false it does not', async () => {
  for (const [scroll, result, least] of [
    ['', 'passed', 2],
    [', scroll: false', 'failed', 0],
  ] as const) {
    const c = parseCase(`---\nid: part\n---\nsteps:\n  - app.press: { text: "Terms", contains: true, timeoutMs: 4000${scroll} }\n`, 'part.md');
    const { base } = fakeApp();
    const device = await base.device();
    let swipes = 0;
    const fake = device as unknown as {
      server: { hello?: { native: boolean }; call: (method: string, params: never) => Promise<unknown> };
      screen: () => Promise<unknown>;
      waitFor: () => Promise<unknown>;
    };
    const listed = fake.screen;
    const call = fake.server.call;
    fake.server.hello = { native: true };
    fake.waitFor = async () => ({ passed: true });
    fake.screen = async () => {
      const screen = (await listed()) as { elements: { kind: string; text?: string; frame: { y: number } }[] };
      const text = screen.elements.find((e) => e.kind === 'text');
      if (text) {
        text.text = swipes >= 2 ? 'Terms and conditions' : `Paragraph ${swipes}`;
        text.frame.y = 50 + swipes;
      }
      return screen;
    };
    fake.server.call = async (method, params) => {
      if (method === 'swipe') {
        swipes += 1;
        return {};
      }
      if (method === 'find' && swipes >= 2) {
        const { elements } = (await fake.screen()) as { elements: { kind: string }[] };
        return elements.find((e) => e.kind === 'text');
      }
      return call(method, params);
    };
    const report = await runCase(c, { base, config, fixtures });
    assert.equal(report.result, result, report.steps.map((s) => s.error).join(' '));
    assert.equal(swipes, least);
  }
});

test('on a host that lists its window, what a step looks for is scrolled to', async () => {
  const c = parseCase(
    `---
id: below
---
steps:
  - app.see: { text: "Terms" }
`,
    'below.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  let swipes = 0;
  const fake = device as unknown as {
    server: { hello?: { native: boolean }; call: (method: string, params: never) => Promise<unknown> };
    screen: () => Promise<unknown>;
    waitFor: () => Promise<never>;
  };
  const listed = fake.screen;
  const call = fake.server.call;
  fake.server.hello = { native: true };
  fake.waitFor = async () => {
    throw new Error('Timed out');
  };
  fake.server.call = async (method, params) => {
    if (method !== 'swipe') return call(method, params);
    swipes += 1;
    return {};
  };
  // Two screenfuls down, the text comes into the window.
  fake.screen = async () => {
    const screen = (await listed()) as { elements: { kind: string; text?: string; frame: { y: number } }[] };
    const text = screen.elements.find((e) => e.kind === 'text');
    if (text) {
      text.text = swipes >= 2 ? 'Terms and conditions' : `Paragraph ${swipes}`;
      text.frame.y = 50 + swipes;
    }
    return screen;
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.equal(swipes, 2);
});

test('a step kept to a host whose app has a command runs only there', async () => {
  const c = parseCase(
    `---
id: has
---
steps:
  - on: "has:session"
    do:
      - app.see: { text: "Hello" }
  - on: "!has:session"
    do:
      - app.see: { text: "never shown" }
`,
    'has.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: false, commands: ['session'] };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'skipped'],
  );
});

test('a host that keeps its own clock (FastSim) is not a device, and not the headless host either: it is fastsim and host', async () => {
  const c = parseCase(
    `---
id: clock
title: device steps
---
steps:
  - on: device
    do:
      - app.see: { text: "never shown" }
  - on: headless
    do:
      - app.see: { text: "never shown either" }
  - on: fastsim
    do:
      - app.see: { text: "Hello" }
  - on: host
    do:
      - app.see: { text: "Hello" }
  - on: "!headless"
    do:
      - app.see: { text: "Hello" }
`,
    'clock.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['clock'] };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['skipped', 'skipped', 'passed', 'passed', 'passed'],
  );
});

test('a device block goes on after a step that sends the app away', async () => {
  const c = parseCase(
    `---
id: away
---
steps:
  - on: device
    do:
      - app.press: "#refresh"
      - app.press: "#refresh"
`,
    'away.md',
  );
  const { base, calls } = fakeApp();
  const device = await base.device();
  const server = (device as unknown as { server: { hello: unknown } }).server;
  server.hello = { native: true, commands: [] };
  const press = device.press.bind(device);
  // The first press stands for the app going to the background: it lets go of the driver.
  (device as unknown as { press: typeof press }).press = async (params) => {
    server.hello = null;
    return press(params);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'passed'],
  );
  assert.equal(calls.filter((call) => call.method === 'press').length, 2);
});

test('a setup made ahead is where the case starts, and the backend is not asked again', async () => {
  const c = parseCase(
    `---
id: ahead
---
setup:
  - create_user: { as: u, name: "Ana" }
  - give_points: { user: u, points: 25 }
steps:
  - assert: { user: u, path: points, equals: 25 }
  - assert: { path: name, equals: "Ana" }
`,
    'ahead.md',
  );
  assert.equal(preparable(c, config), true);
  let kept: Prepared | undefined;
  const { base } = fakeApp();
  await runCase(c, { base, config, fixtures, setupOnly: { keep: (p) => (kept = p) } });
  assert.ok(kept);
  const asked: string[] = [];
  const counting = {
    call: async (name: string, params: Record<string, unknown>) => {
      asked.push(name);
      return fixtures.call(name, params);
    },
  } as Fixtures;
  const report = await runCase(c, { base, config, fixtures: counting, prepared: kept });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.deepEqual(asked, ['inspect', 'inspect']);
  assert.equal(report.steps.length, 4);
});

test('the setup steps before the first that needs the app run before it, and the rest after it starts', async () => {
  const c = parseCase(
    `---
id: before-launch
---
setup:
  - create_user: { as: u, name: "Ana" }
  - exec: { run: "true" }
  - app.see: { text: "Hello" }
  - give_points: { user: u, points: 25 }
steps:
  - assert: { user: u, path: points, equals: 25 }
`,
    'before-launch.md',
  );
  assert.equal(setupBeforeApp(c, config), 2);
  assert.equal(setupBeforeApp({ setup: [...c.setup.slice(0, 1), { verb: 'create_user', value: {}, on: 'fastsim' }] }, config), 1);
  assert.equal(setupBeforeApp({ setup: [{ verb: 'app.login', value: {} }] }, { macros: { 'app.login': [] } }), 0);
  let before: Prepared | undefined;
  const noApp = { ...fakeApp().base, device: () => Promise.reject(new Error('no app yet')) };
  await runCase(
    { ...c, setup: c.setup.slice(0, 2), steps: [], teardown: [] },
    { base: noApp, config, fixtures, setupOnly: { keep: (p) => (before = { ...p, covered: 2 }) } },
  );
  assert.ok(before);
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures, prepared: before });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.deepEqual(
    report.steps.map((s) => s.step.trim().split(' ')[0]),
    ['create_user', 'exec', 'app.see', 'give_points', 'assert'],
  );
});

test('a setup step that failed before the app started fails the case, skips its steps and still runs its teardown', async () => {
  const c = parseCase(
    `---
id: before-launch-fails
---
setup:
  - exec: { run: "exit 3" }
  - app.see: { text: "Hello" }
steps:
  - app.press: "#refresh"
teardown:
  - create_user: { as: v, name: "Back" }
`,
    'before-launch-fails.md',
  );
  let before: Prepared | undefined;
  const noApp = { ...fakeApp().base, device: () => Promise.reject(new Error('no app yet')) };
  await runCase(
    { ...c, setup: c.setup.slice(0, 1), steps: [], teardown: [] },
    { base: noApp, config, fixtures, setupOnly: { keep: (p) => (before = { ...p, covered: 1 }), failed: true } },
  );
  assert.equal(before?.steps[0]?.status, 'failed');
  const asked: string[] = [];
  const counting = {
    call: async (name: string, params: Record<string, unknown>) => {
      asked.push(name);
      return fixtures.call(name, params);
    },
  } as Fixtures;
  const { base, calls } = fakeApp();
  const report = await runCase(c, { base, config, fixtures: counting, prepared: before });
  assert.equal(report.result, 'failed');
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['failed', 'skipped', 'skipped'],
  );
  assert.equal(calls.filter((call) => call.method === 'press').length, 0);
  assert.deepEqual(asked, ['create_user']);
});

test('a setup that drives the app is not made ahead', () => {
  const c = parseCase('---\nid: app\n---\nsetup:\n  - create_user: { as: u }\n  - app.login: { as: u }\n', 'app.md');
  assert.equal(preparable(c, { macros: { 'app.login': [] } }), false);
});

test('a request match tolerates the trailing slash added by Android HTTP stacks', async () => {
  const c = parseCase(
    '---\nid: slash\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "POST /api/points", status: 422, timeoutMs: 100 }\n',
    'slash.md',
  );
  const { base, requests } = fakeApp();
  const device = await base.device();
  (device as unknown as { press: () => Promise<unknown> }).press = async () => {
    requests.push({ id: requests.length + 1, method: 'POST', url: 'http://x/api/points/?', status: 422, startedAt: 0, mocked: true });
    return { x: 0, y: 0, mode: 'native' };
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'passed'],
  );
});

test('a request step may name the query it expects, among other parameters, and a dynamic id with *', async () => {
  const { queryHolds } = await import('../runner.js');
  assert.equal(queryHolds('http://x/api/rates?from=ARS&to=USD&page=1', 'to=USD&from=ARS'), true);
  assert.equal(queryHolds('http://x/api/rates?from=ARS', 'from=*'), true);
  assert.equal(queryHolds('http://x/api/rates?from=ARS', 'from=BOB'), false);
  assert.equal(queryHolds('http://x/api/rates', 'from=*'), false);
  assert.equal(queryHolds('http://x/api/rates/?', ''), true);
  // `**` asks for nothing more than the parts named; `*` inside a value stands for any text.
  const board = 'http://x/api/leaderboard?window=7d&category=stocks&scope=following&page=2';
  assert.equal(queryHolds(board, 'window=7d**'), true);
  assert.equal(queryHolds(board, '**scope=following'), true);
  assert.equal(queryHolds(board, 'window=alltime&category=stocks**'), false);
  assert.equal(queryHolds(board, 'category=sto*&**'), true);
  assert.equal(queryHolds(board, 'category=bonds*'), false);
  const c = parseCase(
    '---\nid: query\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "GET /api/rates?to=USD", timeoutMs: 100 }\n  - app.see: { request: "POST /api/steps/*/complete/" }\n  - app.wait: { request: "GET /api/rates?to=BOB", timeoutMs: 100 }\n',
    'query.md',
  );
  const { base, requests } = fakeApp();
  const device = await base.device();
  (device as unknown as { press: () => Promise<unknown> }).press = async () => {
    requests.push({ id: requests.length + 1, method: 'GET', url: 'http://x/api/rates?from=ARS&to=USD', status: 200, startedAt: 0 });
    requests.push({ id: requests.length + 1, method: 'POST', url: 'http://x/api/steps/stp_1A2B/complete/?', status: 200, startedAt: 0 });
    return { x: 0, y: 0, mode: 'native' };
  };
  const report = await runCase(c, { base, config, fixtures, continue: true });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'passed', 'passed', 'failed'],
    report.steps.map((s) => s.error).join('\n'),
  );
  assert.match(report.steps[3]!.error!, /^no 2xx GET \/api\/rates\?to=BOB within 100 ms/);
});

test('a step waits only for requests started after the action before it began', async () => {
  const c = parseCase(
    '---\nid: req\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "GET /api/points", timeoutMs: 400 }\n  - app.press: "#refresh"\n  - app.see: { request: "POST /api/points", timeoutMs: 200 }\n',
    'req.md',
  );
  const { base, requests } = fakeApp();
  // Already asked for before the case: it must not pass for the one the press causes.
  requests.push({ id: 2, method: 'POST', url: 'http://x/api/points', status: 200, startedAt: 0 });
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'passed', 'passed', 'failed'],
  );
  assert.match(report.steps[3]!.error!, /not requested since the step before began: POST \/api\/points/);
});

test('a seen request wants an answer: one with status 0 fails and says so, unless the step says answered: false or names the status', async () => {
  const c = parseCase(
    '---\nid: offline\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: { request: "GET /v1/feed.json", timeoutMs: 100 }\n  - app.see: { request: "GET /v1/feed.json", answered: false }\n  - app.see: { request: "GET /v1/feed.json", status: 0 }\n',
    'offline.md',
  );
  const { base, requests } = fakeApp();
  const device = await base.device();
  const press = device.press.bind(device);
  (device as unknown as { press: typeof press }).press = async (params) => {
    const answer = await press(params);
    requests.push({
      id: requests.length + 1,
      method: 'GET',
      url: 'https://feed.example/v1/feed.json',
      status: 0,
      error: 'network error or aborted',
      startedAt: 0,
    });
    return answer;
  };
  const report = await runCase(c, { base, config, fixtures, continue: true });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'failed', 'passed', 'passed'],
  );
  assert.match(report.steps[1]!.error!, /^GET \/v1\/feed\.json was requested but got no answer \(status 0: network error or aborted\); .*`answered: false`/);
});

test('a request wait that runs out lets a match on its way answer, and one the busy app sends once quiet count; one never answered is said sent, not missing', async () => {
  const run = async (answerAfterMs: number | undefined, sendAfterMs = 0) => {
    const c = parseCase(
      '---\nid: slow\n---\nsteps:\n  - app.press: "#next"\n  - app.wait: { request: "POST /api/otp", status: 201, timeoutMs: 100 }\n',
      'slow.md',
    );
    const { base, requests } = fakeApp();
    const device = await base.device();
    const press = device.press.bind(device);
    // A loaded app: busy with the press until it has sent the request, and quiet only then (or when a look gives up).
    let sendsAt = 0;
    (device as unknown as { press: typeof press }).press = async (params) => {
      const answer = await press(params);
      sendsAt = Date.now() + sendAfterMs;
      setTimeout(() => {
        const sent: RequestRecord = { id: requests.length + 1, method: 'POST', url: 'http://x/api/otp', startedAt: Date.now() };
        requests.push(sent);
        if (answerAfterMs !== undefined) setTimeout(() => Object.assign(sent, { status: 201, ms: answerAfterMs }), answerAfterMs);
      }, sendAfterMs);
      return answer;
    };
    (device as unknown as { idle: (p?: { timeoutMs?: number }) => Promise<unknown> }).idle = (p) => {
      const busy = Math.max(0, sendsAt + 20 - Date.now());
      const waited = Math.min(busy, p?.timeoutMs ?? 3000);
      return new Promise((resolve) => setTimeout(() => resolve({ idle: waited === busy, settled: waited === busy }), waited));
    };
    return runCase(c, { base, config, fixtures });
  };
  const answeredLate = await run(600);
  assert.equal(answeredLate.steps[1]!.status, 'passed', answeredLate.steps[1]!.error);
  const sentLate = await run(10, 1500);
  assert.equal(sentLate.steps[1]!.status, 'passed', sentLate.steps[1]!.error);
  const never = await run(undefined);
  assert.equal(never.steps[1]!.status, 'failed');
  assert.match(never.steps[1]!.error!, /^no 201 POST \/api\/otp within 100 ms; POST \/api\/otp was sent \d+ ms before the wait ended and had no answer yet/);
  assert.doesNotMatch(never.steps[1]!.error!, /no request the app made matches/);
});

test('a request the press before did not cause is not waited for', async () => {
  const c = parseCase('---\nid: stale\n---\nsteps:\n  - app.type: { text: "x" }\n  - app.wait: { request: "GET /api/points", timeoutMs: 300 }\n', 'stale.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { type: () => Promise<unknown> }).type = async () => ({});
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.steps[1]!.status, 'failed');
  assert.match(
    report.steps[1]!.error!,
    /no 2xx GET \/api\/points within 300 ms; GET \/api\/points answered 200 before the action before this step began, and a request step counts only requests started after that/,
  );
});

test('a request wait no request matches names the closest the app made; a whole-line regex takes its method', async () => {
  const { splitRoute, closestRequests, subpathsGlob } = await import('../runner.js');
  assert.deepEqual(splitRoute('^GET .*/v3/cards(\\?.*)?$'), ['GET', '^.*/v3/cards(\\?.*)?$']);
  assert.deepEqual(splitRoute('post /api/x'), ['POST', '/api/x']);
  assert.deepEqual(splitRoute('^/api/x$'), ['*', '^/api/x$']);
  assert.deepEqual(splitRoute('^(PUT|POST|PATCH) .+/cards/.+pin.*'), ['PUT|POST|PATCH', '^.+/cards/.+pin.*']);
  assert.deepEqual(splitRoute('(?:put|post) /cards/*/pin'), ['PUT|POST', '/cards/*/pin']);
  const made = [
    { id: 1, method: 'GET', url: 'http://x/api/v3/card/42', status: 200, startedAt: 0 },
    { id: 2, method: 'GET', url: 'http://x/api/points', status: 200, startedAt: 0 },
  ];
  assert.deepEqual(closestRequests('GET /api/v3/cards', made), ['GET /api/v3/card/42', 'GET /api/points']);
  const c = parseCase(
    '---\nid: t\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "^GET .*/api/point(s)?$", timeoutMs: 100 }\n  - app.wait: { request: "GET /api/cards", timeoutMs: 100 }\n  - app.wait: { request: "^(POST|GET) .+/point.*", timeoutMs: 100 }\n',
    't.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures, continue: true });
  assert.equal(report.steps[1]!.status, 'passed', report.steps[1]!.error);
  assert.match(report.steps[2]!.error!, /^no 2xx GET \/api\/cards within 100 ms; no request the app made matches it, the closest: GET \/api\/points$/);
  assert.equal(report.steps[3]!.status, 'passed', report.steps[3]!.error);
  const statuses = parseCase(
    '---\nid: t\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "GET /api/points", status: any, timeoutMs: 100 }\n  - app.wait: { request: "GET /api/points", status: "4xx", timeoutMs: 100 }\n  - app.wait: { request: "GET /api/points", status: "2**", timeoutMs: 100 }\n  - app.wait: { request: "GET /api/points", status: "ok", timeoutMs: 100 }\n',
    't.md',
  );
  const answered = await runCase(statuses, { base: fakeApp().base, config, fixtures, continue: true });
  assert.equal(answered.steps[1]!.status, 'passed', answered.steps[1]!.error);
  assert.match(answered.steps[2]!.error!, /^no 4xx GET \/api\/points within 100 ms; it answered 200$/);
  assert.equal(answered.steps[3]!.status, 'passed', answered.steps[3]!.error);
  assert.match(answered.steps[4]!.error!, /^status "ok" is not one: a number \(status: 409\), a class \(status: 4xx\), or status: any/);
  // A lone `*` stays inside one segment: a request under the path is named, with the `**` that matches it, first.
  assert.equal(subpathsGlob('POST /api/v3/loans*'), 'POST /api/v3/loans**');
  assert.equal(subpathsGlob('* /api/*/pin'), '* /api/**/pin');
  assert.equal(subpathsGlob('GET /api/**'), undefined);
  const glob = await runCase(
    parseCase('---\nid: g\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "GET /api*", timeoutMs: 100 }\n', 'g.md'),
    {
      base: fakeApp().base,
      config,
      fixtures,
    },
  );
  assert.match(
    glob.steps[1]!.error!,
    /^no 2xx GET \/api\* within 100 ms; `\*` stays in one path segment: GET \/api\*\* matches GET \/api\/points; no request the app made matches it, the closest: /,
  );
});

test('a mark made by hand holds across the actions after it until a step has looked for a request', async () => {
  const c = parseCase(
    '---\nid: hand\n---\nsteps:\n  - app.requests: mark\n  - app.press: "#refresh"\n  - app.type: { text: "x" }\n  - app.see: { request: "GET /api/points", timeoutMs: 200 }\n  - app.type: { text: "y" }\n  - app.see: { request: "GET /api/points", timeoutMs: 200 }\n',
    'hand.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { type: () => Promise<unknown> }).type = async () => ({});
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'passed', 'passed', 'passed', 'passed', 'failed'],
  );
});

test('a report carries what the case says about itself', async () => {
  const c = parseCase(
    '---\nid: about\ntitle: Returning user\ndescription: >\n  The intro remembers the provider.\nwhy: A second account loses the balance.\ngiven: Google linked, fresh install.\nticket: LOG-12\n---\nsteps:\n  - app.see: { text: "Hello" }\nexpected: The intro says "last used".\n',
    'about.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(report.about, {
    description: 'The intro remembers the provider.',
    why: 'A second account loses the balance.',
    given: 'Google linked, fresh install.',
    ticket: 'LOG-12',
    expected: 'The intro says "last used".',
  });
});

test('a host that waits for a still screen on its own clock is asked to, and the frame is taken again only if it changed', async () => {
  const c = parseCase('---\nid: still\n---\nsteps:\n  - app.see: { text: "Hello" }\n  - app.press: "#refresh"\n', 'still.md');
  for (const changed of [false, true]) {
    const { base } = fakeApp();
    const device = await base.device();
    (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['screenshot', 'still'] };
    const asked: { name: string; params: Record<string, unknown> }[] = [];
    let shots = 0;
    (device as unknown as { command: unknown }).command = async (name: string, params: Record<string, unknown>) => {
      asked.push({ name, params });
      if (name === 'screenshot') {
        shots++;
        fs.writeFileSync(String(params.path), `frame ${shots}`);
        return { path: params.path, signature: `s${shots}` };
      }
      if (name === 'still')
        return changed ? { still: false, changed: params.since === 's1', moving: [{ x: 1, y: 2, w: 3, h: 4 }] } : { still: true, changed: false };
      return {};
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-still-'));
    const began = Date.now();
    const report = await runCase(c, { base, config, fixtures, evidence: { dir, screenshots: true, stillMs: 300, frames: 'png' } });
    assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
    // No wall-clock wait of stillMs per frame.
    assert.ok(Date.now() - began < 600, `took ${Date.now() - began} ms`);
    const stills = asked.filter((a) => a.name === 'still');
    assert.equal(stills.length, 2);
    assert.equal(stills[0]?.params.stepMs, 300);
    assert.ok(asked.filter((a) => a.name === 'screenshot').every((a) => a.params.sign === true));
    assert.equal(shots, changed ? 3 : 2);
    const first = report.steps.find((s) => s.screenshot)!.screenshot!;
    const frame = JSON.parse(fs.readFileSync(first.replace(/\.png$/, '.json'), 'utf8'));
    // The step says which screen its frame shows, without the run being asked for routes.
    assert.equal(report.steps.find((s) => s.screenshot)!.route, frame.route);
    assert.ok(frame.route);
    // A screen that never stood still keeps what moved while the host waited.
    assert.equal(frame.still, !changed);
    assert.deepEqual(frame.moving, changed ? [{ x: 1, y: 2, w: 3, h: 4 }] : undefined);
  }
});

test('a frame on a host that can say when its screen stands still waits for its paint first, and one still moving is flagged', async () => {
  const c = parseCase('---\nid: type\n---\nsteps:\n  - app.press: "#refresh"\n', 'type.md');
  for (const settles of [true, false]) {
    const { base } = fakeApp();
    const device = await base.device();
    (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['screenshot', 'still', 'clock'] };
    const order: string[] = [];
    (device as unknown as { command: unknown }).command = async (name: string, params: Record<string, unknown>) => {
      order.push(name === 'still' ? `still ${String(params.stepMs)}/${String(params.timeoutMs)}` : name);
      if (name === 'screenshot') {
        fs.writeFileSync(String(params.path), 'frame');
        return { path: params.path };
      }
      if (name === 'still') return settles ? { still: true, waitedMs: 200 } : { still: false, waitedMs: 1500, moving: [{ x: 0, y: 700, w: 390, h: 56 }] };
      return {};
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-paint-'));
    const report = await runCase(c, { base, config, fixtures, evidence: { dir, screenshots: true, frames: 'png' } });
    assert.equal(report.result, 'passed');
    const at = order.indexOf('still 100/1500');
    assert.ok(at >= 0 && at < order.indexOf('screenshot'), order.join(', '));
    const frame = JSON.parse(fs.readFileSync(report.steps[0]!.screenshot!.replace(/\.png$/, '.json'), 'utf8'));
    if (settles) {
      assert.equal(frame.still, undefined);
      assert.equal(report.warnings, undefined);
    } else {
      assert.equal(frame.still, false);
      assert.deepEqual(frame.moving, [{ x: 0, y: 700, w: 390, h: 56 }]);
      assert.match(report.warnings?.[0] ?? '', /^frame of a moving screen at step 1 \(app\.press #refresh\): the host's screen still moved/);
    }
  }
});

test('with frames on change and a still wait, the looks after a step run before its settle and share its frame', async () => {
  const c = parseCase(
    '---\nid: looks\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: { text: "25 points" }\n  - app.see: { text: "25 points" }\n',
    'looks.md',
  );
  for (const first of [true, false]) {
    const { base } = fakeApp();
    const device = await base.device();
    (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['screenshot'] };
    const order: string[] = [];
    (device as unknown as { command: unknown }).command = async (name: string, params: Record<string, unknown>) => {
      if (name === 'screenshot') {
        order.push('screenshot');
        fs.writeFileSync(String(params.path), 'frame');
        return { path: params.path };
      }
      return {};
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-looks-'));
    const report = await runCase(c, {
      base,
      config,
      fixtures,
      onStep: (p) => {
        if (p.status) order.push(`${p.step}:${p.status}`);
      },
      evidence: { dir, screenshots: true, settleMs: 1500, frames: 'png', ...(first ? { stillMs: 300, onChange: true } : {}) },
    });
    assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
    const shot = order.indexOf('screenshot');
    const lastSee = order.findLastIndex((o) => /see/.test(o));
    if (first) {
      assert.ok(shot > lastSee, order.join(' | '));
      assert.equal(report.steps[1]?.screenshot, report.steps[0]?.screenshot);
      assert.equal(report.steps[2]?.screenshot, report.steps[0]?.screenshot);
    } else assert.ok(shot < lastSee, order.join(' | '));
  }
});

test('on a host with its own clock, a wait and the looks after a step run before its picture; a pause and a second wait do not', async () => {
  const order = async (steps: string[], commands = ['screenshot', 'still', 'clock']) => {
    const c = parseCase(`---\nid: toast\n---\nsteps:\n${steps.map((s) => `  - ${s}\n`).join('')}`, 'toast.md');
    const { base } = fakeApp();
    const device = await base.device();
    (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands };
    const seen: string[] = [];
    (device as unknown as { command: unknown }).command = async (name: string, params: Record<string, unknown>) => {
      if (name === 'screenshot') {
        seen.push('picture');
        fs.writeFileSync(String(params.path), 'frame');
        return { path: params.path };
      }
      return name === 'still' ? { still: true } : {};
    };
    const report = await runCase(c, {
      base,
      config,
      fixtures,
      onStep: (p) => {
        if (p.status) seen.push(p.step.split(' ')[0]!);
      },
      evidence: { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-toast-')), screenshots: true, frames: 'png' },
    });
    assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
    assert.ok(
      report.steps.every((s) => s.screenshot),
      'every step has a picture',
    );
    return seen.join(' ');
  };
  const [press, wait, see] = ['app.press: "#refresh"', 'app.wait: { text: "25 points" }', 'app.see: { text: "25 points" }'] as const;
  assert.equal(await order([press, wait, see]), 'app.press app.wait app.see picture');
  assert.equal(await order([press, 'app.wait: 10', see]), 'app.press picture app.wait app.see picture');
  assert.equal(await order([press, wait, wait]), 'app.press app.wait picture app.wait picture');
  assert.match(await order([press, wait, see], ['screenshot']), /^app\.press picture /);
});

test('a step whose picture waits for the next one keeps its own requests, and the next one its own', async () => {
  const c = parseCase('---\nid: polls\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { text: "25 points" }\n', 'polls.md');
  const { base, requests } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['screenshot', 'still', 'clock', 'networkBodies'] };
  (device as unknown as { command: unknown }).command = async (name: string, params: Record<string, unknown>) => {
    if (name === 'screenshot') fs.writeFileSync(String(params.path), 'frame');
    return name === 'still' ? { still: true } : name === 'screenshot' ? { path: params.path } : {};
  };
  const waitFor = device.waitFor.bind(device);
  device.waitFor = async (params) => {
    requests.push({ id: 900, method: 'GET', url: 'http://x/v1/poll', status: 500, startedAt: 0 });
    return waitFor(params);
  };
  const report = await runCase(c, {
    base,
    config,
    fixtures,
    evidence: { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-polls-')), screenshots: true, frames: 'png' },
  });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  const polled = report.steps.map((s) => (s.requests ?? []).some((r) => r.url.endsWith('/poll')));
  assert.deepEqual(polled, [false, true]);
});

test('a socket rule marked optional that nothing matched is no warning', async () => {
  const run = async (more: string) => {
    const c = parseCase(
      `---\nid: live\n---\nsteps:\n  - app.mock: { socket: "/live", message: "balance", drop: true${more} }\n  - app.press: "#refresh"\n`,
      'live.md',
    );
    const { base } = fakeApp();
    const device = await base.device();
    (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['socketmock', 'netmock'] };
    (device as unknown as { command: unknown }).command = async (name: string, params: { action?: string }) =>
      name === 'socketmock' && params?.action === 'list' ? { sockets: [{ socket: '/live', message: 'balance', does: 'drop', hits: 0, arrived: 3 }] } : {};
    const report = await runCase(c, { base, config, fixtures });
    assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
    return (report.warnings ?? []).filter((w) => /never matched/.test(w)).length;
  };
  assert.equal(await run(''), 1);
  assert.equal(await run(', optional: true'), 0);
});

test('a film made on another machine comes over a piece at a time, and a short one is left out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-'));
  const film = Buffer.from('a film the host kept where the driver cannot read it');
  const host = (pieceBytes: number, lose = false) => ({
    command: async (_name: string, params?: unknown) => {
      const offset = (params as { read: number }).read;
      const piece = film.subarray(offset, offset + (lose && offset > 0 ? 0 : pieceBytes));
      return { data: piece.toString('base64'), done: offset + piece.length >= film.length };
    },
  });
  const whole = path.join(dir, 'video.mp4');
  assert.equal(await fetchFilm(host(7) as unknown as Pick<Device, 'command'>, whole, film.length), true);
  assert.deepEqual(fs.readFileSync(whole), film);
  const short = path.join(dir, 'short.mp4');
  assert.equal(await fetchFilm(host(7, true) as unknown as Pick<Device, 'command'>, short, film.length), false);
  assert.equal(fs.existsSync(short), false);
  assert.equal(fs.existsSync(`${short}.part`), false);
});

test('a swipe waits, on the wall clock, for a target that is still landing', async () => {
  const c = parseCase(
    `---
id: landing
---
steps:
  - app.swipe: { target: "#slide-to-confirm", direction: right, distance: 330 }
`,
    'landing.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  const fake = device as unknown as { server: { call: (method: string, params: never) => Promise<unknown> } };
  const call = fake.server.call;
  let looks = 0;
  let swipedWhileInert = false;
  let swipes = 0;
  // Inert for its first three looks, as a pager page arriving reads on a host whose clock runs ahead.
  const slider = () => ({
    i: 0,
    kind: 'view',
    testId: 'slide-to-confirm',
    frame: { x: 0, y: 600, w: 300, h: 60 },
    enabled: true,
    depth: 1,
    hidden: looks <= 3 ? 'inert' : undefined,
  });
  fake.server.call = async (method, params) => {
    if (method === 'find') {
      looks += 1;
      return slider();
    }
    if (method === 'swipe') {
      swipes += 1;
      if (looks <= 3) swipedWhileInert = true;
      return {};
    }
    return call(method, params);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.equal(swipes, 1);
  assert.equal(swipedWhileInert, false);
  assert.ok(looks >= 4);
});

// A slider in a sheet that slides up as real time passes, on a host that draws. `slides`: when, in ms from the first look
// or, with `late`, from the first swipe. `effect`: what a swipe that finds the slider still does.
const slidingSlider = async (o: {
  slides?: number;
  late?: boolean;
  covered?: number;
  effect?: (swipes: number) => 'request' | 'along' | 'commit' | undefined;
}) => {
  const { base } = fakeApp();
  const device = (await base.device()) as unknown as Record<string, unknown> & {
    server: { hello?: unknown; call: (method: string, params: never) => Promise<unknown> };
    screen: () => Promise<{ commit: number; elements: unknown[] }>;
  };
  device.server.hello = { native: true, commands: ['clock'] };
  const listed = device.screen;
  const call = device.server.call;
  let from: number | undefined;
  let finds = 0;
  const swipedAt: number[] = [];
  let effect: string | undefined;
  const y = () => {
    if (!o.slides || from === undefined) return o.slides ? 800 : 600;
    return 600 + Math.round(200 * Math.max(0, 1 - (Date.now() - from) / o.slides));
  };
  const started = Date.now();
  const slider = () => ({
    i: 5,
    tag: 50,
    kind: 'view',
    testId: 'slide-to-confirm',
    enabled: true,
    depth: 1,
    frame: { x: effect === 'along' ? 40 : 0, y: y(), w: 300, h: 60 },
    ...(o.covered !== undefined && Date.now() - started < o.covered ? { covered: true } : {}),
  });
  device.server.call = async (method, params) => {
    if (method === 'find' && (params as { testId?: string }).testId === 'slide-to-confirm') {
      finds += 1;
      if (!o.late) from ??= Date.now();
      return slider();
    }
    if (method === 'swipe') {
      swipedAt.push(y());
      effect = o.effect?.(swipedAt.length);
      if (o.late) from ??= Date.now();
      // The drag takes its time, and the sheet moves on under it.
      await new Promise((r) => setTimeout(r, 40));
      return {};
    }
    return call(method, params);
  };
  device.idle = async () => {
    await new Promise((r) => setTimeout(r, 10));
    return { idle: true };
  };
  device.screen = async () => {
    const screen = await listed();
    return { ...screen, commit: effect === 'commit' ? 2 : 1, elements: [...screen.elements, slider()] };
  };
  device.trace = async () => ({ last: 1, events: effect === 'request' ? [{ seq: 1, t: 0, kind: 'request', method: 'POST', url: 'http://x/api/pay' }] : [] });
  const c = parseCase('---\nid: s\n---\nsteps:\n  - app.swipe: { target: "#slide-to-confirm", direction: right, distance: 330 }\n', 's.md');
  const report = await runCase(c, { base, config, fixtures });
  return { report, swipedAt, finds: () => finds, ms: Date.now() - started };
};

test('a swipe on a target waits for it to hold still and be uncovered, and one already still costs one more look', async () => {
  const sliding = await slidingSlider({ slides: 300 });
  assert.equal(sliding.report.result, 'passed');
  assert.deepEqual(sliding.swipedAt, [600], 'swiped once, where the sheet stopped');
  const covered = await slidingSlider({ covered: 200 });
  assert.equal(covered.swipedAt.length, 1);
  assert.ok(covered.ms >= 200, `swiped after ${covered.ms} ms`);
  const still = await slidingSlider({});
  assert.deepEqual(still.swipedAt, [600]);
  // Two looks before the swipe, one after it.
  assert.equal(still.finds(), 3);
  // Covered for good (a slider under its own label): swiped as it is.
  assert.equal((await slidingSlider({ covered: 60_000 })).swipedAt.length, 1);
});

test('a swipe waits for a target that is not there as long as its timeoutMs says', async () => {
  const { base } = fakeApp();
  const device = (await base.device()) as unknown as { server: { hello?: unknown; call: (method: string, params: never) => Promise<unknown> } };
  device.server.hello = { native: true, commands: ['clock'] };
  const call = device.server.call;
  const started = Date.now();
  device.server.call = async (method, params) => {
    if (method === 'find') return null;
    return call(method, params);
  };
  const c = parseCase('---\nid: s\n---\nsteps:\n  - app.swipe: { target: "#nowhere", direction: right, timeoutMs: 200 }\n', 's.md');
  await runCase(c, { base, config, fixtures });
  const took = Date.now() - started;
  assert.ok(took >= 200 && took < 3000, `took ${took} ms`);
});

test('a swipe whose target slid away under it and that did nothing is made once more; one that did anything is not', async () => {
  const missed = await slidingSlider({ slides: 200, late: true });
  assert.deepEqual(missed.swipedAt, [800, 600]);
  assert.match(missed.report.warnings?.join('\n') ?? '', /app\.swipe .* was made twice: its target was still sliding into place under the first/);
  for (const effect of ['request', 'commit', 'along'] as const) {
    const ran = await slidingSlider({ slides: 200, late: true, effect: () => effect });
    assert.equal(ran.swipedAt.length, 1, effect);
  }
});

test('the ends of a swipe may be targets: their centres are used, and one that is not on screen fails', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  const at: Record<string, { x: number; y: number; w: number; h: number }> = { knob: { x: 10, y: 700, w: 40, h: 40 }, end: { x: 300, y: 700, w: 60, h: 40 } };
  const swipes: unknown[] = [];
  Object.assign(device, {
    swipe: async (params: unknown) => {
      swipes.push(params);
      return {};
    },
    idle: async () => ({}),
  });
  device.server.call = (async (method: string, params: { testId?: string }) =>
    method === 'find' && at[params.testId ?? ''] ? { i: 1, kind: 'view', frame: at[params.testId!] } : null) as never;
  const swipe = (from: string, to: string) => find('swipe')!.run({ ...base, args: [], flags: { from, to } } as never);
  await swipe('#knob', '#end');
  await swipe('5,6', '#end');
  assert.deepEqual(swipes, [
    { from: { x: 30, y: 720 }, to: { x: 330, y: 720 }, durationMs: undefined },
    { from: { x: 5, y: 6 }, to: { x: 330, y: 720 }, durationMs: undefined },
  ]);
  await assert.rejects(async () => swipe('5', '#end'), /two numbers, as x,y, or a target/);
});

test('a failure after a swipe that moved nothing says so, also on a screen that renders by itself', async () => {
  const c = parseCase(
    '---\nid: knob\n---\nsteps:\n  - app.swipe: { from: "60,805", to: "380,805" }\n  - app.see: { text: "Sent", timeoutMs: 50 }\n',
    'knob.md',
  );
  const { base } = fakeApp();
  const device = (await base.device()) as unknown as {
    server: { hello?: unknown; call: (method: string, params: never) => Promise<unknown> };
    screen: () => Promise<{ commit: number }>;
  };
  device.server.hello = { native: true, commands: ['clock'] };
  const call = device.server.call;
  device.server.call = async (method, params) => (method === 'swipe' ? {} : call(method, params));
  const listed = device.screen;
  let commit = 10;
  device.screen = async () => ({ ...(await listed()), commit: commit++ });
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.evidence?.why ?? '', /the step before it changed nothing on screen \(step 1, app\.swipe/);
  assert.equal(
    (report.warnings ?? []).some((w) => /changed nothing/.test(w)),
    false,
  );
});

test('app.wait refuses a gone that is not true or false before the run', async () => {
  const c = parseCase('---\nid: left\n---\nsteps:\n  - app.wait: { gone: "#sheet" }\n', 'left.md');
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures, dry: true });
  assert.match(
    report.steps[0]?.error ?? '',
    /app\.wait gone is true or false, not "#sheet": name what leaves with target \(app\.wait: \{ target: "#sheet", gone: true \}\)/,
  );
});

test('a swipe that changes nothing on a host that draws is warned about; one that moves the screen, or on headless, is not', async () => {
  const c = parseCase('---\nid: slider\n---\nsteps:\n  - app.swipe: { from: "60,805", to: "380,805" }\n', 'slider.md');
  const run = async (native: boolean, moves: boolean) => {
    const { base } = fakeApp();
    const device = (await base.device()) as unknown as {
      server: { hello?: unknown; call: (method: string, params: never) => Promise<unknown> };
      screen: () => Promise<{ commit: number; elements: { frame: { x: number } }[] }>;
    };
    device.server.hello = { native, commands: ['clock'] };
    let swiped = false;
    const call = device.server.call;
    device.server.call = async (method, params) => {
      if (method === 'swipe') {
        swiped = true;
        return {};
      }
      return call(method, params);
    };
    const listed = device.screen;
    device.screen = async () => {
      const screen = await listed();
      if (swiped && moves) {
        screen.commit = 2;
        screen.elements[1]!.frame.x = 200;
      }
      return screen;
    };
    return runCase(c, { base, config, fixtures });
  };
  const still = await run(true, false);
  assert.equal(still.result, 'passed');
  assert.match(
    still.warnings?.join('\n') ?? '',
    /^app\.swipe from: 60,805, to: 380,805 changed nothing: the screen read the same after it \(no element moved, no text changed, the app rendered nothing\).*app\.dump: \{ points: true \}/,
  );
  assert.equal((await run(true, true)).warnings, undefined);
  assert.equal((await run(false, false)).warnings, undefined);
});

// A native host whose window lists only part of the page; `below` is where the button sits, or undefined when it is never in the tree.
const longPage = async (below: number | undefined, scrolls: 'moves' | 'stuck') => {
  const { base } = fakeApp();
  const device = (await base.device()) as unknown as {
    server: { hello?: { native: boolean }; call: (method: string, params: never) => Promise<unknown> };
    screen: () => Promise<{ elements: unknown[] }>;
    waitFor: () => Promise<never>;
  };
  const listed = device.screen;
  const call = device.server.call;
  let swipes = 0;
  const button = (y: number) => ({ i: 9, kind: 'button', testId: 'how-it-works-button', enabled: true, depth: 0, frame: { x: 0, y, w: 100, h: 40 } });
  device.server.hello = { native: true };
  device.waitFor = async () => {
    throw new Error('Timed out');
  };
  device.server.call = async (method, params) => {
    if (method === 'swipe') {
      swipes += 1;
      return {};
    }
    if (method === 'find' && (params as { testId?: string }).testId === 'how-it-works-button')
      return below === undefined ? null : { ...button(below), hidden: 'behind-modal' };
    return call(method, params);
  };
  device.screen = async () => {
    const screen = await listed();
    const first = screen.elements[1] as { frame: { y: number } };
    if (scrolls === 'moves') first.frame.y = 50 + swipes;
    if (below !== undefined)
      screen.elements.push(
        { ...button(below), hidden: 'behind-modal' },
        { i: 10, kind: 'text', text: 'Footer', covered: true, enabled: true, depth: 0, frame: { x: 0, y: 0, w: 1, h: 1 } },
      );
    return screen;
  };
  return { base, swipes: () => swipes };
};

test('a failed see keeps the full listing, the scrolls it made and where its target was last seen', async () => {
  const c = parseCase('---\nid: found-below\n---\nsteps:\n  - app.see: { testId: how-it-works-button, timeoutMs: 100 }\n', 'found-below.md');
  const { base, swipes } = await longPage(2000, 'moves');
  const report = await runCase(c, { base, config, fixtures });
  const step = report.steps[0]!;
  assert.equal(step.status, 'failed');
  assert.ok(swipes() > 0);
  assert.match(step.error!, /^not on screen: .* \(found, below the window, hidden \(behind-modal\), after \d+ scrolls?\)$/);
  const looked = step.looked!;
  assert.match(looked.listing, /Footer.*~covered/);
  assert.match(looked.listing, /#how-it-works-button.*~behind-modal/);
  assert.equal(looked.scrollsTotal, swipes());
  assert.equal(looked.scrolls[0]?.direction, 'down');
  assert.equal(looked.scrolls[0]?.moved, true);
  assert.deepEqual(looked.scrolls[0]?.before, { count: 3, first: '#refresh @y=0', last: 'Footer @y=0' });
  assert.equal(looked.target?.found, true);
  assert.equal(looked.target?.last, 'below the window, hidden (behind-modal)');
});

test('a failed see says when the scrolls moved nothing and its target was never in the tree', async () => {
  const c = parseCase('---\nid: never\n---\nsteps:\n  - app.see: { testId: how-it-works-button, timeoutMs: 100 }\n', 'never.md');
  const { base } = await longPage(undefined, 'stuck');
  const report = await runCase(c, { base, config, fixtures });
  const step = report.steps[0]!;
  assert.match(step.error!, /\(never in the tree, after 2 scrolls\)$/);
  assert.deepEqual(
    step.looked?.scrolls.map((s) => [s.direction, s.moved]),
    [
      ['down', false],
      ['up', false],
    ],
  );
  assert.deepEqual(step.looked?.target, { found: false, seen: [{ atMs: step.looked!.target!.seen[0]!.atMs, scrolls: 0, state: 'not in the tree' }] });
});

// A sheet over the page whose content does not scroll: a swipe pulling down (finger moving down) closes it.
const sheetOver = async (closesOn: 'pull' | 'any') => {
  const { base } = await longPage(undefined, 'stuck');
  const device = (await base.device()) as unknown as {
    server: { call: (method: string, params: never) => Promise<unknown> };
    screen: () => Promise<{ route?: string; presenting?: unknown; elements: unknown[] }>;
  };
  const listed = device.screen;
  const call = device.server.call;
  const swipes: string[] = [];
  let open = true;
  device.server.call = async (method, params) => {
    if (method === 'swipe') {
      const { from, to } = params as { from: { y: number }; to: { y: number } };
      swipes.push(to.y > from.y ? 'pull' : 'push');
      if (closesOn === 'any' || to.y > from.y) open = false;
    }
    return call(method, params);
  };
  device.screen = async () => {
    const screen = await listed();
    return open ? { ...screen, presenting: { i: 0, modal: false, testId: 'filters-sheet' } } : { ...screen, route: 'Home' };
  };
  return { base, swipes };
};

test('a scroll search in a sheet that does not scroll never pulls it down, which would close it', async () => {
  const c = parseCase('---\nid: in-sheet\n---\nsteps:\n  - app.see: { testId: how-it-works-button, timeoutMs: 100 }\n', 'in-sheet.md');
  const { base, swipes } = await sheetOver('pull');
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.deepEqual(swipes, ['push']);
  assert.match(report.evidence?.screen ?? '', /filters-sheet/);
});

test('a scroll search that closed the sheet it searched says so and shows the screen as it was before', async () => {
  const c = parseCase('---\nid: closed-sheet\n---\nsteps:\n  - app.see: { testId: how-it-works-button, timeoutMs: 100 }\n', 'closed-sheet.md');
  const { base, swipes } = await sheetOver('any');
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  // It stopped at the first swipe that closed the sheet.
  assert.deepEqual(swipes, ['push']);
  assert.match(
    report.evidence?.why ?? '',
    /scrolling to look for the target closed the sheet it searched \(now on Home\); the screen below is as it was before the search/,
  );
  assert.match(report.evidence?.screen ?? '', /filters-sheet/);
  assert.match(report.evidence?.screen ?? '', /Profile\.Main/);
});

test('a search in a sheet starts its swipes on the sheet, never on the backdrop whose press closes it', () => {
  const window = { w: 400, h: 800 };
  const el = (kind: 'button' | 'text' | 'view', y: number, h: number, x = 0, w = 400) => ({ i: 0, kind, enabled: true, depth: 0, frame: { x, y, w, h } });
  const backdrop = el('button', 0, 800);
  const presenting = { i: 0, modal: false };
  assert.deepEqual(searchSwipe({ window, elements: [backdrop] }), { x: 200, from: 600, to: 240 }, 'a page with no sheet is searched as before');
  // A tall sheet: its empty parts are the sheet's too, and its own buttons are kept clear of.
  assert.deepEqual(searchSwipe({ window, presenting, elements: [backdrop, el('text', 200, 20), el('button', 590, 40, 150, 100), el('text', 760, 20)] }), {
    x: 368,
    from: 600,
    to: 240,
  });
  // A short sheet at the bottom: low enough to be on it.
  assert.equal(searchSwipe({ window, presenting, elements: [backdrop, el('text', 660, 20), el('text', 760, 20)] })?.from, 680);
  // A card in the middle, over nothing the search could push: left alone.
  assert.equal(searchSwipe({ window, presenting, elements: [backdrop, el('text', 300, 100)] }), undefined);
  assert.equal(searchSwipe({ window, presenting, elements: [backdrop] }), undefined);
});

test('a target in a sheet still loading is waited for before any scroll, and the index of the sheet is not what it is', async () => {
  const steps = ['app.press: "#how-it-works-button"', 'app.see: "#how-it-works-button"'];
  for (const step of steps) {
    const { base, swipes } = await longPage(undefined, 'stuck');
    const device = (await base.device()) as unknown as {
      server: { call: (method: string, params: never) => Promise<unknown> };
      screen: () => Promise<{ elements: { tag?: number }[] }>;
      waitFor: (p: { timeoutMs: number }) => Promise<unknown>;
    };
    const listed = device.screen;
    const call = device.server.call;
    let reads = 0;
    let waited = 0;
    const button = { i: 9, tag: 90, kind: 'button', testId: 'how-it-works-button', enabled: true, depth: 0, frame: { x: 0, y: 300, w: 100, h: 40 } };
    device.waitFor = async ({ timeoutMs }) => {
      waited = Math.max(waited, timeoutMs);
      if (timeoutMs < 2000) throw new Error('Timed out');
      return button;
    };
    device.server.call = async (method, params) =>
      method === 'find' && (params as { testId?: string }).testId === 'how-it-works-button' ? (waited >= 2000 ? button : null) : call(method, params);
    device.screen = async () => {
      const screen = await listed();
      // The screen behind renders again: the same layer, listed one place further.
      const i = reads++ % 2;
      for (const [n, e] of screen.elements.entries()) e.tag = n === i ? 77 : 100 + n;
      return { ...screen, elements: waited >= 2000 ? [...screen.elements, button] : screen.elements, presenting: { i, modal: true } };
    };
    const report = await runCase(parseCase(`---\nid: s\n---\nsteps:\n  - ${step}\n`, 's.md'), { base, config, fixtures });
    assert.equal(report.steps[0]!.error, undefined, step);
    assert.equal(swipes(), 0, step);
  }
  const report = await (async () => {
    const { base, swipes } = await longPage(undefined, 'stuck');
    const device = (await base.device()) as unknown as { screen: () => Promise<{ elements: { tag?: number }[] }> };
    const listed = device.screen;
    let reads = 0;
    device.screen = async () => {
      const screen = await listed();
      const i = reads++ % 2;
      for (const [n, e] of screen.elements.entries()) e.tag = n === i ? 77 : 100 + n;
      return { ...screen, presenting: { i, modal: true } };
    };
    const r = await runCase(parseCase('---\nid: s\n---\nsteps:\n  - app.see: { testId: how-it-works-button, timeoutMs: 100 }\n', 's.md'), {
      base,
      config,
      fixtures,
    });
    assert.ok(swipes() > 0);
    return r;
  })();
  assert.doesNotMatch(report.steps[0]!.error!, /closed the/);
});

test('a sheet the app opens during a scroll search stops the scrolling, and its content is waited for', async () => {
  const button = { i: 9, kind: 'button', testId: 'how-it-works-button', enabled: true, depth: 0, frame: { x: 0, y: 300, w: 100, h: 40 } };
  // `arrives`: ms from the sheet opening to its content; `over`: a sheet already open, which the new one stands on.
  const opening = async (step: string, arrives: number | undefined, over = false) => {
    const { base, swipes } = await longPage(undefined, 'moves');
    const device = (await base.device()) as unknown as {
      server: { call: (method: string, params: never) => Promise<unknown> };
      screen: () => Promise<{ elements: unknown[] }>;
      waitFor: (p: { timeoutMs: number }) => Promise<unknown>;
    };
    const listed = device.screen;
    const call = device.server.call;
    let opened: number | undefined;
    const arrived = () => opened !== undefined && arrives !== undefined && Date.now() - opened >= arrives;
    device.server.call = async (method, params) => {
      const answer = await call(method, params);
      if (method === 'swipe' && swipes() === 2) opened = Date.now();
      return method === 'find' && (params as { testId?: string }).testId === 'how-it-works-button' && arrived() ? button : answer;
    };
    device.waitFor = async ({ timeoutMs }) => {
      // Before the search the app is given its time to show the target; nothing arrives then.
      const until = Date.now() + (opened === undefined ? 0 : timeoutMs);
      while (Date.now() < until && !arrived()) await new Promise((r) => setTimeout(r, 10));
      if (!arrived()) throw new Error('Timed out');
      return button;
    };
    const layer = (testId: string) => ({ i: 0, kind: 'view', testId, enabled: true, depth: 0, frame: { x: 0, y: 0, w: 400, h: 800 } });
    device.screen = async () => {
      const screen = await listed();
      const under = over ? [layer('first-sheet')] : [];
      if (opened === undefined)
        return { ...screen, elements: [...screen.elements, ...under], ...(over ? { presenting: { i: 0, modal: false, testId: 'first-sheet' } } : {}) };
      return {
        ...screen,
        elements: [...screen.elements, ...under, layer('own-sheet'), ...(arrived() ? [button] : [])],
        presenting: { i: 0, modal: false, testId: 'own-sheet' },
      };
    };
    const started = Date.now();
    const report = await runCase(parseCase(`---\nid: s\n---\nsteps:\n  - ${step}\n`, 's.md'), { base, config, fixtures });
    return { step: report.steps[0]!, swipes: swipes(), ms: Date.now() - started };
  };
  for (const step of [
    'app.see: { testId: how-it-works-button, timeoutMs: 4000 }',
    'app.press: { testId: how-it-works-button, timeoutMs: 4000 }',
    'app.press: "#how-it-works-button"',
  ])
    for (const over of [false, true]) {
      const ran = await opening(step, 400, over);
      assert.equal(ran.step.error, undefined, step);
      assert.equal(ran.swipes, 2, step);
    }
  // Content that never arrives fails when the step's own time is up, and nothing is said to have been left or closed.
  const never = await opening('app.see: { testId: how-it-works-button, timeoutMs: 800 }', undefined);
  assert.match(never.step.error!, /^not on screen/);
  assert.doesNotMatch(never.step.error!, /scrolling to look for it/);
  assert.equal(never.swipes, 2);
  assert.ok(never.ms >= 750, `gave up after ${never.ms} ms`);
});

test('a failed see whose target is hidden says so, as why does, not that it was never in the tree', async () => {
  // The agent's find passes over what the platform hides (a closed drawer's row); the screen still lists it.
  const c = parseCase('---\nid: hidden-row\n---\nsteps:\n  - app.see: { testId: how-it-works-button, timeoutMs: 100 }\n', 'hidden-row.md');
  const { base } = await longPage(2000, 'stuck');
  const device = (await base.device()) as unknown as { server: { call: (method: string, params: never) => Promise<unknown> } };
  const call = device.server.call;
  device.server.call = async (method, params) => (method === 'find' ? null : call(method, params));
  const report = await runCase(c, { base, config, fixtures });
  const step = report.steps[0]!;
  assert.doesNotMatch(step.error!, /never in the tree/);
  assert.match(step.error!, /\(found, below the window, hidden \(behind-modal\)/);
  assert.equal(step.looked!.target?.found, true);
});

test('a failed wait for a target keeps the listing and where the target stands', async () => {
  const c = parseCase('---\nid: wait-found\n---\nsteps:\n  - app.wait: { what: "#how-it-works-button", timeoutMs: 100 }\n', 'wait-found.md');
  const { base } = await longPage(2000, 'stuck');
  const report = await runCase(c, { base, config, fixtures });
  const step = report.steps[0]!;
  assert.equal(step.status, 'failed');
  assert.match(step.error!.split('\n')[0]!, /\(found, below the window, hidden \(behind-modal\)\)$/);
  assert.match(step.looked!.listing, /~behind-modal/);
  assert.deepEqual(step.looked!.scrolls, []);
  assert.equal(step.looked!.target?.last, 'below the window, hidden (behind-modal)');
});

test('a step that passes keeps no listing', async () => {
  const c = parseCase('---\nid: fine\n---\nsteps:\n  - app.see: { text: "Hello" }\n  - app.wait: { what: "#refresh" }\n', 'fine.md');
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.looked),
    [undefined, undefined],
  );
});

// A "Continue" button the app lists as disabled until `enabledAfter` ms have passed (never, when undefined).
const disabledButton = async (enabledAfter?: number, element: Record<string, unknown> = {}) => {
  const { base, calls } = fakeApp();
  const device = (await base.device()) as unknown as {
    server: { call: (method: string, params: { testId?: string; text?: string }) => Promise<unknown> };
    press: (params: unknown) => Promise<unknown>;
  };
  const call = device.server.call;
  const since = Date.now();
  const enabled = () => enabledAfter !== undefined && Date.now() - since >= enabledAfter;
  device.server.call = async (method, params) => {
    if (method !== 'find' || params.text !== 'Continue') return call(method, params);
    calls.push({ method, params });
    return { i: 2, kind: 'button', text: 'Continue', enabled: enabled(), depth: 0, frame: { x: 0, y: 100, w: 200, h: 44 }, ...element };
  };
  // Whether the button was enabled when each press reached it.
  const pressedEnabled: boolean[] = [];
  const press = device.press;
  device.press = async (params) => {
    pressedEnabled.push(enabled());
    return press(params);
  };
  return { base, calls, pressedEnabled };
};

test('a press by text on a control that stays disabled fails after its wait, naming it, and presses nothing', async () => {
  const c = parseCase('---\nid: disabled\n---\nsteps:\n  - app.press: { text: "Continue", timeoutMs: 300 }\n', 'disabled.md');
  const { base, calls } = await disabledButton();
  const started = Date.now();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.steps[0]!.status, 'failed');
  assert.match(report.steps[0]!.error!, /^"Continue" stayed disabled for 0\.\d s: a touch on it does nothing/);
  assert.ok(Date.now() - started >= 300, `waited ${Date.now() - started} ms`);
  assert.ok(!calls.some((call) => call.method === 'press'));
});

test('a press on a disabled label, or on a disabled control inside one that is on, goes through: the touch reaches what holds it', async () => {
  const c = parseCase('---\nid: label\n---\nsteps:\n  - app.press: { text: "Continue", timeoutMs: 300 }\n', 'label.md');
  const label = await disabledButton(undefined, { kind: 'text' });
  const started = Date.now();
  assert.equal((await runCase(c, { base: label.base, config, fixtures })).result, 'passed');
  assert.ok(Date.now() - started < 300, `waited ${Date.now() - started} ms`);

  const nested = async (outer: boolean) => {
    const app = await disabledButton(undefined, { tag: 7 });
    const device = (await app.base.device()) as unknown as { screen: () => Promise<{ elements: unknown[] }> };
    const screen = device.screen;
    const frame = { x: 0, y: 100, w: 200, h: 44 };
    device.screen = async () => ({
      ...(await screen()),
      elements: [
        { i: 0, tag: 5, kind: 'button', enabled: outer, depth: 0, frame },
        { i: 1, tag: 6, kind: 'view', testId: 'row', enabled: true, depth: 1, parent: 0, frame },
        { i: 2, tag: 7, kind: 'button', text: 'Continue', enabled: false, depth: 2, parent: 1, frame },
      ],
    });
    return (await runCase(c, { base: app.base, config, fixtures })).steps[0]!.status;
  };
  assert.equal(await nested(true), 'passed');
  assert.equal(await nested(false), 'failed');
});

test('a press by text waits for a disabled control to be enabled, then presses it', async () => {
  const c = parseCase('---\nid: enabling\n---\nsteps:\n  - app.press: { text: "Continue", timeoutMs: 2000 }\n', 'enabling.md');
  const { base, pressedEnabled } = await disabledButton(200);
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.deepEqual(pressedEnabled, [true]);
});

test('an optional press on a control that stays disabled is skipped with a warning, not failed', async () => {
  const c = parseCase('---\nid: optional-disabled\n---\nsteps:\n  - app.press: { text: "Continue", optional: true, timeoutMs: 300 }\n', 'optional-disabled.md');
  const { base, calls } = await disabledButton();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.steps[0]!.status, 'skipped');
  assert.ok(
    report.warnings?.some((w) => /^app\.press "Continue" \(optional\) was skipped: it stayed disabled for 0\.\d s$/.test(w)),
    String(report.warnings),
  );
  assert.ok(!calls.some((call) => call.method === 'press'));
});

test('a press on a point stays immediate: it looks for nothing, enabled or not', async () => {
  const c = parseCase('---\nid: point\n---\nsteps:\n  - app.press: "100,122"\n', 'point.md');
  const { base, calls } = await disabledButton();
  const started = Date.now();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.ok(Date.now() - started < 300, `waited ${Date.now() - started} ms`);
  assert.ok(!calls.some((call) => call.method === 'find'));
  assert.equal(calls.filter((call) => call.method === 'press').length, 1);
});

// A field with focus and the keyboard over the button: the agent closes it before the press, so the runner does not wait.
const keyboardOver = async (focused: boolean) => {
  const { base, calls } = fakeApp();
  const device = (await base.device()) as unknown as {
    server: { call: (method: string, params: { testId?: string }) => Promise<unknown> };
    screen: () => Promise<{ elements: unknown[] }>;
  };
  const call = device.server.call;
  const listed = device.screen;
  device.server.call = async (method, params) => {
    const found = await call(method, params);
    return method === 'find' && params.testId === 'refresh' && found ? { ...(found as object), covered: true } : found;
  };
  device.screen = async () => {
    const screen = await listed();
    screen.elements.push({ i: 5, kind: 'input', testId: 'email', focused, enabled: true, depth: 0, frame: { x: 0, y: 100, w: 300, h: 40 } });
    return screen;
  };
  return { base, calls };
};

test('a press under the keyboard of a focused field goes ahead at once; a covered one without it waits its timeout', async () => {
  const c = parseCase('---\nid: kb\n---\nsteps:\n  - app.press: { target: "#refresh", timeoutMs: 400 }\n', 'kb.md');
  const typing = await keyboardOver(true);
  let started = Date.now();
  assert.equal((await runCase(c, { base: typing.base, config, fixtures })).result, 'passed');
  assert.ok(Date.now() - started < 300, `waited ${Date.now() - started} ms`);
  assert.ok(typing.calls.some((call) => call.method === 'press'));

  const covered = await keyboardOver(false);
  started = Date.now();
  await runCase(c, { base: covered.base, config, fixtures });
  assert.ok(Date.now() - started >= 400, `waited ${Date.now() - started} ms`);
});

test('a case starts with no mocks, and one that set a mock leaves none behind', async () => {
  for (const sets of [false, true]) {
    const steps = sets ? '  - app.mock: { route: "GET /api/points", status: 500 }\n  - app.see: { text: "Hello" }\n' : '  - app.see: { text: "Hello" }\n';
    const c = parseCase(`---\nid: mocks\n---\nsteps:\n${steps}`, 'mocks.md');
    const { base } = fakeApp();
    const device = await base.device();
    const asked: string[] = [];
    (device as unknown as { command: unknown }).command = async (name: string, params: { action?: string }) => {
      asked.push(`${name}:${params?.action ?? ''}`);
      return {};
    };
    const report = await runCase(c, { base, config, fixtures });
    assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
    assert.equal(asked[0], 'netmock:clear');
    assert.deepEqual(asked.slice(1), sets ? ['netmock:add', 'netmock:list', 'netmock:clear'] : []);
  }
});

test('a mock rule nothing matched is a warning naming what went to the network instead', async () => {
  const c = parseCase('---\nid: feed\n---\nsteps:\n  - app.mock: { route: "GET /v1/feed.json", status: 200 }\n  - app.press: "#refresh"\n', 'feed.md');
  const { base, requests } = fakeApp();
  const device = await base.device();
  (device as unknown as { command: unknown }).command = async (name: string, params: { action?: string }) =>
    name === 'netmock' && params?.action === 'list'
      ? {
          rules: [
            { method: 'GET', path: '/v1/feed.json', hits: 0 },
            { method: '*', path: '/used', hits: 2 },
          ],
          holds: [],
        }
      : {};
  const press = device.press;
  device.press = async (params) => {
    requests.push({ id: requests.length + 1, method: 'GET', url: 'http://x/v1/api.json?rss=1', status: 200, startedAt: 0 });
    return press(params);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed');
  assert.deepEqual(report.warnings, [
    "mock rule GET /v1/feed.json never matched; GET /v1/api.json, GET /api/points went to the network, and none has a path that contains the rule's (a trailing slash on either does not matter)",
  ]);
  const optional = parseCase(
    '---\nid: feed\n---\nsteps:\n  - app.mock: { route: "GET /v1/feed.json", status: 200, optional: true }\n  - app.press: "#refresh"\n',
    'feed.md',
  );
  assert.deepEqual(shapeProblems(optional, config), []);
  assert.deepEqual((await runCase(optional, { base, config, fixtures })).warnings ?? [], []);
});

test('a rule set after the app asked for its path says so, not that the request it names went to the network instead', async () => {
  // A sign-in macro mocks the app's config after an earlier mock of the case; the app fetched its config before.
  const c = parseCase(
    '---\nid: late\n---\nsteps:\n  - app.mock: { route: "GET /cards/eligibility", body: {} }\n  - app.press: "#refresh"\n  - app.mock: { route: "GET /api/v1/apps/abc", body: {} }\n',
    'late.md',
  );
  const { base, requests } = fakeApp();
  const device = await base.device();
  let rules: { method: string; path: string; hits: number }[] = [];
  (device as unknown as { command: unknown }).command = async (name: string, params: { action?: string; method?: string; path?: string }) => {
    if (name === 'netmock' && params.action === 'add') rules.push({ method: params.method ?? '*', path: params.path!, hits: 0 });
    if (name === 'netmock' && params.action === 'clear') rules = [];
    return name === 'netmock' && params.action === 'list' ? { rules, holds: [] } : {};
  };
  const press = device.press;
  device.press = async (params) => {
    requests.push({ id: requests.length + 1, method: 'GET', url: 'https://auth.example.com/api/v1/apps/abc', status: 0, startedAt: 0 });
    return press(params);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  const said = (report.warnings ?? []).filter((w) => /never matched/.test(w));
  assert.ok(
    said.includes(
      'mock rule GET /api/v1/apps/abc never matched: the app asked for GET /api/v1/apps/abc before the rule was set, so it went to the network then, and did not ask again; set the mock before the step that makes the request',
    ),
    said.join('\n'),
  );
});

test('an on block inside a macro runs on the hosts it names, in steps and in teardown, and a teardown that fails is said', async () => {
  const macros = {
    'app.x': [
      { on: 'headless', do: [{ 'app.press': '#refresh' }] },
      { on: 'device', do: { 'app.press': '#never' } },
    ],
    'app.broken': [{ no_such_fixture: {} }],
  };
  const c = parseCase('---\nid: on-macro\n---\nsteps:\n  - app.x: {}\nteardown:\n  - app.x: {}\n  - app.broken: {}\n', 'on-macro.md');
  const { base, calls } = fakeApp();
  const report = await runCase(c, { base, config: { ...config, macros }, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.deepEqual(
    calls.filter((x) => x.method === 'press').map((x) => (x.params as { testId?: string }).testId),
    ['refresh', 'refresh'],
  );
  assert.equal(report.warnings?.length, 1);
  assert.match(report.warnings![0]!, /^teardown app\.broken failed: /);
});

test('a target written as a bare number is an index', async () => {
  const c = parseCase('---\nid: index\n---\nsteps:\n  - app.press: 0\n  - app.see: 1\n', 'index.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  device.server.call = (async (method: string, params: { i?: number; testId?: string }) => {
    calls.push({ method, params });
    if (method === 'find') return (await device.screen()).elements.find((e) => e.i === params.i) ?? null;
    return null;
  }) as typeof device.server.call;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.equal((calls.find((x) => x.method === 'press')?.params as { i?: number } | undefined)?.i, 0);
});

test('see contains finds a text inside a longer one, where a target matches a whole text', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  const screen = device.screen;
  device.screen = async () => {
    const sc = await screen();
    sc.elements.push({
      i: 2,
      kind: 'text',
      text: 'Toggle. Renders a boolean input. Use it for settings.',
      enabled: true,
      depth: 0,
      frame: { x: 0, y: 80, w: 300, h: 60 },
    });
    return sc;
  };
  // As the agent matches a text target: the whole text, whatever its case.
  device.server.call = (async (method: string, params: { text?: string }) =>
    method === 'find'
      ? ((await device.screen()).elements.find((e) => e.text?.toLowerCase() === params.text?.toLowerCase()) ?? null)
      : null) as typeof device.server.call;
  const whole = parseCase('---\nid: whole\n---\nsteps:\n  - app.see: { target: "renders a boolean input.", timeoutMs: 100 }\n', 'whole.md');
  assert.equal((await runCase(whole, { base, config, fixtures })).result, 'failed');
  const part = parseCase(
    '---\nid: part\n---\nsteps:\n  - app.see: { target: "renders a boolean input.", contains: true }\n  - app.see: { target: "nowhere", contains: true, absent: true }\n',
    'part.md',
  );
  const report = await runCase(part, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
});

test('app.call waits for a command an app that just attached has not registered yet', async () => {
  const c = parseCase('---\nid: call\n---\nsteps:\n  - app.call: { command: signOut }\n', 'call.md');
  const { base } = fakeApp();
  const device = await base.device();
  let asked = 0;
  (device as unknown as { attachedAt: number }).attachedAt = Date.now();
  (device as unknown as { command: unknown }).command = async (name: string) => {
    if (name !== 'signOut') return {};
    asked += 1;
    if (asked < 3) throw new Error('Unknown method signOut');
    return { ok: true };
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.equal(asked, 3);

  // One that attached long ago will not register it: failed at once.
  (device as unknown as { attachedAt: number }).attachedAt = Date.now() - 60_000;
  asked = -100;
  const started = Date.now();
  assert.equal((await runCase(c, { base, config, fixtures })).result, 'failed');
  assert.ok(Date.now() - started < 500);
});

test("app.relaunch starts the run's own host again, or mounts the app again on a host it did not start", async () => {
  const c = parseCase('---\nid: relaunch\n---\nsteps:\n  - app.relaunch\n  - app.see: { text: "Hello" }\n', 'relaunch.md');
  const { base } = fakeApp();
  const device = await base.device();
  const commands: string[] = [];
  (device as unknown as { command: unknown }).command = async (name: string) => {
    commands.push(name);
    return {};
  };
  let restarted = 0;
  assert.equal(
    (
      await runCase(c, {
        base,
        config,
        fixtures,
        relaunch: async () => {
          restarted += 1;
        },
      })
    ).result,
    'passed',
  );
  assert.equal(restarted, 1);
  assert.ok(!commands.includes('reset'));
  assert.equal((await runCase(c, { base, config, fixtures })).result, 'passed');
  assert.ok(commands.includes('reset'));
  (device as unknown as { command: unknown }).command = async (name: string) => {
    if (name === 'reset') throw new Error('no command reset registered; registered: none');
    return {};
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'unsupported');
  assert.match(report.steps[0]!.error!, /host_command/);
});

test('app.relaunch on a kept host mounts the app again in it, and starts the host again only when that fails', async () => {
  const c = parseCase('---\nid: relaunch\n---\nsteps:\n  - app.relaunch\n  - app.see: { text: "Hello" }\n', 'relaunch.md');
  const { base } = fakeApp();
  const logs: string[] = [];
  let restarted = 0;
  let remounts = 0;
  const run = (remounted: boolean) =>
    runCase(c, {
      base,
      config,
      fixtures,
      log: (line) => logs.push(line),
      remount: async () => {
        remounts += 1;
        return remounted;
      },
      relaunch: async () => {
        restarted += 1;
      },
    });
  assert.equal((await run(true)).result, 'passed');
  assert.deepEqual([remounts, restarted], [1, 0]);
  assert.ok(logs.some((l) => /mounted the app again \(the host is kept for the run\)/.test(l)));
  assert.equal((await run(false)).result, 'passed');
  assert.deepEqual([remounts, restarted], [2, 1]);
  assert.ok(logs.some((l) => /started the host again/.test(l)));
});

test('a phone covered by a view the app did not draw is relaunched before the first step, and the case says so', async () => {
  const c = parseCase('---\nid: covered\n---\nsteps:\n  - app.see: { text: "Hello" }\n', 'covered.md');
  const { base } = fakeApp();
  const device = await base.device();
  let system = true;
  let relaunched = 0;
  (device.server as unknown as { hello: unknown }).hello = { native: true, commands: [] };
  const screen = device.screen;
  device.screen = async () => ({ ...(await screen()), ...(system ? { system: { frame: { x: 0, y: 500, w: 390, h: 300 } } } : {}) });
  (device as unknown as { relaunch: unknown }).relaunch = async () => {
    relaunched += 1;
    system = false;
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.equal(relaunched, 1);
  assert.match(report.warnings?.[0] ?? '', /did not draw covered it before the first step.*relaunched the app/);
});

test('a system view that appears inside a case, before it touched the app, relaunches it, runs the setup again and retries', async () => {
  const c = parseCase(
    '---\nid: savepw\n---\nsteps:\n  - app.call: { command: reset }\n  - app.press: "#refresh"\n  - app.see: { text: "25 points" }\n',
    'savepw.md',
  );
  const { base, calls } = fakeApp();
  const device = await base.device();
  (device.server as unknown as { hello: unknown }).hello = { native: true, commands: ['reset'] };
  // The sheet comes up after the reset, over the first press; a relaunch takes it away.
  let system = false;
  const commands: string[] = [];
  const command = device.command.bind(device);
  (device as unknown as { command: typeof device.command }).command = (async (name: string, params?: never) => {
    commands.push(name);
    if (name === 'reset') system = true;
    return command(name as never, params);
  }) as typeof device.command;
  const screen = device.screen;
  device.screen = async () => ({ ...(await screen()), ...(system ? { system: { frame: { x: 0, y: 0, w: 390, h: 844 } } } : {}) });
  const press = device.press.bind(device);
  (device as unknown as { press: typeof press }).press = async (params) => {
    if (system) throw new Error('{"testId":"refresh"} is under a view the app did not draw (a system alert or prompt): another process draws it');
    return press(params);
  };
  let relaunched = 0;
  (device as unknown as { relaunch: unknown }).relaunch = async () => {
    relaunched += 1;
    system = false;
    // The relaunched app has run nothing of this case yet.
  };
  // The reset the second time leaves no sheet: no password field was typed into since the relaunch.
  const resetAgain = device.command;
  let resets = 0;
  (device as unknown as { command: typeof device.command }).command = (async (name: string, params?: never) => {
    const r = await resetAgain(name as never, params);
    if (name === 'reset' && ++resets > 1) system = false;
    return r;
  }) as typeof device.command;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  assert.equal(relaunched, 1);
  assert.equal(commands.filter((n) => n === 'reset').length, 2, commands.join(','));
  assert.ok(calls.some((c) => c.method === 'press'));
  assert.match(
    report.warnings?.join('\n') ?? '',
    /did not draw, which another process draws .*covered app\.press #refresh before the case had touched the app: relaunched the app, ran the 1 step\(s\) before it again and ran the step again/,
  );
});

test('a password prompt with a Not Now button is answered and the step run again; after the case touched the app, another view is left', async () => {
  const c = parseCase('---\nid: notnow\n---\nsteps:\n  - app.press: "#refresh"\n  - app.press: "#refresh"\n', 'notnow.md');
  for (const words of [['Save Password?', 'Not Now'], []]) {
    const { base } = fakeApp();
    const device = await base.device();
    (device.server as unknown as { hello: unknown }).hello = { native: true, commands: [] };
    let system = false;
    let presses = 0;
    const screen = device.screen;
    device.screen = async () => {
      const sc = await screen();
      return system
        ? {
            ...sc,
            system: { frame: { x: 0, y: 0, w: 390, h: 844 } },
            elements: [
              ...sc.elements,
              ...words.map(
                (text, i) =>
                  ({
                    i: 10 + i,
                    kind: text === 'Not Now' ? 'button' : 'text',
                    text,
                    enabled: true,
                    depth: 0,
                    system: true,
                    frame: { x: 0, y: 0, w: 10, h: 10 },
                  }) as never,
              ),
            ],
          }
        : sc;
    };
    const press = device.press.bind(device);
    (device as unknown as { press: typeof press }).press = async (params) => {
      if ((params as { text?: string }).text === 'Not Now') {
        system = false;
        return { x: 0, y: 0, mode: 'native' };
      }
      presses += 1;
      // The prompt comes up after the first press and covers the second.
      if (presses === 2) system = true;
      if (system) throw new Error('{"testId":"refresh"} is under a view the app did not draw (a system alert or prompt)');
      return press(params);
    };
    let relaunched = 0;
    (device as unknown as { relaunch: unknown }).relaunch = async () => {
      relaunched += 1;
      system = false;
    };
    const report = await runCase(c, { base, config, fixtures });
    assert.equal(relaunched, 0);
    if (words.length) {
      assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
      assert.match(report.warnings?.join('\n') ?? '', /prompt to save a password covered app\.press #refresh: pressed "Not Now"/);
    } else assert.equal(report.result, 'failed');
  }
});

test('a dry run lists every step, each macro opened into its own', () => {
  const c = parseCase('---\nid: dry\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n  - app.login: { as: u, wait: Home }\n  - app.tap: "#x"\n', 'dry.md');
  const macros = {
    'app.login': [
      { 'app.call': { command: 'reset' } },
      { on: 'headless', do: [{ 'app.press': '#a' }] },
      { when: 'wait', do: { 'app.wait': '{{param.wait}}' } },
    ],
  };
  assert.deepEqual(expandSteps(c, { macros }), [
    '  setup:',
    '    1. create_user as: u',
    '  steps:',
    '    2. app.login as: u, wait: Home',
    '         ↳ app.call command: reset',
    '         ↳ [on headless] app.press #a',
    '         ↳ [when wait] app.wait Home',
    '    3. app.tap #x  ✗ app.tap is not a step: Lynkeus has no command tap, and the project declares no macro for it',
  ]);
});

test('a press the app answers with no render and no request is reported as changing nothing, and one it renders for is not', async () => {
  const c = parseCase('---\nid: ignored\n---\nsteps:\n  - app.press: "#refresh"\n', 'ignored.md');
  const { base } = fakeApp();
  const device = await base.device();
  // The agent read commit 1 as it touched, and the screen is still at commit 1 after: nothing rendered.
  device.press = (async () => ({ x: 0, y: 0, mode: 'native', commit: 1 })) as unknown as Device['press'];
  const ignored = await runCase(c, { base, config, fixtures });
  assert.equal(ignored.result, 'passed');
  assert.ok(
    ignored.warnings?.some((w) => /^app\.press #refresh changed nothing: the app rendered nothing and sent no request/.test(w)),
    JSON.stringify(ignored.warnings),
  );
  device.press = (async () => ({ x: 0, y: 0, mode: 'native', commit: 0 })) as unknown as Device['press'];
  const rendered = await runCase(c, { base, config, fixtures });
  assert.ok(!rendered.warnings?.some((w) => /changed nothing/.test(w)), JSON.stringify(rendered.warnings));
});

test('a frame after a press waits for the commit the press caused, not only for a quiet app', async () => {
  const c = parseCase('---\nid: frame\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: { text: "25 points" }\n', 'frame.md');
  const { base } = fakeApp();
  const device = await base.device();
  const idles: unknown[] = [];
  device.idle = async (params) => {
    idles.push(params);
    return { commit: params?.after === undefined ? 1 : 2, idle: true };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-frame-'));
  await runCase(c, { base, config, fixtures, evidence: { dir, screenshots: true, settleMs: 150, frames: 'png' } });
  // The screen read before the press was at commit 1; the frame's wait is for a commit past it. A look takes none.
  assert.deepEqual(
    idles.filter((p) => (p as { quietMs?: number }).quietMs === 150),
    [
      { quietMs: 150, timeoutMs: 1000, after: 1 },
      { quietMs: 150, timeoutMs: 1000 },
    ],
  );
});

test('a frame after a press that rendered nothing is of the quiet screen', async () => {
  const c = parseCase('---\nid: nothing\n---\nsteps:\n  - app.press: "#refresh"\n', 'nothing.md');
  const { base } = fakeApp();
  const device = await base.device();
  const idles: unknown[] = [];
  device.idle = async (params) => {
    idles.push(params);
    // Nothing past commit 1 ever arrives.
    return { commit: 1, idle: params?.after === undefined };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-nothing-'));
  await runCase(c, { base, config, fixtures, evidence: { dir, screenshots: true, settleMs: 150, frames: 'png' } });
  assert.deepEqual(
    idles.filter((p) => (p as { quietMs?: number }).quietMs === 150),
    [
      { quietMs: 150, timeoutMs: 1000, after: 1 },
      { quietMs: 150, timeoutMs: 1000 },
    ],
  );
});

test('a wait for a request says it wants a 2xx, and what the request answered instead', async () => {
  const c = parseCase('---\nid: request\n---\nsteps:\n  - app.wait: { request: "GET /api/orders", timeoutMs: 100 }\n', 'request.md');
  const { base, requests } = fakeApp();
  const device = await base.device();
  const requestsOf = device.requests;
  let asked = 0;
  // Sent after the step began, which is where a wait for a request starts counting.
  device.requests = async (since) => {
    if (++asked > 1 && !requests.some((r) => r.url.endsWith('/orders')))
      requests.push({ id: requests.length + 1, method: 'GET', url: 'http://x/api/orders', status: 500, startedAt: 0 });
    return requestsOf(since);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.match(report.steps[0]?.error ?? '', /^no 2xx GET \/api\/orders within 100 ms; it answered 500 — .*pass status/);
});

test('a wait for a request with a status says what the matching request answered instead', async () => {
  const c = parseCase('---\nid: request\n---\nsteps:\n  - app.wait: { request: "POST /api/accounts", status: 201, timeoutMs: 100 }\n', 'request.md');
  const { base, requests } = fakeApp();
  const device = await base.device();
  const requestsOf = device.requests;
  let asked = 0;
  device.requests = async (since) => {
    if (++asked > 1 && !requests.some((r) => r.url.endsWith('/accounts')))
      requests.push({ id: requests.length + 1, method: 'POST', url: 'http://x/api/accounts', status: 500, startedAt: 0 });
    return requestsOf(since);
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.match(report.steps[0]?.error ?? '', /^no 201 POST \/api\/accounts within 100 ms; it answered 500$/);
});

test('an absent text that only a longer text holds names that text, and says text looks inside every text', async () => {
  const c = parseCase('---\nid: held\n---\nsteps:\n  - app.see: { text: "ELL", absent: true, timeoutMs: 50 }\n', 'held.md');
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(
    report.steps[0]!.error ?? '',
    /still on screen: text: ELL, timeoutMs: 50 \(inside "Hello": `text` looks inside every text, so a longer one that holds it counts/,
  );
  const whole = await runCase(parseCase('---\nid: whole\n---\nsteps:\n  - app.see: { text: "HELLO", absent: true, timeoutMs: 50 }\n', 'whole.md'), {
    base: fakeApp().base,
    config,
    fixtures,
  });
  assert.doesNotMatch(whole.steps[0]!.error ?? '', /inside/);
});

test('a text check finds a text drawn in capitals by the words the source writes', async () => {
  const c = parseCase('---\nid: caps\n---\nsteps:\n  - app.see: { text: "hello" }\n  - app.see: { text: "HELLO", absent: true, timeoutMs: 50 }\n', 'caps.md');
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'failed'],
  );
});

test('on a simulator or emulator a case asked to film is filmed by the OS, and each app step says its second in the film', async () => {
  const { base } = fakeApp();
  const device = (await base.device()) as unknown as { server: { hello?: unknown }; recordVideo?: (file: string) => Promise<unknown> };
  device.server.hello = { native: true, commands: [] };
  const filmed: string[] = [];
  let stopped = false;
  device.recordVideo = async (file: string) => {
    filmed.push(file);
    return {
      file,
      startedAt: Date.now() - 1500,
      stop: async () => {
        stopped = true;
        fs.writeFileSync(file, mp4Of(1.5));
        return true;
      },
    };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-'));
  const c = parseCase('---\nid: film\n---\nsteps:\n  - app.press: "#refresh"\n', 'film.md');
  const report = await runCase(c, { base, config, fixtures, evidence: { dir, video: { fps: 30 } } });
  assert.deepEqual(filmed, [path.join(dir, 'video.mp4')]);
  assert.ok(stopped);
  assert.equal(report.video, path.join(dir, 'video.mp4'));
  assert.ok((report.steps[0]!.videoS ?? 0) >= 1.5, `step began at ${report.steps[0]!.videoS}`);
  // A run that started its own host never films whatever Simulator happens to be booted.
  filmed.length = 0;
  await runCase(c, { base, config, fixtures, evidence: { dir, video: { fps: 30 } }, ownHost: true });
  assert.deepEqual(filmed, []);
});

/** A host that films: `record { path }` starts a film, `{ stop }` ends it with `write` into the file it was given. */
const filmingHost = (write: (file: string) => void) => {
  const { base } = fakeApp();
  const asked: unknown[] = [];
  let file: string | undefined;
  let frames = 0;
  return {
    base,
    asked,
    install: async () => {
      const device = (await base.device()) as unknown as { server: { hello?: unknown }; command: (name: string, params?: unknown) => Promise<unknown> };
      device.server.hello = { native: true, commands: ['record', 'clock'] };
      device.command = async (name: string, params?: unknown) => {
        if (name !== 'record') return {};
        const p = (params ?? {}) as { path?: string; stop?: boolean; frames?: boolean };
        asked.push(p);
        if (p.path) {
          file = p.path;
          frames = 0;
          return { path: p.path };
        }
        if (p.frames) {
          frames += 30;
          return { frames };
        }
        if (p.stop && file) write(file);
        return { frames };
      };
    },
  };
};

test('a film the host never finished is no film: the case says why, and the empty file and the recorder’s leftovers are gone', async () => {
  const host = filmingHost((file) => {
    fs.writeFileSync(file, '');
    fs.writeFileSync(`${file}.sb-7b31a107-UQhtrh`, 'half a film');
  });
  await host.install();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-'));
  const c = parseCase('---\nid: film\n---\nsteps:\n  - app.press: "#refresh"\n', 'film.md');
  const report = await runCase(c, { base: host.base, config, fixtures, evidence: { dir, video: { fps: 30 } }, ownHost: true });
  assert.equal(report.video, undefined);
  assert.ok(report.warnings?.includes('no film: the file is empty: the recorder never finished it'), JSON.stringify(report.warnings));
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => f.includes('video')),
    [],
  );
});

test('a host started again for a relaunch finishes the film so far first, then films again; steps keep the second of the film they are in', async () => {
  let n = 0;
  const host = filmingHost((file) => fs.writeFileSync(file, mp4Of(++n)));
  await host.install();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-'));
  let relaunched = 0;
  const c = parseCase('---\nid: film\n---\nsteps:\n  - app.press: "#refresh"\n  - app.relaunch\n  - app.press: "#refresh"\n', 'film.md');
  const report = await runCase(c, {
    base: host.base,
    config,
    fixtures,
    evidence: { dir, video: { fps: 30 } },
    ownHost: true,
    relaunch: async () => {
      relaunched++;
    },
    joinFilms: async () => false,
  });
  assert.equal(relaunched, 1);
  assert.deepEqual(
    host.asked.filter((p) => (p as { path?: string }).path || (p as { stop?: boolean }).stop).map((p) => ((p as { path?: string }).path ? 'start' : 'stop')),
    ['start', 'stop', 'start', 'stop'],
  );
  assert.equal(report.video, path.join(dir, 'video.mp4'));
  assert.equal(filmSecondsOf(path.join(dir, 'video.1.mp4')), 1, 'the film before the relaunch is kept, finished');
  assert.equal(filmSecondsOf(path.join(dir, 'video.mp4')), 2);
  assert.equal(report.steps[0]!.videoS, undefined, 'a step before the relaunch is not in video.mp4');
  assert.equal(report.steps[1]!.videoS, 0, 'the step that relaunched goes on at the start of video.mp4');
  assert.equal(typeof report.steps[2]!.videoS, 'number');
  assert.ok(
    report.warnings?.some((w) =>
      /^the film in video\.mp4 starts during step 2: the host was started again there \(a relaunch\), and what it filmed before is in video\.1\.mp4, shown beside it/.test(
        w,
      ),
    ),
    JSON.stringify(report.warnings),
  );
});

test('the parts of a film a relaunch cut are joined into one, with each step at its second of the whole', async () => {
  let n = 0;
  const host = filmingHost((file) => fs.writeFileSync(file, mp4Of(++n)));
  await host.install();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-'));
  const c = parseCase('---\nid: film\n---\nsteps:\n  - app.press: "#refresh"\n  - app.relaunch\n  - app.press: "#refresh"\n', 'film.md');
  const joined: string[][] = [];
  const report = await runCase(c, {
    base: host.base,
    config,
    fixtures,
    evidence: { dir, video: { fps: 30 } },
    ownHost: true,
    relaunch: async () => undefined,
    joinFilms: async (parts, destination) => {
      joined.push(parts.map((p) => path.basename(p)));
      fs.writeFileSync(destination, mp4Of(3));
      return true;
    },
  });
  assert.deepEqual(joined, [['video.1.mp4', 'video.mp4']]);
  assert.equal(report.video, path.join(dir, 'video.mp4'));
  assert.equal(filmSecondsOf(path.join(dir, 'video.mp4')), 3);
  assert.equal(fs.existsSync(path.join(dir, 'video.1.mp4')), false);
  assert.equal(typeof report.steps[0]!.videoS, 'number', 'the step before the relaunch keeps its second');
  assert.equal(report.steps[1]!.videoS, 1, 'the relaunch starts where the first part ends');
  assert.ok(report.steps[2]!.videoS! >= 1);
  assert.equal(report.videoParts, undefined);
  assert.ok(!report.warnings?.some((w) => w.includes('relaunch')), JSON.stringify(report.warnings));
});

test('a relaunch in the first step keeps no film of the screen the case began on, and says nothing of it', async () => {
  let n = 0;
  const host = filmingHost((file) => fs.writeFileSync(file, n++ === 0 ? '' : mp4Of(2)));
  await host.install();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-'));
  const c = parseCase('---\nid: film\n---\nsteps:\n  - app.relaunch\n  - app.press: "#refresh"\n', 'film.md');
  const report = await runCase(c, { base: host.base, config, fixtures, evidence: { dir, video: { fps: 30 } }, ownHost: true, relaunch: async () => undefined });
  assert.equal(report.video, path.join(dir, 'video.mp4'));
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => f.includes('video')),
    ['video.mp4'],
  );
  assert.equal(report.warnings, undefined);
  assert.equal(report.steps[0]!.videoS, 0);
});

test('nav waits for the nested screen it names, and finds the parent of a nested screen itself', async () => {
  const c = parseCase('---\nid: nested\n---\nsteps:\n  - app.nav: { route: Demo, params: { screen: ArticleList } }\n  - app.nav: ArticleList\n', 'nested.md');
  const { base, calls } = fakeApp();
  base.graph = () => ({
    app: 'shop',
    root,
    extractedAt: '',
    screens: {
      Welcome: { route: 'Welcome', component: 'Welcome', file: 'app/Welcome.tsx', declaredIn: 'app/AppNavigator.tsx' },
      Demo: { route: 'Demo', component: 'DemoNavigator', file: 'app/DemoNavigator.tsx', declaredIn: 'app/AppNavigator.tsx' },
      ArticleList: { route: 'ArticleList', component: 'List', file: 'app/List.tsx', declaredIn: 'app/DemoNavigator.tsx' },
    },
    files: {},
    warnings: [],
  });
  const device = await base.device();
  device.navigate = async (name, params) => {
    calls.push({ method: 'navigate', params: { name, params } });
  };
  device.waitFor = async (params) => {
    calls.push({ method: 'waitFor', params });
    return { waitedMs: 0 };
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(
    calls.filter((x) => x.method === 'navigate' || x.method === 'waitFor').map((x) => x.params),
    [
      { name: 'Demo', params: { screen: 'ArticleList' } },
      { route: 'ArticleList', timeoutMs: 8000 },
      { name: 'Demo', params: { screen: 'ArticleList' } },
      { route: 'ArticleList', timeoutMs: 8000 },
    ],
  );
});

test('nav to a navigator passes once the focused screen is inside it, with an agent that only compares the focused screen', async () => {
  const c = parseCase('---\nid: navigator\n---\nsteps:\n  - app.nav: Profile\n', 'navigator.md');
  const { base } = fakeApp();
  const device = await base.device();
  device.navigate = async () => undefined;
  device.screen = async () => ({ route: 'Profile.Main', path: ['Profile', 'Profile.Main'], commit: 1, elements: [] }) as never;
  device.waitFor = async () => {
    throw new Error('Timed out waiting for Profile  (on Profile.Main)');
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
});

test('a run that keeps a run folder files the app console under each step, without frames', async () => {
  const { base } = fakeApp();
  const device = (await base.device()) as unknown as {
    server: { hello?: { commands: string[] } };
    command: (name: string, params?: unknown) => Promise<unknown>;
  };
  device.server.hello = { commands: ['logs'] };
  let printed: { at: number; level: string; source: string; text: string }[] = [];
  device.command = async (name: string) => {
    if (name !== 'logs') return {};
    const out = printed;
    printed = [];
    return out;
  };
  const press = (base.device as () => Promise<Device>)().then((d) => d.press.bind(d));
  const pressed = await press;
  (device as unknown as { press: Device['press'] }).press = async (params) => {
    printed.push({ at: Date.now(), level: 'error', source: 'js', text: 'Error fetching articles: bad-data' });
    return pressed(params);
  };
  const c = parseCase('---\nid: logs\n---\nsteps:\n  - app.press: "#refresh"\n', 'logs.md');
  const report = await runCase(c, { base, config, fixtures, keep: true });
  assert.deepEqual(
    report.steps[0]!.logs?.map((l) => [l.level, l.text]),
    [['error', 'Error fetching articles: bad-data']],
  );
  const without = await runCase(c, { base, config, fixtures });
  assert.equal(without.steps[0]!.logs, undefined);
});

/** A native app whose list scrolls forever and never lists `#later`: every look and scroll costs `costMs`. */
const scrollingApp = (costMs: number) => {
  const calls: Call[] = [];
  let offset = 0;
  const pause = () => new Promise((r) => setTimeout(r, costMs));
  const screen = () => ({
    route: 'Showroom',
    path: ['Showroom'],
    commit: offset,
    busy: false,
    window: { w: 390, h: 844 },
    costMs: 1,
    elements: [{ i: 0, kind: 'text', text: `row ${offset}`, enabled: true, depth: 0, frame: { x: 0, y: 100, w: 390, h: 40 } }],
  });
  const server = {
    connected: true,
    hello: { native: true, platform: 'ios', commands: [] },
    call: async (method: string, params: unknown) => {
      calls.push({ method, params });
      if (method === 'swipe') {
        offset += 1;
        await pause();
      }
      return null;
    },
  };
  const device = {
    server,
    screen: async () => screen(),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    press: async (params: unknown) => {
      calls.push({ method: 'press', params });
      return { x: 0, y: 0, mode: 'native' };
    },
    waitFor: async (params: { timeoutMs?: number }) => {
      await new Promise((r) => setTimeout(r, params.timeoutMs ?? 0));
      throw new Error('timed out');
    },
    idle: async () => {
      await pause();
      return { settled: true };
    },
    swipe: (params: never) => server.call('swipe', params),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = {
    root,
    config: {},
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { base, calls };
};

test('a press on a point does not look for, scroll to or wait for a target: it presses there', async () => {
  const c = parseCase('---\nid: drawer\n---\nsteps:\n  - app.press: "390,450"\n', 'drawer.md');
  const { base, calls } = scrollingApp(50);
  const started = Date.now();
  const report = await runCase(c, { base, config: {}, fixtures });
  assert.equal(report.steps[0]?.status, 'passed', report.steps[0]?.error);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  assert.deepEqual(
    calls.map((x) => x.method),
    ['press'],
  );
  assert.deepEqual(calls[0]?.params, { x: 390, y: 450, holdMs: undefined, mode: undefined });
  assert.equal(report.warnings, undefined);
});

test("a press's timeoutMs bounds every wait for its target, the scrolls included", async () => {
  const c = parseCase('---\nid: late\n---\nsteps:\n  - app.press: { target: "#later", timeoutMs: 300 }\n', 'late.md');
  const { base, calls } = scrollingApp(50);
  const report = await runCase(c, { base, config: {}, fixtures });
  const target = report.steps[0]?.phases?.target ?? 0;
  // Without the bound, twelve scrolls down and thirty up at 100 ms each, after a 500 ms wait.
  assert.ok(target < 1200, `target phase ${target} ms`);
  assert.ok(calls.filter((x) => x.method === 'swipe').length < 6, `${calls.filter((x) => x.method === 'swipe').length} swipes`);
});

test('a step that spends more than a few seconds finding its target is warned about', () => {
  assert.equal(slowTargetNote({ step: 'app.press #go', phases: { target: 2900 } }), undefined);
  assert.match(slowTargetNote({ step: 'app.press 390,450', phases: { target: 20937, action: 282 } }) ?? '', /^app\.press 390,450: 20\.9 s finding its target/);
  assert.match(
    slowTargetNote({ step: 'app.type #pin', phases: { target: 5000 } }, 'stayed inert (a view over it takes no touches)') ?? '',
    /^app\.type #pin: 5\.0 s finding its target, which stayed inert \(a view over it takes no touches\) until its wait ran out/,
  );
});

test('app.type does not wait on a field drawn under views of its own (inert), which takes keys all the same', async () => {
  const c = parseCase('---\nid: code\n---\nsteps:\n  - app.type: { text: "123456", target: "#code-input" }\n', 'code.md');
  const { base } = fakeApp();
  const device = await base.device();
  const input = { i: 2, kind: 'input', testId: 'code-input', enabled: true, focused: true, hidden: 'inert', depth: 0, frame: { x: 0, y: 90, w: 100, h: 40 } };
  device.server.call = (async (method: string) => (method === 'find' ? input : null)) as never;
  // As the agent does: a wait for an inert target runs its whole timeout.
  device.waitFor = (async (p: { timeoutMs?: number }) => {
    await new Promise((r) => setTimeout(r, p.timeoutMs ?? 5000));
    throw new Error('Timed out waiting for {"testId":"code-input"}: it is in the tree but inert');
  }) as never;
  (device as unknown as { type: () => Promise<unknown> }).type = async () => ({});
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps[0]?.error);
  assert.ok((report.steps[0]?.phases?.target ?? 0) < 500, `target phase ${report.steps[0]?.phases?.target} ms`);
  assert.equal(report.warnings, undefined);
});

test('app.type at a point types there at once: it does not look for a field the point cannot name', async () => {
  const c = parseCase('---\nid: point\n---\nsteps:\n  - app.type: { text: "Lucia", target: "201,229" }\n', 'point.md');
  const { base } = fakeApp();
  const device = await base.device();
  let finds = 0;
  device.server.call = (async (method: string) => {
    if (method === 'find') finds += 1;
    return null;
  }) as never;
  (device as unknown as { type: () => Promise<unknown> }).type = async () => ({});
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps[0]?.error);
  assert.equal(finds, 0);
  assert.ok((report.steps[0]?.phases?.target ?? 0) < 500, `target phase ${report.steps[0]?.phases?.target} ms`);
});

test('app.type on a device waits for a field still inert as its screen slides in, then types into it', async () => {
  const c = parseCase('---\nid: otp\n---\nsteps:\n  - app.type: { text: "123456", target: "#otp-code-input" }\n', 'otp.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: [] };
  let looks = 0;
  let typedWhileInert = false;
  // Inert for its first three looks, as a field on a screen that has not landed reads on a Simulator.
  const input = () => ({
    i: 2,
    kind: 'input',
    testId: 'otp-code-input',
    enabled: true,
    depth: 0,
    frame: { x: 0, y: 90, w: 100, h: 40 },
    ...(looks <= 3 ? { hidden: 'inert' } : {}),
  });
  const call = device.server.call.bind(device.server);
  device.server.call = (async (method: string, params: never) => {
    if (method === 'find') {
      looks += 1;
      return input();
    }
    if (method === 'type') {
      if (looks <= 3) typedWhileInert = true;
      return { typed: '123456' };
    }
    return call(method, params);
  }) as never;
  (device as unknown as { type: (p: never) => Promise<unknown> }).type = (p) => device.server.call('type', p);
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps[0]?.error);
  assert.equal(typedWhileInert, false);
  assert.ok(looks >= 4, `${looks} looks`);
});

test('app.type on a device goes on to a still, inert field that sits in a control: the agent presses that', async () => {
  const c = parseCase('---\nid: otp\n---\nsteps:\n  - app.type: { text: "123456", target: "#otp-code-input", timeoutMs: 5000 }\n', 'otp.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: [] };
  const frame = { x: 0, y: 90, w: 100, h: 40 };
  const button = { i: 1, kind: 'button', enabled: true, depth: 0, frame };
  const input = { i: 2, kind: 'input', testId: 'otp-code-input', enabled: true, hidden: 'inert', depth: 1, parent: 1, frame };
  const screen = await device.screen();
  (device as unknown as { screen: () => Promise<unknown> }).screen = async () => ({ ...screen, elements: [button, input] });
  let typed = 0;
  const call = device.server.call.bind(device.server);
  device.server.call = (async (method: string, params: never) => (method === 'find' ? input : call(method, params))) as never;
  (device as unknown as { type: () => Promise<unknown> }).type = async () => {
    typed++;
    return { typed: '123456' };
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps[0]?.error);
  assert.equal(typed, 1);
  assert.ok(report.steps[0]!.ms < 3000, `${report.steps[0]!.ms} ms`);
});

test('app.type on a device fails once its wait runs out on a field that stayed inert and took no focus, naming it', async () => {
  const c = parseCase('---\nid: otp\n---\nsteps:\n  - app.type: { text: "123456", target: "#otp-code-input", timeoutMs: 400 }\n', 'otp.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: [] };
  let typed = false;
  const input = { i: 2, kind: 'input', testId: 'otp-code-input', enabled: true, hidden: 'inert', depth: 0, frame: { x: 0, y: 90, w: 100, h: 40 } };
  const call = device.server.call.bind(device.server);
  device.server.call = (async (method: string, params: never) => {
    if (method === 'find') return input;
    if (method === 'type') typed = true;
    return call(method, params);
  }) as never;
  (device as unknown as { type: (p: never) => Promise<unknown> }).type = (p) => device.server.call('type', p);
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.steps[0]?.error ?? '', /#otp-code-input stayed inert \(a view over it takes no touches\) for 0\.4 s and never took the focus/);
  assert.equal(typed, false);
});

test('a typed field takes keys once focused or uncovered; inert holds it on a device, and covered only while it moves', () => {
  const field = { i: 2, kind: 'input', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 10, h: 10 } } as Element;
  const device = { native: true, moving: false };
  const host = { native: false, moving: false };
  assert.equal(fieldHeldBy(null, host), 'was never listed');
  assert.equal(fieldHeldBy(field, device), undefined);
  assert.equal(fieldHeldBy({ ...field, hidden: 'inert' }, host), undefined);
  assert.equal(fieldHeldBy({ ...field, hidden: 'inert' }, device), 'stayed inert (a view over it takes no touches)');
  assert.equal(fieldHeldBy({ ...field, hidden: 'inert', focused: true }, device), undefined);
  assert.equal(fieldHeldBy({ ...field, kind: 'view', hidden: 'inert' }, host), 'stayed inert (a view over it takes no touches)');
  assert.equal(fieldHeldBy({ ...field, kind: 'view', hidden: 'behind-modal' }, host), 'stayed hidden (behind-modal)');
  assert.equal(fieldHeldBy({ ...field, covered: true }, device), undefined);
  assert.match(fieldHeldBy({ ...field, covered: true }, { native: true, moving: true }) ?? '', /^stayed covered while it moved/);
});

test('app.press takes a point written as an object, on the step or as its target, and a dry run refuses a press with no target', async () => {
  assert.deepEqual(hoistTarget('press', { x: 370, y: 437 }), { target: '370,437' });
  assert.deepEqual(hoistTarget('press', { text: 'Pay', within: { testId: 'row' } }), { text: 'Pay', within: '#row' });
  assert.deepEqual(hoistTarget('see', { text: 'New', above: { text: 'Old' } }), { text: 'New', above: '"Old"' });
  assert.deepEqual(hoistTarget('press', { x: 370.4, y: 436.6, hold: 600 }), { hold: 600, target: '370,437' });
  assert.deepEqual(hoistTarget('press', { target: { x: 370, y: 437 }, covered: true }), { target: '370,437', covered: true });
  assert.deepEqual(hoistTarget('see', { x: 370, y: 437 }), { x: 370, y: 437 });
  const c = parseCase(
    '---\nid: point\n---\nsteps:\n  - app.press: { x: 370, y: 437 }\n  - app.press: { target: { x: 10, y: 20 } }\n  - app.press: { hold: 600 }\n',
    'point.md',
  );
  const { base, calls } = fakeApp();
  const dry = await runCase(c, { base, config, fixtures, dry: true, continue: true });
  assert.deepEqual(
    dry.steps.map((s) => s.error),
    [undefined, undefined, 'app.press needs a target: "#testId", a text, or "x,y" for a point, or an object with target, testId, text, or x and y'],
  );
  const run = await runCase(parseCase('---\nid: point\n---\nsteps:\n  - app.press: { x: 370, y: 437 }\n', 'point.md'), { base, config, fixtures });
  assert.equal(run.result, 'passed', run.steps[0]?.error);
  assert.deepEqual(
    calls.filter((x) => x.method === 'press').map((x) => [(x.params as { x: number }).x, (x.params as { y: number }).y]),
    [[370, 437]],
  );
});

test('a run that asked for frames says which steps the host left without one', async () => {
  const c = parseCase(
    '---\nid: gaps\n---\nsteps:\n  - app.press: "#refresh"\n  - app.press: "#refresh"\n  - app.press: "#refresh"\n  - app.press: "#refresh"\n',
    'gaps.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['screenshot'] };
  let taken = 0;
  (device as unknown as { command: unknown }).command = async (name: string, params: Record<string, unknown>) => {
    if (name !== 'screenshot') return {};
    // The second and third pictures never get written, as when a host is restarted before its encoder ran.
    taken += 1;
    if (taken === 2 || taken === 3) return {};
    fs.writeFileSync(String(params.path), 'frame');
    return { path: params.path };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-gaps-'));
  const report = await runCase(c, { base, config, fixtures, ownHost: true, evidence: { dir, screenshots: true, frames: 'png' } });
  assert.equal(report.result, 'passed');
  assert.deepEqual(
    report.steps.map((s) => s.noShot ?? 'frame'),
    ['frame', 'no frame was kept for this step', 'no frame was kept for this step', 'frame'],
  );
  assert.ok(report.warnings?.includes('no frame at step(s) 2-3: --screenshots asked for one and none was kept'), JSON.stringify(report.warnings));
});

test('a dry run refuses a step the run would', async () => {
  const c = parseCase('---\nid: back\n---\nsteps:\n  - app.back: true\n  - app.back\n', 'back.md');
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures, dry: true });
  assert.equal(report.result, 'failed');
  assert.match(JSON.stringify(report.steps), /unexpected argument/);
});

test('an absent check with scroll: false does not count what is out of the window', async () => {
  const { base } = fakeApp();
  const d = await base.device();
  const away = { i: 0, kind: 'text', text: 'Scrolled away', enabled: true, depth: 0, frame: { x: 0, y: 2000, w: 100, h: 20 } };
  const screen = await d.screen();
  Object.assign(d, { screen: async () => ({ ...screen, elements: [away] }) });
  (d as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: [] };
  const run = (step: string) => runCase(parseCase(`---\nid: a\n---\nsteps:\n  - app.see: ${step}\n`, 'a.md'), { base, config, fixtures });
  assert.equal((await run('{ text: "scrolled", contains: true, absent: true, scroll: false, timeoutMs: 50 }')).result, 'passed');
  assert.equal((await run('{ text: "Scrolled away", absent: true, scroll: false, timeoutMs: 50 }')).result, 'passed');
  // Without it the check is about what the app lists.
  assert.equal((await run('{ text: "Scrolled away", absent: true, timeoutMs: 50 }')).result, 'failed');
});

test('headless does not pass a scroll: false check for what its layout puts out of the window', async () => {
  const { base } = fakeApp();
  const d = await base.device();
  const away = { i: 0, kind: 'text', text: 'Further down', enabled: true, depth: 0, offscreen: true, frame: { x: 0, y: 2000, w: 100, h: 20 } };
  const screen = await d.screen();
  Object.assign(d, { screen: async () => ({ ...screen, elements: [away] }) });
  (d as unknown as { server: { hello: unknown } }).server.hello = { native: false, commands: [] };
  const run = (step: string) => runCase(parseCase(`---\nid: a\n---\nsteps:\n  - app.see: ${step}\n`, 'a.md'), { base, config, fixtures });
  assert.equal((await run('{ text: "Further down", scroll: false, timeoutMs: 50 }')).result, 'unsupported');
  assert.equal((await run('{ text: "Further down", timeoutMs: 50 }')).result, 'passed');
});

test('a screen a check reads after a press is that step’s, not the one before', async () => {
  const c = parseCase('---\nid: late\n---\nsteps:\n  - app.see: "#refresh"\n  - app.press: "#refresh"\n  - app.see: "#refresh"\n', 'late.md');
  const { base } = fakeApp();
  const device = await base.device();
  const events: { seq: number; t: number; kind: 'route'; route: string; path: string[] }[] = [];
  device.trace = async (since?: number) => ({ last: events.length, events: since === undefined ? [] : events.filter((e) => e.seq > since) });
  const shown = await device.screen();
  let route = 'Login';
  device.screen = async () => ({ ...shown, route });
  const press = device.press.bind(device);
  device.press = async (params) => {
    const done = await press(params);
    route = 'Welcome';
    events.push({ seq: events.length + 1, t: 0, kind: 'route', route, path: [] });
    return done;
  };
  const report = await runCase(c, { base, config, fixtures, routes: true });
  assert.deepEqual(
    report.steps.map((s) => s.route),
    ['Login', 'Welcome', 'Welcome'],
  );
});

test('a device film is given a tail, and one that still ends before its steps is said', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-tail-'));
  const { base } = fakeApp();
  const d = await base.device();
  let pressedAt = 0;
  let stoppedAt = 0;
  const press = d.press.bind(d);
  Object.assign(d, {
    info: { type: 'simulator' },
    press: async (params: never) => {
      pressedAt = Date.now();
      return press(params);
    },
    // A film that started 10 s ago and plays 1 s: the steps fall after its end.
    recordVideo: async (file: string) => ({
      file,
      startedAt: Date.now() - 10_000,
      stop: async () => {
        stoppedAt = Date.now();
        fs.writeFileSync(file, mp4Of(1));
        return true;
      },
    }),
  });
  (d as unknown as { server: { hello: unknown } }).server.hello = { platform: 'ios', native: true, commands: [] };
  const c = parseCase('---\nid: film\n---\nsteps:\n  - app.press: "#refresh"\n', 'film.md');
  const report = await runCase(c, { base, config, fixtures, evidence: { dir, video: { fps: 10 } } as never });
  assert.ok(stoppedAt - pressedAt >= 900, `stopped ${stoppedAt - pressedAt} ms after the step`);
  assert.match((report.warnings ?? []).join('\n'), /film ends early: it plays 1\.0 s, and 1 step\(s\) happened after its end/);
});

test('a case keeps its mocks across app.relaunch: a new process is given them again', async () => {
  const { base } = fakeApp();
  const d = await base.device();
  const added: string[] = [];
  Object.assign(d, {
    command: async (name: string, params: { action?: string; path?: string }) => {
      if (name === 'netmock' && params.action === 'add') added.push(params.path!);
      return name === 'netmock' && params.action === 'list' ? { rules: [] } : {};
    },
  });
  const c = parseCase('---\nid: mocked\n---\nsteps:\n  - app.mock: { route: "GET /v1/api.json", body: {} }\n  - app.relaunch\n', 'mocked.md');
  const report = await runCase(c, { base, config, fixtures, relaunch: async () => undefined });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(added, ['/v1/api.json', '/v1/api.json']);
});

test("app.mock: clear drops the case's rules: none is added for a route named clear, and a relaunch is given none", async () => {
  const { base } = fakeApp();
  const d = await base.device();
  const sent: string[] = [];
  Object.assign(d, {
    command: async (name: string, params: { action?: string; path?: string; sticky?: boolean }) => {
      if (name === 'netmock' && params.action === 'add') sent.push(`add ${params.path}${params.sticky ? ' sticky' : ''}`);
      if (name === 'netmock' && params.action === 'clear') sent.push('clear');
      return name === 'netmock' && params.action === 'list' ? { rules: [] } : {};
    },
  });
  const relaunched: Record<string, string>[] = [];
  const c = parseCase('---\nid: cleared\n---\nsteps:\n  - app.mock: "GET /v1/api.json"\n  - app.mock: clear\n  - app.relaunch\n', 'cleared.md');
  const report = await runCase(c, {
    base,
    config,
    fixtures,
    relaunch: async (env?: Record<string, string>) => {
      relaunched.push(env ?? {});
    },
  });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  const added = sent.indexOf('add /v1/api.json sticky');
  assert.ok(added >= 0, sent.join(', '));
  assert.ok(sent.indexOf('clear', added) > added, sent.join(', '));
  assert.deepEqual(
    sent.filter((s) => s.startsWith('add')),
    ['add /v1/api.json sticky'],
  );
  assert.equal(relaunched.length, 1);
  assert.equal(relaunched[0]!.LYNKEUS_NET_MOCKS, undefined);
});

test("a case's rule on a WebSocket's messages is set again after a relaunch, cleared at the end, and said when it did nothing", async () => {
  const { base } = fakeApp();
  const d = await base.device();
  const sent: string[] = [];
  Object.assign(d.server, { hello: { native: true, commands: ['socketmock'] } });
  Object.assign(d, {
    command: async (name: string, params: { action?: string; socket?: string; does?: string; message?: string }) => {
      if (name !== 'socketmock') return name === 'netmock' && params.action === 'list' ? { rules: [] } : {};
      if (params.action !== 'list') sent.push(`${params.action} ${params.does ?? ''} ${params.socket ?? ''}`.trim());
      return { sockets: [{ socket: '/cable', message: 'balance', does: 'drop', hits: 0, arrived: 2 }] };
    },
  });
  const c = parseCase('---\nid: cable\n---\nsteps:\n  - app.mock: { socket: "/cable", message: balance, drop: true }\n  - app.relaunch\n', 'cable.md');
  const report = await runCase(c, { base, config, fixtures, relaunch: async () => undefined });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(sent, ['clear', 'add drop /cable', 'add drop /cable', 'clear']);
  assert.ok(
    report.warnings?.some((w) => /^mock drop socket \/cable message balance never matched: 2 messages came on that socket/.test(w)),
    `${report.warnings}`,
  );
});

test('a failed case that mocks a route names the WebSocket that brought messages about the same data', async () => {
  const { routeWord } = await import('../mockMisses.js');
  assert.deepEqual(['GET /api/v3/active_campaigns?eligible=true', '^GET .+/loans/.+$', '/users/*', '/me'].map(routeWord), [
    'active_campaigns',
    'loans',
    'users',
    undefined,
  ]);
  const { base } = fakeApp();
  const d = await base.device();
  Object.assign(d.server, { connected: true, hello: { native: true, commands: ['socketmock'] } });
  const watched: string[] = [];
  Object.assign(d, {
    command: async (name: string, params: { action?: string; words?: string[] }) => {
      if (name !== 'socketmock') return name === 'netmock' && params.action === 'list' ? { rules: [] } : {};
      if (params.action === 'watch') watched.push(...params.words!);
      return { sockets: [], named: [{ word: 'campaigns', socket: '/cable', messages: 2 }] };
    },
  });
  const c = parseCase(
    '---\nid: pushed\n---\nsteps:\n  - app.mock: { route: "GET /v1/campaigns", body: [] }\n  - app.see: { text: Nowhere, timeoutMs: 50 }\n',
    'pushed.md',
  );
  const report = await runCase(c, { base, config, fixtures });
  assert.deepEqual(watched, ['campaigns']);
  assert.ok(
    report.diagnosis?.some((w) => w.includes('the WebSocket /cable brought the app 2 messages naming campaigns') && w.includes('drop: true }')),
    `${report.diagnosis}`,
  );
});

test('a failed case that mocks a read names the write under it the server answered', async () => {
  const { describeWrites } = await import('../mockMisses.js');
  const r = (method: string, url: string, more = {}) => ({ method, url: `http://x${url}`, status: 200, ...more });
  const said = describeWrites(['GET /v3/user'], [r('PATCH', '/api/v3/user/language'), r('GET', '/api/v3/user'), r('POST', '/api/v3/users/1')]);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^PATCH \S*\/user\/language answered from the server while this case mocks GET \/v3\/user/);
  assert.deepEqual(describeWrites(['GET /v3/user'], [r('PATCH', '/api/v3/user/language', { mocked: true }), r('PATCH', '/api/v3/user', { status: 422 })]), []);
  assert.deepEqual(describeWrites(['POST /v3/user', '^GET .+/user$'], [r('PATCH', '/api/v3/user')]), []);
  for (const route of ['GET ^/api/v3/user$', 'GET **/v3/user', 'GET /api/*/user', 'GET **/v3/user?a=1', 'GET ^/api/(v2|v3)/user$'])
    assert.equal(describeWrites([route], [r('PATCH', '/api/v3/user/language'), r('POST', '/api/v3/users/1')]).length, 1, route);
  assert.deepEqual(describeWrites(['GET **/v3/user'], [r('POST', '/api/v3/users/1')]), []);

  const { base, requests } = fakeApp();
  const device = await base.device();
  Object.assign(device, { command: async (_: string, params: { action?: string }) => (params?.action === 'list' ? { rules: [] } : {}) });
  const press = device.press;
  device.press = async (params) => {
    requests.push({ id: requests.length + 1, method: 'PATCH', url: 'http://x/v1/user/language', status: 200, startedAt: 0 });
    return press(params);
  };
  const c = parseCase(
    '---\nid: undone\n---\nsteps:\n  - app.mock: { route: "GET /v1/user", body: {} }\n  - app.press: "#refresh"\n  - app.see: { text: Nowhere, timeoutMs: 50 }\n',
    'undone.md',
  );
  const report = await runCase(c, { base, config, fixtures });
  assert.ok(
    report.diagnosis?.some((w) => w.includes('answered from the server while this case mocks GET /v1/user')),
    `${report.diagnosis}`,
  );
});

test('a request held past the time the app waits for it is said, and is not counted as sent to the network', async () => {
  const { base } = fakeApp();
  const d = await base.device();
  let requests: object[] = [];
  let set = 0;
  Object.assign(d, {
    requests: async (since = 0) => ({ inFlight: 0, requests: requests.filter((r) => (r as { id: number }).id > since) }),
    command: async (name: string, params: { action?: string }) => {
      if (name !== 'netmock') return {};
      if (params.action === 'hold') set += 1;
      const held = requests.length ? [{ method: 'POST', path: '/v1/sessions', heldMs: 28_000 }] : [];
      if (params.action === 'list')
        return { rules: [{ method: 'GET', path: '/v1/banners', hits: 0 }], holds: [{ method: 'POST', path: '/v1/sessions', hits: 1 }], held };
      return {};
    },
  });
  const c = parseCase(
    '---\nid: held\n---\nsteps:\n  - app.mock: { route: "GET /v1/banners", body: {} }\n  - app.mock: { route: "POST /v1/sessions", hold: true }\n  - app.relaunch\n  - app.mock: { release: true }\n',
    'held.md',
  );
  const report = await runCase(c, {
    base,
    config,
    fixtures,
    relaunch: async () => {
      requests = [{ id: 1, method: 'POST', url: 'http://x/v1/sessions', startedAt: 0, status: 0, ms: 20_004 }];
    },
  });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.equal(set, 2);
  const warnings = report.warnings ?? [];
  assert.equal(
    warnings.filter((w) => /POST \/v1\/sessions was held by the case's mock when the app gave up on it after 20\.0 s/.test(w)).length,
    1,
    warnings.join('\n'),
  );
  assert.ok(!warnings.some((w) => /sessions.*went to the network/.test(w)), warnings.join('\n'));
});

test('a request that left before the mocks were in force again after a relaunch is said', async () => {
  const { base } = fakeApp();
  const d = await base.device();
  let requests: object[] = [];
  Object.assign(d, {
    requests: async (since = 0) => ({ inFlight: 0, requests: requests.filter((r) => (r as { id: number }).id > since) }),
    command: async (name: string, params: { action?: string }) =>
      name === 'netmock' && params.action === 'list' ? { rules: [], holds: [{ method: 'POST', path: '/v1/sessions', hits: 1 }], held: [] } : {},
  });
  const c = parseCase('---\nid: early\n---\nsteps:\n  - app.mock: { route: "POST /v1/sessions", hold: true }\n  - app.relaunch\n', 'early.md');
  const report = await runCase(c, {
    base,
    config,
    fixtures,
    relaunch: async () => {
      requests = [{ id: 1, method: 'POST', url: 'http://x/v1/sessions', startedAt: 0, status: 200, ms: 80 }];
    },
  });
  assert.ok(
    report.warnings?.some((w) => /^POST \/v1\/sessions went to the network as the app started again, before the case's mocks were in force/.test(w)),
    `${report.warnings}`,
  );
});

test('a request a mock answers just after the relaunch is not said to have reached the server', async () => {
  const { base } = fakeApp();
  const d = await base.device();
  let asked = 0;
  const answers: Record<string, object[]> = {
    // Listed before its answer came: nothing says yet that a mock gives it.
    mocked: [{}, { status: 200, ms: 0, mocked: true }],
    pending: [{}, {}],
    server: [{}, { status: 200, ms: 80 }],
  };
  const warned: Record<string, boolean> = {};
  for (const [name, states] of Object.entries(answers)) {
    asked = -1;
    Object.assign(d, {
      requests: async () => ({
        inFlight: 0,
        requests: asked < 0 ? [] : [{ id: 1, method: 'GET', url: 'http://x/v1/apps', startedAt: 0, ...states[Math.min(asked++, 1)] }],
      }),
      command: async (command: string, params: { action?: string }) =>
        command === 'netmock' && params.action === 'list' ? { rules: [{ method: 'GET', path: '/v1/apps', hits: 1 }], holds: [], held: [] } : {},
    });
    const c = parseCase('---\nid: early\n---\nsteps:\n  - app.mock: { route: "GET /v1/apps", body: {} }\n  - app.relaunch\n', 'early.md');
    const report = await runCase(c, {
      base,
      config,
      fixtures,
      relaunch: async () => {
        asked = 0;
      },
    });
    warned[name] = (report.warnings ?? []).some((w) => /went to the network as the app started again/.test(w));
  }
  assert.deepEqual(warned, { mocked: false, pending: false, server: true });
});

test('a host that starts again with empty storage says so after app.relaunch', async () => {
  const { base } = fakeApp();
  const c = parseCase('---\nid: again\n---\nsteps:\n  - app.relaunch\n', 'again.md');
  const report = await runCase(c, { base, config, fixtures, relaunch: async () => undefined, forgetsStorage: 'with --keep-hosts it keeps it' });
  assert.match(
    (report.warnings ?? []).join('\n'),
    /starts the relaunched app with empty storage, unlike a device: .*\(a session, a setting\) proves nothing; with --keep-hosts it keeps it/,
  );
});

test('the time app.relaunch takes is one of the step’s phases', async () => {
  const { base } = fakeApp();
  const c = parseCase('---\nid: again\n---\nsteps:\n  - app.relaunch\n', 'again.md');
  const report = await runCase(c, { base, config, fixtures, relaunch: () => new Promise<void>((done) => setTimeout(done, 40)) });
  assert.ok((report.steps[0]!.phases?.relaunch ?? 0) >= 30, JSON.stringify(report.steps[0]));
});

test('app.wait takes contains as app.see does, and a dry run refuses a key it would not read', () => {
  const c = parseCase(
    '---\nid: w\n---\nsteps:\n  - app.wait: { text: "Log", contains: true }\n  - app.wait: { what: "#a", gone: true, timeoutMs: 500 }\n  - app.wait: 800\n',
    'w.md',
  );
  const listed = expandSteps(c, config).join('\n');
  assert.equal(listed.match(/✗/g), null, listed);
  const off = parseCase('---\nid: w2\n---\nsteps:\n  - app.wait: { text: "Log", contains: true, absent: true }\n', 'w2.md');
  assert.match(expandSteps(off, config).join('\n'), /✗ app\.wait has no absent/);
});

test('cases.refs takes a part of what an alias kept (user: p.user), as {{p.user.user_id}} reads it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-refs-'));
  const sent: Record<string, unknown>[] = [];
  const echo = path.join(dir, 'echo.mjs');
  fs.writeFileSync(
    echo,
    "import readline from 'node:readline';\nfor await (const line of readline.createInterface({ input: process.stdin })) { const r = JSON.parse(line); console.log(JSON.stringify({ ok: true, user: { user_id: 'u_9' }, owner: 'u_8', got: r })); }\n",
  );
  const echoing = new Fixtures({ command: `node ${echo}` }, dir);
  const call = echoing.call.bind(echoing);
  echoing.call = async (...args: Parameters<Fixtures['call']>) => {
    const answer = await call(...args);
    sent.push(answer.got as Record<string, unknown>);
    return answer;
  };
  const c = parseCase(
    '---\nid: dotted\n---\nsetup:\n  - create_pair: { as: p }\nsteps:\n  - give_points: { user: p.user, points: 1 }\n  - give_points: { user: p.owner, points: 2 }\n  - give_points: { user: p.nobody, points: 3 }\n',
    'dotted.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures: echoing, continue: true });
  echoing.close();
  assert.deepEqual(
    sent.filter((r) => r.command === 'give_points').map((r) => (r.params as { user_id?: string }).user_id),
    ['u_9', 'u_8'],
  );
  assert.match(report.steps[3]!.error ?? '', /alias 'p\.nobody' has no user_id/);
});

test('app.dump prints the screen and the requests since the last dump, and the case goes on', async () => {
  const c = parseCase(
    '---\nid: dump\n---\nsteps:\n  - app.dump\n  - app.press: "#refresh"\n  - app.dump: { points: true }\n  - app.see: "25 points"\n',
    'dump.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.equal(report.dumps?.length, 2);
  assert.deepEqual(
    report.dumps!.map((d) => [d.step, d.of]),
    [
      [1, 4],
      [3, 4],
    ],
  );
  // After a setup made ahead, a dump has the number its step has in the report.
  const ahead = { scope: new Map(), latest: {}, ran: [], steps: [{ step: 'user', status: 'passed' as const, ms: 1 }] } as unknown as Prepared;
  const later = await runCase(c, { base: fakeApp().base, config, fixtures, prepared: ahead });
  assert.deepEqual([later.dumps![0]!.step, later.dumps![0]!.of, later.steps[later.dumps![0]!.step - 1]!.step], [2, 5, 'app.dump']);
  assert.match(report.dumps![0]!.screen, /^Profile\.Main\n.*#refresh[\s\S]*"Hello"/);
  assert.deepEqual(report.dumps![0]!.requests, ['200 GET http://x/api/points']);
  assert.match(report.dumps![1]!.screen, /"25 points" @50,60/);
  assert.deepEqual(report.dumps![1]!.requests, ['200 GET http://x/api/points']);
  const printed = dumpLines(report).join('\n');
  assert.match(printed, /^ {4}📋 app\.dump at step 1\/4:\n {6}Profile\.Main/);
  assert.match(printed, /\n {6}requests:\n {8}200 GET http:\/\/x\/api\/points/);
  assert.deepEqual(shapeProblems(parseCase('---\nid: d2\n---\nsteps:\n  - app.dump: { screen: all }\n', 'd2.md'), config), [
    "step 1 app.dump screen: all: app.dump has no screen (it takes points: true, each element's center as @x,y, all: true, what is hidden too, and verbose: true, a long listing whole)",
  ]);
  const long = { step: 1, of: 1, screen: ['Home', ...Array.from({ length: 200 }, (_, i) => `text "${i}"`)].join('\n') };
  assert.match(dumpLines({ dumps: [long] }).join('\n'), /… 80 more/);
  assert.match(dumpLines({ dumps: [{ ...long, whole: true }] }).join('\n'), /text "199"$/);
  const whole = await runCase(parseCase('---\nid: d3\n---\nsteps:\n  - app.dump: { verbose: true }\n', 'd3.md'), { base: fakeApp().base, config, fixtures });
  assert.equal(whole.dumps?.[0]?.whole, true);
});

test('a route looked for as a text, and an optional wait, are told how each is written', async () => {
  const c = parseCase('---\nid: r\n---\nsteps:\n  - app.see: { text: Card.Detail, scroll: false, timeoutMs: 50 }\n', 'r.md');
  const report = await runCase(c, { base: fakeApp().base, config, fixtures });
  assert.match(report.steps[0]!.error ?? '', /a route is app\.see: \{ route: Card\.Detail \}/);
  const wait = parseCase('---\nid: w\n---\nsteps:\n  - app.wait: { target: "#next", optional: true }\n', 'w.md');
  assert.match(shapeProblems(wait, config).join(), /wait has no optional \(a wait that may fail checks nothing: app\.press with optional: true/);
});

test('the kept file of a dump has every row and request the printed answer cuts', () => {
  const rows = Array.from({ length: 200 }, (_, i) => `  text "row ${i}"`);
  const requests = Array.from({ length: 30 }, (_, i) => `200 GET http://x/${i}`);
  const report = { id: 'long', dumps: [{ step: 1, of: 1, screen: ['Home.Main', ...rows].join('\n'), requests }] };
  const printed = dumpLines(report).join('\n');
  assert.match(printed, /… 80 more/);
  assert.match(printed, /… 18 earlier/);
  const file = keepDumps(report, 'fastsim:ios', fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-dumps-')))!;
  const kept = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(kept, /…/);
  assert.match(kept, /row 199/);
  assert.match(kept, /http:\/\/x\/0\n/);
});

test('app.see on a testID several elements carry reads the one that says the text, and says what they say when none does', async () => {
  const row = (i: number, text: string) => ({ i, kind: 'text', testId: 'row', text, enabled: true, depth: 0, frame: { x: 0, y: 50 * i, w: 200, h: 20 } });
  const elements = [row(0, 'Alpha'), row(1, 'Beta')];
  const device = {
    server: {
      connected: true,
      hello: { native: false },
      call: async (method: string, params: { testId?: string; nth?: number }) =>
        method === 'find' ? (elements.filter((e) => e.testId === params.testId)[params.nth ?? 0] ?? null) : null,
    },
    screen: async () => ({ route: 'List', path: ['List'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => ({ waitedMs: 0 }),
    idle: async () => ({ settled: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => device };
  const run = (step: string) => runCase(parseCase(`---\nid: rows\n---\nsteps:\n  - ${step}\n`, 'rows.md'), { base, config, fixtures });
  const first = await run('app.see: { testId: row, text: Alpha }');
  assert.equal(first.result, 'passed');
  assert.equal(first.warnings, undefined);
  const second = await run('app.see: { testId: row, text: Beta, timeoutMs: 100 }');
  assert.equal(second.result, 'passed', second.steps[0]!.error);
  assert.equal(second.warnings, undefined);
  const none = await run('app.see: { testId: row, text: Gamma, timeoutMs: 100 }');
  assert.equal(none.result, 'failed');
  assert.match(none.steps[0]!.error!, /says "Alpha", not "Gamma" \(2 elements carry testID row and none in view says it; they say "Alpha", "Beta"\)/);
  // With no text to tell them apart, the check reads the first and says so.
  const enabled = await run('app.see: { testId: row, enabled: true }');
  assert.deepEqual(enabled.warnings, ['app.see #row: 2 elements carry this testID and the check read the first; `nth` picks another (nth: 1 is the second)']);
  const nth = await run('app.see: { testId: row, text: Beta, nth: 1 }');
  assert.equal(nth.result, 'passed', nth.steps[0]!.error);
  assert.equal(nth.warnings, undefined);
  assert.equal((await run('app.see: "#row"')).warnings, undefined);
});

test('a case is checked whole before any host starts: every step it cannot run and every alias no step creates', () => {
  const c = parseCase(
    '---\nid: shapes\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n  - app.wait: { text: "Log", contains: true, absent: true }\n  - app.see: { text: "{{v.name}}" }\n  - give_points: { user: w, points: 1 }\n  - give_points: { user: u, points: 1 }\n  - on: tablet\n    do:\n      - app.press: "#a"\n  - app.see: { text: "{{u.name}} {{random.letters}}" }\n',
    'shapes.md',
  );
  const problems = shapeProblems(c, config);
  assert.equal(problems.length, 4, problems.join('\n'));
  assert.match(problems[0]!, /^step 2 app\.wait .*: app\.wait has no absent/);
  assert.match(problems[1]!, /^step 6 .*on: tablet is no condition/);
  assert.match(problems[2]!, /app\.see text: \{\{v\.name\}\} reads alias 'v', which no step creates: add `as: v`/);
  assert.match(problems[3]!, /give_points user: w reads alias 'w'/);
  assert.deepEqual(
    shapeProblems(parseCase('---\nid: ok\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n  - app.see: { text: "{{u.name}}" }\n', 'ok.md'), config),
    [],
  );
});

test('an assert whose matcher Lynkeus does not know is refused before the run, in a case and in a macro it calls', () => {
  const problems = (steps: string, macros = {}) =>
    shapeProblems(parseCase(`---\nid: a\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n${steps}`, 'a.md'), { ...config, macros });
  assert.match(
    problems('  - assert: { user: u, path: balance, between: [1, 2] }\n')[0]!,
    /^step 2 assert .*: assert needs a path and a matcher: .* \(it has user, between\)$/,
  );
  assert.match(problems('  - assert: { path: balance, gte: 1, timeoutMs: soon }\n')[0]!, /timeoutMs is milliseconds .* not "soon"/);
  assert.match(problems('  - check: {}\n', { check: [{ assert: { path: 'balance', above: 1 } }] })[0]!, /assert needs .* \(it has above\)/);
  assert.deepEqual(
    problems('  - assert: { user: u, path: balance, gte: 1 }\n  - check: { t: 5 }\n', {
      check: [{ assert: { path: 'x', present: true, timeoutMs: '{{param.t}}' } }],
    }),
    [],
  );
});

test('app.see above and below check the order on screen of two elements, both in view', async () => {
  const el = (i: number, testId: string | undefined, text: string, y: number) => ({
    i,
    kind: 'text',
    ...(testId ? { testId } : {}),
    text,
    enabled: true,
    depth: 0,
    frame: { x: 0, y, w: 200, h: 20 },
  });
  const extra = [el(20, 'row-new', 'Coffee today', 300), el(21, undefined, 'Rent last week', 340), el(22, undefined, '1,200', 400)];
  const run = async (step: string) => {
    const { base } = fakeApp();
    const device = (await base.device()) as unknown as {
      server: { call: (method: string, params: never) => Promise<unknown> };
      screen: () => Promise<{ elements: unknown[] }>;
    };
    const listed = device.screen;
    const call = device.server.call;
    device.screen = async () => {
      const screen = await listed();
      return { ...screen, elements: [...screen.elements, ...extra] };
    };
    device.server.call = async (method, params) => {
      const asked = params as { testId?: string; text?: string };
      const own = method === 'find' && extra.find((e) => (asked.testId ? e.testId === asked.testId : e.text === asked.text));
      if (own) return own;
      return method === 'find' && asked.text === 'Nowhere' ? null : call(method, params);
    };
    return (await runCase(parseCase(`---\nid: o\n---\nsteps:\n  - ${step}\n`, 'o.md'), { base, config, fixtures })).steps[0]!;
  };
  const passes = [
    '{ testId: row-new, above: "Rent last week" }',
    '{ text: "Rent last week", below: "#row-new", above: "1,200" }',
    '{ target: "#row-new", above: "1,200" }',
  ];
  for (const value of passes) assert.equal((await run(`app.see: ${value}`)).error, undefined, value);
  assert.equal(
    (await run('app.see: { text: "Rent last week", above: "#row-new", timeoutMs: 50 }')).error,
    '"Rent last week" (y 340 to 360) is not above #row-new (y 300 to 320)',
  );
  assert.match(
    (await run('app.see: { testId: row-new, below: "Nowhere", timeoutMs: 50 }')).error!,
    /^not on screen: \{"text":"Nowhere"\}, which #row-new should be below: both have to be in view/,
  );
});

test('app.see refuses before the run an order it cannot check', () => {
  const problem = (value: string) => shapeProblems(parseCase(`---\nid: o\n---\nsteps:\n  - app.see: ${value}\n`, 'o.md'), config)[0];
  assert.match(problem('{ testId: a, above: 3 }')!, /app\.see above is the other element, "#testId" or the text it shows, not 3$/);
  assert.match(problem('{ route: Home, below: "#b" }')!, /app\.see below compares two elements: name the first/);
  assert.match(problem('{ testId: a, above: "#b", absent: true }')!, /does not go with absent/);
  assert.equal(problem('{ testId: a, above: "#b" }'), undefined);
});

test('a press on part of a text takes the row, not the accessible scroll view that reads every row as one text', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  const frame = { x: 0, y: 0, w: 390, h: 60 };
  const elements = [
    { i: 0, kind: 'scroll', testId: 'sheet', accessibilityLabel: 'Choose a walletMy wallet | BASE0x1f', frame, enabled: true, depth: 0 },
    { i: 1, kind: 'text', text: 'Choose a wallet', parent: 0, frame, enabled: true, depth: 1 },
    { i: 2, kind: 'button', accessibilityLabel: 'My wallet | BASE0x1f', parent: 0, frame, enabled: true, depth: 1 },
  ];
  const real = device.screen.bind(device);
  (device as unknown as { screen: unknown }).screen = async () => ({ ...(await real()), elements });
  const pressed: unknown[] = [];
  (device as unknown as { press: unknown }).press = async (target: unknown) => {
    pressed.push(target);
    return {};
  };
  const c = parseCase('---\nid: row\n---\nsteps:\n  - app.press: { target: "My wallet | BASE", contains: true }\n', 'row.md');
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps[0]?.error);
  assert.match(JSON.stringify(pressed), /"My wallet \| BASE0x1f"/);
  assert.doesNotMatch(JSON.stringify(pressed), /Choose a wallet/);
});

test('app.see with a testId and a text wants its whole text; contains: true takes part of it', async () => {
  const error = { i: 0, kind: 'text', testId: 'email-error', text: 'Enter your email', enabled: true, depth: 0, frame: { x: 0, y: 50, w: 200, h: 20 } };
  const screen = { route: 'SignIn', path: ['SignIn'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements: [error] };
  const device = {
    server: { connected: true, hello: { native: true }, call: async (method: string) => (method === 'find' ? error : null) },
    screen: async () => screen,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => ({ waitedMs: 0 }),
    idle: async () => ({ settled: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => device };
  const run = (step: string) => runCase(parseCase(`---\nid: e\n---\nsteps:\n  - ${step}\n`, 'e.md'), { base, config, fixtures });
  const part = await run('app.see: { testId: email-error, text: "Enter your", timeoutMs: 200 }');
  assert.equal(part.result, 'failed');
  assert.match(part.steps[0]!.error ?? '', /says "Enter your email", not "Enter your" \(a text matches the whole text; `contains: true` checks part of it\)/);
  assert.equal((await run('app.see: { testId: email-error, text: "enter your email" }')).result, 'passed');
  assert.equal((await run('app.see: { testId: email-error, text: "Enter your", contains: true }')).result, 'passed');
});

test('a wait’s anyOf takes route names as routes, and a timeout names what it waited for', async () => {
  const { base } = fakeApp();
  base.graph = () => ({ screens: { Login: {}, Welcome: {}, 'Profile.Main': {} } }) as never;
  const reached = parseCase('---\nid: r\n---\nsteps:\n  - app.wait: { anyOf: [Login, Profile.Main], timeoutMs: 300 }\n', 'r.md');
  assert.equal((await runCase(reached, { base, config, fixtures })).result, 'passed');
  const missed = parseCase('---\nid: m\n---\nsteps:\n  - app.wait: { anyOf: [Login, Welcome], timeoutMs: 300 }\n', 'm.md');
  const report = await runCase(missed, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.steps[0]!.error ?? '', /Timed out waiting for any of Login, Welcome \(on Profile\.Main\)/);
});

test('a wait’s anyOf takes dotted route names as routes before any route graph exists, and the screen on show counts as known', async () => {
  const { base } = fakeApp();
  base.graph = () => {
    throw new Error('No graph');
  };
  const dotted = parseCase('---\nid: d\n---\nsteps:\n  - app.wait: { anyOf: [Welcome.Start, Profile.Main], timeoutMs: 300 }\n', 'd.md');
  assert.equal((await runCase(dotted, { base, config, fixtures })).result, 'passed');
  const wait = find('wait')!;
  assert.deepEqual(
    argvFor(wait, { anyOf: ['Welcome.Start', 'Continue'] }, () => false),
    ['wait', '--anyOf', 'Welcome.Start', '--anyOf', '"Continue"'],
  );
});

test('a system view that relaunches the app sets the case’s mocks once more, not twice, and a rule its requests used is not called unmatched', async () => {
  const c = parseCase(
    '---\nid: mocked-pw\n---\nsteps:\n  - app.mock: { route: "GET /subjects/fiction.json", body: {} }\n  - app.call: { command: reset }\n  - app.press: "#refresh"\n',
    'mocked-pw.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  (device.server as unknown as { hello: unknown }).hello = { native: true, commands: ['reset'] };
  let system = false;
  let resets = 0;
  let rules: { method: string; path: string; hits: number }[] = [];
  let adds = 0;
  const command = device.command.bind(device);
  (device as unknown as { command: unknown }).command = async (name: string, params: { action?: string; method?: string; path?: string }) => {
    if (name === 'reset' && ++resets === 1) system = true;
    if (name === 'netmock' && params.action === 'add') {
      adds += 1;
      rules.push({ method: params.method ?? 'GET', path: params.path!, hits: 0 });
    }
    if (name === 'netmock' && params.action === 'clear') rules = [];
    if (name === 'netmock' && params.action === 'list') return { rules };
    return name === 'netmock' ? {} : command(name as never, params as never);
  };
  const screen = device.screen;
  device.screen = async () => ({ ...(await screen()), ...(system ? { system: { frame: { x: 0, y: 0, w: 390, h: 844 } } } : {}) });
  const press = device.press.bind(device);
  (device as unknown as { press: typeof press }).press = async (params) => {
    if (system) throw new Error('{"testId":"refresh"} is under a view the app did not draw (a system alert or prompt): another process draws it');
    // The app asks for the feed: the newest rule for it answers, as the agent's rules do.
    const last = rules.findLast((r) => r.path === '/subjects/fiction.json');
    if (last) last.hits += 1;
    return press(params);
  };
  (device as unknown as { relaunch: unknown }).relaunch = async () => {
    system = false;
    // A new process: no rules until they are given again.
    rules = [];
  };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join(' '));
  // Set by the case, then once by the relaunch: not a third time by the setup that runs again.
  assert.equal(adds, 2);
  assert.doesNotMatch((report.warnings ?? []).join('\n'), /never matched/);
});

test('cases.interruptions in the wrong shape is refused with the shape it takes; a see given as { testId } is taken', async () => {
  const { interruptionsProblem } = await import('../runner.js');
  assert.match(interruptionsProblem({ see: '#x', do: ['app.back'] }) ?? '', /^cases\.interruptions is a list/);
  assert.match(
    interruptionsProblem([{ see: { route: 'Consent' }, do: ['app.back'] }]) ?? '',
    /^cases\.interruptions\[0\]\.see is the target .*\{"route":"Consent"\} is not one/,
  );
  assert.match(interruptionsProblem([{ see: '#x' }]) ?? '', /\.do is the list of steps/);
  assert.equal(interruptionsProblem([{ see: { testId: 'consent' }, do: [{ 'app.press': '#accept' }], unless: 'consent' }]), undefined);
  // Given as an object, the target is found as it is.
  const { base, calls } = fakeApp();
  const c = parseCase('---\nid: i\n---\nsteps:\n  - app.wait: { what: "#refresh", timeoutMs: 200 }\n', 'i.md');
  const report = await runCase(c, { base, config: { ...config, interruptions: [{ see: { testId: 'refresh' }, do: ['app.back'] }] }, fixtures });
  assert.ok(
    calls.some((x) => x.method === 'find' && (x.params as { testId?: string }).testId === 'refresh'),
    JSON.stringify(report.steps),
  ); // `{ text, contains: true }`: any element holding the words gets the interruption's steps.
  const { base: other, calls: asked } = fakeApp();
  const held = await runCase(parseCase('---\nid: j\n---\nsteps:\n  - app.press: "#refresh"\n', 'j.md'), {
    base: other,
    config: { ...config, interruptions: [{ see: { text: 'hell', contains: true }, do: [{ 'app.press': '#refresh' }] }] },
    fixtures,
  });
  assert.equal(held.result, 'passed', JSON.stringify(held.steps));
  assert.equal(asked.filter((x) => x.method === 'press').length, 2, 'the interruption pressed, then the step');
});

test('a request check in an app with a native HTTP client says why it may see nothing', async () => {
  const { base } = fakeApp();
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-native-http-'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { '@acme/react-native-network-client': '1.9.0' } }));
  const c = parseCase('---\nid: ping\n---\nsteps:\n  - app.see: { request: "GET /api/ping", timeoutMs: 100 }\n', 'ping.md');
  const report = await runCase(c, { base: { ...base, root: app }, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(
    report.steps[0]!.error ?? '',
    /not requested since .*: GET \/api\/ping.* \(this app depends on @acme\/react-native-network-client, a native HTTP client: .*app\.mock answers them once cases\.nativeHttp gives the shape of the client's answer\)/,
  );
});

test('a request check that comes after its request says so, and does not blame a native HTTP client', async () => {
  const { base } = fakeApp();
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-native-http-'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { '@acme/react-native-network-client': '1.9.0' } }));
  const c = parseCase(
    '---\nid: late\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "GET /api/points", timeoutMs: 400 }\n  - app.requests: mark\n  - app.see: { request: "GET /api/points", timeoutMs: 100 }\n',
    'late.md',
  );
  const report = await runCase(c, { base: { ...base, root: app }, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(report.steps.at(-1)!.error ?? '', /^not requested since the mark: GET \/api\/points; GET \/api\/points answered 200 before the mark/);
  assert.doesNotMatch(report.steps.at(-1)!.error ?? '', /native HTTP client/);
});

test('a mock that matched a native HTTP client with no answer shape fails the step that ran, saying to set it', async () => {
  const { base } = fakeApp();
  const d = await base.device();
  (d.server as unknown as { hello: unknown }).hello = { platform: 'ios', native: true, commands: ['nativeHttp', 'netmock'] };
  const asked: unknown[] = [];
  let unshaped: { said: string }[] = [];
  const said =
    'lynkeus: app.mock matched ApiClient.get (GET https://api.test/api/saved), a native HTTP client, and Lynkeus does not know the shape of its answer: set cases.nativeHttp.ApiClient in lynkeus.config.json';
  Object.assign(d, {
    command: async (name: string, params: { action?: string; take?: boolean; shapes?: unknown }) => {
      if (name === 'nativeHttp') {
        asked.push(params);
        const out = { unshaped };
        if (params.take) unshaped = [];
        return out;
      }
      return name === 'netmock' && params.action === 'list' ? { rules: [] } : {};
    },
  });
  const press = d.press.bind(d);
  (d as unknown as { press: typeof press }).press = async (params) => {
    // The press opens the saved messages, and the app asks the client: the mock matches, and the shape is missing.
    unshaped = [{ said }];
    return press(params);
  };
  const c = parseCase('---\nid: saved\n---\nsteps:\n  - app.mock: { route: "GET /api/saved", body: { order: [] } }\n  - app.press: "#refresh"\n', 'saved.md');
  const shapes = { ApiClient: { status: 'code', ok: 'ok', headers: 'headers', body: 'data' } };
  const report = await runCase(c, { base, config: { ...config, nativeHttp: shapes }, fixtures });
  assert.equal(report.result, 'failed');
  assert.equal(report.steps[1]?.status, 'failed');
  assert.match(report.steps[1]?.error ?? '', /set cases\.nativeHttp\.ApiClient in lynkeus\.config\.json/);
  // The case began by telling the app the shapes it was given.
  assert.deepEqual(asked[0], { shapes });
});

// The trace a fake app's press moves on: the screens the press leads to, from seq 2.
const tracing = (device: Device, after: string[]) => {
  let pressed = false;
  const events = () => (pressed ? after.map((route, i) => ({ seq: i + 2, t: i, kind: 'route' as const, route, path: [route] })) : []);
  const press = device.press.bind(device);
  device.press = async (params) => {
    pressed = true;
    return press(params);
  };
  device.trace = async (since?: number) => {
    const all = events();
    return { last: all.at(-1)?.seq ?? 1, events: all.filter((e) => since === undefined || e.seq > since) };
  };
  return device;
};

test('a route wait that passed on a screen the app then left says so, once', async () => {
  // Card.Main opened and bounced back to Home.Main: the wait passed on the visit, the next check passed on Home.
  const c = parseCase(
    '---\nid: bounce\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Card.Main\n  - app.see: { text: "25 points" }\n  - app.see: { text: "25 points" }\n',
    'bounce.md',
  );
  const { base } = fakeApp();
  tracing(await base.device(), ['Card.Main', 'Home.Main']);
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  const said = (report.warnings ?? []).filter((w) => w.startsWith('app.wait Card.Main passed on a visit'));
  assert.equal(said.length, 1, JSON.stringify(report.warnings));
  assert.match(said[0]!, /the app was on Home\.Main, where the steps after the wait ran; `app\.see "route: Card\.Main"`/);
});

test('a check of a screen the app went to and left again says it was there', async () => {
  const c = parseCase(
    '---\nid: left\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Card.Main\n  - app.see: { route: Card.Main, timeoutMs: 50 }\n',
    'left.md',
  );
  const { base } = fakeApp();
  tracing(await base.device(), ['Card.Main', 'Home.Main']);
  const report = await runCase(c, { base, config, fixtures });
  assert.match(report.steps[2]!.error ?? '', /^on Profile\.Main, not Card\.Main: the app went to it and left again/);
});

test('a route wait on a screen that stays, or followed by a wait for the next screen, says nothing', async () => {
  const stays = parseCase('---\nid: stays\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Card.Main\n  - app.see: { text: "25 points" }\n', 'stays.md');
  const first = fakeApp();
  tracing(await first.base.device(), ['Card.Main']);
  assert.equal((await runCase(stays, { base: first.base, config, fixtures })).warnings, undefined);
  const splash = parseCase('---\nid: splash\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Splash\n  - app.wait: Home.Main\n', 'splash.md');
  const second = fakeApp();
  tracing(await second.base.device(), ['Splash', 'Home.Main']);
  assert.equal((await runCase(splash, { base: second.base, config, fixtures })).warnings, undefined);
});

test('an app that leaves mid-case names the crash its host logged and what FastSim needs in nativeMocks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-crash-'));
  const hostLog = path.join(dir, '9100.err');
  fs.writeFileSync(hostLog, '[js] an earlier case\n');
  const { base } = fakeApp();
  const device = await base.device();
  device.press = async () => {
    fs.appendFileSync(
      hostLog,
      '[FastSim: CameraDevices.getConstants() answered nothing]\nProcessedError {\n  .message = "TypeError: Cannot read property \'back\' of undefined"\n  .methodName = "useCameraDevice"\n  .isFatal 1\n}\n',
    );
    throw new Error('App disconnected mid-call: the app is gone (crashed or closed)');
  };
  const report = await runCase(parseCase('---\nid: camera\n---\nsteps:\n  - app.press: "#refresh"\n', 'camera.md'), { base, config, fixtures, hostLog });
  assert.equal(report.result, 'failed');
  const error = report.steps.find((s) => s.status === 'failed')?.error ?? '';
  assert.match(error, /the app's JavaScript crashed: TypeError: Cannot read property 'back' of undefined \(at useCameraDevice\)/);
  assert.match(error, /FastSim had no constants for CameraDevices: give them in cases\.nativeMocks, as "CameraDevices\.NAME"/);
  assert.match(error, /9100\.err/);
});

test('a press whose control arrives just after its wait ran out looks once more and presses it, said; one given a timeoutMs fails', async () => {
  const run = async (step: string) => {
    const { base } = fakeApp();
    const device = await base.device();
    let presses = 0;
    // A loaded host draws the control a moment after the press gave up on it.
    device.press = async (target) => {
      presses += 1;
      if (presses === 1) throw new Error('No element matches {"testId":"refresh"}');
      return { x: 1, y: 1, mode: 'native', target } as never;
    };
    const result = await runCase(parseCase(`---\nid: late\n---\nsteps:\n  - app.press: ${step}\n`, 'late.md'), { base, config, fixtures });
    return { result, presses };
  };
  const late = await run('"#refresh"');
  assert.equal(late.result.result, 'passed', JSON.stringify(late.result.steps));
  assert.equal(late.presses, 2);
  assert.match((late.result.warnings ?? []).join('\n'), /app\.press #refresh arrived only after the press's wait ran out/);
  const bounded = await run('{ testId: refresh, timeoutMs: 1000 }');
  assert.equal(bounded.result.result, 'failed');
  assert.equal(bounded.presses, 1);
});

test('a warning a case gives twice in the same words is said once', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  let presses = 0;
  device.press = async (target) => {
    presses += 1;
    if (presses % 2 === 1) throw new Error('No element matches {"testId":"refresh"}');
    return { x: 1, y: 1, mode: 'native', target } as never;
  };
  const report = await runCase(parseCase('---\nid: twice\n---\nsteps:\n  - app.press: "#refresh"\n  - app.press: "#refresh"\n', 'twice.md'), {
    base,
    config,
    fixtures,
  });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.equal(presses, 4);
  assert.equal(report.warnings?.filter((w) => w.includes("arrived only after the press's wait")).length, 1);
});

test('a press whose target left because the app already reached where it leads passes, said; otherwise it says where the app went', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-press-left-'));
  fs.mkdirSync(path.join(dir, '.lynkeus'));
  fs.writeFileSync(
    path.join(dir, '.lynkeus', 'edges.jsonl'),
    `${JSON.stringify({ from: 'Profile.Main', to: 'TV.Main', via: 'refresh', seen: 2, last: '2026-12-06' })}\n`,
  );
  const c = parseCase('---\nid: tv\n---\nsteps:\n  - app.press: "#refresh"\n', 'tv.md');
  const run = async (to: string) => {
    const { base } = fakeApp();
    const device = await base.device();
    let moved = false;
    device.trace = async (since?: number) => {
      const all = moved ? [{ seq: 2, t: 0, kind: 'route' as const, route: to, path: [to] }] : [];
      return { last: all.at(-1)?.seq ?? 1, events: all.filter((e) => since === undefined || e.seq > since) };
    };
    // The scroll toward it landed as a tap: the app is on the next screen before the press finds its target.
    device.press = async () => {
      moved = true;
      throw new Error('No element matches {"testId":"refresh"}');
    };
    return runCase(c, { base: { ...base, root: dir }, config, fixtures });
  };
  const landed = await run('TV.Main');
  assert.equal(landed.result, 'passed', JSON.stringify(landed.steps));
  assert.match((landed.warnings ?? []).join('\n'), /app\.press #refresh: the app reached TV\.Main, where #refresh leads, before the press touched it/);
  const elsewhere = await run('Home.Main');
  assert.equal(elsewhere.result, 'failed');
  assert.match(
    elsewhere.steps[0]!.error ?? '',
    /No element matches \{"testId":"refresh"\}: the app went to Home\.Main during this step, before the press touched it/,
  );
});

test('a press whose target is taller than the window, its centre in it, is pressed without a scroll toward it', async () => {
  const { base, calls } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true };
  // A full-width card scaled past the screen: cut at the top and wider than the window, its centre on screen.
  const card = { i: 0, kind: 'button', testId: 'refresh', enabled: true, depth: 0, frame: { x: -300, y: -170, w: 1000, h: 900 } };
  device.server.call = async (method: string, params: unknown) => {
    calls.push({ method, params });
    return method === 'find' ? card : null;
  };
  const shown = await device.screen();
  device.screen = async () => ({ ...shown, elements: [card as never] });
  const report = await runCase(parseCase('---\nid: card\n---\nsteps:\n  - app.press: "#refresh"\n', 'card.md'), { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.equal(calls.filter((c) => c.method === 'swipe').length, 0);
  assert.equal(calls.filter((c) => c.method === 'press').length, 1);
});

test('a press whose target a touch before it landed on, sending the app on, passes and says so', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  let moved = false;
  device.trace = async (since?: number) => {
    const all = moved
      ? [
          { seq: 2, t: 0, kind: 'touch' as const, x: 200, y: 540, testId: 'refresh', moved: 110 },
          { seq: 3, t: 0, kind: 'route' as const, route: 'TV.Main', path: ['TV.Main'] },
        ]
      : [];
    return { last: all.at(-1)?.seq ?? 1, events: all.filter((e) => since === undefined || e.seq > since) };
  };
  device.press = async () => {
    moved = true;
    throw new Error('No element matches {"testId":"refresh"}');
  };
  const report = await runCase(parseCase('---\nid: touched\n---\nsteps:\n  - app.press: "#refresh"\n', 'touched.md'), { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.match(
    (report.warnings ?? []).join('\n'),
    /app\.press #refresh: a touch before the press \(a scroll toward it\) landed on #refresh, and the app went to TV\.Main/,
  );
});

test('a request wait reads * as one path segment, ** as any number, and ^ as a regular expression', () => {
  assert.equal(pathMatches('/api/v3/cards/42/limits', '/api/v3/cards/*/limits'), true);
  assert.equal(pathMatches('/api/v3/cards/42', '/api/v3/cards/*'), true);
  assert.equal(pathMatches('/api/v3/cards/42/limits', '/api/v3/cards/*'), false);
  assert.equal(pathMatches('/api/v3/cards/42/limits', '/api/v3/**'), true);
  assert.equal(pathMatches('/api/v3/users/7/follows', '^/api/v3/users/\\d+/follows$'), true);
  assert.equal(pathMatches('/api/v3/user', '/v3/user'), true);
  assert.equal(pathMatches('/api/v3/user.json', '/v3/user*json'), true);
});

test('a failure on a host with no network names the unanswered third-party calls in one line, not among the requests', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  (device as unknown as { server: { hello: unknown } }).server.hello = { native: true, commands: ['clock'] };
  device.trace = async () =>
    ({
      last: 4,
      events: [
        { seq: 1, t: 0, kind: 'request', method: 'GET', url: 'http://localhost:3000/api/points', status: 200 },
        { seq: 2, t: 0, kind: 'request', method: 'GET', url: 'https://auth.sdk.example/api/v1/apps/1' },
        { seq: 3, t: 0, kind: 'request', method: 'POST', url: 'https://events.sdk.example/batch' },
        { seq: 4, t: 0, kind: 'request', method: 'GET', url: 'http://localhost:3000/api/me' },
      ],
    }) as never;
  const report = await runCase(parseCase('---\nid: offline\n---\nsteps:\n  - app.see: { text: "Nowhere", timeoutMs: 50 }\n', 'offline.md'), {
    base,
    config,
    fixtures,
  });
  assert.equal(report.result, 'failed');
  assert.deepEqual(report.evidence?.requests, [
    '200 GET http://localhost:3000/api/points',
    '… GET http://localhost:3000/api/me',
    '2 request(s) off this machine got no answer, as this host has no network: auth.sdk.example, events.sdk.example',
  ]);
});

test('app.notification opens a notification in the running app: each library hears its event', async () => {
  const c = parseCase(
    '---\nid: push\n---\nsteps:\n  - app.notification: { title: "Your reward", data: { action: "reward", amount: 5 } }\n  - app.see: { text: "Hello" }\n',
    'push.md',
  );
  const { base } = fakeApp();
  const device = await base.device();
  const sent: { name: string; params: unknown }[] = [];
  (device as unknown as { command: unknown }).command = async (name: string, params: unknown) => {
    sent.push({ name, params });
    return { delivered: ['@react-native-firebase/messaging'] };
  };
  assert.equal((await runCase(c, { base, config, fixtures })).result, 'passed');
  const open = sent.find((s) => s.name === 'notificationOpen')!.params as { emits: { event: string; payload: { data?: unknown } }[] };
  const firebase = open.emits.find((e) => e.event === 'rnfb_messaging_notification_opened')!;
  // FCM carries data as text.
  assert.deepEqual(firebase.payload.data, { action: 'reward', amount: '5' });
});

test('app.notification with cold launches the app from the notification: the host keeps it, and one started again gets it in its environment', async () => {
  const c = parseCase('---\nid: push-cold\n---\nsteps:\n  - app.notification: { cold: true, data: { action: "reward" }, url: "myapp://reward" }\n', 'cold.md');
  const { base } = fakeApp();
  const device = await base.device();
  const sent: string[] = [];
  (device as unknown as { command: unknown }).command = async (name: string) => {
    sent.push(name);
    return {};
  };
  let env: Record<string, string> | undefined;
  const report = await runCase(c, {
    base,
    config,
    fixtures,
    relaunch: async (given) => {
      env = given;
    },
  });
  assert.equal(report.result, 'passed', report.steps[0]?.error);
  assert.ok(sent.includes('notificationLaunch'));
  const launch = JSON.parse(env!.LYNKEUS_LAUNCH_NOTIFICATION!) as { answers: Record<string, { result: { data?: unknown } }>; url?: string };
  assert.deepEqual(launch.answers['RNFBMessagingModule.getInitialNotification']!.result.data, { action: 'reward' });
  assert.equal(launch.url, 'myapp://reward');
});

test('app.notification with cold is unsupported on a phone, which opens an app from a notification only when a person taps one', async () => {
  const c = parseCase('---\nid: push-phone\n---\nsteps:\n  - app.notification: { cold: true, data: { a: "b" } }\n', 'phone.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device.server as unknown as { hello: unknown }).hello = { native: true, commands: [] };
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'unsupported');
  assert.match(report.steps[0]!.error!, /launch from a notification \(a Simulator, emulator or phone/);
});

test('app.see value checks what a field holds: by its target, or any field, exactly or with contains, and empty', async () => {
  const withFields = async () => {
    const { base } = fakeApp();
    const device = (await base.device()) as unknown as {
      server: { call: (method: string, params: { testId?: string }) => Promise<unknown> };
      screen: () => Promise<{ elements: unknown[] }>;
    };
    const listed = device.screen;
    const fields = [
      { i: 5, kind: 'input', testId: 'email', value: 'ana@example.com', enabled: true, depth: 0, frame: { x: 0, y: 100, w: 300, h: 40 } },
      { i: 6, kind: 'input', testId: 'message', placeholder: 'Write', enabled: true, depth: 0, frame: { x: 0, y: 150, w: 300, h: 40 } },
    ];
    device.screen = async () => {
      const screen = await listed();
      screen.elements.push(...fields);
      return screen;
    };
    device.server.call = async (method, params) =>
      method === 'find' ? ((await device.screen()).elements.find((e) => (e as { testId?: string }).testId === params.testId) ?? null) : null;
    return base;
  };
  const run = async (step: string) => runCase(parseCase(`---\nid: v\n---\nsteps:\n  - ${step}\n`, 'v.md'), { base: await withFields(), config, fixtures });
  assert.equal((await run('app.see: { testId: email, value: "ana@example.com" }')).result, 'passed');
  assert.equal((await run('app.see: { testId: message, value: "" }')).result, 'passed');
  assert.equal((await run('app.see: { value: "ana@example.com" }')).result, 'passed');
  assert.equal((await run('app.see: { testId: email, value: "@example", contains: true }')).result, 'passed');
  const wrong = await run('app.see: { testId: email, value: "bob@example.com", timeoutMs: 200 }');
  assert.equal(wrong.result, 'failed');
  assert.match(wrong.steps[0]!.error ?? '', /\{"testId":"email"\} holds "ana@example\.com", not "bob@example\.com"/);
  const none = await run('app.see: { value: "zzz", timeoutMs: 200 }');
  assert.match(none.steps[0]!.error ?? '', /no field holds "zzz" \(#email holds "ana@example\.com", #message holds nothing\)/);
  const label = await run('app.see: { testId: refresh, value: "x", timeoutMs: 200 }');
  assert.match(label.steps[0]!.error ?? '', /is no field \(it is a button\)/);
});

test('a case calling a command the app never registers fails in a dry run at that step, and in a run before its first step', async () => {
  const { execFileSync } = await import('node:child_process');
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-unregistered-'));
  try {
    fs.writeFileSync(path.join(app, 'qa.ts'), "qa.register('seedUser', async () => ({}))\n");
    execFileSync('git', ['init', '-q'], { cwd: app });
    execFileSync('git', ['add', '.'], { cwd: app });
    const { base, calls } = fakeApp();
    const here = { ...base, root: app };
    const c = parseCase('---\nid: u\n---\nsteps:\n  - app.press: "#refresh"\n  - app.call: { command: storage }\n', 'u.md');
    const dry = await runCase(c, { base: here, config, fixtures, dry: true });
    assert.deepEqual(
      dry.steps.map((st) => st.status),
      ['passed', 'failed'],
    );
    assert.match(dry.steps[1]!.error ?? '', /^the app registers no command storage \(its source registers seedUser/);
    const ran = await runCase(c, { base: here, config, fixtures });
    assert.equal(ran.result, 'failed');
    assert.match(ran.steps[0]!.error ?? '', /the app registers no command storage/);
    assert.ok(!calls.some((call) => call.method === 'press'), 'no step ran');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test("app.call stores that expects a store field runs: the agent's list of names says how to read one, an app's own stores answers", async () => {
  const { base } = fakeApp();
  const c = parseCase(
    '---\nid: s\n---\nsteps:\n  - app.call: { command: stores, expect: { session.loggedIn: false } }\n  - app.call: { command: stores, params: { name: session }, expect: { loggedIn: false } }\n',
    's.md',
  );
  const dry = await runCase(c, { base, config, fixtures, dry: true });
  assert.deepEqual(
    dry.steps.map((st) => st.status),
    ['passed', 'passed'],
  );
  const device = base.device as unknown as () => Promise<{ command: (name: string) => Promise<unknown> }>;
  const d = await device();
  const one = '---\nid: s\n---\nsteps:\n  - app.call: { command: stores, expect: { session.loggedIn: false }, timeoutMs: 1 }\n';
  d.command = async (name: string) => (name === 'stores' ? { stores: [] } : {});
  const listed = await runCase(parseCase(one, 's.md'), { base, config, fixtures });
  assert.match(
    listed.steps[0]!.error ?? '',
    /session\.loggedIn is undefined, expected false; stores without params: \{ name \}.*it observes none: read one with params: \{ name: <store> \}/,
  );
  d.command = async (name: string) => (name === 'stores' ? { session: { loggedIn: false } } : {});
  const own = await runCase(parseCase(one, 's.md'), { base, config, fixtures });
  assert.equal(own.result, 'passed');
  d.command = async (name: string) => (name === 'stores' ? { session: { loggedIn: true } } : {});
  const wrong = await runCase(parseCase(one, 's.md'), { base, config, fixtures });
  assert.match(wrong.steps[0]!.error ?? '', /session\.loggedIn is true, expected false$/);
});

test('app.see checks a control is enabled or disabled, and refuses props without an event instead of passing', async () => {
  const loose = parseCase('---\nid: loose\n---\nsteps:\n  - app.see: { testId: refresh, props: { disabled: true } }\n', 'loose.md');
  const { base } = fakeApp();
  const refused = await runCase(loose, { base, config, fixtures });
  assert.equal(refused.result, 'failed');
  assert.match(refused.steps[0]!.error!, /^app\.see props checks an analytics event's properties and needs event/);
  assert.match(refused.steps[0]!.error!, /enabled: false/);
  const state = parseCase(
    '---\nid: state\n---\nsteps:\n  - app.see: { testId: refresh, enabled: true }\n  - app.see: { testId: refresh, enabled: false, timeoutMs: 200 }\n',
    'state.md',
  );
  const report = await runCase(state, { base, config, fixtures });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'failed'],
  );
  assert.match(report.steps[1]!.error!, /"#refresh"|refresh.* is enabled, not disabled/);
});

test('a press waits for a busy screen to land its requests, and one that still came while it loaded and changed nothing is said', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  let busyLooks = 3;
  const screen = device.screen.bind(device);
  device.screen = async () => ({ ...(await screen()), busy: busyLooks-- > 0 });
  const sent = device.requests.bind(device);
  device.requests = async () => ({ ...(await sent()), inFlight: busyLooks > 0 ? 1 : 0 });
  const c = parseCase('---\nid: busy\n---\nsteps:\n  - app.press: "#refresh"\n', 'busy.md');
  const landed = await runCase(c, { base, config, fixtures });
  assert.equal(landed.result, 'passed');
  assert.ok(busyLooks < 0, 'the press waited for the screen to go quiet');
  assert.ok(!landed.warnings?.some((w) => w.includes('still loaded')), `${landed.warnings}`);

  const inert = fakeApp();
  const d = await inert.base.device();
  const look = d.screen.bind(d);
  d.screen = async () => ({ ...(await look()), busy: true, elements: (await look()).elements.map((e) => (e.kind === 'text' ? { ...e, text: 'Hello' } : e)) });
  d.press = async () => ({ x: 0, y: 0, mode: 'native' }) as never;
  const inFlight = d.requests.bind(d);
  d.requests = async () => ({ ...(await inFlight()), inFlight: 2 });
  const report = await runCase(c, { base: inert.base, config, fixtures });
  assert.equal(report.result, 'passed');
  assert.ok(
    report.warnings?.some((w) => /app\.press #refresh came while the screen still loaded .* and changed nothing/.test(w)),
    `${report.warnings}`,
  );
});

test('app.press with a target and a text presses that text inside the target', async () => {
  const { base, calls } = fakeApp();
  const device = await base.device();
  const button = { i: 0, kind: 'button', testId: 'refresh', text: 'Refresh', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 100, h: 40 } };
  (device.server as unknown as { call: (m: string, p: unknown) => Promise<unknown> }).call = async (method, params) => {
    calls.push({ method, params });
    return method === 'find' ? button : null;
  };
  const c = parseCase('---\nid: scoped\n---\nsteps:\n  - app.press: { target: "#refresh", text: "Refresh" }\n', 'scoped.md');
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps[0]!.error);
  const { text, within } = calls.find((x) => x.method === 'press')!.params as { text?: string; within?: unknown };
  assert.deepEqual({ text, within }, { text: 'Refresh', within: { testId: 'refresh' } });
});

test('app.see, app.wait and app.press read the same row for a testID and a text', async () => {
  const at = (i: number) => ({ enabled: true, depth: 0, frame: { x: 0, y: i * 40, w: 300, h: 40 } });
  const rows = [
    { i: 0, kind: 'button', testId: 'token-1', text: 'Apple', ...at(0) },
    { i: 1, kind: 'button', testId: 'token-2', ...at(1) },
    { i: 2, kind: 'text', text: 'Invesco QQQ', parent: 1, ...at(1) },
    { i: 3, kind: 'button', testId: 'row', text: 'Rent', ...at(3) },
    { i: 4, kind: 'button', testId: 'row', text: 'Coffee', ...at(4) },
  ];
  const { base, calls } = fakeApp();
  const device = await base.device();
  const screen = device.screen.bind(device);
  device.screen = async () => ({ ...(await screen()), elements: rows }) as never;
  (device.server as unknown as { call: (m: string, p: unknown) => Promise<unknown> }).call = async (method, params) => {
    calls.push({ method, params });
    // As the app resolves it: a bare testID several rows carry is the last of them.
    const { testId, nth } = params as { testId?: string; nth?: number };
    const twins = rows.filter((r) => 'testId' in r && r.testId === testId);
    return method === 'find' ? (twins.at(nth ?? -1) ?? rows[1]) : null;
  };
  const run = (step: string) => runCase(parseCase(`---\nid: rows\n---\nsteps:\n  - ${step}\n`, 'rows.md'), { base, config, fixtures });
  const pressed = () => (calls.findLast((x) => x.method === 'press')!.params as { within?: unknown }).within;

  for (const verb of ['see', 'wait', 'press']) {
    for (const [target, within] of [
      ['{ testId: "token-", text: "Invesco QQQ", contains: true, timeoutMs: 300 }', { testId: 'token-2' }],
      ['{ testId: "token-", text: "invesco", contains: true, timeoutMs: 300 }', { testId: 'token-2' }],
      ['{ testId: row, text: Coffee, timeoutMs: 300 }', { testId: 'row', nth: 1 }],
      // Numbered too: a bare `#row` is the last of them to the app.
      ['{ testId: row, text: Rent, timeoutMs: 300 }', { testId: 'row', nth: 0 }],
      ['{ testId: ro, text: Rent, contains: true, timeoutMs: 300 }', { testId: 'row', nth: 0 }],
    ] as const) {
      const report = await run(`app.${verb}: ${target}`);
      assert.equal(report.result, 'passed', `app.${verb} ${target}: ${report.steps[0]!.error}`);
      if (verb === 'press') assert.deepEqual(pressed(), within);
    }
    const absent = await run(`app.${verb}: { testId: "token-", text: "Tesla", contains: true, timeoutMs: 100 }`);
    assert.equal(absent.result, 'failed', verb);
  }
  assert.match(
    (await run('app.press: { testId: "token-", text: Tesla, contains: true, timeoutMs: 100 }')).steps[0]!.error ?? '',
    /No element whose testID holds "token-" says "Tesla"/,
  );
  assert.match(
    (await run('app.press: { testId: "coin-", text: Tesla, contains: true, timeoutMs: 100 }')).steps[0]!.error ?? '',
    /No element's testID holds "coin-"/,
  );
});

test('a search swipe starts beside the controls, and a see whose search left the screen stops there and says so', async () => {
  const { clearColumn } = await import('../runner.js');
  const tile = { i: 0, kind: 'button' as const, testId: 'tile', enabled: true, depth: 0, frame: { x: 0, y: 500, w: 300, h: 200 } };
  assert.equal(clearColumn({ window: { w: 390, h: 844 }, elements: [tile] }, 633, 253), 359);
  assert.equal(clearColumn({ window: { w: 390, h: 844 }, elements: [] }, 633, 253), 195);

  const { base, calls } = fakeApp();
  const device = await base.device();
  (device.server as unknown as { hello: object }).hello = { native: true };
  let route = 'Services.Apps';
  const screen = device.screen.bind(device);
  device.screen = async () => ({ ...(await screen()), route, path: [route] });
  const call = device.server.call.bind(device.server);
  (device.server as unknown as { call: (m: string, p: unknown) => Promise<unknown> }).call = async (method, params) => {
    if (method === 'swipe') route = 'TV.Main';
    return call(method, params as never);
  };
  const c = parseCase('---\nid: away\n---\nsteps:\n  - app.see: { testId: nowhere, timeoutMs: 3000 }\n', 'away.md');
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(
    report.steps[0]!.error!,
    /^not on screen: .*: scrolling to look for it left Services\.Apps \(`scroll: false` keeps the step on it: .*\); now on TV\.Main, so the search stopped there$/,
  );
  assert.equal(calls.filter((x) => x.method === 'swipe').length, 1);
});

test('a target written as an object is read as the keys it holds; one holding anything else is refused with the string it means', async () => {
  const c = parseCase(
    '---\nid: obj\n---\nsteps:\n  - app.wait: { target: { text: Perpetuals } }\n  - app.press: { target: { testId: buy } }\n  - app.see: { what: { label: x } }\n  - app.type: { target: { testId: email }, text: a@b.co }\n',
    'obj.md',
  );
  const { base } = fakeApp();
  const dry = await runCase(c, { base, config, fixtures, dry: true, continue: true });
  assert.deepEqual(
    dry.steps.map((s) => s.error),
    [undefined, undefined, 'app.see what is a string, not an object ({"label":"x"}): write what: "#testId" or the text it shows', undefined],
  );
  assert.deepEqual(hoistTarget('wait', { target: { text: 'Perpetuals', contains: true }, timeoutMs: 500 }), {
    text: 'Perpetuals',
    contains: true,
    timeoutMs: 500,
  });
  assert.deepEqual(hoistTarget('press', { target: { testId: 'buy' } }), { testId: 'buy' });
  assert.deepEqual(hoistTarget('type', { target: { testId: 'email' }, text: 'a@b.co' }), { text: 'a@b.co', target: '#email' });
  assert.deepEqual(hoistTarget('swipe', { target: { text: 'Card' }, direction: 'left' }), { direction: 'left', target: '"Card"' });
});

test('assert takes contains as app.see does, for includes, and names every matcher when it has none', async () => {
  const c = parseCase(
    '---\nid: words\n---\nsetup:\n  - create_user: { as: u, name: "Ana Lima" }\nsteps:\n  - assert: { user: u, path: name, contains: "Lima" }\n  - assert: { user: u, path: name, contains: "Silva" }\n  - assert: { user: u, path: name, has: "Ana" }\n',
    'words.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures, continue: true });
  assert.deepEqual(
    report.steps.map((s) => s.status),
    ['passed', 'passed', 'failed', 'failed'],
  );
  assert.equal(report.steps[2]!.error, 'name is "Ana Lima"');
  assert.match(
    report.steps[3]!.error!,
    /^assert needs a path and a matcher: equals, includes \(or contains\), gte, lte, near, matches, present or absent \(it has user, has\)$/,
  );
});

test('assert with timeoutMs reads the backend again until the value holds, and says how often it read when it never does', async () => {
  // A backend that books a credit a moment after the app says it is done: the third read has it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-assert-poll-'));
  fs.writeFileSync(
    path.join(dir, 'slow.mjs'),
    `import readline from 'node:readline';
let reads = 0;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { command } = JSON.parse(line);
  if (command === 'lynkeus.describe') { console.log(JSON.stringify({ commands: ['inspect'] })); continue; }
  reads += 1;
  console.log(JSON.stringify({ ok: true, balance: reads >= 3 ? 125 : 100 }));
}
`,
  );
  const slow = new Fixtures({ command: 'node slow.mjs' }, dir);
  after(() => slow.close());
  const c = parseCase(
    '---\nid: credited\n---\nsteps:\n  - assert: { path: balance, near: 125, timeoutMs: 3000 }\n  - assert: { path: balance, equals: 0, timeoutMs: 600 }\n',
    'credited.md',
  );
  const { base } = fakeApp();
  const report = await runCase(c, { base, config, fixtures: slow, continue: true });
  assert.equal(report.steps[0]!.status, 'passed', report.steps[0]!.error);
  assert.equal(report.steps[1]!.status, 'failed');
  assert.match(report.steps[1]!.error!, /^balance is 125 \(read \d+ times in 600 ms\)$/);
});

test('a text of anyOf that matched only part of a label passes with a warning, as a press on part of one does', async () => {
  // "Google" ended the wait on "Link Google", a screen before the one the case meant.
  const c = parseCase('---\nid: linked\n---\nsteps:\n  - app.wait: { anyOf: ["Google", "Apple"] }\n  - app.wait: { anyOf: ["Hello"] }\n', 'linked.md');
  const { base } = fakeApp();
  const device = await base.device();
  device.waitFor = async (params) => ({ waitedMs: 0, matched: params.anyOf?.[0] });
  const call = device.server.call;
  // The whole label "Hello" is no part match; "Link Google" holds "Google" only in part.
  device.server.call = (async (method: string, params: { text?: string }) => {
    if (method === 'find' && params.text)
      return { i: 3, kind: 'button', text: params.text === 'Hello' ? 'Hello' : 'Link Google', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 10, h: 10 } };
    return call(method, params as never);
  }) as typeof device.server.call;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed');
  assert.deepEqual(report.warnings, [
    'app.wait anyOf "Google" matched only part of "Link Google" (button): if that is not the one, write its whole label or its testID',
  ]);
});

test('app.see on a testID several elements carry reads one in view, not one find answered from outside it', async () => {
  const like = (i: number, text: string, y: number) => ({
    i,
    kind: 'button',
    testId: 'like',
    text,
    enabled: true,
    depth: 0,
    frame: { x: 0, y, w: 200, h: 20 },
  });
  // The first in the tree is scrolled above the window; the one a person sees says 1¢.
  const elements = [like(0, '', -400), like(1, '1¢', 300)];
  const device = {
    server: {
      connected: true,
      hello: { native: true },
      call: async (method: string, params: { testId?: string; nth?: number }) =>
        method === 'find' ? (elements.filter((e) => e.testId === params.testId)[params.nth ?? 0] ?? null) : null,
    },
    screen: async () => ({ route: 'Feed', path: ['Feed'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => ({ waitedMs: 0 }),
    idle: async () => ({ settled: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => device };
  const report = await runCase(parseCase('---\nid: likes\n---\nsteps:\n  - app.see: { testId: like, text: "1¢", scroll: false }\n', 'likes.md'), {
    base,
    config,
    fixtures,
  });
  assert.equal(report.result, 'passed', report.steps[0]!.error);
  // The one in view says the text: read, with nothing to warn about.
  assert.equal(report.warnings, undefined);
  // Nothing to tell them apart by: the first in view is read, and named.
  const state = await runCase(parseCase('---\nid: likes\n---\nsteps:\n  - app.see: { testId: like, enabled: true, scroll: false }\n', 'likes.md'), {
    base,
    config,
    fixtures,
  });
  assert.deepEqual(state.warnings, [
    'app.see #like: 2 elements carry this testID and the check read the first in view (nth: 1); `nth` picks another (nth: 1 is the second)',
  ]);
});

test('a press that did nothing before a route wait that times out is pressed once more, with a warning', async () => {
  const c = parseCase('---\nid: lost\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Card.Intro\n', 'lost.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  device.trace = (async () => ({ last: 0, events: [] })) as never;
  device.waitFor = (async (p: { route?: string }) => {
    if (p.route && calls.filter((x) => x.method === 'press').length < 2) throw new Error('Timed out waiting for Card.Intro  (on Home.Main)');
    return { waitedMs: 0 };
  }) as never;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.equal(calls.filter((x) => x.method === 'press').length, 2);
  assert.match((report.warnings ?? []).join('\n'), /app\.press #refresh \(step 1\) was lost: .*pressed once more and then reached Card\.Intro/);
  // A press that went somewhere is not pressed again.
  const other = fakeApp();
  const went = await other.base.device();
  went.trace = (async () => ({ last: 3, events: [{ seq: 3, t: 0, kind: 'route', route: 'Other' }] })) as never;
  went.waitFor = (async (p: { route?: string }) => {
    if (p.route) throw new Error('Timed out waiting for Card.Intro  (on Other)');
    return { waitedMs: 0 };
  }) as never;
  const moved = await runCase(c, { base: other.base, config, fixtures });
  assert.equal(moved.result, 'failed');
  assert.equal(other.calls.filter((x) => x.method === 'press').length, 1);
});

test('a press is not sent again when the app sent so much after it that its own request may have left the log', async () => {
  const c = parseCase('---\nid: busy\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Card.Intro\n', 'busy.md');
  const { base, calls, requests } = fakeApp();
  const device = await base.device();
  device.trace = (async () => ({ last: 0, events: [] })) as never;
  device.waitFor = (async (p: { route?: string }) => {
    if (!p.route) return { waitedMs: 0 };
    for (let i = 0; i < 200; i += 1) requests.push({ id: requests.length + 1, method: 'GET', url: 'http://x/api/home', status: 200, startedAt: Date.now() });
    throw new Error('Timed out waiting for Card.Intro  (on Home.Main)');
  }) as never;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.equal(calls.filter((x) => x.method === 'press').length, 1);
  assert.doesNotMatch(report.steps[1]!.error ?? '', /sent no request/);
});

test('a press sent again that the server refused is said so, not that it sent nothing either', async () => {
  const c = parseCase('---\nid: refused\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Card.Intro\n', 'refused.md');
  const { base, calls, requests } = fakeApp();
  const device = await base.device();
  device.trace = (async () => ({ last: 0, events: [] })) as never;
  device.press = (async (params: never) => {
    calls.push({ method: 'press', params });
    if (calls.filter((x) => x.method === 'press').length === 2)
      requests.push({ id: requests.length + 1, method: 'POST', url: 'http://x/api/loans', status: 422, startedAt: Date.now() });
    return { x: 0, y: 0, mode: 'native' };
  }) as never;
  device.waitFor = (async (p: { route?: string }) => {
    if (p.route) throw new Error('Timed out waiting for Card.Intro  (on Home.Main)');
    return { waitedMs: 0 };
  }) as never;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  const error = report.steps[1]!.error ?? '';
  assert.match(error, /was lost .*pressed once more it sent POST http:\/\/x\/api\/loans, answered 422, without leading to Card\.Intro/);
  assert.doesNotMatch(error, /did not either/);
});

test('a press that turned an intro to its next card, without the screen asked for, is said to have moved it on', async () => {
  const c = parseCase('---\nid: intro\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: Card.Intro\n', 'intro.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  device.trace = (async () => ({ last: 0, events: [] })) as never;
  const read = device.screen;
  device.screen = (async () => {
    const screen = await read();
    const card = {
      i: 90,
      kind: 'text',
      text: ['Trade with friends', 'Join a club', 'Get paid'][calls.filter((x) => x.method === 'press').length],
      enabled: true,
      depth: 0,
      frame: { x: 0, y: 0, w: 100, h: 20 },
    };
    return { ...screen, elements: [screen.elements[0]!, card] };
  }) as never;
  device.waitFor = (async (p: { route?: string }) => {
    if (p.route) throw new Error('Timed out waiting for Card.Intro  (on Intro.Main)');
    return { waitedMs: 0 };
  }) as never;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'failed');
  assert.match(
    report.steps[1]!.error ?? '',
    /stayed on this screen and changed what it shows \(now "Get paid"\), as the next card of an intro or the next question of a form does: press on until the last one/,
  );
});

test('a press that sent nothing before a request wait that runs out is pressed once more; one that sent the request is not', async () => {
  const c = parseCase('---\nid: lang\n---\nsteps:\n  - app.press: "#refresh"\n  - app.wait: { request: "PATCH /api/lang", timeoutMs: 100 }\n', 'lang.md');
  const { base, calls, requests } = fakeApp();
  const device = await base.device();
  // The first press is dropped: it sends nothing at all.
  device.press = (async (params: never) => {
    calls.push({ method: 'press', params });
    if (calls.filter((x) => x.method === 'press').length >= 2)
      requests.push({ id: requests.length + 1, method: 'PATCH', url: 'http://x/api/lang', status: 200, startedAt: Date.now() });
    return { x: 0, y: 0, mode: 'native' };
  }) as never;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps.map((s) => s.error)));
  assert.equal(calls.filter((x) => x.method === 'press').length, 2);
  assert.match((report.warnings ?? []).join('\n'), /app\.press #refresh \(step 1\) was lost: .*pressed once more and then sent PATCH \/api\/lang/);
  // The press sent the request, answered otherwise: the wait fails as it is, with no second press.
  const other = fakeApp();
  const answered = await other.base.device();
  const pressed = answered.press;
  answered.press = (async (params: never) => {
    const done = await pressed(params);
    other.requests.push({ id: other.requests.length + 1, method: 'PATCH', url: 'http://x/api/lang', status: 500, startedAt: Date.now() });
    return done;
  }) as never;
  const failed = await runCase(c, { base: other.base, config, fixtures });
  assert.equal(failed.result, 'failed');
  assert.equal(other.calls.filter((x) => x.method === 'press').length, 1);
  assert.match(failed.steps[1]!.error!, /it answered 500/);
});

test('a press whose target never came after a press that did nothing presses that one once more, then this one', async () => {
  const c = parseCase('---\nid: sheet\n---\nsteps:\n  - app.press: "#refresh"\n  - app.press: "#sheet-button"\n', 'sheet.md');
  const { base, calls } = fakeApp();
  const device = await base.device();
  const pressOf = device.press;
  device.press = (async (params: { testId?: string }) => {
    if (params.testId === 'sheet-button' && calls.filter((x) => x.method === 'press' && (x.params as { testId?: string }).testId === 'refresh').length < 2)
      throw new Error('No element matches {"testId":"sheet-button"}');
    // Nothing rendered after the press: the app's commit count is what it was when the touch went out.
    return { ...(await pressOf(params as never)), commit: 1 };
  }) as never;
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps.map((s) => s.error)));
  assert.match((report.warnings ?? []).join('\n'), /app\.press #refresh \(step 1\) was lost: .*then app\.press #sheet-button found its target/);
  // A press after which the app rendered (a count went up) did its work: it is not pressed twice.
  const other = fakeApp();
  const rendered = await other.base.device();
  rendered.press = (async (params: { testId?: string }) => {
    other.calls.push({ method: 'press', params });
    if (params.testId === 'sheet-button') throw new Error('No element matches {"testId":"sheet-button"}');
    return { x: 0, y: 0, mode: 'native', commit: 0 };
  }) as never;
  const failed = await runCase(c, { base: other.base, config, fixtures });
  assert.equal(failed.result, 'failed');
  assert.equal(other.calls.filter((x) => x.method === 'press' && (x.params as { testId?: string }).testId === 'refresh').length, 1);
});

test('a press is lost though the screen kept rendering, when all that changed is a counter that moves on its own', async () => {
  const c = parseCase('---\nid: ticking\n---\nsteps:\n  - app.press: "#refresh"\n  - app.press: "#sheet-button"\n', 'ticking.md');
  const run = async (words: (presses: number, reads: number) => string) => {
    const { base, calls } = fakeApp();
    const device = await base.device();
    const presses = () => calls.filter((x) => x.method === 'press' && (x.params as { testId?: string }).testId === 'refresh').length;
    let reads = 0;
    const screenOf = device.screen;
    device.screen = async () => {
      const s = await screenOf();
      const counter: Element = {
        i: 9,
        kind: 'text',
        testId: 'counter',
        text: words(presses(), ++reads),
        enabled: true,
        depth: 1,
        frame: { x: 0, y: 700, w: 90, h: 20 },
      };
      return { ...s, commit: 100 + reads, elements: [...s.elements, counter] };
    };
    device.press = (async (params: { testId?: string }) => {
      calls.push({ method: 'press', params });
      if (params.testId === 'sheet-button' && presses() < 2) throw new Error('No element matches {"testId":"sheet-button"}');
      return { x: 0, y: 0, mode: 'native', commit: 1 };
    }) as never;
    return { report: await runCase(c, { base, config, fixtures }), pressed: presses() };
  };
  const ticking = await run((_, reads) => `0.${reads}`);
  assert.equal(ticking.report.result, 'passed', JSON.stringify(ticking.report.steps.map((s) => s.error)));
  assert.match((ticking.report.warnings ?? []).join('\n'), /app\.press #refresh \(step 1\) was lost/);
  // A count the press itself changed stands still after it: the press did its work.
  const counted = await run((presses) => String(presses));
  assert.equal(counted.report.result, 'failed');
  assert.equal(counted.pressed, 1);
});

test('a request check that it was not made passes, and says when the app made it earlier, before the action it counts from', async () => {
  const c = parseCase('---\nid: cached\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: { request: "GET /api/membership", absent: true }\n', 'cached.md');
  const { base, requests } = fakeApp();
  // Asked for when the screen opened, before the press.
  requests.push({ id: 1, method: 'GET', url: 'http://x/api/membership', status: 200, startedAt: 0 });
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps.map((s) => s.error).join('\n'));
  assert.match((report.warnings ?? []).join('\n'), /absent passed, but the app made GET \/api\/membership earlier in the case.*app\.requests: mark/);
  const clean = fakeApp();
  const none = await runCase(c, { base: clean.base, config, fixtures });
  assert.equal(none.result, 'passed');
  assert.equal(none.warnings, undefined);
});

test('a press with contains passes over a search field that holds the words and presses the result row that says them', async () => {
  const { base, calls } = fakeApp();
  const device = await base.device();
  const field = {
    i: 3,
    kind: 'input',
    testId: 'search-input',
    value: 'ada_reader',
    focused: true,
    enabled: true,
    depth: 0,
    frame: { x: 0, y: 60, w: 300, h: 40 },
  };
  const row = { i: 4, kind: 'button', testId: 'user-row-1', text: 'ada_readerFollow', enabled: true, depth: 0, frame: { x: 0, y: 120, w: 300, h: 40 } };
  const screenOf = device.screen;
  device.screen = async () => {
    const s = await screenOf();
    return { ...s, elements: [...s.elements, field, row] } as Screen;
  };
  const c = parseCase('---\nid: follow\n---\nsteps:\n  - app.press: { target: ada_reader, contains: true, timeoutMs: 300 }\n', 'follow.md');
  const report = await runCase(c, { base, config, fixtures });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.deepEqual(
    calls.filter((x) => x.method === 'press').map((x) => (x.params as { text?: string }).text),
    ['ada_readerFollow'],
  );
});

test('a press that opened a system sheet on a host says so, and the failure after it names the sheet', async () => {
  for (const late of [false, true]) {
    const c = parseCase('---\nid: share\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: { text: "Shared", timeoutMs: 50 }\n', 'share.md');
    const { base } = fakeApp();
    const device = await base.device();
    const screen = device.screen.bind(device);
    device.press = async () => ({ x: 0, y: 0, mode: 'native', at: 1000, ...(late ? {} : { sheet: 'the system share sheet' }) }) as never;
    // A handler that awaits first opens the sheet after the press returned: only the screen knows it then.
    device.screen = async () => ({ ...(await screen()), ...(late ? { sheet: { kind: 'the system share sheet', at: 1200 } } : {}) });
    device.waitFor = async () => {
      throw new Error('Timed out after 50ms waiting for {"text":"Shared"}');
    };
    const report = await runCase(c, { base, config, fixtures });
    assert.equal(report.result, 'failed');
    const failed = report.steps.find((s) => s.status === 'failed');
    assert.match(failed?.error ?? '', /the press at step 1, app\.press #refresh, opened the system share sheet, which this host does not draw or answer/);
    assert.equal(
      (report.warnings ?? []).some((w) => /opened the system share sheet/.test(w)),
      !late,
      'said at the press when the press knew',
    );
  }
});

test('an anyOf entry with a testId and a text, or part of a text, is waited for as app.see checks one target', async () => {
  const both = parseCase(
    '---\nid: any\n---\nsteps:\n  - app.wait: { anyOf: [{ testId: refresh, text: "Pending" }, { text: "hel", contains: true }], timeoutMs: 1000 }\n',
    'any.md',
  );
  assert.equal(
    expandSteps(both, {}).some((l) => l.includes('✗')),
    false,
  );
  const { base, calls } = fakeApp();
  const report = await runCase(both, { base, config, fixtures });
  assert.equal(report.result, 'passed', report.steps[0]?.error);
  // Read off the screen, not handed to the agent's list, which holds a testID or a text alone.
  assert.equal(
    calls.some((c) => c.method === 'waitFor'),
    false,
  );

  const none = parseCase('---\nid: none\n---\nsteps:\n  - app.wait: { anyOf: [{ testId: refresh, text: "Pending" }, "#retry"], timeoutMs: 300 }\n', 'none.md');
  const failed = await runCase(none, { base: fakeApp().base, config, fixtures });
  assert.equal(failed.result, 'failed');
  assert.match(
    failed.steps[0]!.error ?? '',
    /^Timed out waiting for any of \{"testId":"refresh","text":"Pending"\}, #retry within 300 ms: \{"testId":"refresh"\} says "", not "Pending"; not on screen: \{"testId":"retry"\}/,
  );
});

test('a check within an element named by its testID looks inside it, not anywhere on screen', async () => {
  const rows = [
    { i: 0, kind: 'button', testId: 'back', text: 'Back' },
    { i: 1, kind: 'view', testId: 'card' },
    { i: 2, kind: 'text', text: 'Pay', parent: 1 },
    { i: 3, kind: 'button', testId: 'pay', text: '$5', parent: 1 },
    { i: 4, kind: 'button', testId: 'empty' },
    { i: 5, kind: 'text', text: 'Pay later' },
  ].map((e) => ({ enabled: true, depth: 0, frame: { x: 0, y: e.i * 50, w: 100, h: 40 }, ...e }));
  const outcome = async (step: string) => {
    const { base } = fakeApp();
    const d = await base.device();
    const list = await d.screen();
    d.screen = async () => ({ ...list, elements: rows }) as never;
    // As the app's agent answers: the nearest match, wherever it is.
    (d.server as { call: unknown }).call = async (method: string, t: { testId?: string; text?: string }) =>
      method === 'find' ? (rows.find((e) => (t.testId ? e.testId === t.testId : e.text === t.text)) ?? null) : null;
    const report = await runCase(parseCase(`---\nid: in\n---\nsteps:\n  - ${step}\n`, 'in.md'), { base, config, fixtures });
    return report.result === 'passed' ? 'passed' : (report.steps[0]?.error ?? '');
  };
  const quick = 'scroll: false, timeoutMs: 50';
  for (const inside of [`text: "Pay", within: "#card"`, `text: "$5", within: "#pay"`, `testId: pay, within: "#card"`, `target: '"Pay"', within: "#card"`])
    for (const verb of ['see', 'wait']) assert.equal(await outcome(`app.${verb}: { ${inside}, ${quick} }`), 'passed', `${verb} ${inside}`);
  for (const outside of [
    `text: "Back", within: "#empty"`,
    `testId: back, within: "#card"`,
    `target: '"Back"', within: "#card"`,
    `text: "Back", within: "#nowhere"`,
  ])
    for (const verb of ['see', 'wait']) assert.match(await outcome(`app.${verb}: { ${outside}, ${quick} }`), /not on screen/, `${verb} ${outside}`);
  assert.equal(await outcome(`app.see: { text: "Back", within: "#card", absent: true, ${quick} }`), 'passed');
  assert.match(await outcome(`app.see: { text: "Pay", within: "#card", absent: true, ${quick} }`), /still on screen/);
  assert.match(await outcome(`app.see: { text: "Back", nth: 1, ${quick} }`), /not on screen/);
  assert.equal(await outcome(`app.see: { text: "Pay", within: "#card", above: "Pay later", ${quick} }`), 'passed');
});

test('an anyOf with entries the agent cannot hold refuses what it cannot read, before the run', () => {
  const steps = (value: string) => expandSteps(parseCase(`---\nid: x\n---\nsteps:\n  - app.wait: ${value}\n`, 'x.md'), {}).join('\n');
  assert.match(steps('{ anyOf: [{ testId: a, text: "A" }], gone: true }'), /gone takes one target, not anyOf/);
  assert.match(steps('{ anyOf: [{ testId: a, text: "A" }], scroll: true }'), /scroll looks for one target, not anyOf/);
  assert.match(steps('{ anyOf: [{ testId: a, text: "A", color: red }] }'), /anyOf\[0\] has no color/);
  assert.match(steps('{ anyOf: [{ contains: true }] }'), /anyOf\[0\] names no target/);
  assert.match(steps('{ anyOf: [{ testId: a, text: "A", nth: -1 }] }'), /anyOf\[0\]\.nth is a whole number from 0/);
  assert.doesNotMatch(steps('{ anyOf: [{ testId: a, text: "A", nth: 1 }, { text: "B", within: "#list" }], enabled: true }'), /✗/);
});

test("a failure after a press names a share library's native call the host saw the app make", async () => {
  const c = parseCase('---\nid: share\n---\nsteps:\n  - app.press: "#refresh"\n  - app.see: { text: "Shared", timeoutMs: 50 }\n', 'share.md');
  const { base } = fakeApp();
  const device = await base.device();
  (device.server as { hello?: unknown }).hello = { commands: ['nativeValues'] };
  device.press = async () => ({ x: 0, y: 0, mode: 'native', at: 1000 }) as never;
  device.waitFor = async () => {
    throw new Error('Timed out after 50ms waiting for {"text":"Shared"}');
  };
  device.command = (async (name: string) =>
    name === 'nativeValues'
      ? [
          { module: 'RNShare', property: 'isBase64File', readAs: 'function', called: true, host: 'fastsim', platform: 'ios' },
          { module: 'RNShare', property: 'open', readAs: 'function', called: true, host: 'fastsim', platform: 'ios' },
        ]
      : {}) as never;
  const report = await runCase(c, { base, config, fixtures });
  assert.match(
    report.steps.find((s) => s.status === 'failed')?.error ?? '',
    /the app called RNShare\.open\(\) during this case, most likely at the press at step 1, app\.press #refresh: a system share sheet on a device, which this host does not draw/,
  );
});

test('a fixture the command never answered is not explained by the app', async () => {
  const { base } = fakeApp();
  const silent = {
    ...fixtures,
    call: async () => {
      throw new Error('create_user: the fixtures command did not answer within 120000 ms (cases.fixtures.timeoutMs)');
    },
  } as unknown as typeof fixtures;
  const c = parseCase('---\nid: down\n---\nsetup:\n  - create_user: { as: u }\nsteps:\n  - app.see: Hello\n', 'down.md');
  const report = await runCase(c, { base, config, fixtures: silent });
  assert.equal(report.result, 'failed');
  assert.match(report.evidence?.why ?? '', /^ {2}• the step failed outside the app: the fixtures command gave no answer[^\n]*$/);
});

test("a swipe's ends are read as points written as text, a pair or { x, y }", () => {
  const swipe = find('swipe')!;
  const want = ['swipe', '--from', '#slider', '--to', '201,640'];
  for (const to of ['201,640', [201, 640], { x: 201, y: 640 }]) assert.deepEqual(argvFor(swipe, { from: '#slider', to }), want);
});

test('a patch on an answer the server gave as an error says the app still sees the error', async () => {
  const { describePatchedErrors } = await import('../mockMisses.js');
  const asked = (status: number, patched: boolean) => ({ id: 1, method: 'GET', url: 'http://x/v1/orders/7?a=1', startedAt: 0, status, patched }) as never;
  const said = describePatchedErrors([asked(500, true), asked(500, true)]);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /reached GET \/v1\/orders\/7, but the server had answered 500/);
  assert.deepEqual(describePatchedErrors([asked(200, true), asked(500, false)]), []);
});

test('app.dump lists what is hidden too with all: true, and says a request a host with no network never sent', async () => {
  const { base } = fakeApp();
  const device = await base.device();
  const { screen } = device;
  Object.assign(device, {
    screen: async () => {
      const seen = await screen.call(device);
      return { ...seen, elements: [...seen.elements, { ...seen.elements[0]!, i: 90, testId: 'behind', hidden: 'inactive' }] };
    },
    requests: async () => ({
      inFlight: 0,
      requests: [
        { id: 1, method: 'GET', url: 'https://api.example.com/feed', status: 0, error: 'network error or aborted', startedAt: 0 },
        { id: 2, method: 'GET', url: 'http://localhost:3000/me', status: 0, error: 'network error or aborted', startedAt: 0 },
      ],
    }),
  });
  Object.assign(device.server, { hello: { native: true, commands: ['clock'] } });
  const c = parseCase('---\nid: d\n---\nsteps:\n  - app.dump\n  - app.dump: { all: true }\n', 'd.md');
  assert.deepEqual(shapeProblems(c, config), []);
  const { dumps } = await runCase(c, { base, config, fixtures });
  assert.doesNotMatch(dumps![0]!.screen, /#behind/);
  assert.match(dumps![1]!.screen, /#behind.* ~inactive/);
  assert.deepEqual(dumps![0]!.requests, [
    '0 GET https://api.example.com/feed (never sent: this host reaches only this machine; app.mock answers it, or network.allow names its host)',
    '0 GET http://localhost:3000/me',
  ]);
});

test('an optional swipe is skipped when its target is not there, made when it is, and needs a target', async () => {
  const run = async (there: boolean) => {
    const { base } = fakeApp();
    const device = await base.device();
    const swipes: unknown[] = [];
    Object.assign(device, {
      swipe: async (params: unknown) => {
        swipes.push(params);
        return {};
      },
    });
    const call = device.server.call.bind(device.server);
    device.server.call = (async (method: string, params: never) =>
      method === 'find'
        ? there
          ? { i: 1, kind: 'view', testId: 'banner', enabled: true, frame: { x: 0, y: 0, w: 9, h: 9 } }
          : null
        : call(method as never, params)) as never;
    const c = parseCase('---\nid: s\n---\nsteps:\n  - app.swipe: { target: "#banner", direction: left, optional: true }\n', 's.md');
    assert.deepEqual(shapeProblems(c, config), []);
    const report = await runCase(c, { base, config, fixtures });
    return [report.result, report.steps[0]!.status, swipes.length];
  };
  assert.deepEqual(await run(false), ['passed', 'skipped', 0]);
  assert.deepEqual(await run(true), ['passed', 'passed', 1]);
  const bare = parseCase('---\nid: s\n---\nsteps:\n  - app.swipe: { direction: left, optional: true }\n', 's.md');
  assert.match(shapeProblems(bare, config).join(), /app\.swipe optional needs a target/);
});

test('app.gallery with nothing to pick is refused before the run, with what it takes', () => {
  const problems = (step: string) => shapeProblems(parseCase(`---\nid: g\n---\nsteps:\n  - ${step}\n`, 'g.md'), config).join();
  for (const step of ['app.gallery', 'app.gallery: {}', 'app.gallery: { cancel: false }'])
    assert.match(problems(step), /gallery needs the file the next pick returns, or a cancel: app\.gallery: \{ uri: /, step);
  for (const step of ['app.gallery: ./id.jpg', 'app.gallery: { uri: ./id.jpg }', 'app.gallery: { cancel: true }']) assert.equal(problems(step), '', step);
});
