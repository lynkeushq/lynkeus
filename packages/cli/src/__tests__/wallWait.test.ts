import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import type { AgentServer } from 'lynkeus-client';
import { Device } from '../device/driver.js';

// An agent on a virtual clock: its deadline passes in no real time, so it gives up at once until the route arrives.
const fastClockApp = (arrivesAfterMs: number) => {
  const server = Object.assign(new EventEmitter(), {
    hello: { native: true, commands: ['clock'] },
    asked: [] as number[],
    call: async (method: string, params: { timeoutMs: number; scroll?: boolean }) => {
      assert.equal(method, 'waitFor');
      server.asked.push(params.timeoutMs);
      if (Date.now() - started >= arrivesAfterMs) return { route: 'Pay.Success', waitedMs: 1 };
      throw new Error('Timed out waiting for Pay.Success  (on Pay.Confirm)');
    },
  });
  const started = Date.now();
  return { server, device: new Device({ id: 'h', name: 'host', platform: 'ios' } as never, { server: server as unknown as AgentServer }) };
};

test('a wait the agent gave up on early, by its own clock, goes on for the time left on the wall clock', async () => {
  const { server, device } = fastClockApp(300);
  const result = await device.waitFor({ route: 'Pay.Success', timeoutMs: 2000 });
  assert.equal(result.route, 'Pay.Success');
  assert.ok(result.waitedMs >= 300, `${result.waitedMs}`);
  assert.ok(server.asked.length > 1 && server.asked.every((ms, i) => i === 0 || ms < server.asked[i - 1]!), `${server.asked}`);
});

test('a wait still fails once its whole timeout passed on the wall clock', async () => {
  const { device } = fastClockApp(60_000);
  const started = Date.now();
  await assert.rejects(device.waitFor({ route: 'Pay.Success', timeoutMs: 400 }), /Timed out waiting for Pay.Success/);
  assert.ok(Date.now() - started >= 300, `${Date.now() - started}`);
});

test('a scroll wait is held to the wall clock too: its target may still be on its way from the backend', async () => {
  const { server, device } = fastClockApp(300);
  await device.waitFor({ target: { testId: 'x' }, scroll: true, timeoutMs: 2000 });
  assert.ok(server.asked.length > 1, `${server.asked}`);
});
