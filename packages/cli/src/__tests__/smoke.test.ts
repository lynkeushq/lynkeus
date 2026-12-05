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
  const { results } = await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [], screenshots: true });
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
  const { results } = await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [] });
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
  const { results } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], only: ['About', 'Books', 'Settings'] });
  const by = Object.fromEntries(results.map((r) => [r.route, r]));
  assert.deepEqual(asked, [['About'], ['Library', { screen: 'Books' }], ['Settings']]);
  assert.equal(by.Books!.reached, 'Books');
  assert.ok(!by.Books!.problems.some((p) => /landed|could not/.test(p)), by.Books!.problems.join('; '));
  assert.ok(by.Settings!.problems.includes('could not open it: still on Books'), by.Settings!.problems.join('; '));
});

// A fake app whose `breaks` routes unmount its screens once opened, logging `error`; a relaunch mounts them again on
// `relaunchedOn` (undefined: it comes back without navigation).
const breakingApp = (o: { breaks: string[]; error: string; relaunchedOn?: string | ((n: number) => string | undefined); commands?: string[] }) => {
  let crashed = false;
  let at: string | undefined = 'Home';
  const launches: unknown[] = [];
  const asked: unknown[] = [];
  const navigated: string[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: ['logs', ...(o.commands ?? [])] } },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      if (crashed || at === undefined) throw new Error('Navigation container not found yet');
      navigated.push(name);
      at = name;
      if (o.breaks.includes(name)) crashed = true;
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      route: crashed ? undefined : at,
      path: crashed || !at ? [] : [at],
      window: { w: 390, h: 844 },
      elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } }],
    }),
    command: async (name: string, params?: unknown) => {
      asked.push(params === undefined ? [name] : [name, params]);
      return name === 'logs' ? [{ at: 1, level: 'error', source: 'js', text: `${o.error}\n    at Screen (screen.tsx:94)` }] : undefined;
    },
    launchApp: async (id: string, options: unknown) => {
      launches.push([id, options]);
      crashed = false;
      at = typeof o.relaunchedOn === 'function' ? o.relaunchedOn(launches.length) : o.relaunchedOn;
    },
  } as unknown as Device;
  return { device, launches, asked, navigated };
};

test('a route that throws a TypeError opened without params is skipped as needing them, and smoke restarts the app to go on', async () => {
  // A detail screen reading route.params threw "right operand of 'in' is not an object"; smoke brought the app to the
  // front without restarting it, and the 108 routes after it each failed "Navigation container not found yet".
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-crash-'));
  const { device, launches } = breakingApp({ breaks: ['Detail'], error: "TypeError: right operand of 'in' is not an object", relaunchedOn: 'Home' });
  const told: string[] = [];
  const graph = { screens: { About: {}, Detail: {}, Settings: {}, Zebra: {} } };
  const run = await smoke({
    device,
    graph: graph as never,
    appRoot: outDir,
    outDir,
    routeParams: [],
    appId: 'com.example.chat',
    onSkip: (s) => told.push(s.route),
  });
  assert.deepEqual(
    run.results.map((r) => [r.route, r.ok]),
    [
      ['About', true],
      ['Settings', true],
      ['Zebra', true],
    ],
  );
  assert.deepEqual(run.skipped, [
    { route: 'Detail', why: "it threw when opened without params: TypeError: right operand of 'in' is not an object", by: 'threw' },
  ]);
  assert.deepEqual(told, ['Detail']);
  assert.equal(run.stopped, undefined);
  // A new process (what the app stored stays): brought to the front, the tree the error unmounted stayed unmounted.
  assert.deepEqual(launches, [['com.example.chat', { fresh: true }]]);
  const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'summary.json'), 'utf8')) as { skipped: unknown[] };
  assert.equal(summary.skipped.length, 1);
});

test('a route that throws any other error while rendering keeps it as its problem', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-crash-other-'));
  const { device } = breakingApp({ breaks: ['Login'], error: 'Error: Missing theme provider', relaunchedOn: 'Home' });
  const graph = { screens: { About: {}, Login: {}, Settings: {} } };
  const { results, skipped } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.chat' });
  const by = Object.fromEntries(results.map((r) => [r.route, r]));
  assert.equal(by.Login!.ok, false);
  assert.match(by.Login!.problems.join('; '), /screens unmounted after it opened: Error: Missing theme provider \(a render error/);
  assert.ok(by.Settings!.ok, by.Settings!.problems.join('; '));
  assert.deepEqual(skipped, []);
});

test('after a relaunch smoke goes back to the route it started on', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-back-'));
  // The app restores the last route it stood on before the one that broke.
  const { device, navigated } = breakingApp({ breaks: ['Detail'], error: 'TypeError: x is undefined', relaunchedOn: 'About' });
  const graph = { screens: { About: {}, Detail: {}, Settings: {} } };
  const { results } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.chat' });
  assert.deepEqual(navigated, ['About', 'Detail', 'Home', 'Settings']);
  assert.ok(results.every((r) => r.ok));
});

test('an app that comes back without its navigation after a relaunch stops the run with the reason, not every route after it', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-stuck-'));
  // On launch it restores the route that broke, and breaks again.
  const { device, launches } = breakingApp({ breaks: ['Detail'], error: 'Error: boom', relaunchedOn: undefined });
  const screens = Object.fromEntries(['About', 'Detail', ...Array.from({ length: 20 }, (_, i) => `Z${i}`)].map((r) => [r, {}]));
  const started = performance.now();
  const run = await smoke({ device, graph: { screens } as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.chat' });
  assert.ok(performance.now() - started < 2000);
  assert.equal(launches.length, 1);
  assert.match(run.stopped!.why, /came back without its navigation after a relaunch: it may restore Detail, the route that broke it, on launch/);
  assert.equal(run.stopped!.untried.length, 20);
  assert.deepEqual(
    run.results.map((r) => r.route),
    ['About', 'Detail'],
  );
});

test('routes failing the same way in a row stop the run', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-same-'));
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async () => {
      throw new Error('timed out after 10000ms waiting for navigate');
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({ route: 'Home', path: ['Home'], window: { w: 390, h: 844 }, elements: [] }),
  } as unknown as Device;
  const screens = Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F'].map((r) => [r, {}]));
  const run = await smoke({ device, graph: { screens } as never, appRoot: outDir, outDir, routeParams: [] });
  assert.equal(run.results.length, 3);
  assert.equal(run.stopped!.why, '3 routes in a row failed the same way: timed out after 10000ms waiting for navigate');
  assert.deepEqual(run.stopped!.untried, ['D', 'E', 'F']);
});

test('smoke with "logbox": "dismiss" keeps LogBox closed from the start and after each relaunch, and reports the errors it closed', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-logbox-'));
  const app = breakingApp({ breaks: ['Detail'], error: 'Error: boom', relaunchedOn: 'Home', commands: ['logbox'] });
  const base = app.device.command.bind(app.device);
  let closed: unknown[] = [];
  (app.device as { command: unknown }).command = async (name: string, params?: unknown) => {
    const answer = await base(name, params);
    if (name !== 'logbox' || (params as { keepOut?: boolean }).keepOut) return answer;
    const dismissed = closed;
    closed = [];
    return { dismissed };
  };
  const navigate = app.device.navigate.bind(app.device);
  (app.device as { navigate: unknown }).navigate = async (name: string) => {
    await navigate(name);
    if (name === 'About')
      closed = [
        { level: 'error', message: 'Error: failed to load avatar' },
        { level: 'warn', message: 'VirtualizedLists should never be nested' },
      ];
  };
  const graph = { screens: { About: {}, Detail: {}, Settings: {} } };
  const { results } = await smoke({
    device: app.device,
    graph: graph as never,
    appRoot: outDir,
    outDir,
    routeParams: [],
    appId: 'com.example.chat',
    logbox: 'dismiss',
  });
  assert.equal(app.asked.filter((a) => JSON.stringify(a) === JSON.stringify(['logbox', { keepOut: true }])).length, 2);
  const about = results.find((r) => r.route === 'About')!;
  assert.deepEqual(about.problems, ['LogBox showed an error: "Error: failed to load avatar" (closed by "logbox": "dismiss")']);
});

test('a route whose screen reads route.params with no default is not opened, and the reason is said', async () => {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-reads-'));
  fs.mkdirSync(path.join(appRoot, 'src'));
  fs.writeFileSync(
    path.join(appRoot, 'src/Detail.tsx'),
    "export const Detail = ({ route }) => {\n  if ('id' in route.params) return null;\n  return null;\n};\n",
  );
  fs.writeFileSync(path.join(appRoot, 'src/About.tsx'), 'export const About = ({ route }) => route.params?.tab ?? null;\n');
  const opened: string[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      opened.push(name);
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({ route: opened.at(-1) ?? 'Home', path: [opened.at(-1) ?? 'Home'], window: { w: 390, h: 844 }, elements: [] }),
  } as unknown as Device;
  const graph = {
    screens: {
      About: { route: 'About', file: 'src/About.tsx', declaredIn: 'src/App.tsx' },
      Detail: { route: 'Detail', file: 'src/Detail.tsx', declaredIn: 'src/App.tsx' },
    },
  };
  const { skipped } = await smoke({ device, graph: graph as never, appRoot, outDir: path.join(appRoot, 'out') });
  assert.deepEqual(opened, ['About']);
  assert.deepEqual(skipped, [
    { route: 'Detail', why: "its screen reads if ('id' in route.params) return null; (src/Detail.tsx:2) with no default", by: 'read' },
  ]);
});
