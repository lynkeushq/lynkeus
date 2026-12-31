import assert from 'node:assert/strict';
import { freeProgressFile, runsGoingOn } from '../cases/progress.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { caseCommands, describe, hostLost, spawnHost } from '../commands/cases.js';
import { driveCommands } from '../commands/drive.js';
import { osCommands } from '../commands/os.js';
import { AgentError } from 'lynkeus-client';

import { attachFailureCheck, attachedCheck, portAppsCheck } from '../commands/headless.js';
import { claimPorts } from '../cases/portClaim.js';
import { lastRunFile, statusOf } from '../cases/progress.js';
import type { CaseReport } from '../cases/runner.js';
import type { Device } from '../device/driver.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...driveCommands, ...osCommands, ...caseCommands]);

let nextPort = 19_300 + (process.pid % 200);

/** A project with one case that waits on an app that never answers: a run of it goes on until it is stopped. */
const project = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-lifecycle-'));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(
    path.join(root, 'cases', 'slow.md'),
    '---\nid: slow\n---\nsteps:\n  - app.wait: { what: "#never", timeoutMs: 600000 }\n  - app.press: "#after"\n',
  );
  const port = nextPort++;
  const pressed: unknown[] = [];
  let free: () => void = () => undefined;
  const hanging = new Promise<never>((_, reject) => {
    free = () => reject(new Error('freed'));
  });
  hanging.catch(() => undefined);
  const device = {
    server: { connected: true, hello: null, port, call: async () => null },
    screen: async () => ({ route: 'Home', path: ['Home'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements: [] }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: () => hanging,
    idle: async () => ({ idle: true }),
    press: async (params: unknown) => pressed.push(params),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = {
    root,
    config: { port, cases: { dir: 'cases' } },
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { root, port, base, pressed, free };
};

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), 'it did not happen in time');
};

const running = (root: string) => {
  try {
    const progress = (JSON.parse(fs.readFileSync(lastRunFile(root), 'utf8')) as { progress: string }).progress;
    return statusOf(progress).running.length > 0;
  } catch {
    return false;
  }
};

test('an MCP client cancelling case_run stops it at once: its port is let go and case status says it was stopped', async () => {
  const p = project();
  const caller = new AbortController();
  const run = execute(['case', 'run', '--once'], { ...p.base, signal: caller.signal });
  await until(() => running(p.root));
  const t0 = Date.now();
  caller.abort();
  const outcome = await run;
  assert.ok(Date.now() - t0 < 2000, 'the run answered while its step still waited');
  assert.equal(outcome.code, 130);
  assert.match(
    outcome.text ?? '',
    /⏹ stopped \(the caller cancelled case run\) after 0 of 1 cases; no step starts after it, any host it started is stopped and its ports are let go/,
  );
  const claim = claimPorts([p.port]);
  assert.ok('release' in claim, 'the port is free for the next run');
  claim.release();
  const progress = (JSON.parse(fs.readFileSync(lastRunFile(p.root), 'utf8')) as { progress: string }).progress;
  const status = statusOf(progress);
  assert.equal(status.state, 'stopped');
  assert.equal(status.stoppedBy, 'the caller cancelled case run');
  // The case on the app starts no other step once its wait ends.
  p.free();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(p.pressed, []);
});

test('each line of a run written out says which version of the case ran', async () => {
  const p = project();
  const run = execute(['case', 'run', '--once', '--out', path.join(p.root, 'out')], p.base);
  await until(() => running(p.root));
  p.free();
  await run;
  const line = JSON.parse(fs.readFileSync(path.join(p.root, 'out', 'cases.jsonl'), 'utf8').split('\n')[0]!) as { version?: string };
  assert.match(line.version ?? '', /^[0-9a-f]{12}$/);
});

test('a second case run on the port a run is driving is refused, naming it and how to stop it; case stop stops it', async () => {
  const p = project();
  const first = execute(['case', 'run', '--once'], p.base);
  await until(() => running(p.root));
  const second = await execute(['case', 'run', '--once'], p.base);
  assert.equal(second.code, 1);
  assert.match(second.text ?? '', new RegExp(`^port ${p.port} is driving the app for another case run of this Lynkeus, still going: slow, started `));
  assert.match(second.text ?? '', /stop it \(case stop; case_stop over MCP\)/);
  const stopped = await execute(['case', 'stop'], p.base);
  assert.match(stopped.text ?? '', /^stopped: slow, started /);
  const outcome = await first;
  assert.equal(outcome.code, 130);
  assert.match(outcome.text ?? '', /⏹ stopped \(stopped with case stop\)/);
  const status = await execute(['case', 'status'], p.base);
  assert.match(status.text ?? '', /^stopped \(stopped with case stop\): 0 of 1 cases done/);
  p.free();
});

test('a run stops when another process asks it to with case stop', async () => {
  const p = project();
  const run = execute(['case', 'run', '--once'], p.base);
  await until(() => running(p.root));
  const { stop } = JSON.parse(fs.readFileSync(lastRunFile(p.root), 'utf8')) as { stop: string };
  // What `case stop` leaves when the run is not in its own process.
  fs.writeFileSync(stop, '');
  const outcome = await run;
  assert.equal(outcome.code, 130);
  assert.match(outcome.text ?? '', /⏹ stopped \(stopped with case stop\)/);
  assert.equal(fs.existsSync(stop), false);
  p.free();
});

test('a step that runs past its timeout and the margin, or past the ceiling, fails as stuck and the case goes on to its end', async () => {
  const p = project();
  // The project's ceiling stands in for the default 180 s; a step naming its own timeout gets that plus 30 s.
  p.base.config.cases = { dir: 'cases', stepCeilingMs: 300 };
  fs.writeFileSync(path.join(p.root, 'cases', 'slow.md'), '---\nid: slow\n---\nsteps:\n  - app.wait: "#never"\n  - app.press: "#after"\n');
  const t0 = Date.now();
  const outcome = await execute(['case', 'run', '--once'], p.base);
  assert.ok(Date.now() - t0 < 3000, `the run took ${Date.now() - t0} ms`);
  assert.equal(outcome.code, 1, JSON.stringify(outcome));
  assert.match(outcome.text ?? '', /app\.wait #never: still running after 0\.3 s \(the step ceiling, cases\.stepCeilingMs\), so it was given up/);
  assert.deepEqual(p.pressed, [], 'no step runs after the stuck one');
  p.free();
});

test('a run held to a budget stops when it runs out and names the cases it did not reach', async () => {
  const p = project();
  fs.writeFileSync(path.join(p.root, 'cases', 'later.md'), '---\nid: later\n---\nsteps:\n  - app.press: "#x"\n');
  const t0 = Date.now();
  const outcome = await execute(
    ['case', 'run', '--once', '--in-order', '--budget', '1', path.join(p.root, 'cases', 'slow.md'), path.join(p.root, 'cases', 'later.md')],
    p.base,
  );
  const took = Date.now() - t0;
  assert.ok(took >= 900 && took < 3000, `the run took ${took} ms`);
  assert.equal(outcome.code, 130);
  assert.match(outcome.text ?? '', /⏹ stopped \(the run's budget of 1 s ran out\) after 0 of 2 cases/);
  assert.match(outcome.text ?? '', /not run: slow, later; run them with `--left`/);
  p.free();
  // Only what the stopped run left: a case added since is not in it.
  for (const id of ['slow', 'later', 'added']) fs.writeFileSync(path.join(p.root, 'cases', `${id}.md`), `---\nid: ${id}\n---\nsteps:\n  - app.press: "#x"\n`);
  const rest = await execute(['case', 'run', '--once', '--left'], p.base);
  assert.equal(rest.code ?? 0, 0, JSON.stringify(rest));
  assert.match(rest.text ?? '', /2\/2 passed/);
  assert.doesNotMatch(rest.text ?? '', /added/);
  assert.match((await execute(['case', 'run', '--left'], p.base)).text ?? '', /^nothing left/);
});

test('a case named twice, by file and by id, runs once and the answer says so', async () => {
  const p = project();
  p.free();
  for (const id of ['one', 'two']) fs.writeFileSync(path.join(p.root, 'cases', `${id}.md`), `---\nid: ${id}\n---\nsteps:\n  - app.press: "#x"\n`);
  const file = path.join(p.root, 'cases', 'one.md');
  const twice = await execute(['case', 'run', '--once', file, path.join(p.root, 'cases', 'two.md'), 'one'], p.base);
  assert.match(twice.text ?? '', /2\/2 passed/);
  assert.match(twice.text ?? '', /⚠ named more than once, and run once: one\./);
  // A file and the folder that holds it name the cases of the folder: nothing to say.
  const folder = await execute(['case', 'run', '--once', path.join(p.root, 'cases'), file], p.base);
  assert.doesNotMatch(folder.text ?? '', /named more than once/);
});

test('case_run over MCP is held to 1500 s unless the caller gives a budget', async () => {
  const { argvFor } = await import('../mcp/server.js');
  const run = caseCommands.find((c) => c.name === 'case run')!;
  assert.deepEqual(argvFor(run, {}).slice(-2), ['--budget', '1500']);
  assert.deepEqual(argvFor(run, { budget: 0 }).slice(-2), ['--budget', '0']);
});

test('runs side by side each keep a progress file, and case status names the others', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-beside-'));
  const first = freeProgressFile(root);
  fs.mkdirSync(path.dirname(first), { recursive: true });
  const began = (id: string) =>
    `${JSON.stringify({ type: 'run-start', at: new Date().toISOString(), pid: process.pid, total: 3, jobs: 1, cases: [{ id }] })}\n${JSON.stringify({ type: 'case-start', at: new Date().toISOString(), id, job: 0, attempt: 1, steps: 2 })}\n`;
  fs.writeFileSync(first, began('mine'));
  const second = freeProgressFile(root);
  assert.notEqual(second, first);
  fs.writeFileSync(second, began('theirs'));
  assert.deepEqual(runsGoingOn(root), [first, second]);
  fs.appendFileSync(first, `${JSON.stringify({ type: 'run-end', at: new Date().toISOString(), passed: 3, failed: 0, unsupported: 0, ms: 1 })}\n`);
  assert.equal(freeProgressFile(root), first, 'a file whose run ended is used again');
  assert.deepEqual(runsGoingOn(root), [second]);
});

test('case status of a run that goes on says how to stop it', async () => {
  const p = project();
  const run = execute(['case', 'run', '--once'], p.base);
  await until(() => running(p.root));
  const status = await execute(['case', 'status'], p.base);
  assert.match(status.text ?? '', /^running: 0 of 1 cases done/);
  assert.match(status.text ?? '', /to stop it: `lynkeus case stop` \(case_stop over MCP\)/);
  await execute(['case', 'stop'], p.base);
  await run;
  p.free();
});

test("a failed case's summary carries the failing step's own error, whatever the evidence says", () => {
  const report: CaseReport = {
    id: 'docs',
    file: 'docs.md',
    result: 'failed',
    ms: 10_400,
    steps: [
      { step: 'app.wait #home', status: 'passed', ms: 100 },
      { step: 'wait_for_backend', status: 'failed', ms: 10_000, error: 'no 2xx GET /v1/api.json within 10000 ms' },
      { step: 'app.press #go', status: 'skipped', ms: 0 },
    ],
    evidence: { why: '  (nothing in the evidence explains it: the screen, requests and trace look ordinary)' },
  };
  const text = describe(report);
  assert.match(text, /— failed at step 2 of 3: wait_for_backend\n {4}no 2xx GET \/v1\/api\.json within 10000 ms\n— why:/);
});

test('status names the app from its latest hello, and an app that left as gone', () => {
  assert.deepEqual(attachedCheck({ event: 'hello', protocolVersion: 2, platform: 'android', native: true, commands: [] }, 'open the app'), {
    what: 'an app is attached (android)',
    ok: true,
  });
  assert.equal(
    attachedCheck({ event: 'hello', protocolVersion: 2, platform: 'ios', native: true, commands: [], app: { name: 'Shop' } }, 'x').what,
    'an app is attached (Shop, ios)',
  );
  // A FastSim host is said to be one, not taken for a Simulator that is up.
  assert.equal(
    attachedCheck({ event: 'hello', protocolVersion: 2, platform: 'ios', native: true, commands: ['clock', 'reset'] }, 'x').what,
    'an app is attached (ios, on a FastSim iOS host)',
  );
  // A Simulator's build without the native module: named with its id, and what to do.
  const bare = attachedCheck(
    { event: 'hello', protocolVersion: 2, platform: 'ios', native: false, backend: 'fabric', appId: 'com.example.shop', commands: [], app: { name: 'Shop' } },
    'x',
  );
  assert.equal(bare.what, 'an app is attached (Shop, ios, com.example.shop), without the Lynkeus native module');
  assert.equal(bare.ok, false);
  assert.match(
    bare.fix ?? '',
    /^com\.example\.shop is a build without the Lynkeus native module .*: build and install it again \(`lynkeus setup --platform ios --rebuild`\)$/,
  );
  assert.deepEqual(attachedCheck(null, 'open the app'), {
    what: 'an app is attached',
    ok: false,
    fix: 'the app that was attached is gone (crashed or closed): start it again; open the app',
  });
});

test('status says a port another run holds, as screen does, and keeps the generic line for any other failure', () => {
  const taken = new AgentError(
    'Port 8123 is already taken: another Lynkeus run is probably still driving the app there. Stop it, or use another port (LYNKEUS_PORT, --ports).',
    'port-in-use',
  );
  assert.deepEqual(attachFailureCheck(taken, 8123, 'open the app'), { what: taken.message, ok: false });
  assert.deepEqual(attachFailureCheck(new Error('boom'), 8123, 'open the app'), {
    what: 'an app is attached (Lynkeus listens on port 8123)',
    ok: false,
    fix: 'open the app',
  });
});

test('status names the process holding the port, and an app refused for another token', () => {
  const taken = new AgentError('Port 8123 is already taken: …', 'port-in-use');
  assert.deepEqual(attachFailureCheck(taken, 8123, 'open the app', 'port 8123 is taken by pid 1 (x)'), { what: 'port 8123 is taken by pid 1 (x)', ok: false });
  const refused = attachFailureCheck(new AgentError('No app attached…', 'wrong-token'), 8123, 'open the app');
  assert.equal(refused.ok, false);
  assert.match(refused.what, /dialed in with another project's token and was refused/);
  assert.match(refused.fix ?? '', /this project's development build/);
});

const SCREEN = {
  route: 'Home',
  path: ['Home'],
  commit: 1,
  busy: false,
  window: { w: 390, h: 844 },
  costMs: 1,
  elements: [{ i: 0, kind: 'button', testId: 'go', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 100, h: 40 } }],
};

/** An app whose server is as given and whose calls fail with `error`; it counts the screens read from it. */
const unreachableApp = (server: Record<string, unknown>, error: string) => {
  let screens = 0;
  const fail = async () => {
    throw new Error(error);
  };
  const device = {
    server: { ...server, call: fail },
    screen: async () => {
      screens += 1;
      return SCREEN;
    },
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: fail,
    press: fail,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = {
    root: os.tmpdir(),
    config: {},
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { base, screens: () => screens };
};

test('a case on an app that crashed fails saying it is gone, without reading evidence from it', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const c = parseCase('---\nid: gone\n---\nsteps:\n  - app.press: "#go"\n  - app.press: "#next"\n', 'gone.md');
  const app = unreachableApp(
    { connected: false, gone: true, hello: null, appState: 'active' },
    'the app is gone (crashed or closed): it disconnected 3.0 s ago and has not dialed back in',
  );
  const report = await runCase(c, { base: app.base, config: {} });
  assert.equal(report.result, 'failed');
  assert.match(report.steps[0]?.error ?? '', /^the app is gone \(crashed or closed\)/);
  assert.equal(report.steps[1]?.status, 'skipped');
  assert.equal(report.evidence?.why, '  • the app is gone (crashed or closed)');
  assert.equal(app.screens(), 0);
});

test('a case whose app went behind another app says so, and does not wait out a read of each piece of evidence', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const c = parseCase('---\nid: away\n---\nsteps:\n  - app.wait: { what: "#home", timeoutMs: 100 }\n', 'away.md');
  const app = unreachableApp(
    { connected: true, gone: false, appState: 'background', hello: { native: true, commands: [], platform: 'ios' } },
    'waitFor timed out after 2100ms: the app went to the background (another app is in front)',
  );
  const report = await runCase(c, { base: app.base, config: {} });
  assert.match(report.steps[0]?.error ?? '', /the app went to the background \(another app is in front\)/);
  assert.equal(report.evidence?.why, '  • the app went to the background (another app is in front)');
  assert.equal(app.screens(), 0);
});

test('why reads about the last case run, not a command that failed before it', async () => {
  const { scopeWhy } = await import('../runtime.js');
  const now = Date.now();
  const asked: unknown[] = [];
  const port = nextPort++;
  const device = {
    server: { connected: true, hello: null, port },
    screen: async () => SCREEN,
    requests: async () => ({ inFlight: 0, requests: [] }),
    trace: async (since?: number) => {
      asked.push(since);
      return {
        last: 2,
        events: [
          { seq: 1, t: now - 5 * 60_000, kind: 'command', method: 'signOut', ms: 1, error: 'Unknown method signOut' },
          { seq: 2, t: now - 100, kind: 'route', route: 'Home', path: ['Home'] },
        ].filter((e) => since === undefined || e.seq > since),
      };
    },
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => device };
  const unscoped = await execute(['why'], base);
  assert.match(unscoped.text ?? '', /the last command that failed was signOut/);
  scopeWhy(port, { at: now - 1000, case: 'login', failed: 'app.press #go: No element matches {"testId":"go"}' });
  const scoped = await execute(['why'], base);
  assert.match(scoped.text ?? '', /^the last case \(login\) failed at app\.press #go: No element matches/);
  assert.doesNotMatch(scoped.text ?? '', /signOut/);
  scopeWhy(port, { at: now - 1000, since: 1, case: 'login' });
  await execute(['why'], base);
  assert.equal(asked.at(-1), 1);
});

test('a case run on a FastSim bundle older than the app, with no fastsim-bundle at hand, is refused before any host starts', async () => {
  const p = project();
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(bundle, { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), 1000, 1000);
  fs.writeFileSync(path.join(p.root, 'index.js'), '');
  const outcome = await execute(['case', 'run', '--once', '--host-command', `/nowhere/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], p.base);
  assert.equal(outcome.code, 1);
  assert.match(outcome.text ?? '', /^the FastSim bundle at .*fastsim-ios is older than index\.js, and no fastsim-bundle is beside/);
  assert.match(outcome.text ?? '', /\n {2}<FastSim folder>\/bin\/fastsim-bundle .* ios$/);
  assert.equal(fs.existsSync(path.join(bundle, 'hosts')), false);
  p.free();
});

test('case run refuses cases it cannot run as written before any host starts or bundle is made, listing every problem', async () => {
  const p = project();
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(bundle, { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), 1000, 1000);
  fs.writeFileSync(path.join(p.root, 'index.js'), '');
  fs.writeFileSync(
    path.join(p.root, 'cases', 'bad.md'),
    '---\nid: bad\n---\nsteps:\n  - app.wait: { target: "#a", shiny: true }\n  - app.see: { text: "{{nobody.name}}" }\n',
  );
  fs.writeFileSync(path.join(p.root, 'cases', 'unread.md'), '---\nid: unread\ntitle: Deposit: the first\n---\nsteps: []\n');
  const t0 = Date.now();
  const outcome = await execute(['case', 'run', '--once', '--host-command', `/nowhere/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], p.base);
  assert.equal(outcome.code, 2);
  assert.ok(Date.now() - t0 < 1000);
  assert.match(outcome.text ?? '', /\n {2}cases\/unread\.md: Nested mappings are not allowed.* at line 3/);
  assert.match(outcome.text ?? '', /^✗ nothing run: 3 problem\(s\) found before starting any host/);
  assert.match(outcome.text ?? '', /\n {2}cases\/bad\.md \(bad\) step 1 app\.wait .*: wait has no shiny/);
  assert.match(outcome.text ?? '', /\n {2}cases\/bad\.md \(bad\) app\.see .*reads alias 'nobody'/);
  assert.equal(fs.existsSync(path.join(bundle, 'hosts')), false);
  p.free();
});

test("a case run bundles a stale FastSim bundle again with the config's build.env, not this process's environment", async () => {
  const p = project();
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(bundle, { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), 1000, 1000);
  fs.writeFileSync(path.join(p.root, 'index.js'), 'export const api = process.env.API_URL;\n');
  const base = { ...p.base, config: { ...p.base.config, build: { env: { API_URL: 'http://localhost:3006/api/mobile' } } } };
  const outcome = await execute(['case', 'run', '--once', '--host-command', `/nowhere/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], base);
  assert.equal(outcome.code, 1);
  assert.match(outcome.text ?? '', /\n {2}API_URL=http:\/\/localhost:3006\/api\/mobile <FastSim folder>\/bin\/fastsim-bundle .* ios$/);
  p.free();
});

test('why reads the case of the attached app’s platform, not the other app on the same port', async () => {
  const { scopeWhy } = await import('../runtime.js');
  const port = 8123;
  const now = Date.now();
  scopeWhy(port, { at: now - 1000, case: 'login', failed: 'app.press #go: ios broke' }, 'ios');
  scopeWhy(port, { at: now - 500, case: 'checkout', failed: 'app.press #pay: android broke' }, 'android');
  const on = (platform: string) =>
    ({
      server: { port, hello: { platform, native: true, commands: [] } },
      screen: async () => ({ route: 'Home', elements: [] }),
      requests: async () => ({ requests: [], inFlight: 0 }),
      trace: async () => ({ events: [] }),
    }) as unknown as Device;
  const base = (platform: string): Base => ({
    root: os.tmpdir(),
    config: {},
    attached: true,
    err: () => undefined,
    graph: () => ({}) as never,
    device: async () => on(platform),
  });
  assert.match((await execute(['why'], base('ios'))).text ?? '', /^the last case \(login\) failed at app\.press #go: ios broke/);
  assert.match((await execute(['why'], base('android'))).text ?? '', /^the last case \(checkout\) failed at app\.press #pay: android broke/);
  // No iOS app to read here: its last failure is said, and the Android app is not analysed.
  const picked = await execute(['why', '--on', 'ios'], base('android'));
  assert.equal(picked.code, 1);
  assert.match(
    picked.text ?? '',
    /^the last case \(login\) there failed at app\.press #go: ios broke\nthe app attached here runs on android, and no ios app is attached/,
  );
  // The other app is attached too: the answer is about it, and named by its lane, not the attached app's.
  const both: Base = {
    ...base('ios'),
    forApp: (() => ({ base: { device: async () => on('android') }, stop: async () => undefined })) as unknown as Base['forApp'],
  };
  const other = await execute(['why', '--on', 'android'], both);
  assert.match(other.text ?? '', /^the last case \(checkout\) failed at app\.press #pay: android broke/);
  assert.equal(other.lane, 'Android emulator');
});

test('why with no target explains the last failed case of the last run on its own lane, a FastSim host gone since', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const { noteRunStart } = await import('../runtime.js');
  const fastsim = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: ['clock'] }, port: nextPort++, call: async () => null },
    info: { type: 'host' },
    screen: async () => SCREEN,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const onHost: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => fastsim };
  const ended = noteRunStart();
  const report = await runCase(parseCase('---\nid: article-list\n---\nsteps:\n  - app.see: { target: "#articles", timeoutMs: 50 }\n', 'article-list.md'), {
    base: onHost,
    config: {},
  });
  ended();
  assert.equal(report.result, 'failed');
  let read = 0;
  const simulator = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] }, port: nextPort++ },
    screen: async () => {
      read += 1;
      return SCREEN;
    },
    requests: async () => ({ inFlight: 0, requests: [] }),
    trace: async () => ({ last: 0, events: [] }),
  } as unknown as Device;
  const attached: Base = { ...onHost, device: async () => simulator };
  const why = await execute(['why'], attached);
  assert.equal(why.lane, 'FastSim iOS');
  assert.match(why.text ?? '', /^the last failed case of the last run \(article-list, on FastSim iOS\) failed at app\.see/);
  assert.match(why.text ?? '', /as the run read it at the failure/);
  assert.equal(read, 0);
  assert.match((await execute(['why', '--on', 'fastsim:ios'], attached)).text ?? '', /\(article-list, on FastSim iOS\)/);
  // Asked for something on a host that is gone: the kept failure, under that host's name and not the attached app's.
  const looked = await execute(['why', '#articles', '--on', 'fastsim:ios'], attached);
  assert.equal(looked.lane, 'FastSim iOS');
  assert.match(looked.text ?? '', /only a host still running can be read for #articles[\s\S]*\(article-list, on FastSim iOS\) failed at/);
  assert.equal((await execute(['why', '#x', '--on', 'headless'], attached)).lane, 'headless');
  assert.equal(read, 0);
  assert.match((await execute(['why', '--on', 'headless'], attached)).text ?? '', /^the last run failed nothing on headless \(1 case\(s\) on FastSim iOS\)/);
  assert.equal((await execute(['why', '--on', 'watch'], attached)).code, 2);
  // A command given after the run is what why explains then, on the attached app.
  await execute(['see', '#nothing'], attached);
  const after = await execute(['why'], attached);
  assert.equal(after.lane, undefined);
  assert.doesNotMatch(after.text ?? '', /article-list/);
  // Named by its case, the failure is still that case's, whatever ran since (another agent on the same server).
  const mine = await execute(['why', '--case', 'article-list'], attached);
  assert.match(mine.text ?? '', /^the last failure of article-list on FastSim iOS failed at app\.see/);
  assert.equal(mine.lane, 'FastSim iOS');
  const never = await execute(['why', '--case', 'never-ran'], attached);
  assert.equal(never.code, 1);
  assert.match(never.text ?? '', /no run of never-ran is kept here/);
});

test('a call to a command the app never registered fails and lists what it has; a host command it lacks is unsupported', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const { noteRunStart } = await import('../runtime.js');
  const app = {
    server: { connected: true, hello: { platform: 'android', native: true, commands: ['seed'] }, port: nextPort++, call: async () => null },
    info: { type: 'emulator' },
    attachedAt: 0,
    screen: async () => SCREEN,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async (name: string) => {
      if (name === 'ping') return { commands: ['events', 'seed'] };
      throw new Error(`Unknown method ${name}`);
    },
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  const run = (command: string) =>
    runCase(parseCase(`---\nid: ${command}\n---\nsteps:\n  - app.call: { command: ${command} }\n`, `${command}.md`), { base, config: {} });
  const typo = await run('noSuchCommand');
  assert.equal(typo.result, 'failed');
  assert.match(typo.steps[0]?.error ?? '', /^the app registered no command noSuchCommand; registered: events, seed\./);
  const ended = noteRunStart();
  assert.equal((await run('clock')).result, 'unsupported');
  ended();
  const why = await execute(['why', '--on', 'android'], { ...base });
  assert.match(why.text ?? '', /^no case of the last run failed on android .*1 could not run there \(unsupported\)/);
  assert.match(why.text ?? '', /• clock: .*this host has no clock/);
});

test('see does not count what the tab bar or an unlisted view covers, passes on a control under a listed pressable naming it, and scroll: false takes only what is in the window', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const el = (i: number, kind: string, text: string, x: number, y: number, w: number, more: object = {}) => ({
    i,
    kind,
    text,
    frame: { x, y, w, h: 40 },
    enabled: true,
    depth: 1,
    tag: i + 1,
    ...more,
  });
  const screen = {
    route: 'Showroom',
    path: ['Showroom'],
    commit: 1,
    busy: false,
    costMs: 1,
    window: { w: 400, h: 874 },
    elements: [
      el(0, 'text', 'Shown', 0, 100, 200),
      el(1, 'text', 'Description', 0, 841, 300),
      el(2, 'text', 'Peeking', 0, 860, 300),
      el(3, 'button', 'Save', 0, 300, 100, { covered: true, coveredBy: 6 }),
      el(4, 'button', 'Components', 0, 795, 200),
      el(5, 'button', 'Profile', 200, 795, 200),
      el(6, 'button', '', 0, 250, 400, { testId: 'card-overlay', frame: { x: 0, y: 250, w: 400, h: 200 } }),
    ],
  };
  const app = {
    server: {
      connected: true,
      hello: { platform: 'ios', native: true, commands: [] },
      port: nextPort++,
      call: async (_: string, t: { text?: string }) => screen.elements.find((e) => e.text === t.text) ?? null,
    },
    info: { type: 'simulator' },
    screen: async () => screen,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  const seeing = (params: string) =>
    runCase(parseCase(`---\nid: see\n---\nsteps:\n  - app.see: { ${params}, scroll: false, timeoutMs: 20 }\n`, 'see.md'), { base, config: {} });
  const see = async (params: string) => (await seeing(params)).steps[0]!;
  for (const ok of ['text: Shown', 'text: Profile', 'target: Components']) assert.equal((await see(ok)).status, 'passed', ok);
  assert.match((await see('text: Description')).error ?? '', /not on screen: "Description" \(under the tab bar\)/);
  // A transparent pressable over a control leaves it in view: see passes, and says what a press would reach.
  const saveEl = screen.elements[3] as { coveredBy?: number };
  delete saveEl.coveredBy;
  assert.match((await see('target: Save')).error ?? '', /\(covered: something is over it\)/);
  saveEl.coveredBy = 6;
  const save = await seeing('target: Save');
  assert.equal(save.steps[0]!.status, 'passed');
  assert.ok(
    save.warnings?.some((w) => w === '"Save" is seen but covered by #card-overlay at 0,250 400×200: a press on it reaches that instead'),
    JSON.stringify(save.warnings),
  );
  screen.elements.splice(4);
  assert.equal((await see('text: Description')).status, 'passed');
  assert.match((await see('text: Peeking')).error ?? '', /\(outside the window\)/);
});

test('a case under a system alert fails instead of passing on what nobody can see', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const server = { connected: true, hello: { platform: 'ios', native: true, commands: [] }, port: nextPort++, appState: 'inactive', call: async () => null };
  const app = {
    server,
    info: { type: 'simulator' },
    screen: async () => SCREEN,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  const run = () => runCase(parseCase('---\nid: smoke\n---\nsteps:\n  - app.see: { route: Home }\n', 'smoke.md'), { base, config: {} });
  const covered = await run();
  assert.equal(covered.result, 'failed');
  assert.match(covered.steps[0]?.error ?? '', /^the app is inactive: a system alert or prompt is in front of it/);
  server.appState = 'active';
  assert.equal((await run()).result, 'passed');
});

test('a case its targets leave out of a host run is listed as skipped and counted', async () => {
  const p = project();
  fs.writeFileSync(path.join(p.root, 'cases', 'device.md'), '---\nid: device\ntargets: [ios, android]\n---\nsteps:\n  - app.press: "#x"\n');
  const run = await execute(['case', 'run', '--host', '--dry-run'], p.base);
  assert.match(run.text ?? '', /⏭️ device: skipped on headless: its targets are ios, android\n1 case parsed, nothing run/);
  // A host command (headless or FastSim) with no --on leaves it out too, with jobs or without.
  for (const [command, label] of [
    ['npx lynkeus headless start --port {port}', 'headless'],
    ['fastsim-run ./bundle {port}', 'fastsim'],
  ] as const) {
    const hosted = await execute(['case', 'run', '--host-command', command, '--dry-run'], p.base);
    assert.match(hosted.text ?? '', new RegExp(`⏭️ device: skipped on ${label}: its targets are ios, android`), hosted.text);
  }
});

test('a dry run with jobs needs no ports: it starts no host', async () => {
  const p = project();
  fs.writeFileSync(path.join(p.root, 'cases', 'one.md'), '---\nid: one\n---\nsteps:\n  - app.press: "#x"\n');
  const run = await execute(['case', 'run', '--dry-run', '--jobs', '4', '--host-command', 'fastsim-run ./bundle {port}'], p.base);
  assert.doesNotMatch(run.text ?? '', /need a driver port per job/);
  assert.match(run.text ?? '', /cases parsed, nothing run/);
});

test('a step that shares a device frame follows it when the frame is encoded again under a new name', async (t) => {
  const sharp = await import('sharp').then((m) => m.default).catch(() => undefined);
  if (!sharp) return t.skip('sharp is not installed');
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
    .png()
    .toBuffer();
  const app = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] }, port: nextPort++, call: async () => null },
    info: { type: 'simulator' },
    screen: async () => SCREEN,
    screenshot: async (file: string) => fs.writeFileSync(file, png),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-frames-'));
  const base: Base = { root: dir, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  let frames = 0;
  const report = await runCase(parseCase('---\nid: f\n---\nsteps:\n  - app.see: { route: Home }\n  - app.see: { route: Home }\n', 'f.md'), {
    onFrames: () => {
      frames += 1;
    },
    base,
    config: {},
    evidence: { dir, screenshots: true, onChange: true },
  });
  const shots = report.steps.map((x) => x.screenshot);
  assert.equal(shots[0], shots[1]);
  assert.match(shots[0] ?? '', /\.avif$/);
  assert.ok(fs.existsSync(shots[1]!));
  assert.equal(frames, 2);
});

test("a press's frame waits for its effect to reach the app, and one after a press that changed nothing is flagged", async () => {
  const { runCase, FRAME_UNCHANGED } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  // A keypad: a tap reaches the app's JavaScript a moment after it lands, as on a busy Simulator.
  // `drawn`: the press draws on the screen (a PIN dot) without changing what the app lists.
  const keypad = (effect: boolean, drawn = false) => {
    let amount = '';
    let dots = 0;
    let commit = 1;
    const key = { i: 0, kind: 'button', testId: 'key-1', text: '1', frame: { x: 0, y: 400, w: 100, h: 60 }, enabled: true, depth: 1 };
    const screen = () => ({
      ...SCREEN,
      commit,
      elements: [key, { i: 1, kind: 'text', testId: 'amount', text: amount || '0', frame: { x: 0, y: 100, w: 300, h: 40 }, enabled: true, depth: 1 }],
    });
    return {
      server: {
        connected: true,
        hello: { platform: 'ios', native: true, commands: [] },
        port: nextPort++,
        call: async (method: string) => (method === 'find' ? key : null),
      },
      info: { type: 'simulator' },
      screen: async () => screen(),
      press: async () => {
        const tapped = commit;
        if (drawn) dots += 1;
        if (effect)
          setTimeout(() => {
            amount += '1';
            commit += 1;
          }, 250);
        return { x: 50, y: 430, mode: 'native', commit: tapped };
      },
      screenshot: async (file: string) => fs.writeFileSync(file, `${amount || '0'}${'•'.repeat(dots)}`),
      trace: async () => ({ last: 0, events: [] }),
      requests: async () => ({ inFlight: 0, requests: [] }),
      waitFor: async () => undefined,
      idle: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { idle: true, commit };
      },
      command: async () => ({}),
    } as unknown as Device;
  };
  const run = async (effect: boolean, drawn = false) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-effect-'));
    const app = keypad(effect, drawn);
    const base: Base = { root: dir, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
    return runCase(parseCase('---\nid: k\n---\nsteps:\n  - app.press: "#key-1"\n  - app.press: "#key-1"\n', 'k.md'), {
      base,
      config: {},
      evidence: { dir, screenshots: true, frames: 'png' },
    });
  };
  const typed = await run(true);
  assert.deepEqual(
    typed.steps.map((x) => fs.readFileSync(x.screenshot!, 'utf8')),
    ['1', '11'],
  );
  assert.ok(!(typed.warnings ?? []).some((w) => w.startsWith(FRAME_UNCHANGED)));
  const dead = await run(false);
  // The first action has no frame before it to compare with.
  assert.match((dead.warnings ?? []).join('\n'), /frame unchanged after an action at step 2/);
  // The tree read as before, but the picture changed: not flagged.
  const dotted = await run(false, true);
  assert.ok(!(dotted.warnings ?? []).some((w) => w.startsWith(FRAME_UNCHANGED)), (dotted.warnings ?? []).join('\n'));
});

test('a press lost on a screen whose balance ticks by itself is flagged, in the tree and in the picture; one that worked is not', async () => {
  const { runCase, FRAME_UNCHANGED } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const { PNG } = await import('pngjs');
  // `inPicture`: the balance ticks only in the pixels (an animated text the tree does not follow), else in the tree.
  const home = (effect: boolean, inPicture: boolean) => {
    let tick = 0;
    let opened = false;
    let shots = 0;
    const key = { i: 0, kind: 'button', testId: 'deposit', text: 'Deposit', frame: { x: 0, y: 400, w: 100, h: 60 }, enabled: true, depth: 1 };
    const screen = () => ({
      ...SCREEN,
      route: opened ? 'Deposit' : 'Home',
      elements: [
        key,
        {
          i: 1,
          kind: 'text',
          testId: 'balance',
          text: inPicture ? '$75' : `$75.${String(tick++).padStart(4, '0')}`,
          frame: { x: 0, y: 100, w: 300, h: 40 },
          enabled: true,
          depth: 1,
        },
      ],
    });
    const frame = () => {
      const png = new PNG({ width: 64, height: 64 });
      png.data.fill(255);
      // The ticking digits: a band at the top whose shade changes with every picture; a new screen fills the bottom.
      const shade = (shots++ * 40) % 256;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) png.data.fill(shade, (y * 64 + x) * 4, (y * 64 + x) * 4 + 3);
      if (opened) for (let y = 40; y < 64; y++) png.data.fill(0, y * 64 * 4, (y * 64 + 64) * 4);
      return PNG.sync.write(png);
    };
    return {
      server: {
        connected: true,
        hello: { platform: 'ios', native: true, commands: [] },
        port: nextPort++,
        call: async (method: string) => (method === 'find' ? key : null),
      },
      info: { type: 'simulator' },
      screen: async () => screen(),
      press: async () => {
        if (effect) opened = true;
        return { x: 50, y: 430, mode: 'native', commit: 1 };
      },
      screenshot: async (file: string) => fs.writeFileSync(file, frame()),
      trace: async () => ({ last: 0, events: [] }),
      requests: async () => ({ inFlight: 0, requests: [] }),
      waitFor: async () => undefined,
      idle: async () => ({ idle: true, commit: 1 }),
      command: async () => ({}),
    } as unknown as Device;
  };
  const run = async (effect: boolean, inPicture: boolean) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-ticker-'));
    const app = home(effect, inPicture);
    const base: Base = { root: dir, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
    return runCase(parseCase('---\nid: t\n---\nsteps:\n  - app.see: "#balance"\n  - app.press: "#deposit"\n', 't.md'), {
      base,
      config: {},
      evidence: { dir, screenshots: true, frames: 'png' },
    });
  };
  const flagged = (r: CaseReport) => (r.warnings ?? []).filter((w) => w.startsWith(FRAME_UNCHANGED));
  assert.match(flagged(await run(false, false)).join('\n'), /at step 2 .*apart from 1 text\(s\) that change by themselves and what moves on screen by itself/);
  assert.match(flagged(await run(false, true)).join('\n'), /at step 2 .*apart from what moves on screen by itself, so/);
  assert.deepEqual(flagged(await run(true, false)), []);
  assert.deepEqual(flagged(await run(true, true)), []);
});

test('a request wait that fails on Android names a localhost port the app sent to that nobody forwarded, and the key', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const sent = [{ id: 1, method: 'POST', url: 'http://localhost:3000/api/users', status: 0, error: 'connection refused', startedAt: 0 }];
  const phone = (platform: string) =>
    ({
      server: { connected: true, hello: { platform, native: true, commands: [] }, port: nextPort++, call: async () => null },
      info: { type: 'emulator' },
      screen: async () => SCREEN,
      trace: async () => ({ last: 0, events: [] }),
      requests: async () => ({ inFlight: 0, requests: sent }),
      waitFor: async () => undefined,
      idle: async () => ({ idle: true }),
      command: async () => ({}),
    }) as unknown as Device;
  const run = async (platform: string, config: Base['config'] = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-reverse-'));
    const app = phone(platform);
    const base: Base = { root: dir, config, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
    const report = await runCase(parseCase('---\nid: r\n---\nsteps:\n  - app.wait: { request: "POST /api/users", status: 201, timeoutMs: 300 }\n', 'r.md'), {
      base,
      config: {},
    });
    return report.steps[0]?.error ?? '';
  };
  assert.match(await run('android'), /^no 201 POST \/api\/users within 300 ms — the app sent requests to localhost:3000.*add 3000 to build\.android\.reverse/);
  assert.doesNotMatch(await run('ios'), /build\.android\.reverse/);
  assert.doesNotMatch(await run('android', { build: { android: { reverse: [3000] } } }), /build\.android\.reverse/);
});

test('an explicit target that is the route on screen is waited for as that route, though the route map does not name it', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const asked: unknown[] = [];
  const app = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] }, port: nextPort++, call: async () => null },
    info: { type: 'simulator' },
    screen: async () => ({ ...SCREEN, route: 'Home.Main', path: ['Home', 'Home.Main'] }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async (params: unknown) => {
      asked.push(params);
      return { waitedMs: 0 };
    },
    idle: async () => ({ idle: true, commit: 1 }),
    command: async () => ({}),
  } as unknown as Device;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-route-target-'));
  const base: Base = {
    root: dir,
    config: {},
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => app,
  };
  const report = await runCase(parseCase('---\nid: r\n---\nsteps:\n  - app.wait: { target: Home.Main, timeoutMs: 300 }\n', 'r.md'), { base, config: {} });
  assert.equal(report.result, 'passed', JSON.stringify(report.steps));
  assert.ok(
    asked.some((a) => (a as { route?: string }).route === 'Home.Main'),
    JSON.stringify(asked),
  );
  assert.ok(!asked.some((a) => JSON.stringify(a).includes('"text":"Home.Main"')), JSON.stringify(asked));
});

test('a device run that ran before, or spent much of it on frames, says how to go faster; once per process', async () => {
  const { iterationHints } = await import('../commands/cases.js');
  const slow = { reports: [{ ms: 50_000 }], framesMs: 30_000 };
  assert.deepEqual(iterationHints({ ...slow, target: 'headless', rerun: true, framesOnChange: false }), []);
  const first = iterationHints({ ...slow, target: 'ios', rerun: true, framesOnChange: false });
  assert.match(first[0]!, /^frames took 30 s of the cases' 50 s; --frames-on-change/);
  assert.match(first[1]!, /keep the Simulator or emulator for the final check$/);
  assert.deepEqual(iterationHints({ reports: [{ ms: 6000 }], framesMs: 500, target: 'android', rerun: true, framesOnChange: false }), []);
});

test('status lists every app on the port with its device, says which one the session drives and how to drive the other', () => {
  const hello = (platform: string) => ({ event: 'hello' as const, protocolVersion: 2, platform, native: true, commands: [], app: { name: 'Shop' } });
  const devices = [
    { id: 'A1', name: 'iPhone 17 Pro', platform: 'ios' as const, type: 'simulator' as const, connected: true },
    { id: 'emulator-5554', name: 'pixel-api-35', platform: 'android' as const, type: 'emulator' as const, connected: true },
  ];
  assert.equal(portAppsCheck([{ hello: hello('ios'), at: 1, driven: 'this' }], 8123, devices), undefined);
  const check = portAppsCheck(
    [
      { hello: hello('ios'), at: 2, driven: 'this' },
      { hello: hello('android'), at: 1, driven: 'none' },
    ],
    8123,
    devices,
  );
  assert.equal(check?.ok, true);
  assert.equal(
    check?.what,
    '2 apps dial port 8123: Shop on iOS Simulator (iPhone 17 Pro): driven by this session; Shop on Android emulator (pixel-api-35): turned away while the other is attached. To drive another: case run and why take --on android (on, over MCP); screen, press and the other tools drive the ios app until it closes: close it (xcrun simctl terminate booted <app id>, adb shell am force-stop <app id>) and the other attaches within 2 s',
  );
});

test('an answer about the app says once when the app it drives changed, and when another app on the port is turned away', async () => {
  const { drivenNote } = await import('../runtime.js');
  const ios = { key: 'ios|native||Shop', lane: 'iOS Simulator' };
  const android = { key: 'android|native||Shop', lane: 'Android emulator', name: 'Shop', platform: 'android' };
  let told = {};
  const say = (now: Parameters<typeof drivenNote>[0]) => {
    const r = drivenNote(now, told);
    told = r.told;
    return r.note;
  };
  assert.equal(say({ ...ios, away: [], port: 8123 }), undefined);
  assert.equal(
    say({ ...ios, name: 'Shop', away: [android], port: 8123 }),
    'this answer is from Shop on iOS Simulator, the app attached on port 8123; Shop on Android emulator dials the same port and waits while it is attached (expected with two devices up, not an error): case run and why reach it with --on android; screen, press and the other tools stay on the iOS Simulator app until it closes (status lists both)',
  );
  // Said once, until it changes.
  assert.equal(say({ ...ios, away: [android], port: 8123 }), undefined);
  // The iOS app left; the Android one took the port.
  assert.equal(
    say({ key: android.key, lane: android.lane, away: [], port: 8123 }),
    'now driving the Android emulator app; the iOS Simulator app the answers came from before left (closed, relaunched or sent away)',
  );
  assert.equal(say({ key: android.key, lane: android.lane, away: [], port: 8123 }), undefined);
});

test('a run folder is no app code, however new: no stale JavaScript warning for it', async () => {
  const { newestSource } = await import('../cases/staleBundle.js');
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-stale-'));
  fs.writeFileSync(path.join(app, 'App.tsx'), '');
  fs.mkdirSync(path.join(app, 'lynkeus-run'));
  fs.writeFileSync(path.join(app, 'lynkeus-run', 'run.json'), '{}');
  fs.utimesSync(path.join(app, 'lynkeus-run', 'run.json'), new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
  assert.equal(path.basename(newestSource(app)?.file ?? ''), 'App.tsx');
});

const staleRun = async (reloads: boolean) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-stale-run-'));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'App.tsx'), '');
  fs.writeFileSync(path.join(root, 'cases', 'one.md'), '---\nid: one\n---\nsteps:\n  - app.press: "#go"\n');
  const did: string[] = [];
  let loadedMs = 600_000;
  const app = {
    server: {
      connected: true,
      hello: { platform: 'android', native: true, commands: [] },
      port: nextPort++,
      // A load older than the file until a relaunch that loads anew.
      call: async (method: string) => (method === 'ping' ? { js: { loadedMs } } : null),
    },
    info: { type: 'emulator', name: 'test' },
    relaunch: async () => {
      did.push('relaunch');
      if (reloads) loadedMs = 0;
    },
    screen: async () => SCREEN,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    press: async () => {
      did.push('press');
      return { x: 0, y: 0, mode: 'native' };
    },
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  return { run: await execute(['case', 'run', '--once'], base), did };
};

test('a device running old JavaScript is relaunched before the first case, and if that does not load it, nothing passes', async () => {
  const fixed = await staleRun(true);
  assert.deepEqual(fixed.did, ['relaunch', 'press']);
  assert.match(fixed.run.text ?? '', /relaunched it before the first case/);
  assert.equal(fixed.run.code, 0, fixed.run.text);
  const stuck = await staleRun(false);
  assert.deepEqual(stuck.did, ['relaunch']);
  assert.notEqual(stuck.run.code, 0);
  assert.match(stuck.run.text ?? '', /runs JavaScript older than App\.tsx.*No case was run/);
  assert.doesNotMatch(stuck.run.text ?? '', /1\/1 passed/);
});

test('app.language on a host passes for the language it runs in, and is unsupported for another', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const host = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [], locale: 'en-US' }, port: nextPort++ },
    screen: async () => SCREEN,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => host };
  const run = (tag: string) => runCase(parseCase(`---\nid: lang\n---\nsteps:\n  - app.language: ${tag}\n`, 'lang.md'), { base, config: {} });
  assert.equal((await run('en-US')).result, 'passed');
  const other = await run('de-DE');
  assert.equal(other.result, 'unsupported', JSON.stringify(other.steps));
  assert.match(other.steps[0]!.error ?? '', /^this host has no language switch \(it runs in en-US/);
});

test('os language on a closed Android app takes its id from app.json, names the emulator and leaves monkey’s noise out', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-lang-'));
  fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ expo: { android: { package: 'com.shop' } } }));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-adb-'));
  fs.writeFileSync(path.join(bin, 'adb'), '#!/bin/sh\ncase "$*" in *getprop*) echo 34;; *monkey*) echo "Events injected: 1";; esac\n', { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  const device = {
    server: { connected: true, hello: { platform: 'android', native: true, commands: [] }, port: nextPort++ },
    resolved: async () => ({ platform: 'android', id: 'emulator-5554', type: 'emulator' }),
  } as unknown as Device;
  try {
    const done = await execute(['os', 'language', 'en-US'], {
      root,
      config: {},
      attached: true,
      err: () => undefined,
      graph: () => ({}) as never,
      device: async () => device,
    });
    assert.equal(done.code, 0, done.error ?? done.text);
    assert.match(done.text ?? '', /set-app-locales com\.shop --locales en-US/);
    assert.doesNotMatch(done.text ?? '', /Events injected/);
    assert.equal(done.lane, 'Android emulator');
  } finally {
    process.env.PATH = PATH;
  }
});

test('why --on the other platform reads that app, or refuses, and never analyses the attached one', async () => {
  const appOn = (platform: string, route: string) =>
    ({
      server: { connected: true, hello: { platform, native: true, commands: [] }, port: nextPort++ },
      screen: async () => ({ route, path: [route], elements: [], commit: 1, costMs: 1, window: { w: 390, h: 844 } }),
      requests: async () => ({ inFlight: 0, requests: [] }),
      trace: async () => ({ last: 0, events: [] }),
      command: async () => ({}),
    }) as unknown as Device;
  const android = appOn('android', 'AndroidScreen');
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => android };
  const none = await execute(['why', '#x', '--on', 'ios'], {
    ...base,
    forApp: (() => ({ base: { ...base, device: async () => Promise.reject(new Error('none')) }, stop: async () => undefined })) as never,
  });
  assert.equal(none.code, 1);
  assert.match(none.text ?? '', /no ios app is attached to read/);
  let stopped = 0;
  const ios = appOn('ios', 'IosScreen');
  const both = await execute(['why', '#x', '--on', 'ios'], {
    ...base,
    forApp: (() => ({ base: { ...base, device: async () => ios }, stop: async () => void stopped++ })) as never,
  });
  assert.doesNotMatch(both.text ?? '', /runs on android/);
  assert.equal(stopped, 1);
});

test('a FastSim host is given a file of its own to keep the app’s storage in', async () => {
  const p = project();
  const kit = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-kit-'));
  const said = path.join(kit, 'env.txt');
  fs.mkdirSync(path.join(kit, 'bin'));
  fs.writeFileSync(path.join(kit, 'bin', 'fastsim-run'), `#!/bin/sh\necho "$FASTSIM_STORAGE" > "${said}"\nexit 3\n`, { mode: 0o755 });
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(bundle, { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
  const forPort = () => ({ base: { ...p.base, device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined });
  await execute(['case', 'run', '--once', '--host-command', `${kit}/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], {
    ...p.base,
    forPort: forPort as never,
  });
  assert.match(fs.readFileSync(said, 'utf8'), /lynkeus-storage-[^/]+\/storage\.json/);
});

test('a FastSim host whose app threw before it registered is reported at once with the error, not waited on', async () => {
  const p = project();
  const kit = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-kit-'));
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(path.join(bundle, 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
  fs.mkdirSync(path.join(kit, 'bin'));
  // The host stays up, as FastSim's does, and its log says the bundle threw.
  fs.writeFileSync(
    path.join(kit, 'bin', 'fastsim-run'),
    `#!/bin/sh\nprintf '%s\\n' "Error: Failed to get NitroModules: The native NitroModules Turbo/Native-Module could not be found" 'Invariant Violation: "main" has not been registered.' > "${bundle}/hosts/$2.err"\nsleep 30\n`,
    { mode: 0o755 },
  );
  const forPort = () => ({ base: { ...p.base, device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined });
  const started = Date.now();
  const outcome = await execute(['case', 'run', '--once', '--host-command', `${kit}/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], {
    ...p.base,
    forPort: forPort as never,
  });
  assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
  assert.match(outcome.text ?? '', /its app never started: Error: Failed to get NitroModules[^\n]*the host's log: .*hosts\/\d+\.err/);
});

test('a host that exits says why, from what it wrote to stderr, when it keeps no log of its own', async () => {
  const p = project();
  const forPort = () => ({ base: { ...p.base, device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined });
  const outcome = await execute(
    [
      'case',
      'run',
      '--once',
      '--host-command',
      `node -e "console.error('[lynkeus-headless] starting'); console.error(\\"Error: Cannot find module 'yoga-layout'\\"); process.exit(1)"`,
      '--ports',
      String(p.port),
    ],
    { ...p.base, forPort: forPort as never },
  );
  assert.match(outcome.text ?? '', /exited \(1\): Error: Cannot find module 'yoga-layout'/);
});

test('a host that keeps a log and exits says what stopped it and the fix, read off that log', async () => {
  const p = project();
  const log = path.join(p.root, 'host.log');
  const printed = path.join(p.root, 'printed.txt');
  fs.writeFileSync(
    printed,
    '● Test suite failed to run\n\n    Failed to install Nitro\n\nlynkeus: what this looks like\n  Failed to install Nitro\n  fix headless doctor --fix\n',
  );
  const host = spawnHost(`cat ${printed}; exit 1`, p.port, 0, p.root, process.env, undefined, log);
  await new Promise((resolve) => host.on('exit', resolve));
  assert.match((await hostLost(host, undefined)) ?? '', /^exited \(1\): Failed to install Nitro · fix headless doctor --fix \(its log: .*host\.log\)$/);
});

test('a dry run says each case parsed, opens only a case that cannot run as written, and runs nothing', async () => {
  const p = project();
  fs.writeFileSync(path.join(p.root, 'cases', 'bad.md'), '---\nid: bad\n---\nsteps:\n  - app.nope: 1\n');
  const run = await execute(['case', 'run', '--host', '--dry-run'], p.base);
  const text = run.text ?? '';
  assert.match(text, /^· slow \(2 steps; verbose lists them\)$/m);
  assert.match(text, /^✗ bad\n[\s\S]*app\.nope.*✗ app\.nope is not a step/m);
  assert.match(text, /^2 cases parsed, nothing run; 1 cannot run as written$/m);
  assert.doesNotMatch(text, /passed|✅/);
  const all = await execute(['case', 'run', '--host', '--dry-run', '--verbose'], p.base);
  assert.match(all.text ?? '', /app\.wait/);
});

test('a dry run of several cases on an attached app never asks for the app, so no case waits for one to dial in', async () => {
  const p = project();
  fs.writeFileSync(
    path.join(p.root, 'cases', 'gate.md'),
    '---\nid: gate\n---\nsteps:\n  - app.wait: { request: "GET /api/accounts", status: 403 }\n  - app.see: { text: "$100", absent: true }\n  - app.swipe: { from: "40,300", to: "360,300" }\n',
  );
  let asked = 0;
  // An app that never dials in: each ask would wait out the attach timeout.
  const never = () => {
    asked++;
    return new Promise<never>(() => undefined);
  };
  const run = await Promise.race([
    execute(['case', 'run', '--dry-run', '--brief'], { ...p.base, device: never }),
    new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 5000).unref()),
  ]);
  assert.notEqual(run, 'hung', 'the dry run waited on an app');
  assert.match((run as { text?: string }).text ?? '', /^2 cases parsed, nothing run$/m);
  assert.equal(asked, 0);
});

test('a FastSim app that died on a native module’s constants names the package that owns it and its constants', async () => {
  const { appNeverStarted } = await import('../commands/cases.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-owner-'));
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  // A local workspace package, its spec under codegenConfig.jsSrcsDir.
  write('package.json', JSON.stringify({ name: 'chat-app', workspaces: ['libraries/@acme/*'] }));
  write('libraries/@acme/device-kit/package.json', JSON.stringify({ name: '@acme/device-kit', codegenConfig: { name: 'DeviceKitSpec', jsSrcsDir: 'src' } }));
  write(
    'libraries/@acme/device-kit/src/NativeDeviceKit.ts',
    "import type {TurboModule} from 'react-native';\nimport {TurboModuleRegistry} from 'react-native';\ntype Constants = Readonly<{\n  sharedFolderId: string;\n  sharedFolder: Readonly<{sharedDirectory: string; databasePath: string}>;\n}>;\nexport interface Spec extends TurboModule {\n  readonly getConstants: () => Constants;\n  isSplitScreen(): {isSplit: boolean};\n}\nexport default TurboModuleRegistry.getEnforcing<Spec>('DeviceKit');\n",
  );
  // The workspace is linked into node_modules, as yarn and npm workspaces do; the hint names where the source lives.
  fs.mkdirSync(path.join(root, 'node_modules/@acme'), { recursive: true });
  fs.symlinkSync('../../libraries/@acme/device-kit', path.join(root, 'node_modules/@acme/device-kit'));
  write('node_modules/other-lib/package.json', JSON.stringify({ name: 'other-lib', codegenConfig: { jsSrcsDir: 'js' } }));
  write('node_modules/other-lib/js/NativeOther.ts', "export default TurboModuleRegistry.get<Spec>('Other');\n");
  write(
    'hosts/8128.err',
    'Error: [FastSim: DeviceKit.getConstants() answered nothing; the app read sharedFolderId]\nInvariant Violation: "main" has not been registered.\n',
  );
  const said = appNeverStarted(path.join(root, 'hosts/8128.err'), root) ?? '';
  assert.match(
    said,
    /DeviceKit is @acme\/device-kit's native module \(spec libraries\/@acme\/device-kit\/src\/NativeDeviceKit\.ts; its constants: sharedFolderId, sharedFolder\): give FastSim their values in cases\.nativeMocks/,
  );
});

test('a FastSim app that died on a call that answered nothing is told to answer it with a result, not a value', async () => {
  const { appNeverStarted } = await import('../commands/cases.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-call-'));
  const log = path.join(root, '8130.err');
  fs.writeFileSync(
    log,
    `[js] TypeError: Cannot read property 'ENV' of undefined [FastSim: RNCConfigModule.getConfig() answered nothing, as no stand-in serves RNCConfigModule: give its values in lynkeus.config.json's cases.nativeMocks, e.g. "RNCConfigModule.<name>": { "value": ... }]\nInvariant Violation: "App" has not been registered.\n`,
  );
  const said = appNeverStarted(log, root) ?? '';
  assert.match(said, /RNCConfigModule\.getConfig\(\) answered nothing, as no stand-in serves RNCConfigModule\]/);
  assert.match(said, /"RNCConfigModule\.getConfig": \{ "result": …, "sync": true \}/);
  assert.doesNotMatch(said, /"value": \.\.\./);
  // A FastSim that already says how adds nothing.
  fs.writeFileSync(
    log,
    `[js] TypeError: Cannot read property 'ENV' of undefined [FastSim: RNCConfigModule.getConfig() answered nothing, as no stand-in serves RNCConfigModule: give what it returns in lynkeus.config.json's cases.nativeMocks, e.g. "RNCConfigModule.getConfig": { "result": ..., "sync": true } (without "sync" when it returns a Promise)]\nInvariant Violation: "App" has not been registered.\n`,
  );
  assert.doesNotMatch(appNeverStarted(log, root) ?? '', /is a call: answer it/);
});

// An iOS host log, cut: React Native's handler logged the fatal error, and nothing said "not registered".
const FATAL_AT_INIT = `W1130 05:17:23.323131 4017217920 ReactInstance.cpp:267] ReactInstance: evaluateJavaScript() with JS bundle
[stub] RNTurboLog
E1130 05:17:23.413407 4017217920 DefaultOnJsErrorHandler.h:18] [onJsError called]: ProcessedError {
  .message = "TypeError: undefined is not a function"
  .originalMessage = nil
  .stack = [
    StackFrame { .file = "app.js", .methodName = "runOnUISync", .lineNumber = 93792, .column = 118 }, 
    StackFrame { .file = "app.js", .methodName = "runOnUISync", .lineNumber = 93398, .column = 68 }, 
    StackFrame { .file = "app.js", .methodName = "init", .lineNumber = 93198, .column = 53 }, 
    StackFrame { .file = "app.js", .methodName = "anonymous", .lineNumber = 92305, .column = 43 }, 
    StackFrame { .file = "app.js", .methodName = "loadModuleImplementation", .lineNumber = 161, .column = 13 }, 
    StackFrame { .file = "app.js", .methodName = "metroRequire", .lineNumber = 41, .column = 91 }, 
    StackFrame { .file = "app.js", .methodName = "get", .lineNumber = 88715, .column = 26 }, 
    StackFrame { .file = "app.js", .methodName = "metroContext", .lineNumber = 89512, .column = 14 }, 
  ]
  .id = 1
  .isFatal 1
}
[stub] DeviceKit
`;

const fatalHost = (logNow: boolean) => {
  const p = project();
  const kit = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-kit-'));
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(path.join(bundle, 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
  fs.mkdirSync(path.join(kit, 'bin'));
  fs.writeFileSync(path.join(bundle, 'fatal.txt'), FATAL_AT_INIT);
  const writes = logNow ? `cat "${bundle}/fatal.txt" > "${bundle}/hosts/$2.err"\n` : '';
  fs.writeFileSync(path.join(kit, 'bin', 'fastsim-run'), `#!/bin/sh\n${writes}sleep 30\n`, { mode: 0o755 });
  const forPort = () => ({ base: { ...p.base, device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined });
  return { p, kit, bundle, forPort };
};

test('a FastSim host whose JavaScript died with a fatal error at module init says that error at once, not the token', async () => {
  const { p, kit, bundle, forPort } = fatalHost(true);
  const started = Date.now();
  const outcome = await execute(['case', 'run', '--once', '--host-command', `${kit}/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], {
    ...p.base,
    forPort: forPort as never,
  });
  assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
  assert.match(
    outcome.text ?? '',
    /its app never started: TypeError: undefined is not a function \(at runOnUISync ← init ← get\) \(a fatal error in the app's JavaScript as it loaded; the host's log: .*hosts\/\d+\.err\)/,
  );
  assert.doesNotMatch(outcome.text ?? '', /token/);
});

test('a fatal error an earlier host left in the port’s log is not blamed on the host this run started', async () => {
  const { p, kit, bundle, forPort } = fatalHost(false);
  const log = path.join(bundle, 'hosts', `${p.port}.err`);
  fs.writeFileSync(log, FATAL_AT_INIT);
  fs.utimesSync(log, Date.now() / 1000 - 3600, Date.now() / 1000 - 3600);
  const outcome = await execute(
    ['case', 'run', '--once', '--host-command', `${kit}/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port), '--host-timeout', '2500'],
    { ...p.base, forPort: forPort as never },
  );
  assert.match(outcome.text ?? '', /did not bring its app within 2\.5 s/);
  assert.doesNotMatch(outcome.text ?? '', /runOnUISync/);
});

test('a frame with a sheet another process draws over an active app is flagged as not of the app', async (t) => {
  // iOS's Save Password sheet covered some of sign-in's frames, the app stayed active, and evidence
  // said none showed a system view.
  const sharp = await import('sharp').then((m) => m.default).catch(() => undefined);
  if (!sharp) return t.skip('sharp is not installed');
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
    .png()
    .toBuffer();
  let sheet = false;
  const app = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] }, port: nextPort++, appState: 'active', call: async () => null },
    info: { type: 'simulator' },
    screen: async () => (sheet ? { ...SCREEN, system: { frame: { x: 0, y: 400, w: 390, h: 444 } } } : SCREEN),
    screenshot: async (file: string) => fs.writeFileSync(file, png),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-frames-sheet-'));
  const base: Base = { root: dir, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  const run = () =>
    runCase(parseCase('---\nid: f\n---\nsteps:\n  - app.see: { route: Home }\n', 'f.md'), { base, config: {}, evidence: { dir, screenshots: true } });
  assert.ok(!(await run()).warnings?.some((w) => w.startsWith('frame not of the app')));
  sheet = true;
  const covered = await run();
  assert.ok(
    covered.warnings?.some((w) =>
      /^frame not of the app at step 1 \(app\.see route: Home\): a view the app did not draw is in front of it, drawn by another process/.test(w),
    ),
    (covered.warnings ?? []).join('\n'),
  );
});

test('a FastSim host that printed a fatal error before its runtime was ready, then exited, says that error', async () => {
  const { fatalJsError } = await import('../cases/hostCrash.js');
  // An Android host, as a kit that prints only the line and not React Native's report would leave it.
  assert.equal(fatalJsError('[stub] DeviceKit\n[js] [runtime not ready]: TypeError: undefined is not a function\n'), 'TypeError: undefined is not a function');
  assert.equal(fatalJsError('[stub] DeviceKit\n'), undefined);
  const p = project();
  const kit = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-kit-'));
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-android');
  fs.mkdirSync(path.join(bundle, 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
  fs.mkdirSync(path.join(kit, 'bin'));
  fs.writeFileSync(
    path.join(kit, 'bin', 'fastsim-run'),
    `#!/bin/sh\nprintf '%s\\n' '[js] [runtime not ready]: TypeError: undefined is not a function' '[time] start 148.601 ms' > "${bundle}/hosts/$2.err"\nexit 1\n`,
    { mode: 0o755 },
  );
  const forPort = () => ({ base: { ...p.base, device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined });
  const outcome = await execute(['case', 'run', '--once', '--host-command', `${kit}/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], {
    ...p.base,
    forPort: forPort as never,
  });
  assert.match(outcome.text ?? '', /TypeError: undefined is not a function \(a fatal error in the app's JavaScript as it loaded/);
  assert.doesNotMatch(outcome.text ?? '', /\[time\] start/);
});

test('case run fetches the host line its bundle asks for before any host starts, and a line not signed by Lynkeus stops it', async () => {
  const http = await import('node:http');
  const crypto = await import('node:crypto');
  const { spawnSync } = await import('node:child_process');
  const p = project();
  // A kit as `fastsim install` leaves it, without the x1 host; its fastsim-run marks that it ran.
  const kit = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-kits-')), '2026.11.29.5', 'darwin-arm64-ios');
  fs.mkdirSync(path.join(kit, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(kit, 'share'));
  fs.writeFileSync(path.join(kit, 'share', 'licensed'), 'darwin-arm64-ios\n');
  const ran = path.join(kit, 'ran');
  fs.writeFileSync(path.join(kit, 'bin', 'fastsim-run'), `#!/bin/sh\ntouch "${ran}"\nsleep 30\n`, { mode: 0o755 });
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(path.join(bundle, 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
  fs.writeFileSync(path.join(bundle, 'host'), 'fastsim-host-x1\n');
  // The line on a stand-in service, signed with a key that is not Lynkeus's.
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-line-src-'));
  fs.mkdirSync(path.join(src, 'bin'));
  fs.writeFileSync(path.join(src, 'bin', 'fastsim-host-x1'), 'x1 host');
  const tgz = path.join(src, '..', `${path.basename(src)}.tar.gz`);
  assert.equal(spawnSync('tar', ['-czf', tgz, '-C', src, '.']).status, 0);
  const archive = fs.readFileSync(tgz);
  const stranger = crypto.generateKeyPairSync('ed25519');
  const release = {
    version: '2026.11.29.5',
    variant: 'darwin-arm64-ios-x1',
    sha256: crypto.createHash('sha256').update(archive).digest('hex'),
    bytes: archive.length,
    signature: crypto.sign(null, archive, stranger.privateKey).toString('base64'),
  };
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    if (req.url === '/v1/fastsim/releases') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ releases: [release] }));
    if (req.url === '/v1/fastsim/releases/2026.11.29.5/darwin-arm64-ios-x1') return res.writeHead(200).end(archive);
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const cloud = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // The only saved sign-in is for the stand-in, so FastSim's service is it; the key comes from the environment.
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-config-'));
  fs.mkdirSync(path.join(config, 'lynkeus'));
  fs.writeFileSync(
    path.join(config, 'lynkeus', 'credentials.json'),
    JSON.stringify({ [cloud]: { cloud, clientId: 'c', accessToken: 'unused', expiresAt: 0, scope: '' } }),
  );
  const env = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, LYNKEUS_CLOUD_KEY: process.env.LYNKEUS_CLOUD_KEY };
  process.env.XDG_CONFIG_HOME = config;
  process.env.LYNKEUS_CLOUD_KEY = 'lk_line';
  try {
    const forPort = () => ({ base: { ...p.base, device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined });
    const outcome = await execute(['case', 'run', '--once', '--host-command', `${kit}/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)], {
      ...p.base,
      forPort: forPort as never,
    });
    assert.ok(asked.includes('GET /v1/fastsim/releases/2026.11.29.5/darwin-arm64-ios-x1 Bearer lk_line'), asked.join('\n'));
    assert.match(
      outcome.text ?? '',
      /the bundle runs on fastsim-host-x1, which the Lynkeus FastSim in .* lacks, and fetching it failed: fastsim-host-x1 of Lynkeus FastSim 2026\.11\.29\.5 is not signed by Lynkeus: not installed\. It comes as fastsim-2026\.11\.29\.5-darwin-arm64-ios-x1\.tar\.gz/,
    );
    assert.equal(outcome.code, 1);
    assert.ok(!fs.existsSync(path.join(kit, 'bin', 'fastsim-host-x1')));
    assert.ok(!fs.existsSync(ran), 'no host started');
  } finally {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    server.close();
  }
});

test('a case checks the in-app browser the app opened from its FastSim host’s log, and a failure says one opened', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-browser-'));
  const log = path.join(dir, '8124.err');
  // An earlier case's browser, before this case began: not this case's.
  fs.writeFileSync(log, '[stub] RNTurboLog\nfastsim: browser opened https://old.example.org/\n');
  const app = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: ['clock'] }, port: nextPort++, call: async () => null },
    info: { type: 'simulator' },
    screen: async () => SCREEN,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
    find: async () => SCREEN.elements[0],
    press: async () => {
      fs.appendFileSync(log, 'fastsim: browser opened https://auth.example.com/login?client=app\n');
      return { element: SCREEN.elements[0] };
    },
  } as unknown as Device;
  const base: Base = { root: dir, config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  const run = (steps: string, hostLog: string | undefined = log) =>
    runCase(parseCase(`---\nid: b\n---\nsteps:\n${steps}`, 'b.md'), { base, config: {}, ...(hostLog ? { hostLog } : {}) });

  const passed = await run('  - app.see: { browser: old.example.org, absent: true }\n  - app.press: "#go"\n  - app.see: { browser: auth.example.com/login }\n');
  assert.equal(passed.result, 'passed', JSON.stringify(passed.steps));
  assert.deepEqual(passed.browsers, ['https://auth.example.com/login?client=app']);

  const back = await run('  - app.press: "#go"\n  - app.back\n  - app.back\n');
  assert.deepEqual(
    (back.warnings ?? []).filter((w) => w.startsWith('app.back went back in the app')).map((w) => /\((https[^)]+)\)/.exec(w)?.[1]),
    ['https://auth.example.com/login?client=app'],
    JSON.stringify(back),
  );

  fs.writeFileSync(log, '');
  const missed = await run('  - app.press: "#go"\n  - app.see: { browser: pay.example.com, timeoutMs: 50 }\n');
  assert.equal(missed.result, 'failed');
  assert.match(missed.steps[1]!.error ?? '', /no in-app browser opened at "pay\.example\.com" \(opened: https:\/\/auth\.example\.com\/login\?client=app\)/);
  assert.ok(
    missed.diagnosis?.some((d) => /^the app opened an in-app browser during the case \(https:\/\/auth\.example\.com/.test(d)),
    JSON.stringify(missed.diagnosis),
  );

  fs.writeFileSync(log, '');
  const unwanted = await run('  - app.press: "#go"\n  - app.see: { browser: example.com, absent: true }\n');
  assert.match(unwanted.steps[1]!.error ?? '', /an in-app browser opened https:\/\/auth\.example\.com\/login\?client=app, which this case says it must not/);

  // A host with no such log (a phone, headless) cannot tell: the step is unsupported, not failed.
  const elsewhere = await run('  - app.see: { browser: example.com }\n', '');
  assert.equal(elsewhere.result, 'unsupported');
});

test('cases.nativeViews reaches each FastSim host as LYNKEUS_NATIVE_VIEWS, is refused when invalid, and the host’s hint is in the answer', async () => {
  const p = project();
  fs.writeFileSync(path.join(p.root, 'cases', 'slow.md'), '---\nid: compose\n---\nsteps:\n  - app.press: "#go"\n');
  const kit = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-kit-'));
  const bundle = path.join(p.root, '.lynkeus', 'fastsim-ios');
  fs.mkdirSync(path.join(bundle, 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'app.hbc'), '');
  fs.utimesSync(path.join(bundle, 'app.hbc'), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
  fs.mkdirSync(path.join(kit, 'bin'));
  const got = path.join(kit, 'views');
  // The host keeps what it was given, and says it met a view it does not have.
  fs.writeFileSync(
    path.join(kit, 'bin', 'fastsim-run'),
    `#!/bin/sh\nprintf '%s' "$LYNKEUS_NATIVE_VIEWS" > "${got}"\nprintf '%s\\n' "[fastsim] RichTextInput is a native view with a TextInput's props that FastSim does not have: it draws as an empty box and typing does not reach it. If it is a TextInput with a feature added, \\"nativeViews\\": { \\"RichTextInput\\": \\"TextInput\\" } in lynkeus.config.json's cases makes FastSim draw and type it as one." > "${bundle}/hosts/$2.err"\nsleep 30\n`,
    { mode: 0o755 },
  );
  const app = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: ['clock'] }, port: p.port, call: async () => null },
    screen: async () => SCREEN,
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    press: async () => ({ x: 0, y: 0, mode: 'native' }),
    command: async () => ({}),
  } as unknown as Device;
  const forPort = () => ({ base: { ...p.base, device: async () => app }, stop: async () => undefined });
  const argv = ['case', 'run', '--once', '--host-command', `${kit}/bin/fastsim-run ${bundle} {port}`, '--ports', String(p.port)];
  const refused = await execute(argv, { ...p.base, config: { cases: { nativeViews: { RichTextInput: 'Text' } } }, forPort: forPort as never });
  assert.equal(refused.code, 2);
  assert.match(
    refused.text ?? '',
    /cases\.nativeViews\.RichTextInput is "Text": Lynkeus FastSim draws a native view only as "TextInput" \(lynkeus\.config\.json\)/,
  );
  assert.ok(!fs.existsSync(got), 'no host started');
  const run = await execute(argv, { ...p.base, config: { cases: { nativeViews: { RichTextInput: 'TextInput' } } }, forPort: forPort as never });
  assert.equal(fs.readFileSync(got, 'utf8'), '{"RichTextInput":"TextInput"}');
  assert.match(run.text ?? '', /⚠ RichTextInput is a native view with a TextInput's props that FastSim does not have/);
});

test('a scroll search gives up after two swipes that move nothing, even on a screen whose text keeps changing', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  let tick = 0;
  let swipes = 0;
  const screen = () => ({
    route: 'Wallet',
    path: ['Wallet'],
    commit: 1,
    busy: false,
    costMs: 1,
    window: { w: 400, h: 874 },
    elements: [
      { i: 0, kind: 'text', text: 'Balance', frame: { x: 0, y: 100, w: 200, h: 40 }, enabled: true, depth: 1, tag: 1 },
      // A countdown that changes on every read, and a page that does not scroll.
      { i: 1, kind: 'text', text: `Offer ends in ${60 - (tick++ % 60)} s`, frame: { x: 0, y: 160, w: 200, h: 40 }, enabled: true, depth: 1, tag: 2 },
    ],
  });
  const app = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] }, port: nextPort++, call: async () => null },
    info: { type: 'simulator' },
    screen: async () => screen(),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    swipe: async () => {
      swipes += 1;
    },
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  const run = await runCase(parseCase('---\nid: offer\n---\nsteps:\n  - app.see: { text: "Redeem", timeoutMs: 30000 }\n', 'offer.md'), { base, config: {} });
  assert.equal(run.result, 'failed');
  // It used to go on to 12 swipes down and 30 up: every read differed.
  assert.ok(swipes > 0 && swipes <= 4, `swiped ${swipes} times`);
});

test('app.press takes scroll: true to search down for its target as app.see does, and scroll: false to press only what is there', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  let swipes = 0;
  const pressed: unknown[] = [];
  const pay = { i: 1, kind: 'button', testId: 'pay', frame: { x: 0, y: 600, w: 200, h: 40 }, enabled: true, depth: 1, tag: 2 };
  const elements = () => [
    { i: 0, kind: 'text', text: `Row ${swipes}`, frame: { x: 0, y: 100 - swipes * 300, w: 200, h: 40 }, enabled: true, depth: 1, tag: 1 },
    ...(swipes > 0 ? [pay] : []),
  ];
  const app = {
    server: {
      connected: true,
      hello: { platform: 'ios', native: true, commands: [] },
      port: nextPort++,
      call: async (_: string, t: { testId?: string }) => elements().find((e) => 'testId' in e && e.testId === t.testId) ?? null,
    },
    info: { type: 'simulator' },
    screen: async () => ({ route: 'Cart', path: ['Cart'], commit: 1, busy: false, costMs: 1, window: { w: 400, h: 874 }, elements: elements() }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => {
      throw new Error('timed out');
    },
    idle: async () => ({ idle: true }),
    swipe: async () => {
      swipes += 1;
    },
    press: async (params: unknown) => {
      if (swipes === 0) throw new Error('No element matches #pay');
      pressed.push(params);
      return { x: 100, y: 620, mode: 'native' };
    },
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => app };
  const run = (step: string) => runCase(parseCase(`---\nid: pay\n---\nsteps:\n  - app.press: ${step}\n`, 'pay.md'), { base, config: {} });
  const still = await run('{ target: "#pay", scroll: false, timeoutMs: 300 }');
  assert.equal(still.result, 'failed');
  assert.equal(swipes, 0);
  const found = await run('{ target: "#pay", scroll: true }');
  assert.equal(found.result, 'passed', JSON.stringify(found.steps));
  assert.ok(swipes >= 1);
  assert.equal(pressed.length, 1);
});
