import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { letWrite, smoke } from '../commands/smoke.js';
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
// `host`: the app runs on FastSim (starts over through its `relaunch` command, answered after a new hello) or on the
// headless host (mounted again with `reset`); neither has a device simctl or adb would know.
const breakingApp = (o: {
  breaks: string[];
  error: string;
  relaunchedOn?: string | ((n: number) => string | undefined);
  commands?: string[];
  host?: 'fastsim' | 'headless';
}) => {
  let crashed = false;
  let at: string | undefined = 'Home';
  const launches: unknown[] = [];
  const asked: unknown[] = [];
  const navigated: string[] = [];
  const onHello = new Set<() => void>();
  const startOver = () => {
    launches.push(o.host);
    crashed = false;
    at = typeof o.relaunchedOn === 'function' ? o.relaunchedOn(launches.length) : o.relaunchedOn;
  };
  const hello =
    o.host === 'fastsim'
      ? { platform: 'ios', native: true, commands: ['logs', 'clock', 'relaunch', ...(o.commands ?? [])] }
      : o.host === 'headless'
        ? { platform: 'ios', native: false, commands: ['logs', ...(o.commands ?? [])], app: { runtime: 'headless' } }
        : { platform: 'ios', native: true, commands: ['logs', ...(o.commands ?? [])] };
  const device = {
    server: {
      connected: true,
      hello,
      on: (_: string, f: () => void) => onHello.add(f),
      off: (_: string, f: () => void) => onHello.delete(f),
      expectBack: () => undefined,
    },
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
      if (o.host === 'fastsim' && name === 'relaunch') {
        startOver();
        for (const f of [...onHello]) f();
        return { relaunched: true };
      }
      if (o.host === 'headless' && name === 'reset') return startOver();
      return name === 'logs' ? [{ at: 1, level: 'error', source: 'js', text: `${o.error}\n    at Screen (screen.tsx:94)` }] : undefined;
    },
    launchApp: async (id: string, options: unknown) => {
      if (o.host) throw new Error(`Command failed: xcrun simctl launch --terminate-running-process headless ${id}\nInvalid device: headless`);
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

test('a screen in a tab whose navigator the graph cannot place is opened through the navigator routes, not as a top-level name', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-tabs-'));
  let at = { route: 'Home', path: ['Main', 'Home'] };
  const asked: unknown[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    // Wallet is a tab of Main, declared inline where the graph does not see it: only Main with { screen } reaches it.
    navigate: async (name: string, params?: { screen?: string }) => {
      asked.push(params ? [name, params] : [name]);
      if (name === 'Main' && params?.screen === 'Wallet') at = { route: 'Wallet', path: ['Main', 'Wallet'] };
      else if (name === 'Settings') at = { route: 'Settings', path: ['Settings'] };
      else if (name === 'Wallet') throw new Error("No mounted navigator has a screen named Wallet (the root's: Main, Settings).");
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      ...at,
      window: { w: 390, h: 844 },
      elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } }],
    }),
  } as unknown as Device;
  const graph = {
    screens: {
      Main: { route: 'Main', file: 'src/MainTabs.tsx', declaredIn: 'src/App.tsx' },
      Settings: { route: 'Settings', file: 'src/Settings.tsx', declaredIn: 'src/App.tsx' },
      Wallet: { route: 'Wallet', file: 'src/Wallet.tsx', declaredIn: 'src/tabs/index.tsx' },
      Home: { route: 'Home', file: 'src/Home.tsx', declaredIn: 'src/MainTabs.tsx' },
    },
  };
  const { results } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], only: ['Wallet'] });
  assert.deepEqual(asked, [['Wallet'], ['Main', { screen: 'Wallet' }]]);
  assert.equal(results[0]!.reached, 'Wallet');
  assert.ok(results[0]!.ok, results[0]!.problems.join('; '));
});

test('a screen in the stack of a tab, in a file of two tab navigators, goes through each navigator and the tab around it', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-tab-stack-'));
  let at = { route: 'Home', path: ['Shop.Tabs', 'Shop.Home', 'Home'] };
  const asked: unknown[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    // Orders.Main sits in the Shop.Orders tab's stack of Shop.Tabs; a navigator ignores a screen it does not declare.
    navigate: async (name: string, params?: { screen?: string; params?: { screen?: string } }) => {
      asked.push(params ? [name, params] : [name]);
      if (name === 'Shop.Tabs' && params?.screen === 'Shop.Orders' && params.params?.screen === 'Orders.Main')
        at = { route: 'Orders.Main', path: ['Shop.Tabs', 'Shop.Orders', 'Orders.Main'] };
      else if (name === 'Home.Tabs' || name === 'Shop.Tabs') at = { route: `${name}.First`, path: [name] };
      else throw new Error(`No mounted navigator has a screen named ${name} (the root's: Home.Tabs, Shop.Tabs).`);
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      ...at,
      window: { w: 390, h: 844 },
      elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } }],
    }),
  } as unknown as Device;
  const graph = {
    screens: {
      'Home.Tabs': { route: 'Home.Tabs', component: 'HomeTabs', file: 'src/Tabs.tsx', declaredIn: 'src/Root.tsx' },
      'Shop.Tabs': { route: 'Shop.Tabs', component: 'ShopTabs', file: 'src/Tabs.tsx', declaredIn: 'src/Root.tsx' },
      'Orders.Main': { route: 'Orders.Main', component: 'OrdersMain', file: 'src/Orders.tsx', declaredIn: 'src/Tabs.tsx', nestedIn: ['Shop.Orders'] },
    },
  };
  const { results } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], only: ['Orders.Main'] });
  assert.deepEqual(asked.slice(-2), [
    ['Home.Tabs', { screen: 'Shop.Orders', params: { screen: 'Orders.Main' } }],
    ['Shop.Tabs', { screen: 'Shop.Orders', params: { screen: 'Orders.Main' } }],
  ]);
  assert.equal(results[0]!.reached, 'Orders.Main');
  assert.ok(results[0]!.ok, results[0]!.problems.join('; '));
});

test('a screen its navigator declares under a condition that does not hold says so', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-when-'));
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      throw new Error(`No mounted navigator has a screen named ${name} (the root's: Home).`);
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({ route: 'Home', path: ['Home'], window: { w: 390, h: 844 }, elements: [] }),
  } as unknown as Device;
  const graph = {
    screens: {
      Home: { route: 'Home', file: 'src/Home.tsx', declaredIn: 'src/Root.tsx' },
      Labs: { route: 'Labs', file: 'src/Labs.tsx', declaredIn: 'src/Root.tsx', when: '`isTester` (src/Root.tsx:12)' },
    },
  };
  const { results } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], only: ['Labs'] });
  assert.match(results[0]!.problems.join('; '), /declares it only when `isTester` \(src\/Root\.tsx:12\), which does not hold/);
});

test('a tab no navigate opens is opened the way runs reached it: its tab pressed on the screen the press was seen on', async () => {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-press-'));
  fs.mkdirSync(path.join(appRoot, '.lynkeus'), { recursive: true });
  // A case pressed #tab-groups on Feed and landed on Groups; Groups opens no other way.
  fs.writeFileSync(
    path.join(appRoot, '.lynkeus', 'edges.jsonl'),
    `${JSON.stringify({ from: 'Feed', to: 'Groups', via: 'tab-groups', seen: 3, last: '2026-12-06' })}\n`,
  );
  let at = { route: 'Home', path: ['Home'] };
  const pressed: string[] = [];
  const tab = { i: 0, kind: 'button', testId: 'tab-groups', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } };
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      if (name === 'Feed') at = { route: 'Feed', path: ['Social', 'Feed'] };
      else throw new Error(`No mounted navigator has a screen named ${name} (the root's: Home, Social).`);
    },
    waitFor: async () => ({}),
    press: async (target: { testId: string }) => {
      pressed.push(target.testId);
      if (at.route === 'Feed' && target.testId === 'tab-groups') at = { route: 'Groups', path: ['Social', 'Groups'] };
      return { x: 0, y: 0, mode: 'native' };
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({ ...at, window: { w: 390, h: 844 }, elements: [tab] }),
  } as unknown as Device;
  const graph = {
    screens: {
      Home: { route: 'Home', file: 'src/Home.tsx', declaredIn: 'src/App.tsx' },
      Feed: { route: 'Feed', file: 'src/Feed.tsx', declaredIn: 'src/App.tsx' },
      Groups: { route: 'Groups', file: 'src/Groups.tsx', declaredIn: 'src/App.tsx' },
    },
  };
  const { results } = await smoke({ device, graph: graph as never, appRoot, outDir: path.join(appRoot, 'out'), routeParams: [], only: ['Groups'] });
  assert.deepEqual(pressed, ['tab-groups']);
  assert.equal(results[0]!.reached, 'Groups');
  assert.ok(results[0]!.ok, results[0]!.problems.join('; '));
});

test('a route that crashes the app when opened is skipped as needing params, and the app is started again for the rest', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-native-crash-'));
  const server = { connected: true, hello: { platform: 'ios', native: true, commands: [] } };
  let at = 'Home';
  const launches: unknown[] = [];
  const device = {
    server,
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      if (name === 'Detail') {
        server.connected = false;
        throw new Error('App disconnected mid-call: the app is gone');
      }
      at = name;
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      route: at,
      path: [at],
      window: { w: 390, h: 844 },
      elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } }],
    }),
    launchApp: async (id: string, o: unknown) => {
      launches.push([id, o]);
      server.connected = true;
      at = 'Home';
    },
  } as unknown as Device;
  const graph = { screens: { About: {}, Detail: {}, Zebra: {} } };
  const run = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.shop' });
  assert.deepEqual(
    run.results.map((r) => [r.route, r.ok]),
    [
      ['About', true],
      ['Zebra', true],
    ],
  );
  assert.equal(run.skipped.length, 1);
  assert.equal(run.skipped[0]!.by, 'crashed');
  assert.match(run.skipped[0]!.why, /^it crashed the app when opened without params: App disconnected mid-call/);
  assert.deepEqual(launches, [['com.example.shop', { fresh: true }]]);
  assert.equal(run.stopped, undefined);
});

test('a permission prompt a screen raises is its problem, closed before the next route, and none is left at the end', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-prompt-'));
  const server = { connected: true, appState: 'active', hello: { platform: 'ios', native: true, commands: [] } };
  let at = 'Home';
  let alert = false;
  const pressed: unknown[] = [];
  const launches: unknown[] = [];
  const device = {
    server,
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      at = name;
      if (name === 'Scan' || name === 'Upload') {
        alert = true;
        server.appState = 'inactive';
      }
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      route: at,
      path: [at],
      window: { w: 390, h: 844 },
      ...(alert ? { system: { frame: { x: 40, y: 300, w: 310, h: 200 } } } : {}),
      elements: [
        { i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } },
        ...(alert && at === 'Scan'
          ? [
              {
                i: 1,
                kind: 'text',
                system: true,
                text: '“Shop” Would Like to Access the Camera',
                enabled: true,
                depth: 0,
                frame: { x: 50, y: 320, w: 290, h: 40 },
              },
              { i: 2, kind: 'button', system: true, text: 'Don’t Allow', enabled: true, depth: 0, frame: { x: 50, y: 440, w: 140, h: 40 } },
            ]
          : []),
      ],
    }),
    // The deny button of the listed alert answers it; the unlisted one (Upload) only goes with a relaunch.
    press: async (target: { text?: string }) => {
      pressed.push(target);
      if (at === 'Scan' && target.text === 'Don’t Allow') {
        alert = false;
        server.appState = 'active';
      }
      return { x: 0, y: 0, mode: 'native' };
    },
    launchApp: async (id: string) => {
      launches.push(id);
      alert = false;
      server.appState = 'active';
      at = 'Home';
    },
  } as unknown as Device;
  const graph = { screens: { About: {}, Scan: {}, Upload: {} } };
  const run = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.shop' });
  const by = Object.fromEntries(run.results.map((r) => [r.route, r]));
  assert.ok(by.About!.ok);
  assert.match(
    by.Scan!.problems.join('; '),
    /it asks for camera permission \("“Shop” Would Like to Access the Camera"\); smoke closed it \(pressed "Don’t Allow"\)/,
  );
  assert.match(by.Upload!.problems.join('; '), /a system alert or prompt came up over it; smoke closed it \(relaunched the app\)/);
  assert.deepEqual(pressed, [{ text: 'Don’t Allow' }]);
  assert.deepEqual(launches, ['com.example.shop']);
  assert.equal(server.appState, 'active');
  assert.equal(run.stopped, undefined);
});

test('a prompt in the device’s language is answered by its deny button; one smoke cannot close stops the run there', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-stuck-'));
  const server = { connected: true, appState: 'active', hello: { platform: 'ios', native: true, commands: [] } };
  let at = 'Home';
  let alert: 'fotos' | 'cámara' | undefined;
  const pressed: unknown[] = [];
  const navigated: string[] = [];
  const device = {
    server,
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      navigated.push(name);
      at = name;
      if (name === 'Album') alert = 'fotos';
      // The camera's prompt stays queued over the app, a relaunch included, until someone answers it.
      if (name === 'Scan') alert = 'cámara';
      if (alert) server.appState = 'inactive';
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      route: at,
      path: [at],
      window: { w: 390, h: 844 },
      ...(alert ? { system: { frame: { x: 40, y: 300, w: 310, h: 200 } } } : {}),
      elements: [
        { i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } },
        ...(alert
          ? [
              {
                i: 1,
                kind: 'text',
                system: true,
                text: `Shop solicita acceso a la ${alert}`,
                enabled: true,
                depth: 0,
                frame: { x: 50, y: 320, w: 290, h: 40 },
              },
              ...(alert === 'fotos'
                ? [{ i: 2, kind: 'button', system: true, text: 'No permitir', enabled: true, depth: 0, frame: { x: 50, y: 440, w: 140, h: 40 } }]
                : []),
            ]
          : []),
      ],
    }),
    press: async (target: { text?: string }) => {
      pressed.push(target);
      if (alert === 'fotos' && target.text === 'No permitir') {
        alert = undefined;
        server.appState = 'active';
      }
      return { x: 0, y: 0, mode: 'native' };
    },
    launchApp: async () => {
      at = 'Home';
    },
  } as unknown as Device;
  const graph = {
    screens: {
      Album: { route: 'Album', file: 'src/Album.tsx', declaredIn: 'src/App.tsx' },
      Scan: { route: 'Scan', file: 'src/Scan.tsx', declaredIn: 'src/App.tsx' },
      Wallet: { route: 'Wallet', file: 'src/Wallet.tsx', declaredIn: 'src/App.tsx' },
      Zoo: { route: 'Zoo', file: 'src/Zoo.tsx', declaredIn: 'src/App.tsx' },
    },
  };
  const run = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.shop' });
  const by = Object.fromEntries(run.results.map((r) => [r.route, r]));
  assert.match(by.Album!.problems.join('; '), /it asks for photos permission \("Shop solicita acceso a la fotos"\); smoke closed it \(pressed "No permitir"\)/);
  assert.match(by.Scan!.problems.join('; '), /it asks for camera permission .*; smoke could not close it/);
  assert.deepEqual(navigated, ['Album', 'Scan']);
  assert.deepEqual(run.stopped?.untried, ['Wallet', 'Zoo']);
  assert.match(
    run.stopped!.why,
    /smoke could not close it: answer it on the device, or grant it before the run \(`os permissions grant camera`\), then run smoke again$/,
  );
});

test('smoke does not open a navigator, only its screens, unless the navigator is named whole', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-navigator-'));
  const navigated: string[] = [];
  let at = { route: 'Home', path: ['Home'] };
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string, params?: { screen?: string }) => {
      navigated.push(params?.screen ? `${name}>${params.screen}` : name);
      at = params?.screen ? { route: params.screen, path: [name, params.screen] } : { route: name, path: [name] };
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      ...at,
      window: { w: 390, h: 844 },
      elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } }],
    }),
  } as unknown as Device;
  const graph = {
    screens: {
      Home: { route: 'Home', file: 'src/Home.tsx', declaredIn: 'src/App.tsx' },
      Tabs: { route: 'Tabs', file: 'src/Tabs.tsx', declaredIn: 'src/App.tsx' },
    },
  };
  const run = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [] });
  assert.deepEqual(navigated, ['Home', 'Tabs']);
  assert.equal(run.navigators, undefined);
  // Tabs declares a screen: a navigator.
  const nested = { screens: { ...graph.screens, Feed: { route: 'Feed', file: 'src/Feed.tsx', declaredIn: 'src/Tabs.tsx' } } };
  navigated.length = 0;
  const skipped = await smoke({ device, graph: nested as never, appRoot: outDir, outDir, routeParams: [] });
  assert.deepEqual(skipped.navigators, ['Tabs']);
  // Its screen is opened through it.
  assert.deepEqual(navigated, ['Tabs>Feed', 'Home']);
  navigated.length = 0;
  await smoke({ device, graph: nested as never, appRoot: outDir, outDir, routeParams: [], only: ['Tabs'] });
  assert.ok(navigated.includes('Tabs'), navigated.join(', '));
});

test('on FastSim smoke starts the app over through the host, with no app id and no simctl', async () => {
  // A route broke the app's navigation; smoke stopped with "no app id to relaunch", and given one ran simctl against
  // the host's "headless" device.
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-fastsim-'));
  const { device, launches, asked } = breakingApp({ breaks: ['Detail'], error: 'Error: Missing theme provider', relaunchedOn: 'Home', host: 'fastsim' });
  const graph = { screens: { About: {}, Detail: {}, Settings: {} } };
  const run = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [] });
  assert.equal(run.stopped, undefined);
  assert.deepEqual(launches, ['fastsim']);
  assert.deepEqual(
    asked.filter((a) => (a as unknown[])[0] === 'relaunch'),
    [['relaunch']],
  );
  const by = Object.fromEntries(run.results.map((r) => [r.route, r]));
  assert.equal(by.Detail!.ok, false);
  assert.ok(by.Settings!.ok, by.Settings!.problems.join('; '));
});

test('on FastSim a crash that took the agent with it starts the host again, and the skip says what crashed', async () => {
  // A route crashed the app's JavaScript: the connection went with it, so the host's relaunch command had nobody to
  // answer, and smoke stopped with 90 routes untried, saying only that the app was gone.
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-fastsim-crash-'));
  const server = {
    connected: true,
    hello: { platform: 'ios', native: true, commands: ['clock', 'relaunch'] },
    waitForApp: async () => server.hello,
  };
  let at = 'Home';
  const restarts: string[] = [];
  const device = {
    server,
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      if (name === 'Detail') {
        server.connected = false;
        throw new Error('the app is gone (crashed or closed): it disconnected 6.5 s ago and has not dialed back in');
      }
      at = name;
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      route: at,
      path: [at],
      window: { w: 390, h: 844 },
      elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 40, h: 40 } }],
    }),
    command: async () => undefined,
  } as unknown as Device;
  const graph = { screens: { About: {}, Detail: {}, Zebra: {} } };
  const run = await smoke({
    device,
    graph: graph as never,
    appRoot: outDir,
    outDir,
    routeParams: [],
    crashReason: () => (server.connected ? undefined : "the app's JavaScript crashed: TypeError: Cannot read property 'direction' of undefined (at Detail)"),
    restartHost: async () => {
      restarts.push('host');
      server.connected = true;
      at = 'Home';
      return true;
    },
  });
  assert.equal(run.stopped, undefined);
  assert.deepEqual(restarts, ['host']);
  assert.deepEqual(
    run.results.map((r) => [r.route, r.ok]),
    [
      ['About', true],
      ['Zebra', true],
    ],
  );
  assert.match(run.skipped[0]!.why, /crashed the app when opened without params: the app's JavaScript crashed: TypeError: Cannot read property 'direction'/);
});

test('on the headless host smoke mounts the app again, keeping what it stored', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-headless-'));
  const { device, launches, asked } = breakingApp({ breaks: ['Detail'], error: 'Error: Missing theme provider', relaunchedOn: 'Home', host: 'headless' });
  const graph = { screens: { About: {}, Detail: {}, Settings: {} } };
  const run = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [], appId: 'com.example.chat' });
  assert.equal(run.stopped, undefined);
  assert.deepEqual(launches, ['headless']);
  assert.deepEqual(
    asked.filter((a) => (a as unknown[])[0] === 'reset'),
    [['reset', { relaunch: true }]],
  );
  assert.ok(run.results.find((r) => r.route === 'Settings')!.ok);
});

test('a route an earlier smoke run found throwing without params is not opened again unless named', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-earlier-'));
  fs.mkdirSync(path.join(parent, '2026-01-01T00-00-00-000Z'));
  fs.writeFileSync(
    path.join(parent, '2026-01-01T00-00-00-000Z', 'summary.json'),
    JSON.stringify({ results: [], skipped: [{ route: 'Detail', why: 'it threw when opened without params: TypeError: x', by: 'threw' }] }),
  );
  const opened: string[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => void opened.push(name),
    idle: async () => ({ idle: true }),
    screen: async () => ({ route: opened.at(-1) ?? 'About', path: [opened.at(-1) ?? 'About'], window: { w: 390, h: 844 }, elements: [] }),
  } as unknown as Device;
  const graph = { screens: { About: {}, Detail: {} } };
  const first = await smoke({ device, graph: graph as never, appRoot: parent, outDir: path.join(parent, '2026-01-02T00-00-00-000Z'), routeParams: [] });
  assert.deepEqual(opened, ['About']);
  assert.deepEqual(first.skipped, [
    { route: 'Detail', why: 'it threw when opened without params: TypeError: x, in an earlier smoke run; name the route to open it again', by: 'read' },
  ]);
  // Remembered through the run that skipped it, and opened when named.
  const named = await smoke({
    device,
    graph: graph as never,
    appRoot: parent,
    outDir: path.join(parent, '2026-01-03T00-00-00-000Z'),
    routeParams: [],
    only: ['Detail'],
  });
  assert.deepEqual(named.skipped, []);
  assert.deepEqual(opened, ['About', 'Detail']);
  const after = await smoke({ device, graph: graph as never, appRoot: parent, outDir: path.join(parent, '2026-01-04T00-00-00-000Z'), routeParams: [] });
  assert.deepEqual(after.skipped, []);
});

test('on a host with no network a remote image that got no answer is no problem of the screen; a local one or an API call is', async () => {
  const { problemsOf } = await import('../knowledge/problems.js');
  const screen = {
    route: 'Feeds.Main',
    path: ['Feeds.Main'],
    elements: [{ i: 0, kind: 'button', testId: 'go', frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: true, depth: 0 }],
  } as never;
  const lost = (url: string) => ({ id: 1, method: 'GET', url, status: 0, startedAt: 0, error: 'network error' });
  const requests = [
    lost('https://cdn.example.com/coins/BTC.svg?v=2'),
    lost('https://cdn.example.com/coins/BTC.svg?v=2'),
    lost('https://api.example.com/feed'),
    lost('http://localhost:3000/a.png'),
  ];
  assert.deepEqual(problemsOf(screen, requests, undefined, { noNetwork: true }), ['0 GET /feed', '0 GET /a.png']);
  assert.deepEqual(problemsOf(screen, requests), ['0 GET /coins/BTC.svg?v=2', '0 GET /feed', '0 GET /a.png']);
});

test('smoke --read-only blocks writes before the first route, counts them, and clears the rules at the end, an error included', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-readonly-'));
  const calls: { action?: string; method?: string; status?: number }[] = [];
  let sentBefore = 0;
  let failNext = false;
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] } },
    command: async (name: string, params: { action?: string; method?: string; status?: number }) => {
      assert.equal(name, 'netmock');
      calls.push(params);
      return {};
    },
    requests: async () => ({
      requests: [
        { id: 1, method: 'GET', url: '/a', status: 200, startedAt: 0 },
        { id: 2, method: 'POST', url: '/b', status: 403, startedAt: 0, mocked: true },
        { id: 3, method: 'delete', url: '/c', status: 200, startedAt: 0 },
      ],
    }),
    navigate: async () => {
      sentBefore = calls.length;
      if (failNext) throw new Error('boom');
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({ route: 'About', path: ['About'], elements: [], window: { w: 390, h: 844 } }),
  } as unknown as Device;
  const run = await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [], readOnly: true });
  assert.equal(sentBefore, 5, 'clear and one rule per write method are up before the first route');
  assert.deepEqual(
    calls.slice(1, 5).map((c) => [c.method, c.status]),
    [
      ['POST', 403],
      ['PUT', 403],
      ['PATCH', 403],
      ['DELETE', 403],
    ],
  );
  assert.deepEqual([run.results[0]!.writes, run.results[0]!.blocked], [2, 1]);
  assert.equal(calls.at(-1)!.action, 'clear');

  calls.length = 0;
  const plain = await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [] });
  assert.equal(calls.length, 0, 'without --read-only no rule is set');
  assert.equal(plain.results[0]!.blocked, undefined);

  // A run that throws still leaves no rule behind.
  (device as unknown as { screen: () => Promise<never> }).screen = async () => {
    throw new Error('lost');
  };
  failNext = true;
  await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [], readOnly: true }).catch(() => undefined);
  assert.equal(calls.at(-1)!.action, 'clear');
});

// A scanner one screen opens stays over every route after it until the app starts again: each was read as clean.
test('a view an earlier route left in front is taken away by starting the app again, and a screen whose controls are all covered is a problem', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-front-'));
  let scanner = false;
  let at = 'Home';
  let launches = 0;
  const onHello = new Set<() => void>();
  const own: Record<string, string[]> = { Activate: ['activate-next'], Billing: ['save-address', 'billing-back'], Pin: [] };
  const device = {
    server: {
      connected: true,
      hello: { platform: 'ios', native: true, commands: ['clock', 'relaunch'] },
      on: (_: string, f: () => void) => onHello.add(f),
      off: (_: string, f: () => void) => onHello.delete(f),
      expectBack: () => undefined,
    },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      at = name;
      if (name === 'Activate') scanner = true;
    },
    idle: async () => ({ idle: true }),
    screen: async () => {
      const mine = (own[at] ?? []).map((testId, i) => ({
        i: i + 1,
        kind: 'button',
        enabled: true,
        depth: 1,
        testId,
        frame: { x: 20, y: 100 + 60 * i, w: 300, h: 50 },
        ...(scanner ? { covered: true, coveredBy: 11 } : {}),
      }));
      const over = scanner
        ? [
            { i: 10, kind: 'view', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 390, h: 844 } },
            { i: 11, kind: 'button', enabled: true, depth: 0, testId: 'scanner-back', frame: { x: 20, y: 76, w: 20, h: 20 } },
            { i: 12, kind: 'text', enabled: true, depth: 0, text: 'Scan a code', frame: { x: 0, y: 110, w: 390, h: 20 } },
          ]
        : [];
      return {
        route: at,
        path: [at],
        window: { w: 390, h: 844 },
        elements: [{ i: 0, kind: 'view', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 390, h: 844 } }, ...mine, ...over],
      };
    },
    command: async (name: string) => {
      if (name !== 'relaunch') return undefined;
      launches += 1;
      scanner = false;
      at = 'Home';
      for (const f of [...onHello]) f();
      return { relaunched: true };
    },
  } as unknown as Device;
  const graph = { screens: { Activate: {}, Billing: {}, Pin: {} } };
  const { results } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [] });
  const by = Object.fromEntries(results.map((r) => [r.route, r]));
  assert.equal(by.Activate!.ok, false);
  assert.match(by.Activate!.problems.join('; '), /every control on it is covered: a touch reaches #scanner-back, "Scan a code" instead/);
  assert.ok(by.Billing!.ok, by.Billing!.problems.join('; '));
  assert.ok(by.Pin!.ok, by.Pin!.problems.join('; '));
  // Once, for Billing: Pin opened on an app the scanner had already left.
  assert.equal(launches, 1);
  const saved = JSON.parse(fs.readFileSync(by.Billing!.screen!, 'utf8')) as { screen: { elements: { testId?: string }[] } };
  assert.ok(!saved.screen.elements.some((e) => e.testId === 'scanner-back'));
});

test('a view in front that a relaunch does not take away is the app’s own: it is not relaunched for again', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-front-kept-'));
  let at = 'Home';
  let launches = 0;
  const onHello = new Set<() => void>();
  const device = {
    server: {
      connected: true,
      hello: { platform: 'ios', native: true, commands: ['clock', 'relaunch'] },
      on: (_: string, f: () => void) => onHello.add(f),
      off: (_: string, f: () => void) => onHello.delete(f),
      expectBack: () => undefined,
    },
    requests: async () => ({ requests: [] }),
    navigate: async (name: string) => {
      at = name;
    },
    idle: async () => ({ idle: true }),
    screen: async () => ({
      route: at,
      path: [at],
      window: { w: 390, h: 844 },
      elements: [
        { i: 0, kind: 'button', enabled: true, depth: 0, testId: `${at}-go`, covered: true, coveredBy: 2, frame: { x: 0, y: 0, w: 40, h: 40 } },
        { i: 1, kind: 'view', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 390, h: 844 } },
        { i: 2, kind: 'button', enabled: true, depth: 1, parent: 1, testId: 'consent-accept', frame: { x: 0, y: 0, w: 40, h: 40 } },
      ],
    }),
    command: async (name: string) => {
      if (name !== 'relaunch') return undefined;
      launches += 1;
      at = 'Home';
      for (const f of [...onHello]) f();
      return { relaunched: true };
    },
  } as unknown as Device;
  const graph = { screens: { A: {}, B: {}, C: {}, D: {} } };
  const { results } = await smoke({ device, graph: graph as never, appRoot: outDir, outDir, routeParams: [] });
  assert.equal(launches, 1);
  assert.ok(results.every((r) => r.problems.some((p) => p.includes('#consent-accept'))));
});

test('letWrite lets writes through while it runs, and blocks them again even when it throws', async () => {
  const calls: string[] = [];
  const device = { command: async (_: string, p: { action: string; method?: string }) => void calls.push(p.method ?? p.action) } as unknown as Device;
  const blocked = ['clear', 'POST', 'PUT', 'PATCH', 'DELETE'];
  assert.equal(await letWrite(device, async () => calls.push('sign in')), 2);
  assert.deepEqual(calls, ['clear', 'sign in', ...blocked]);
  calls.length = 0;
  await assert.rejects(
    letWrite(device, async () => Promise.reject(new Error('refused'))),
    /refused/,
  );
  assert.deepEqual(calls, ['clear', ...blocked]);
});
