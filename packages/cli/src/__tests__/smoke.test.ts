import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { smoke } from '../commands/smoke.js';
import type { Device } from '../device/driver.js';

test('a phone’s smoke picture is taken once the screen stops moving', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-'));
  // Mid-push twice, then the screen at rest.
  const pictures = ['previous', 'half', 'about', 'about'];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async () => undefined,
    idle: async () => ({ idle: true }),
    screen: async () => ({ route: 'About', path: ['About'], elements: [], window: { w: 390, h: 844 } }),
    screenshot: async (file: string) => fs.writeFileSync(file, pictures.shift() ?? 'about'),
  } as unknown as Device;
  const results = await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [], screenshots: true });
  assert.equal(fs.readFileSync(results[0]!.screenshot!, 'utf8'), 'about');
});

test('smoke reads a screen once it has stopped moving, not while its controls read as covered', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-covered-'));
  let reads = 0;
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async () => undefined,
    idle: async () => ({ idle: true }),
    screen: async () => {
      reads += 1;
      const covered = reads < 3;
      return {
        route: 'About',
        path: ['About'],
        window: { w: 390, h: 844 },
        elements: [{ i: 0, kind: 'button', covered, enabled: true, depth: 0, frame: { x: covered ? 200 : 0, y: 0, w: 40, h: 40 } }],
      };
    },
  } as unknown as Device;
  const results = await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [] });
  const saved = JSON.parse(fs.readFileSync(results[0]!.screen!, 'utf8')) as { screen: { elements: { covered: boolean }[] } };
  assert.equal(saved.screen.elements[0]!.covered, false);
});

test('smoke opens a screen of a nested navigator through its parent, and says when a screen could not be opened', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-nested-'));
  let at = { route: 'About', path: ['About'] };
  const asked: unknown[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    // Only the root's screens open by name; Books opens through Library. Settings opens nowhere.
    navigate: async (name: string, params?: { screen?: string }) => {
      asked.push(params ? [name, params] : [name]);
      if (name === 'About') at = { route: 'About', path: ['About'] };
      if (name === 'Library' && params?.screen === 'Books') at = { route: 'Books', path: ['Library', 'Books'] };
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({ ...at, window: { w: 390, h: 844 }, elements: [] }),
  } as unknown as Device;
  const graph = {
    screens: {
      About: { route: 'About', file: 'src/About.tsx', declaredIn: 'src/App.tsx' },
      Library: { route: 'Library', file: 'src/LibraryTabs.tsx', declaredIn: 'src/App.tsx' },
      Books: { route: 'Books', file: 'src/Books.tsx', declaredIn: 'src/LibraryTabs.tsx' },
      Settings: { route: 'Settings', file: null, declaredIn: 'src/Missing.tsx' },
    },
  };
  const results = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], only: ['About', 'Books', 'Settings'] });
  const by = Object.fromEntries(results.map((r) => [r.route, r]));
  assert.deepEqual(asked, [['About'], ['Library', { screen: 'Books' }], ['Settings']]);
  assert.equal(by.Books!.reached, 'Books');
  assert.ok(!by.Books!.problems.some((p) => /landed|could not/.test(p)), by.Books!.problems.join('; '));
  assert.ok(by.Settings!.problems.includes('could not open it: still on Books'), by.Settings!.problems.join('; '));
});

test('a route that throws while rendering is named, and smoke relaunches the app instead of failing every route after it', async () => {
  // Trial run 35: (add-server)/login threw "Cannot convert undefined value to object", the red box stayed up, and the
  // 129 routes after it each failed after 10 s with "Navigation container not found yet".
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-crash-'));
  let crashed = false;
  let at = 'About';
  const launches: unknown[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: ['logs'] } },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      if (crashed) throw new Error('Navigation container not found yet');
      at = name;
      if (name === 'Login') crashed = true;
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      route: at,
      path: [at],
      window: { w: 390, h: 844 },
      elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } }],
    }),
    command: async (name: string) =>
      name === 'logs'
        ? [{ at: 1, level: 'error', source: 'js', text: 'TypeError: Cannot convert undefined value to object\n    at Login (login/index.tsx:94)' }]
        : undefined,
    launchApp: async (id: string, o: unknown) => {
      launches.push([id, o]);
      crashed = false;
      at = 'Home';
    },
  } as unknown as Device;
  const graph = { screens: { About: {}, Login: {}, Settings: {}, Zebra: {} } };
  const results = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.chat' });
  const by = Object.fromEntries(results.map((r) => [r.route, r]));
  assert.equal(by.Login!.ok, false);
  assert.match(by.Login!.problems.join('; '), /screens unmounted after it opened: TypeError: Cannot convert undefined value to object \(a render error/);
  assert.ok(by.Settings!.ok, by.Settings!.problems.join('; '));
  assert.ok(by.Zebra!.ok, by.Zebra!.problems.join('; '));
  // Relaunched once, keeping the app's data: a fresh launch would sign it out.
  assert.deepEqual(launches, [['com.example.chat', { fresh: false }]]);
});
