import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { Base } from '../registry.js';
import { whyFor } from '../runtime.js';

const appWithOwnVersion = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-gate-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.writeFileSync(path.join(root, 'updater.ts'), 'const { AppUpdater } = NativeModules\nexport const BUNDLE_VERSION = AppUpdater.BUNDLE_VERSION\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  return root;
};

const baseOf = (root: string, status: number, o: { commands?: string[]; nativeMocks?: Record<string, { value: number }> } = {}): Base => {
  const hello = { platform: 'ios', native: true, commands: o.commands ?? ['clock'] };
  // Refused at the app's start, long before the command that failed.
  const requests = [{ id: 1, method: 'GET', url: 'http://localhost:3000/settings', status, startedAt: 10, endedAt: 20 }];
  const device = {
    server: { port: 8127, hello, connected: true },
    screen: async () => ({ route: 'Intro', elements: [] }),
    requests: async () => ({ requests, inFlight: 0 }),
    trace: async () => ({ events: [], seq: 0 }),
    command: async () => [],
    logs: async () => ({ logs: [] }),
  };
  return { root, config: { cases: { nativeMocks: o.nativeMocks } }, device: async () => device } as unknown as Base;
};

test('a command that fails after the backend refused the app as too old names the constant the host guessed', async () => {
  const root = appWithOwnVersion();
  try {
    const why = await whyFor(baseOf(root, 417), { route: 'Home' }, Date.now());
    assert.match(why, /^ {2}• 417 GET \/settings refused the app as too old/);
    assert.match(why, /AppUpdater\.BUNDLE_VERSION/);
    assert.match(why, /nativeMocks/);
    assert.doesNotMatch(why, /nothing in the evidence/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('no version refusal is told with another status, a value already set, or on a device', async () => {
  const root = appWithOwnVersion();
  try {
    const quiet = [baseOf(root, 500), baseOf(root, 417, { nativeMocks: { 'AppUpdater.BUNDLE_VERSION': { value: 7 } } }), baseOf(root, 417, { commands: [] })];
    for (const base of quiet) assert.doesNotMatch(await whyFor(base, { route: 'Home' }, Date.now()), /refused the app as too old/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
