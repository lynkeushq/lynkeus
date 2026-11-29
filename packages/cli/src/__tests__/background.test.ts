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
import { crawl, describeCrawl } from '../commands/crawl.js';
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
const phoneApp = (options: { opensWith: 'url' | 'appstate' | 'late'; comesBack?: boolean }) => {
  const server = Object.assign(new EventEmitter(), {
    connected: true,
    appState: 'active' as string,
    hello: { event: 'hello', protocolVersion: 1, platform: 'ios', native: true, commands: [] },
    port: 8123,
    listen: async () => undefined,
    waitForApp: async () => server.hello,
    call: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (server.appState === 'background') throw new Error(`${method} timed out after 2800ms: the app went to the background (another app is in front)`);
      calls.push(method === 'press' ? `press ${String(params?.testId)}` : method);
      if (late && JSON.stringify(params ?? {}).includes('community-about')) {
        late = false;
        goAway();
        throw new Error(`${method} timed out after 2800ms: the app went to the background (another app is in front)`);
      }
      if (method === 'screen') return screen;
      if (method === 'find') return screen.elements.find((e) => e.testId === params?.testId || e.text === params?.text) ?? null;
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
      if (method === 'press') {
        if (params?.testId !== 'community-slack') return { x: 0, y: 0, mode: 'native' };
        if (options.opensWith === 'late') late = true;
        else setTimeout(() => goAway(), 5);
        return { x: 0, y: 0, mode: 'native', ...(options.opensWith === 'url' ? { opened: 'https://community.infinite.red' } : {}) };
      }
      return null;
    },
  });
  const calls: string[] = [];
  let late = false;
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
      if (!fresh && options.comesBack === false) return;
      setTimeout(() => {
        server.appState = 'active';
        server.emit('appstate', { event: 'appstate', state: 'active' });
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
  return { device, server, calls, launches, goAway };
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
