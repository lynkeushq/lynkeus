import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

import { briefNote } from '../cases/onTargets.js';
import { agentSilent, heapPast, hostLost, keptHostsNote, resetSharedHost, selfHeadlessCommand, setLaunchClock, startsHeadless } from '../commands/cases.js';

const server = (connected: boolean, attachesWithin?: number) => ({
  connected,
  waitForApp: (ms: number) =>
    attachesWithin !== undefined && attachesWithin <= ms ? Promise.resolve({}) : Promise.reject(new Error(`No app attached within ${ms}ms`)),
});

test('a host that exited is lost, whatever the server last knew', async () => {
  const host = spawn(process.execPath, ['-e', 'process.exit(3)']);
  await once(host, 'exit');
  assert.match((await hostLost(host, server(true))) ?? '', /^exited \(3\)/);
});

test('a running host is lost only when its app is not attached and does not come back in time', async () => {
  const host = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)']);
  try {
    assert.equal(await hostLost(host, server(true)), undefined);
    // An app that redials after a reload is not a lost host.
    assert.equal(await hostLost(host, server(false, 100), 5000), undefined);
    assert.equal(await hostLost(host, server(false), 50), 'is running but its app is not attached');
    assert.equal(await hostLost(host, server(false)), 'is running but its app is not attached');
    // No driver yet to ask: nothing to say about the app.
    assert.equal(await hostLost(host, undefined), undefined);
  } finally {
    host.kill();
  }
});

test('a host past a share of its heap limit is named with how full it is', () => {
  assert.equal(heapPast({ heapUsedMb: 2500, heapLimitMb: 4144 }, 60), '2500 MB of 4144 MB');
  assert.equal(heapPast({ heapUsedMb: 2400, heapLimitMb: 4144 }, 60), undefined);
  // A host that does not say its limit is taken at 4 GB.
  assert.equal(heapPast({ heapUsedMb: 2500 }, 60), '2500 MB of 4096 MB');
  assert.equal(heapPast({ heapUsedMb: 2400 }, 60), undefined);
  // Nothing measured, nothing to say.
  assert.equal(heapPast(undefined, 60), undefined);
  assert.equal(heapPast({}, 60), undefined);
});

test('a running host whose app never attached names the agent, not a dev build', async () => {
  const unattached = {
    result: 'failed' as const,
    steps: [{ step: 'app.press #go', status: 'failed' as const, ms: 1, error: 'No app attached on 127.0.0.1:9301 within 15000ms.' }],
  };
  const host = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)']);
  try {
    assert.match(agentSilent(unattached, host) ?? '', /no Lynkeus agent dialed in/);
    // A case that failed on its own checks says nothing about the agent.
    assert.equal(agentSilent({ result: 'failed', steps: [{ step: 'app.see Hi', status: 'failed', ms: 1, error: 'not on screen' }] }, host), undefined);
    assert.equal(agentSilent(unattached, undefined), undefined);
    // A headless host always runs the agent: the bundle is never the reason there.
    const headless = agentSilent(unattached, host, true) ?? '';
    assert.match(headless, /another port/);
    assert.doesNotMatch(headless, /agent off/);
  } finally {
    host.kill();
  }
  await once(host, 'exit');
  // A host that exited has its own words (hostLost); this is only for one still running.
  assert.equal(agentSilent(unattached, host), undefined);
});

test('a host command that starts headless is told from one that does not', () => {
  assert.equal(startsHeadless('LYNKEUS_PORT={port} npx -y lynkeus headless start'), true);
  assert.equal(startsHeadless(selfHeadlessCommand()), true);
  assert.match(selfHeadlessCommand(), /^LYNKEUS_PORT=\{port\} /);
  assert.equal(startsHeadless('/opt/fastsim/bin/fastsim-run bundle {port}'), false);
  assert.equal(startsHeadless(undefined), false);
});

test('a shared host is reset before the next case, and a host that cannot reset does not stop the run', async () => {
  const sent: string[] = [];
  const lines: string[] = [];
  const device = {
    command: async (method: string) => {
      sent.push(method);
      return null;
    },
    idle: async () => ({}),
  };
  const base = { device: async () => device } as unknown as Parameters<typeof resetSharedHost>[0];
  assert.equal(await resetSharedHost(base, (l) => lines.push(l)), true);
  assert.deepEqual(sent, ['reset']);
  assert.match(lines[0] ?? '', /shared host was reset/);
  const broken = {
    device: async () => ({ ...device, command: async () => Promise.reject(new Error('no command reset registered')) }),
  } as unknown as Parameters<typeof resetSharedHost>[0];
  assert.equal(await resetSharedHost(broken, (l) => lines.push(l)), false);
  assert.match(lines[1] ?? '', /could not be reset for this case: no command reset registered/);
});

test("a shared headless host takes a case's own launch clock, and one too old to says so by leaving it out of its answer", async () => {
  const sent: unknown[] = [];
  const host = (answer: unknown) =>
    ({
      device: async () => ({
        command: async (method: string, params: unknown) => {
          sent.push({ method, params });
          return answer;
        },
      }),
    }) as unknown as Parameters<typeof setLaunchClock>[0];
  assert.equal(await setLaunchClock(host({ now: 'x', launch: '2026-12-09T12:00:00.000Z' }), '2026-12-09T12:00:00.000Z'), true);
  assert.deepEqual(sent[0], { method: 'clock', params: { launch: '2026-12-09T12:00:00.000Z' } });
  assert.equal(await setLaunchClock(host({ now: 'x', launch: null }), null), true);
  // A host from before `launch` moves nothing and answers without it.
  assert.equal(await setLaunchClock(host({ now: 'x', offsetMs: 0 }), '2026-12-09T12:00:00.000Z'), false);
  const refusing = { device: async () => ({ command: async () => Promise.reject(new Error('Unknown method clock')) }) } as unknown as Parameters<
    typeof setLaunchClock
  >[0];
  assert.equal(await setLaunchClock(refusing, null), false);
});

test('cases that failed on a kept host say to run with fresh hosts first, brief or not, and name only a few', () => {
  assert.deepEqual(keptHostsNote([], 9), []);
  const note = keptHostsNote(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 30)[0]!;
  assert.match(note, /^⚠ run again with --fresh-hosts \(fresh_hosts over MCP\).*: 7 of 30 cases failed .* Failed there: a, b, c, d, e and 2 more$/);
  assert.match(
    briefNote(note),
    /--fresh-hosts \(fresh_hosts over MCP\), a host for each case, to rule out state left by another case … \(in full without brief\)$/,
  );
});
