import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Device } from '../device/driver.js';
import type { Element } from 'lynkeus-protocol';
import { runFlow } from '../flow/runner.js';

// A keypad sliding in: its keys are listed before they can take a press, first disabled, then moving.
const slidingKeypad = (looksUntilReady: number) => {
  const pressed: string[] = [];
  let looks = 0;
  const device = {
    server: {
      connected: false,
      call: async (method: string, params: { testId: string }) => {
        if (method !== 'find') return null;
        looks += 1;
        const y = looks < looksUntilReady ? 900 - looks * 100 : 400;
        return { i: 0, kind: 'button', testId: params.testId, enabled: looks > 1, depth: 0, frame: { x: 0, y, w: 80, h: 80 } };
      },
    },
    idle: async () => ({ commit: looks, idle: true }),
    press: async (params: { testId: string }) => {
      pressed.push(params.testId);
      return { x: 0, y: 0, mode: 'native' };
    },
  } as unknown as Device;
  return { device, pressed };
};

test('a keypad presses each key only once it is enabled and has stopped moving', async () => {
  const { device, pressed } = slidingKeypad(4);
  const report = await runFlow({ name: 'pin', steps: [{ keypad: { digits: '12', pattern: 'numpad-{d}-button' } }] }, { device });
  assert.equal(report.ok, true);
  assert.deepEqual(pressed, ['numpad-1-button', 'numpad-2-button']);
});

test('a keypad tolerates sub-pixel measurement jitter but not real movement', async () => {
  const { device, pressed } = slidingKeypad(0);
  const find = device.server.call;
  let looks = 0;
  device.server.call = async (method: string, params: { testId: string }) => {
    const found = (await find(method, params)) as Element;
    looks += 1;
    return { ...found, frame: { x: 0, y: 400 + (looks % 2) * 0.25, w: 80, h: 80 } };
  };
  const report = await runFlow({ name: 'pin', steps: [{ keypad: { digits: '1', pattern: 'numpad-{d}-button', timeoutMs: 100 } }] }, { device });
  assert.equal(report.ok, true);
  assert.deepEqual(pressed, ['numpad-1-button']);
});

test('a keypad key that never settles fails the step and says why', async () => {
  const { device, pressed } = slidingKeypad(Number.POSITIVE_INFINITY);
  const report = await runFlow({ name: 'pin', steps: [{ keypad: { digits: '1', pattern: 'numpad-{d}-button', timeoutMs: 50 } }] }, { device });
  assert.equal(report.ok, false);
  assert.match(report.steps[0]!.error!, /keypad key #numpad-1-button is moving after 50 ms/);
  assert.deepEqual(pressed, []);
});

test('a clean launch on a FastSim host resets and relaunches through the host, with no app id', async () => {
  const calls: string[] = [];
  const hello = { platform: 'ios', native: true, commands: ['clock', 'relaunch', 'reset'] };
  const listeners: ((h: unknown) => void)[] = [];
  const device = {
    appId: null,
    server: {
      connected: true,
      hello,
      listen: async () => undefined,
      on: (event: string, listener: (h: unknown) => void) => {
        if (event === 'hello') listeners.push(listener);
      },
      off: () => undefined,
      expectBack: () => undefined,
    },
    command: async (name: string) => {
      calls.push(name);
      if (name === 'relaunch') for (const l of listeners) l(hello);
      return {};
    },
    launchApp: async () => {
      throw new Error('a host has no app to launch by id');
    },
    idle: async () => ({ idle: true }),
  } as unknown as Device;
  const report = await runFlow({ name: 'login', steps: [{ launch: { clean: true } }] }, { device });
  assert.equal(report.ok, true, report.steps[0]?.error);
  assert.deepEqual(calls, ['reset', 'relaunch']);
});
