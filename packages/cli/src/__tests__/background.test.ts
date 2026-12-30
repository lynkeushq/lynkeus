import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { AgentServer } from 'lynkeus-client';
import type { Element, Screen } from 'lynkeus-protocol';

import { parseCase } from '../cases/format.js';
import { runCase } from '../cases/runner.js';
import { crawl, describeCrawl, inPlaceChange } from '../commands/crawl.js';
import { driveCommands } from '../commands/drive.js';
import { Device } from '../device/driver.js';
import type { PlatformLifecycle } from '../device/platform.js';
import { type Base, register } from '../registry.js';

register(driveCommands);

const button = (i: number, testId: string, y: number): Element => ({
  i,
  kind: 'button',
  testId,
  frame: { x: 100, y, w: 200, h: 40 },
  enabled: true,
  depth: 1,
});

type Launch = { appId: string; fresh: boolean };

/**
 * A phone's app as the driver sees it: a showroom screen whose Community control opens a link, which puts the
 * browser in front. While the app is in the background it answers nothing, as a suspended app does.
 */
const phoneApp = (options: {
  opensWith: 'url' | 'appstate' | 'late' | 'view' | 'late-view' | 'logbox';
  comesBack?: boolean;
  withToggle?: boolean;
  moves?: boolean;
  /** A plain button that hides the balance in place; `counter` adds one at each press instead, which a second press does not undo. */
  withEye?: 'flip' | 'counter';
}) => {
  const server = Object.assign(new EventEmitter(), {
    connected: true,
    appState: 'active' as string,
    hello: { event: 'hello', protocolVersion: 1, platform: 'ios', native: true, commands: [] },
    port: 8123,
    listen: async () => undefined,
    waitForApp: async () => server.hello,
    call: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (server.appState === 'background') throw new Error(`${method} timed out after 2800ms: the app went to the background (another app is in front)`);
      calls.push(method === 'press' ? `press ${String(params?.testId ?? JSON.stringify(params?.text))}` : method);
      if (late && JSON.stringify(params ?? {}).includes('community-about')) {
        late = false;
        goAway();
        throw new Error(`${method} timed out after 2800ms: the app went to the background (another app is in front)`);
      }
      // An in-app browser stays inside the app's process, which stays active: every press under it is refused. One
      // that comes up late is up by the next press.
      if (method === 'press' && lateView && params?.testId !== 'community-slack') {
        lateView = false;
        screen.system = { frame: { x: 0, y: 0, w: 400, h: 800 } };
      }
      if (method === 'press' && screen.system && params?.testId !== 'community-slack')
        throw new Error(`press ${String(params?.testId)}: it is under a view the app did not draw`);
      if (method === 'screen') return structuredClone(screen);
      if (method === 'find') return screen.elements.find((e) => (params?.testId !== undefined ? e.testId === params.testId : e.text === params?.text)) ?? null;
      if (method === 'trace') return { last: 0, events: [] };
      if (method === 'requests') return { inFlight: 0, requests: [] };
      if (method === 'waitFor') return { passed: true };
      // The agent waits for the screen to go quiet before it answers; the OS takes about as long to put another app up.
      if (method === 'idle') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (server.appState === 'background') throw new Error('idle timed out after 2800ms: the app went to the background (another app is in front)');
        return {};
      }
      if (method === 'navigate' || method === 'back') return {};
      if (method === 'logbox') {
        const asked = (params ?? {}) as { dismiss?: boolean; keepOut?: boolean };
        if (typeof asked.keepOut === 'boolean') keepOut = asked.keepOut;
        if (asked.dismiss && screen.logbox) {
          kept.push({ level: screen.logbox.level, message: screen.logbox.message });
          delete screen.system;
          delete screen.logbox;
        }
        return { dismissed: kept.splice(0) };
      }
      if (method === 'press') {
        if (params?.testId === 'balance-eye') {
          const balance = screen.elements.find((e) => e.testId === 'balance')!;
          if (options.withEye === 'counter') balance.text = String(Number(balance.text) + 1);
          else {
            // Masked, as a privacy mode empties a balance: another element than the pressed one, resized.
            balance.text = balance.text === '$1,234' ? '' : '$1,234';
            balance.frame = { ...balance.frame, w: balance.text ? 200 : 40 };
          }
          return { x: 0, y: 0, mode: 'native' };
        }
        if (options.moves && params?.testId === 'community-about')
          return { x: 200, y: 320, mode: 'native', moved: { from: { x: 100, y: 300, w: 200, h: 40 }, to: { x: 100, y: 420, w: 200, h: 40 } } };
        if (params?.testId !== 'community-slack') return { x: 0, y: 0, mode: 'native' };
        if (options.opensWith === 'late') late = true;
        else if (options.opensWith === 'view') screen.system = { frame: { x: 0, y: 0, w: 400, h: 800 } };
        else if (options.opensWith === 'late-view') lateView = true;
        else if (options.opensWith === 'logbox') {
          const message = "TypeError: undefined is not an object (evaluating 'user.name')";
          if (keepOut) kept.push({ level: 'fatal', message });
          else {
            // LogBox's inspector is a window of its own over the app, as an in-app browser is, but the app draws it.
            screen.system = { frame: { x: 0, y: 0, w: 400, h: 800 } };
            screen.logbox = { shown: 'inspector', level: 'fatal', message, logs: 1 };
          }
        } else setTimeout(() => goAway(), 5);
        return { x: 0, y: 0, mode: 'native', ...(options.opensWith === 'url' ? { opened: 'https://community.infinite.red' } : {}) };
      }
      return null;
    },
  });
  const calls: string[] = [];
  let late = false;
  let lateView = false;
  let keepOut = false;
  const kept: { level: string; message: string }[] = [];
  const goAway = () => {
    server.appState = 'background';
    server.emit('appstate', { event: 'appstate', state: 'background' });
  };
  const screen: Screen = {
    route: 'Demo.Community',
    path: ['Demo', 'Demo.Community'],
    elements: [
      button(0, 'community-slack', 200),
      button(1, 'community-about', 300),
      { i: 2, kind: 'text', text: 'Join the community', frame: { x: 20, y: 100, w: 300, h: 20 }, enabled: true, depth: 1 },
      ...(options.withToggle
        ? [
            { ...button(3, 'hide-balance', 400), toggle: true },
            // A settings row whose own switch is what it flips.
            button(4, 'notifications-row', 500),
            { i: 5, kind: 'switch' as const, frame: { x: 250, y: 505, w: 40, h: 30 }, enabled: true, depth: 2, parent: 4 },
            // An app's own checkbox an older agent does not mark: its testID says what it is.
            button(8, 'toggle-debug-button', 560),
          ]
        : []),
      ...(options.withEye
        ? [
            button(6, 'balance-eye', 600),
            {
              i: 7,
              kind: 'text' as const,
              testId: 'balance',
              text: options.withEye === 'counter' ? '0' : '$1,234',
              frame: { x: 20, y: 640, w: 200, h: 20 },
              enabled: true,
              depth: 1,
            },
          ]
        : []),
    ],
    commit: 1,
    busy: false,
    window: { w: 400, h: 800 },
    costMs: 1,
  };
  const launches: Launch[] = [];
  const lifecycle: PlatformLifecycle = {
    launchApp: async (_device, appId, fresh) => {
      launches.push({ appId, fresh });
      if (fresh) delete screen.system;
      if (!fresh && options.comesBack === false) return;
      setTimeout(() => {
        server.appState = 'active';
        server.emit('appstate', { event: 'appstate', state: 'active' });
        if (fresh) server.emit('hello', server.hello);
      }, 5);
    },
    running: async () => true,
    screenshot: async () => undefined,
    recordVideo: async () => {
      throw new Error('not filmed here');
    },
    freezeChrome: async () => undefined,
  };
  const device = new Device({ id: 'sim-1', name: 'iPhone', platform: 'ios', type: 'simulator', connected: true } as never, {
    server: server as unknown as AgentServer,
    appId: 'com.example.ignite',
    lifecycle,
  });
  return { device, server, calls, launches, goAway, screen };
};

const outDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-crawl-'));

for (const opensWith of ['url', 'appstate'] as const) {
  test(`a crawl press that opens another app (${opensWith === 'url' ? 'a link' : 'no link, only AppState'}) is a transition out, never pressed again, and the app comes back`, async () => {
    const { device, calls, launches } = phoneApp({ opensWith });
    const { transitions } = await crawl({ device, outDir: outDir(), depth: 1, maxActions: 20 });
    const out = transitions.find((t) => t.button.testId === 'community-slack');
    assert.equal(out?.to, 'outside');
    assert.deepEqual(out?.problems, []);
    assert.equal(out?.outside?.opened, opensWith === 'url' ? 'https://community.infinite.red' : undefined);
    assert.equal(out?.toRoute, undefined, 'no edge is learned to a screen of another app');
    // Brought back as it was (simctl launch without terminating), not relaunched.
    assert.deepEqual(launches, [{ appId: 'com.example.ignite', fresh: false }]);
    assert.equal(calls.filter((c) => c === 'press community-slack').length, 1);
    assert.ok(calls.includes('press community-about'), 'the crawl went on with the next control');
    assert.equal(device.inBackground, false);
  });
}

for (const opensWith of ['view', 'late-view'] as const) {
  test(`a crawl press that raises an in-app browser${opensWith === 'late-view' ? ' after it was answered' : ''} leaves the app: the view is closed and the crawl goes on`, async () => {
    const { device, calls, launches } = phoneApp({ opensWith });
    // What the app raises on launch (a lock screen) is dealt with after each relaunch, before the crawl goes on.
    let afterRelaunch = 0;
    const { transitions } = await crawl({
      device,
      outDir: outDir(),
      depth: 1,
      maxActions: 20,
      afterRelaunch: async () => {
        afterRelaunch += 1;
      },
    });
    assert.ok(afterRelaunch > 0);
    assert.equal(afterRelaunch, launches.filter((l) => l.fresh).length);
    const out = transitions.find((t) => t.button.testId === 'community-slack');
    assert.equal(out?.to, 'outside');
    assert.equal(out?.outside?.view, true);
    assert.equal(out?.toRoute, undefined);
    assert.ok(
      launches.some((l) => l.fresh),
      'relaunched to close a view nothing inside the app can reach',
    );
    assert.equal(calls.filter((c) => c === 'press community-slack').length, 1, 'never pressed again');
    assert.deepEqual(transitions.find((t) => t.button.testId === 'community-about')?.problems, []);
    assert.ok(calls.includes('press community-about'), 'the crawl went on with the next control');
  });
}

test('LogBox coming up after a crawl press is that press’s problem, with its error, and the crawl closes it and goes on in the app', async () => {
  const { device, calls, launches } = phoneApp({ opensWith: 'logbox' });
  const { transitions } = await crawl({ device, outDir: outDir(), depth: 1, maxActions: 20 });
  const raised = transitions.find((t) => t.button.testId === 'community-slack');
  assert.notEqual(raised?.to, 'outside', 'LogBox is the app’s own error, not leaving the app');
  assert.deepEqual(raised?.problems, [`React Native's LogBox came up with an error: "TypeError: undefined is not an object (evaluating 'user.name')"`]);
  assert.ok(calls.includes('logbox'), 'closed from inside the app');
  assert.equal(launches.length, 0, 'no relaunch');
  assert.deepEqual(transitions.find((t) => t.button.testId === 'community-about')?.problems, []);
});

test('an app that leaves after a press was answered is that press’s doing, not the next control’s', async () => {
  const { device, calls } = phoneApp({ opensWith: 'late' });
  const { transitions } = await crawl({ device, outDir: outDir(), depth: 1, maxActions: 20 });
  assert.deepEqual(
    transitions.filter((t) => t.to === 'outside').map((t) => t.button.testId),
    ['community-slack'],
  );
  assert.deepEqual(transitions.find((t) => t.button.testId === 'community-about')?.problems, []);
  assert.ok(calls.includes('press community-about'), 'tried again once the app was back');
});

test('the app is relaunched only when bringing it back to the front does not work', async () => {
  const { device, launches, goAway } = phoneApp({ opensWith: 'url', comesBack: false });
  goAway();
  assert.equal(await device.foreground(50), 'relaunched');
  assert.deepEqual(launches, [
    { appId: 'com.example.ignite', fresh: false },
    { appId: 'com.example.ignite', fresh: true },
  ]);
  assert.equal(device.inBackground, false);
});

test('without the app id there is no bringing it back, and the error says where to give it', async () => {
  const { server } = phoneApp({ opensWith: 'url' });
  server.appState = 'background';
  const device = new Device({ id: 'sim-1', name: 'iPhone', platform: 'ios' } as never, { server: server as unknown as AgentServer });
  await assert.rejects(device.foreground(), /set app in lynkeus\.config\.json, or pass --app/);
});

test('the id the app said in its hello brings it back when none was configured, and the configured one wins', async () => {
  const { server, launches } = phoneApp({ opensWith: 'url' });
  (server as unknown as { hello: object }).hello = { ...(server as unknown as { hello: object }).hello, appId: 'com.example.said' };
  const info = { id: 'sim-1', name: 'iPhone', platform: 'ios' } as never;
  const said = new Device(info, { server: server as unknown as AgentServer });
  assert.equal(said.appId, 'com.example.said');
  assert.equal(new Device(info, { server: server as unknown as AgentServer, appId: 'com.example.given' }).appId, 'com.example.given');
  assert.equal(launches.length, 0);
});

test('a crawl that starts with the app in the background brings it to the front first', async () => {
  const { device, launches, goAway } = phoneApp({ opensWith: 'url' });
  goAway();
  await crawl({ device, outDir: outDir(), depth: 1, maxActions: 1 });
  assert.deepEqual(launches[0], { appId: 'com.example.ignite', fresh: false });
});

test('a crawl never opens by name a route that needs params: it neither resumes there nor starts there', async () => {
  const { device } = phoneApp({ opensWith: 'url' });
  const jumped: string[] = [];
  const logs: string[] = [];
  const needsParams = (route: string) => (route === 'Pay.Request' ? 'its screen reads route.params.amount with no default' : undefined);
  await crawl({
    device,
    outDir: outDir(),
    depth: 1,
    maxActions: 20,
    nav: async (route) => {
      jumped.push(route);
    },
    needsParams,
    memory: { tried: () => [], record: () => undefined, unfinished: () => ['Pay.Request'] },
    log: (line) => logs.push(line),
  });
  assert.ok(!jumped.includes('Pay.Request'), 'opened by name, the screen would throw for want of its params');
  assert.ok(logs.includes('could not get back to Pay.Request'));
  await assert.rejects(
    crawl({ device, outDir: outDir(), depth: 1, maxActions: 1, from: 'Pay.Request', nav: async () => undefined, needsParams }),
    /Pay\.Request is not opened by name: it needs params \(its screen reads route\.params\.amount with no default\); only a press leads there/,
  );
});

test('a crawl that starts while the app is still launching waits for a screen with something to press', async () => {
  const { device, screen } = phoneApp({ opensWith: 'url' });
  const ready = screen.elements;
  screen.elements = ready.filter((e) => e.kind !== 'button');
  screen.route = 'Demo.Splash';
  setTimeout(() => Object.assign(screen, { elements: ready, route: 'Demo.Community' }), 300);
  const { transitions } = await crawl({ device, outDir: outDir(), depth: 1, maxActions: 1 });
  assert.equal(transitions[0]?.fromRoute, 'Demo.Community');
});

test('a crawl whose first screen never offers a control gives up and says which one it was', async () => {
  const { device, screen } = phoneApp({ opensWith: 'url' });
  screen.elements = screen.elements.filter((e) => e.kind !== 'button');
  const { transitions } = await crawl({ device, outDir: outDir(), depth: 1, maxActions: 1, startMs: 300 });
  assert.deepEqual(transitions, []);
  const text = describeCrawl({ transitions, learned: [], reinforced: 0, seconds: 1, spent: false, outDir: '/tmp/crawl', stoodOn: ['Demo.Community'] });
  assert.match(text, /nothing left to press on Demo\.Community: start from another screen/);
});

test("a crawl's answer names what a press opened outside the app", () => {
  const text = describeCrawl({
    transitions: [
      {
        from: 'k',
        fromRoute: 'Demo.Community',
        button: { testId: 'community-slack' },
        to: 'outside',
        ms: 1,
        problems: [],
        outside: { opened: 'https://community.infinite.red' },
      },
    ],
    learned: [],
    reinforced: 0,
    seconds: 3,
    spent: false,
    outDir: '/tmp/crawl',
  });
  assert.match(text, /left the app \(brought back; not pressed again\)\n {4}Demo\.Community #community-slack → https:\/\/community\.infinite\.red/);
  assert.match(text, /0 problems/);
  const view = describeCrawl({
    transitions: [
      {
        from: 'k',
        fromRoute: 'Demo.Community',
        button: { testId: 'how-it-works' },
        to: 'outside',
        ms: 1,
        problems: [],
        outside: { view: true, relaunched: true },
      },
    ],
    learned: [],
    reinforced: 0,
    seconds: 3,
    spent: false,
    outDir: '/tmp/crawl',
  });
  assert.match(view, /#how-it-works → a view the app did not draw \(an in-app browser, a native screen\) \(closed by relaunching the app\)/);
});

test('a host never counts as in the background, whatever its AppState says', () => {
  const server = Object.assign(new EventEmitter(), { appState: 'background', hello: { native: true, commands: ['clock'] } });
  const device = new Device({ id: 'headless', name: 'fastsim', platform: 'ios' } as never, { server: server as unknown as AgentServer });
  assert.equal(device.inBackground, false);
});

const baseFor = (device: Device): Base => ({
  root: outDir(),
  config: {},
  attached: true,
  err: () => undefined,
  graph: () => {
    throw new Error('no graph');
  },
  device: async () => device,
});

test('a case that leaves the app behind the browser is the one that fails for it, and the next case starts with the app in front', async () => {
  const { device, launches } = phoneApp({ opensWith: 'url' });
  const base = baseFor(device);
  const leaves = parseCase(
    '---\nid: opens-slack\n---\nsteps:\n  - app.press: "#community-slack"\n  - app.see: { text: "Join the community" }\n',
    'opens-slack.md',
  );
  const next = parseCase('---\nid: reads-community\n---\nsteps:\n  - app.see: { text: "Join the community" }\n', 'reads-community.md');
  const lines: string[] = [];
  const first = await runCase(leaves, { base, config: {}, log: (line) => lines.push(line) });
  assert.equal(first.result, 'failed');
  assert.match(first.diagnosis?.join('\n') ?? '', /this case left the app in the background: a press opened https:\/\/community\.infinite\.red/);
  assert.deepEqual(launches, []);
  const second = await runCase(next, { base, config: {}, log: (line) => lines.push(line) });
  assert.equal(second.result, 'passed', JSON.stringify(second.steps));
  assert.deepEqual(launches, [{ appId: 'com.example.ignite', fresh: false }]);
  assert.ok(
    lines.some((l) => /brought it back to the front$/.test(l)),
    lines.join('\n'),
  );
});

test('a case that starts with the app in front asks the OS for nothing', async () => {
  const { device, launches } = phoneApp({ opensWith: 'url' });
  const report = await runCase(parseCase('---\nid: plain\n---\nsteps:\n  - app.see: { text: "Join the community" }\n', 'plain.md'), {
    base: baseFor(device),
    config: {},
  });
  assert.equal(report.result, 'passed');
  assert.deepEqual(launches, []);
});

/** An app behind a sign-in: Welcome (sign out, or go on to Demo) while signed in, Login while not; the root holds only one side. */
const gatedApp = (start: 'Welcome' | 'Login') => {
  let signedIn = start === 'Welcome';
  let route: string = start;
  const pressed: string[] = [];
  const screens: Record<string, Element[]> = {
    Welcome: [button(0, 'logout-button', 200), button(1, 'next-screen-button', 300)],
    Demo: [{ i: 0, kind: 'text', text: 'Demo', frame: { x: 0, y: 0, w: 100, h: 20 }, enabled: true, depth: 1 }],
    Login: [button(0, 'login-button', 200)],
  };
  const root = () => (signedIn ? ['Welcome', 'Demo'] : ['Login']);
  const server = Object.assign(new EventEmitter(), {
    connected: true,
    hello: { event: 'hello', protocolVersion: 1, platform: 'ios', native: true, commands: [] },
    port: 8123,
    listen: async () => undefined,
    waitForApp: async () => server.hello,
    call: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === 'screen') return { route, path: [route], elements: screens[route], commit: 1, busy: false, window: { w: 400, h: 800 }, costMs: 1 };
      if (method === 'find') return screens[route]!.find((e) => e.testId === params?.testId) ?? null;
      if (method === 'waitFor') return { passed: screens[route]!.some((e) => e.testId === (params?.target as { testId?: string })?.testId) };
      if (method === 'trace') return { last: 0, events: [] };
      if (method === 'requests') return { inFlight: 0, requests: [] };
      if (method === 'idle') return {};
      if (method === 'back') {
        if (route !== 'Demo') throw new Error('nothing to go back to');
        route = 'Welcome';
        return { route };
      }
      if (method === 'navigate') {
        const name = String(params?.name);
        if (!root().includes(name))
          throw new Error(`No mounted navigator has a screen named ${name} (the root's: ${root().join(', ')}). A screen in a navigator that is not open yet…`);
        route = name;
        return {};
      }
      if (method === 'press') {
        pressed.push(String(params?.testId));
        if (params?.testId === 'logout-button') [signedIn, route] = [false, 'Login'];
        else if (params?.testId === 'login-button') [signedIn, route] = [true, 'Welcome'];
        else if (params?.testId === 'next-screen-button') route = 'Demo';
        return { x: 0, y: 0, mode: 'native' };
      }
      return null;
    },
  });
  const device = new Device({ id: 'sim-1', name: 'iPhone', platform: 'ios', type: 'simulator', connected: true } as never, {
    server: server as unknown as AgentServer,
    appId: 'com.example.ignite',
  });
  let signIns = 0;
  const signIn = async () => {
    signIns += 1;
    [signedIn, route] = [true, 'Welcome'];
    return undefined;
  };
  return { device, pressed, signIn, signIns: () => signIns };
};

test('a crawl whose press signed out stops at the sign-in and says how to get past it, instead of failing every way back', async () => {
  const app = gatedApp('Welcome');
  const { transitions, gate } = await crawl({ device: app.device, outDir: outDir(), depth: 1, maxActions: 20 });
  assert.deepEqual(gate, { route: 'Welcome', root: ['Login'] });
  assert.deepEqual(
    transitions.map((t) => [t.button.testId, t.toRoute, t.problems.length]),
    [['logout-button', 'Login', 0]],
  );
  const { describeGate } = await import('../commands/crawl.js');
  assert.match(
    describeGate(gate!, false),
    /^stopped at a sign-in: a press signed out and Welcome is not mounted \(the app's root holds Login\); set crawl\.login/,
  );
  assert.match(
    describeGate({ ...gate!, afterRelaunch: true }, false),
    /after the crawl relaunched the app; a press may have signed out, or the app shows a lock screen or passcode on launch: declare it under cases\.interruptions .*crawl\.login/,
  );
});

test('with crawl.login the crawl signs in again where a press signed out and goes on, and signs in first when it starts on the sign-in', async () => {
  const app = gatedApp('Welcome');
  const { transitions, gate, signedOutOnly } = await crawl({
    device: app.device,
    outDir: outDir(),
    depth: 1,
    maxActions: 20,
    signIn: app.signIn,
    signInFrom: 'Login',
  });
  assert.equal(gate, undefined);
  assert.deepEqual(app.pressed.slice(0, 2), ['logout-button', 'next-screen-button']);
  assert.ok(transitions.every((t) => t.problems.length === 0));
  // Login is only there signed out: pressed through once, then left.
  assert.deepEqual(signedOutOnly, ['Login']);
  const signedOut = gatedApp('Login');
  await crawl({ device: signedOut.device, outDir: outDir(), depth: 1, maxActions: 20, signIn: signedOut.signIn, signInFrom: 'Login' });
  assert.ok(signedOut.signIns() >= 1);
  assert.deepEqual(signedOut.pressed.slice(0, 2), ['logout-button', 'next-screen-button']);
});

test('crawl.login runs only while the sign-in is on screen: a route a signed-in app cannot reach is no sign-in', async () => {
  const app = gatedApp('Welcome');
  await assert.rejects(
    crawl({
      device: app.device,
      outDir: outDir(),
      depth: 1,
      maxActions: 20,
      signIn: app.signIn,
      signInShows: { testId: 'login-button' },
      from: 'DemoCommunity',
    }),
    /No mounted navigator has a screen named DemoCommunity \(the root's: Welcome, Demo\)/,
  );
  assert.equal(app.signIns(), 0);
  // Signed out, what the sign-in waits for is on screen: it signs in first, and after a press signs out.
  const out = gatedApp('Login');
  const { gate } = await crawl({ device: out.device, outDir: outDir(), depth: 1, maxActions: 20, signIn: out.signIn, signInShows: { testId: 'login-button' } });
  assert.equal(gate, undefined);
  assert.ok(out.signIns() >= 2, `${out.signIns()} sign-ins`);
  assert.deepEqual(out.pressed.slice(0, 2), ['logout-button', 'next-screen-button']);
});

test('a way back to a screen inside a navigator not open now is no sign-out: the crawl leaves that screen and goes on', async () => {
  // The root holds every navigator, signed in or not; Feed sits in Other, which opens by name only while it is open.
  let route = 'Home';
  const paths: Record<string, string[]> = { Home: ['Tabs', 'Home'], Feed: ['Other', 'Feed'], Card: ['Card'] };
  const screens: Record<string, Element[]> = { Home: [button(0, 'open-feed', 200)], Feed: [button(0, 'card', 200)], Card: [] };
  const server = Object.assign(new EventEmitter(), {
    connected: true,
    hello: { event: 'hello', protocolVersion: 1, platform: 'ios', native: true, commands: [] },
    port: 8123,
    listen: async () => undefined,
    waitForApp: async () => server.hello,
    call: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === 'screen') return { route, path: paths[route], elements: screens[route], commit: 1, busy: false, window: { w: 400, h: 800 }, costMs: 1 };
      if (method === 'find') return screens[route]!.find((e) => e.testId === params?.testId) ?? null;
      if (method === 'waitFor') return { passed: screens[route]!.some((e) => e.testId === (params?.target as { testId?: string })?.testId) };
      if (method === 'trace') return { last: 0, events: [] };
      if (method === 'requests') return { inFlight: 0, requests: [] };
      if (method === 'idle') return {};
      if (method === 'back') throw new Error('nothing to go back to');
      if (method === 'navigate') {
        const name = String(params?.name);
        if (name === 'Feed' && paths[route]![0] !== 'Other')
          throw new Error(`No mounted navigator has a screen named Feed (the root's: Tabs, Other, Card, Login). A screen in a navigator that is not open yet…`);
        route = name;
        return {};
      }
      if (method === 'press') {
        if (params?.testId === 'open-feed') route = 'Feed';
        else if (params?.testId === 'card') route = 'Card';
        return { x: 0, y: 0, mode: 'native' };
      }
      return null;
    },
  });
  const device = new Device({ id: 'sim-1', name: 'iPhone', platform: 'ios', type: 'simulator', connected: true } as never, {
    server: server as unknown as AgentServer,
    appId: 'com.example.app',
  });
  const { transitions, gate, nested } = await crawl({ device, outDir: outDir(), depth: 2, maxActions: 20 });
  assert.equal(gate, undefined);
  assert.deepEqual(nested, ['Feed']);
  assert.ok(transitions.some((t) => t.button.testId === 'card' && t.toRoute === 'Card'));
});

test('a connection learning edges forgets what it knew when another hello arrives: no edge across a switch of app', async () => {
  const { Device } = await import('../device/driver.js');
  const { walk } = await import('../knowledge/walk.js');
  const { EventEmitter } = await import('node:events');
  const learned: unknown[] = [];
  let route = 'DemoCommunity';
  const server = Object.assign(new EventEmitter(), {
    connected: true,
    hello: { event: 'hello', protocolVersion: 2, platform: 'android', native: true, commands: [] },
    port: 8123,
    call: async (method: string) => (method === 'screen' ? { route, path: [route], elements: [], commit: 1 } : { x: 0, y: 0, element: { testId: 'join' } }),
  });
  const d = new Device({ id: 'emulator-5554', name: 'Pixel', platform: 'android', type: 'emulator', connected: true } as never, { server: server as never });
  d.learn(walk((edge) => learned.push(edge)));
  await d.screen();
  await d.press({ testId: 'join' });
  // The press opened the browser, and the other device's app took the port: its screen is not where the press led.
  server.emit('hello', { ...server.hello, platform: 'ios' });
  route = 'Login';
  await d.screen();
  await d.press({ testId: 'join' });
  route = 'Welcome';
  await d.screen();
  assert.deepEqual(learned, [{ from: 'Login', to: 'Welcome', via: 'join' }]);
});

test('a case that fails under LogBox says so with the error it shows, and with "logbox": "dismiss" it passes and still reports the error', async () => {
  const { device, server } = phoneApp({ opensWith: 'logbox' });
  const steps = parseCase('---\nid: profile\n---\nsteps:\n  - app.press: "#community-slack"\n  - app.press: "#community-about"\n', 'profile.md');
  const failed = await runCase(steps, { base: baseFor(device), config: {}, log: () => undefined });
  assert.equal(failed.result, 'failed');
  const broke = failed.steps.find((s) => s.status === 'failed');
  assert.match(
    broke?.error ?? '',
    /under a view the app did not draw.*\(React Native's LogBox is up \(its full-screen inspector covers the app\) with an error: "TypeError: undefined is not an object/s,
  );
  assert.match(failed.diagnosis?.join('\n') ?? '', /React Native's LogBox is up .*set "logbox": "dismiss" in lynkeus\.config\.json/);

  const again = phoneApp({ opensWith: 'logbox' });
  (again.server.hello.commands as string[]).push('logbox');
  const kept = await runCase(steps, { base: { ...baseFor(again.device), config: { logbox: 'dismiss' } }, config: {}, log: () => undefined });
  assert.equal(kept.result, 'passed', JSON.stringify(kept.steps));
  assert.deepEqual(kept.warnings, [`LogBox showed an error: "TypeError: undefined is not an object (evaluating 'user.name')" (closed by "logbox": "dismiss")`]);
  assert.ok(again.calls.filter((c) => c === 'logbox').length >= 2, 'kept out at the start, read at the end');
  assert.equal(server.hello.commands.length, 0);
});

test('a crawl leaves switches and checkboxes alone and lists them; with toggles it presses each and flips it back', async () => {
  const kept = phoneApp({ opensWith: 'appstate', withToggle: true });
  const out = outDir();
  const { transitions, toggles } = await crawl({ device: kept.device, outDir: out, depth: 1, maxActions: 20 });
  assert.ok(!kept.calls.includes('press hide-balance') && !kept.calls.includes('press notifications-row'), kept.calls.join(', '));
  assert.deepEqual(toggles, ['Demo.Community #hide-balance', 'Demo.Community #notifications-row', 'Demo.Community #toggle-debug-button']);
  const text = describeCrawl({ transitions, learned: [], reinforced: 0, seconds: 1, spent: false, outDir: out, ...(toggles ? { toggles } : {}) });
  assert.match(text, /not pressed: switches and checkboxes .*--toggles presses them, each flipped back right after\n {4}Demo\.Community #hide-balance/);

  const pressed = phoneApp({ opensWith: 'appstate', withToggle: true });
  const all = await crawl({ device: pressed.device, outDir: outDir(), depth: 1, maxActions: 20, toggles: true });
  assert.equal(all.toggles, undefined);
  assert.equal(pressed.calls.filter((c) => c === 'press hide-balance').length, 2, 'pressed, then flipped back');
  assert.equal(pressed.calls.filter((c) => c === 'press notifications-row').length, 2);
  assert.deepEqual(all.transitions.find((t) => t.button.testId === 'hide-balance')?.problems, []);
});

test('a plain button that changes the screen only in place is pressed again to put it back, and listed', async () => {
  const eye = phoneApp({ opensWith: 'appstate', withEye: 'flip' });
  const out = outDir();
  const { transitions, inPlace, states } = await crawl({ device: eye.device, outDir: out, depth: 1, maxActions: 20 });
  assert.equal(eye.calls.filter((c) => c === 'press balance-eye').length, 2, 'pressed, then pressed again');
  assert.deepEqual(transitions.find((t) => t.button.testId === 'balance-eye')?.inPlace, { restored: true });
  assert.deepEqual(inPlace, ['Demo.Community #balance-eye: "$1,234" → nothing']);
  const balance = Object.values(states)
    .flatMap((st) => st.elements)
    .find((e) => e.testId === 'balance');
  assert.equal(balance?.text, '$1,234');
  const text = describeCrawl({ transitions, learned: [], reinforced: 0, seconds: 1, spent: false, outDir: out, ...(inPlace ? { inPlace } : {}) });
  assert.match(text, /changed the screen in place, as a toggle does .*pressed again to put it back.*\n {4}Demo\.Community #balance-eye: "\$1,234" → nothing/);

  const counter = phoneApp({ opensWith: 'appstate', withEye: 'counter' });
  const counted = await crawl({ device: counter.device, outDir: outDir(), depth: 1, maxActions: 20 });
  assert.deepEqual(counted.inPlace, ['Demo.Community #balance-eye: "0" → "1" (pressing it again did not put it back)']);
});

test('a change in place is found anywhere on the screen, and not when a control came or the screen changed', () => {
  const el = (i: number, kind: 'button' | 'text', testId: string, text: string | undefined, w = 200) => ({
    i,
    kind,
    testId,
    ...(text !== undefined ? { text } : {}),
    frame: { x: 20, y: 100 + i * 40, w, h: 30 },
    enabled: true,
    depth: 1,
  });
  const screen = (elements: ReturnType<typeof el>[], route = 'Home') => ({ route, path: [route], window: { w: 390, h: 844 }, elements }) as unknown as Screen;
  const home = screen([el(0, 'button', 'privacy', undefined), el(1, 'text', 'balance', '$120'), el(2, 'text', 'title', 'Home')]);
  // The balance emptied and shrunk; the pressed eye did not change at all.
  assert.deepEqual(inPlaceChange(home, screen([el(0, 'button', 'privacy', undefined), el(1, 'text', 'balance', '', 40), el(2, 'text', 'title', 'Home')])), {
    from: ['$120'],
    to: [],
  });
  assert.equal(inPlaceChange(home, home), undefined);
  assert.equal(
    inPlaceChange(home, screen([...home.elements, el(3, 'button', 'confirm', 'Confirm')] as never)),
    undefined,
    'a control came: more than in place',
  );
  assert.equal(inPlaceChange(home, screen(home.elements as never, 'Settings')), undefined);
});

test('a crawl press on a screen cases.interruptions handles is marked, so no edge is learned through it', async () => {
  const { interruptionShown } = await import('../commands/runs.js');
  const lock = [{ see: { text: 'join the', contains: true }, do: [{ 'app.press': '#community-about' }] }];
  const app = phoneApp({ opensWith: 'appstate' });
  const { transitions } = await crawl({
    device: app.device,
    outDir: outDir(),
    depth: 1,
    maxActions: 20,
    interruption: (screen) => interruptionShown(lock, screen),
  });
  const about = transitions.find((t) => t.button.testId === 'community-about');
  assert.equal(about?.interruption, true);
  assert.equal(interruptionShown([{ see: '#numpad-1-button', do: [] }], { elements: [] } as unknown as Screen), false);
});

test('a press whose control moved under the finger says so, and the step after it that fails names it as the likely cause', async () => {
  const { device } = phoneApp({ opensWith: 'appstate', moves: true });
  const shifting = parseCase(
    '---\nid: shifting\n---\nsteps:\n  - app.press: "#community-about"\n  - app.see: { text: "About us", timeoutMs: 200 }\n',
    'shifting.md',
  );
  const report = await runCase(shifting, { base: baseFor(device), config: {}, log: () => undefined });
  assert.equal(report.result, 'failed');
  const broke = report.steps.find((s) => s.status === 'failed');
  assert.match(
    broke?.error?.split('\n')[0] ?? '',
    /\(the control moved while it was pressed \(from 100,300 to 100,420\): content above it was still loading.*`app\.idle` before the press/,
  );

  const still = parseCase('---\nid: still\n---\nsteps:\n  - app.press: "#community-slack"\n  - app.see: { text: "About us", timeoutMs: 200 }\n', 'still.md');
  const other = phoneApp({ opensWith: 'appstate' });
  const plain = await runCase(still, { base: baseFor(other.device), config: {}, log: () => undefined });
  assert.doesNotMatch(plain.steps.find((s) => s.status === 'failed')?.error ?? '', /moved while it was pressed/);
});

test('an absent check is held to its timeoutMs: it passes at once when the text is gone, and fails at its deadline when it stays', async () => {
  for (const [text, result, under] of [
    ['Nope', 'passed', 300],
    ['Join the community', 'failed', 800],
  ] as const) {
    const { device } = phoneApp({ opensWith: 'appstate' });
    const c = parseCase(`---\nid: a\n---\nsteps:\n  - app.see: { text: "${text}", absent: true, timeoutMs: 150 }\n`, 'a.md');
    const t0 = Date.now();
    const r = await runCase(c, { base: baseFor(device), config: {}, log: () => undefined });
    assert.equal(r.result, result);
    assert.ok(Date.now() - t0 < under, `${text}: ${Date.now() - t0} ms`);
  }
});

test('app.press with contains presses the element whose text holds it, by its whole text; one nothing holds fails at its timeoutMs', async () => {
  const { device, calls } = phoneApp({ opensWith: 'appstate' });
  const c = parseCase('---\nid: a\n---\nsteps:\n  - app.press: { target: "community", contains: true }\n', 'a.md');
  const r = await runCase(c, { base: baseFor(device), config: {}, log: () => undefined });
  assert.equal(r.result, 'passed', JSON.stringify(r.steps));
  assert.ok(calls.includes('press "Join the community"'), calls.join(' '));
  const missing = parseCase('---\nid: b\n---\nsteps:\n  - app.press: { target: "nowhere", contains: true, timeoutMs: 200 }\n', 'b.md');
  const t0 = Date.now();
  const failed = await runCase(missing, { base: baseFor(phoneApp({ opensWith: 'appstate' }).device), config: {}, log: () => undefined });
  assert.equal(failed.result, 'failed');
  assert.match(failed.steps[0]?.error ?? '', /inside any text/);
  assert.ok(Date.now() - t0 < 2000);
});

test('an absent check that spells its timeout as the command flag does is held to it too', async () => {
  const { device } = phoneApp({ opensWith: 'appstate' });
  const c = parseCase('---\nid: a\n---\nsteps:\n  - app.see: { text: "Join the community", absent: true, timeout: 150 }\n', 'a.md');
  const t0 = Date.now();
  const r = await runCase(c, { base: baseFor(device), config: {}, log: () => undefined });
  assert.equal(r.result, 'failed');
  assert.ok(Date.now() - t0 < 800, `${Date.now() - t0} ms`);
});

test('a crawl from a layer as the map names it opens its screen and presses the control that opens it', async () => {
  const { device, calls } = phoneApp({ opensWith: 'url' });
  const went: string[] = [];
  await crawl({
    device,
    outDir: outDir(),
    depth: 1,
    maxActions: 1,
    from: 'Community#community-about',
    nav: async (route) => {
      went.push(route);
    },
    signIn: async () => 'never needed',
  });
  assert.deepEqual(went.slice(0, 1), ['Community']);
  assert.ok(calls.includes('press community-about'));
});

test('a press that changed what the screen says is not made again when the request waited for never comes', async () => {
  const { device, calls, screen } = phoneApp({ opensWith: 'appstate', withEye: 'counter' });
  const balance = screen.elements.find((e) => e.testId === 'balance')!;
  balance.text = '1';
  const c = parseCase('---\nid: a\n---\nsteps:\n  - app.press: "#balance-eye"\n  - app.wait: { request: "POST /quotes", timeoutMs: 200 }\n', 'a.md');
  const r = await runCase(c, { base: baseFor(device), config: {}, log: () => undefined });
  assert.equal(r.result, 'failed');
  assert.equal(calls.filter((call) => call === 'press balance-eye').length, 1, calls.join(' '));
  assert.equal(balance.text, '2');
});

test('a check that a row does not say a text waits for a row a new screen draws late, and says when the row never came', async () => {
  const c = parseCase('---\nid: a\n---\nsteps:\n  - app.see: { testId: loan, text: GMT, contains: true, absent: true, timeoutMs: 300 }\n', 'a.md');
  const late = phoneApp({ opensWith: 'appstate' });
  setTimeout(() => late.screen.elements.push({ ...late.screen.elements[2]!, i: 99, testId: 'loan', text: 'Due 00:00:00 GMT-0300' }), 250);
  const drawn = await runCase(c, { base: baseFor(late.device), config: {}, log: () => undefined });
  assert.equal(drawn.result, 'failed', JSON.stringify(drawn.steps));

  const never = await runCase(c, { base: baseFor(phoneApp({ opensWith: 'appstate' }).device), config: {}, log: () => undefined });
  assert.equal(never.result, 'passed');
  assert.match(JSON.stringify(never), /passed because #loan itself is not on screen/);
});
