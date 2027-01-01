import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { leftOpen } from '../cases/hostPids.js';
import { freePorts, lockDir } from '../cases/portClaim.js';
import { ensureBackend } from '../commands/backend.js';
import { caseCommands } from '../commands/cases.js';
import { driveCommands } from '../commands/drive.js';
import type { Device } from '../device/driver.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...driveCommands, ...caseCommands]);

const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A project with one case of two waits and a teardown, an app that answers, and a host that lives until its input ends. */
const project = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-leave-open-'));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'state.md'), '---\nid: state\n---\nsteps:\n  - app.wait: 5\n  - app.wait: 5\nteardown:\n  - app.wait: 5\n');
  fs.writeFileSync(path.join(root, 'cases', 'other.md'), '---\nid: other\n---\nsteps:\n  - app.wait: 5\n');
  const shots: string[] = [];
  const device = {
    server: { connected: true, hello: { commands: ['screenshot'] }, call: async () => null },
    screen: async () => ({ route: 'Home', path: ['Home'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements: [] }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    idle: async () => ({ idle: true }),
    command: async (name: string, params?: { path?: string }) => {
      if (name !== 'screenshot') return {};
      shots.push(params?.path ?? '');
      return { png: PNG };
    },
  } as unknown as Device;
  const base: Base = {
    root,
    config: { cases: { dir: 'cases' } },
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
    forPort: () => ({ base: { ...base, device: async () => device }, stop: async () => undefined }),
  };
  // As a host does: it serves until its standard input closes.
  return { root, base, shots, host: 'cat > /dev/null' };
};

const run = async (p: ReturnType<typeof project>, ...more: string[]) => {
  const [port] = await freePorts(1, 21_000 + (process.pid % 500));
  const outcome = await execute(['case', 'run', 'state', '--ports', String(port), '--host-command', p.host, '--no-push', ...more], p.base);
  return { port: port!, outcome };
};

test('a case with --leave-open leaves its host running, says where, and runs no teardown; case close closes it', async () => {
  const p = project();
  const { port, outcome } = await run(p, '--leave-open');
  assert.equal(outcome.code ?? 0, 0, outcome.text);
  const left = leftOpen(p.root, lockDir());
  assert.ok(left, 'nothing was noted as left open');
  assert.equal(left.port, port);
  assert.equal(left.case, 'state');
  assert.ok(alive(left.pid), 'the host was stopped');
  assert.match(outcome.text ?? '', new RegExp(`the app is left open.*port ${port}.*lynkeus case close`));
  assert.match(outcome.text ?? '', /the teardown \(1 step\(s\)\) was not run/);
  // Its port stays its own: a run that picks free ports is not given it.
  assert.ok(!(await freePorts(3, port - 1)).includes(port));

  const closed = await execute(['case', 'close'], p.base);
  assert.match(closed.text ?? '', new RegExp(`closed the app left open by state \\(port ${port}\\)`));
  assert.ok(!alive(left.pid), 'the host still runs');
  assert.equal(leftOpen(p.root, lockDir()), undefined);
  assert.equal((await execute(['case', 'close'], p.base)).text, 'no app is left open here');
});

test('without --leave-open the host is stopped and the teardown runs', async () => {
  const p = project();
  const { outcome } = await run(p);
  assert.equal(outcome.code ?? 0, 0, outcome.text);
  assert.equal(leftOpen(p.root, lockDir()), undefined);
  assert.doesNotMatch(outcome.text ?? '', /left open|teardown/);
});

test('the next --leave-open closes the app the last one left, and a run on its port closes it too', async () => {
  const p = project();
  const first = await run(p, '--leave-open');
  const was = leftOpen(p.root, lockDir())!;
  const second = await run(p, '--leave-open');
  assert.match(second.outcome.text ?? '', new RegExp(`closed the app left open by state \\(port ${first.port}\\): this run leaves its own open`));
  assert.ok(!alive(was.pid));
  const now = leftOpen(p.root, lockDir())!;
  assert.equal(now.port, second.port);

  const third = await execute(['case', 'run', 'state', '--ports', String(now.port), '--host-command', p.host, '--no-push'], p.base);
  assert.match(third.text ?? '', /closed the app left open by state .*: this run drives that port/);
  assert.ok(!alive(now.pid));
  assert.equal(leftOpen(p.root, lockDir()), undefined);
});

test('--leave-open takes one case', async () => {
  const p = project();
  const outcome = await execute(['case', 'run', '--leave-open', '--host-command', p.host, '--no-push'], p.base);
  assert.equal(outcome.code, 2);
  assert.match(outcome.text ?? '', /--leave-open leaves one app open.*this run has 2/);
});

test('--pace waits after each step of the app, and nothing waits without it', async () => {
  const p = project();
  let t0 = Date.now();
  await run(p);
  const plain = Date.now() - t0;
  t0 = Date.now();
  await run(p, '--pace', '300');
  const paced = Date.now() - t0;
  assert.ok(paced - plain >= 500, `two steps at 300 ms took ${paced} ms against ${plain} ms`);
});

test('--shot keeps a picture of the screen the case ends on, before its teardown, and says where', async () => {
  const p = project();
  const file = path.join(p.root, 'last.png');
  const { outcome } = await run(p, '--shot', file);
  assert.ok(fs.existsSync(file));
  assert.match(outcome.text ?? '', new RegExp(`picture of the last screen of state: ${file.replace(/[.\\/]/g, '\\$&')}`));

  const all = await execute(['case', 'run', '--shot', 'shots', '--host-command', p.host, '--no-push'], p.base);
  assert.equal(all.code ?? 0, 0, all.text);
  assert.ok(fs.existsSync(path.join(p.root, 'shots', 'state.png')) && fs.existsSync(path.join(p.root, 'shots', 'other.png')));
  const one = await execute(['case', 'run', '--shot', 'one.png', '--host-command', p.host, '--no-push'], p.base);
  assert.equal(one.code, 2);
  assert.match(one.text ?? '', /names one picture, and this run has 2 cases/);
});

test('the backend is started with backend.up only while backend.ready does not answer, and a failure says why', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-backend-'));
  const server = http.createServer((_, res) => res.end('ok'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const ready = `http://127.0.0.1:${(server.address() as { port: number }).port}/up`;
  try {
    assert.deepEqual(await ensureBackend({ backend: { up: 'touch started', ready } }, root), {});
    assert.ok(!fs.existsSync(path.join(root, 'started')), 'a backend that answers was started again');
    assert.deepEqual(await ensureBackend({ backend: { up: 'touch started' } }, root), {});
    assert.deepEqual(await ensureBackend({ ci: { backend: { up: 'touch started', ready: 'http://127.0.0.1:1/up' } } }, root), {});
  } finally {
    await new Promise((r) => server.close(r));
  }
  const failed = await ensureBackend({ backend: { up: 'echo no docker >&2; exit 7', ready } }, root);
  assert.deepEqual(failed, { failed: 'the backend did not come up: `echo no docker >&2; exit 7` (backend.up) exited 7: no docker' });
  const silent = await ensureBackend({ backend: { up: 'touch started', ready, timeoutMs: 300 } }, root, { every: 50 });
  assert.ok(fs.existsSync(path.join(root, 'started')));
  assert.deepEqual(silent, { failed: `the backend was started with \`touch started\` (backend.up) and ${ready} (backend.ready) never answered` });

  // A backend that comes up once started.
  const port = (await freePorts(1, 22_000 + (process.pid % 500)))[0]!;
  const up = `node -e "require('http').createServer((q,r)=>r.end('ok')).listen(${port},'127.0.0.1')" > /dev/null 2>&1 & echo $! > pid`;
  const came = await ensureBackend({ backend: { up, ready: `http://127.0.0.1:${port}/`, down: 'kill $(cat pid)' } }, root, { every: 50 });
  try {
    assert.deepEqual(came, { started: `started the backend with \`${up}\` and left it up; stop it with \`kill $(cat pid)\` (backend.down)` });
  } finally {
    process.kill(Number(fs.readFileSync(path.join(root, 'pid'), 'utf8')));
  }
});
