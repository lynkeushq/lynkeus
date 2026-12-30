import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { Element, Screen, TraceEvent } from 'lynkeus-protocol';

import { parseCase } from '../cases/format.js';
import { runsCommands } from '../commands/runs.js';
import type { Device } from '../device/driver.js';
import { recordedCase, Recorder } from '../flow/recorder.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register(runsCommands);

const el = (i: number, kind: Element['kind'], over: Partial<Element> = {}): Element => ({
  i,
  kind,
  enabled: true,
  depth: 0,
  frame: { x: 16, y: 60 * i, w: 200, h: 44 },
  ...over,
});

const screen = (route: string, elements: Element[]): Screen => ({ route, path: [route], elements, commit: 1, busy: false, costMs: 1 }) as Screen;

/** An app a person uses: each step is a screen and what the trace gained by then. */
const app = (steps: { screen: Screen; events?: object[] }[], hello: object = { platform: 'ios', native: true, commands: [] }) => {
  let at = 0;
  let seq = 0;
  const trace: TraceEvent[] = [];
  const device = {
    server: { hello },
    screen: async () => steps[at]!.screen,
    trace: async (since = 0) => ({ events: trace.filter((e) => e.seq > since), last: seq }),
  } as unknown as Device;
  return {
    device,
    next: () => {
      at += 1;
      for (const e of steps[at]?.events ?? []) trace.push({ ...(e as TraceEvent), seq: ++seq, t: seq });
    },
  };
};

const login = (email: string, password = '', focus?: 'email' | 'password') =>
  screen('Login', [
    el(1, 'input', { testId: 'email', value: email, focused: focus === 'email' }),
    el(2, 'input', { testId: 'password', value: password, focused: focus === 'password' }),
    el(3, 'button', { testId: 'login-button', text: 'Sign in' }),
  ]);
const welcome = screen('Welcome', [
  el(1, 'text', { testId: 'welcome-heading', text: 'Welcome back' }),
  el(2, 'button', { text: 'Open' }),
  el(3, 'button', { text: 'Open' }),
]);

const touch = (y: number, over: object = {}) => ({ kind: 'touch', x: 50, y, route: 'Login', ...over });

const STEPS = [
  { screen: login('ignite@x.io') },
  { screen: login('ignite@x.io', '', 'email'), events: [touch(80, { testId: 'email' })] },
  { screen: login('ana@x.io', '', 'email') },
  { screen: login('ana@x.io', '', 'password'), events: [touch(140, { testId: 'password' })] },
  { screen: login('ana@x.io', '••••••', 'password') },
  {
    screen: welcome,
    events: [
      touch(200, { testId: 'login-button' }),
      { kind: 'request', method: 'POST', url: 'https://api.x.io/session?a=1', status: 201 },
      { kind: 'route', route: 'Welcome', path: ['Welcome'] },
    ],
  },
  {
    screen: welcome,
    events: [
      { kind: 'touch', x: 50, y: 190, text: 'Open', route: 'Welcome' },
      { kind: 'touch', x: 300, y: 600, route: 'Welcome' },
    ],
  },
];

const record = async () => {
  const fake = app(STEPS);
  const recorder = new Recorder(fake.device);
  await recorder.start(0);
  for (let i = 1; i < STEPS.length; i++) {
    fake.next();
    await recorder.tick();
  }
  await recorder.stop();
  return recorder;
};

test('a recording drafts a case: stable selectors, what was typed, the screens and writes it led to', async () => {
  const recorder = await record();
  assert.equal(recorder.startRoute, 'Login');
  const text = recordedCase({ id: 'sign-in', startRoute: 'Login', recorded: recorder.recorded, end: recorder.last });
  const steps = text.slice(text.indexOf('steps:'), text.indexOf('expected:')).trim().split('\n');
  assert.deepEqual(steps, [
    'steps:',
    '  # Recorded from Login: add the setup that gets there.',
    '  - app.type: { target: "#email", text: "ana@x.io", clear: true }',
    '  # A masked field: put the value the case should type.',
    '  - app.type: { target: "#password", text: "{{todo.value}}" }',
    '  - app.press: "#login-button"',
    '  - app.wait: { request: "POST /session" }',
    '  - app.wait: Welcome',
    '  - app.press: { target: "Open", nth: 1 }',
    '  # A touch at 300,600 on Welcome hit nothing with a testID or text: add a testID there, or drop it.',
    '  # On screen when the recording stopped: keep the checks the case is about.',
    '  - app.see: "#welcome-heading"',
    '  - app.see: \'"Open"\'',
  ]);
  // What it drafts is a case Lynkeus reads.
  assert.equal(parseCase(text, 'sign-in.md').steps.length, 8);
});

const project = (device: Device, attached = true) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-record-'));
  const base: Base = {
    root,
    config: {},
    attached,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { root, base };
};

test('record start returns at once, record stop drafts and saves the case', async () => {
  const fake = app(STEPS);
  const { root, base } = project(fake.device);
  const started = await execute(['record', 'start'], base);
  assert.match(started.text ?? '', /^recording on ios, from Login\. Ask the person to use the app now/);
  assert.equal((await execute(['record', 'start'], base)).code, 1);
  for (let i = 1; i < STEPS.length; i++) {
    fake.next();
    await new Promise((r) => setTimeout(r, 450));
  }
  const stopped = await execute(['record', 'stop', 'sign-in', '--write'], base);
  assert.equal(stopped.code, 0, stopped.text);
  assert.match(stopped.text ?? '', /app\.press: "#login-button"/);
  assert.match(stopped.text ?? '', /Run it with case_run to verify it/);
  assert.match(fs.readFileSync(path.join(root, 'cases', 'sign-in.md'), 'utf8'), /^---\nid: sign-in/);
  assert.equal((await execute(['record', 'stop'], base)).code, 1);
});

test('a host that traces no touches says so, and start/stop need a process that stays', async () => {
  const headless = app([{ screen: login('') }], { platform: 'ios', native: false });
  const refused = await execute(['record', 'start'], project(headless.device).base);
  assert.equal(refused.code, 1);
  assert.match(refused.text ?? '', /^the headless host traces no touches/);
  const fastsim = app([{ screen: login('') }], { platform: 'ios', native: true, commands: ['clock'] });
  const kits = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-record-kits-'));
  const was = process.env.LYNKEUS_FASTSIM_DIR;
  process.env.LYNKEUS_FASTSIM_DIR = kits;
  try {
    assert.match((await execute(['record', 'start'], project(fastsim.device).base)).text ?? '', /^Lynkeus FastSim traces no touches/);
    // A FastSim that says it traces touches records as a Simulator does.
    const kit = path.join(kits, '2026.12.20', 'darwin-arm64-ios');
    fs.mkdirSync(path.join(kit, 'share'), { recursive: true });
    fs.mkdirSync(path.join(kit, 'bin'));
    fs.writeFileSync(path.join(kit, '.sha256'), '');
    fs.writeFileSync(path.join(kit, 'bin', 'fastsim-run'), '');
    fs.writeFileSync(path.join(kit, 'share', 'platform'), 'ios\n');
    fs.writeFileSync(path.join(kit, 'share', 'capabilities'), 'host-token touch-trace\n');
    const tracing = project(fastsim.device).base;
    assert.match((await execute(['record', 'start'], tracing)).text ?? '', /^recording on ios/);
    await execute(['record', 'stop'], tracing);
  } finally {
    if (was === undefined) delete process.env.LYNKEUS_FASTSIM_DIR;
    else process.env.LYNKEUS_FASTSIM_DIR = was;
    fs.rmSync(kits, { recursive: true, force: true });
  }
  assert.equal((await execute(['record', 'start'], project(fastsim.device, false).base)).code, 2);

  const idle = app([{ screen: login('') }, { screen: login('') }]);
  const { base } = project(idle.device);
  await execute(['record', 'start'], base);
  assert.match((await execute(['record', 'stop'], base)).text ?? '', /no touch was traced/);
});

test('a tap into an input known only by its placeholder is the field, typed once, not a touch that hit nothing', async () => {
  const form = (value: string, focused: boolean) => screen('Login', [el(1, 'input', { placeholder: 'Password', value, focused })]);
  const a = app([
    { screen: form('', false) },
    { screen: form('••', true), events: [touch(80)] },
    { screen: form('••••', true), events: [touch(80)] },
    { screen: form('••••••', true) },
  ]);
  const recorder = new Recorder(a.device);
  await recorder.start(0);
  for (let i = 0; i < 3; i++) {
    a.next();
    await recorder.tick();
  }
  await recorder.stop();
  assert.deepEqual(recorder.recorded, [{ kind: 'type', at: { target: 'Password' }, text: '••••••', secret: true, replaced: false }]);
});

test('a recording stops where another app took the port: the other app’s touches are not stitched into the draft', async () => {
  const library = screen('Books', [el(1, 'button', { testId: 'open-library', text: 'Open library' })]);
  const a = app(
    [
      { screen: login('') },
      { screen: welcome, events: [touch(180, { testId: 'login-button', text: 'Sign in' }), { kind: 'route', route: 'Welcome' }] },
      // The Simulator's app was relaunched; the emulator's answered on the port, and the person was not using it.
      { screen: library, events: [touch(60, { testId: 'open-library', route: 'Books' }), { kind: 'route', route: 'Books' }] },
    ],
    { platform: 'ios', appId: 'com.readinglist', native: true, commands: [] },
  );
  const server = (a.device as unknown as { server: { hello: object | null } }).server;
  const recorder = new Recorder(a.device);
  await recorder.start(0);
  a.next();
  await recorder.tick();
  server.hello = null;
  await recorder.tick();
  server.hello = { platform: 'android', appId: 'com.readinglist', native: true, commands: [] };
  a.next();
  await recorder.tick();
  await recorder.stop();
  assert.equal(recorder.switched, 'android com.readinglist');
  assert.deepEqual(
    recorder.recorded.map((r) => (r.kind === 'press' ? r.at.target : r.kind === 'route' ? r.route : r.kind)),
    ['#login-button', 'Welcome'],
  );
  assert.equal(recorder.last?.route, 'Welcome');
});

test('a recording gets past iOS’s Save Password prompt as a case run does, and the draft relaunches past it on iOS', async () => {
  const covered = { ...welcome, system: { frame: { x: 0, y: 0, w: 390, h: 844 } } } as Screen;
  const a = app([
    { screen: login('a@b.c', '••••', 'password') },
    { screen: covered, events: [touch(180, { testId: 'login-button', text: 'Sign in' }), { kind: 'route', route: 'Welcome' }] },
    { screen: welcome, events: [] },
  ]);
  const asked: string[] = [];
  const recorder = new Recorder(a.device, async (screen) => {
    asked.push(screen.route ?? '?');
    return 'relaunched';
  });
  await recorder.start(0);
  a.next();
  await recorder.tick();
  a.next();
  await recorder.tick();
  await recorder.stop();
  assert.deepEqual(asked, ['Welcome']);
  assert.equal(recorder.blocked, undefined);
  const draft = recordedCase({ id: 'signin', recorded: recorder.recorded, end: recorder.last, startRoute: 'Login' });
  assert.match(draft, /# iOS raised its Save Password prompt here[^\n]*\n {2}- on: ios\n {4}do:\n {6}- app\.relaunch\n {6}- app\.wait: Welcome/);
  // Nothing got past it: the recording says what the person can do.
  const b = app([{ screen: login('') }, { screen: covered, events: [touch(180, { testId: 'login-button', text: 'Sign in' })] }]);
  const stuck = new Recorder(b.device, async () => undefined);
  await stuck.start(0);
  b.next();
  await stuck.tick();
  assert.match(stuck.blocked ?? '', /answer it on the device \(iOS's Save Password prompt: "Not Now"\)/);
});

test('a recording keeps the press made just before it started, tells taps from drags by how far the finger went, and drafts a driver swipe by its target', async () => {
  const home = screen('Home', [
    el(1, 'button', { testId: 'send-button', text: 'Send' }),
    el(2, 'scroll', { testId: 'carousel', frame: { x: 0, y: 300, w: 390, h: 200 } }),
  ]);
  // The list updated under the tap: the button moved between two reads, though the finger did not.
  const updated = screen('Home', [
    el(1, 'button', { testId: 'send-button', text: 'Send', frame: { x: 16, y: 160, w: 200, h: 44 } }),
    el(2, 'scroll', { testId: 'carousel', frame: { x: 0, y: 300, w: 390, h: 200 } }),
  ]);
  const clock = 50_000;
  const trace: TraceEvent[] = [
    { seq: 1, t: clock - 20_000, kind: 'touch', x: 10, y: 10, route: 'Splash', testId: 'old', moved: 0 },
    // The press that led here, a moment before record start.
    { seq: 2, t: clock - 400, kind: 'touch', x: 50, y: 20, route: 'Menu', testId: 'open-home', moved: 1 },
    { seq: 3, t: clock - 300, kind: 'route', route: 'Home', path: ['Home'] },
  ];
  let shown = home;
  const device = {
    server: { hello: { platform: 'ios', native: true, commands: [] } },
    screen: async () => shown,
    trace: async (since?: number) => ({ events: trace.filter((e) => since === undefined || e.seq > since), last: trace.at(-1)!.seq, now: clock }),
  } as unknown as Device;
  const recorder = new Recorder(device);
  await recorder.start(0);
  assert.equal(recorder.startRoute, 'Menu');
  const add = (e: Record<string, unknown>) => trace.push({ seq: trace.length + 1, t: clock + 1000 * trace.length, ...e } as TraceEvent);
  add({ kind: 'touch', x: 50, y: 70, route: 'Home', testId: 'send-button', text: 'Send', moved: 3 });
  shown = updated;
  await recorder.tick();
  add({ kind: 'touch', x: 50, y: 180, route: 'Home', testId: 'send-button', text: 'Send', moved: 140 });
  await recorder.tick();
  // A swipe the driver made: its finger is a long drag that ends on nothing named, then the command says what it was.
  add({ kind: 'touch', x: 40, y: 400, route: 'Home', moved: 280 });
  trace.push({ seq: trace.length + 1, t: trace.at(-1)!.t + 500, kind: 'command', method: 'swipe', ms: 400, target: { testId: 'carousel' }, direction: 'left' });
  await recorder.stop();
  const draft = recordedCase({ id: 'r', startRoute: recorder.startRoute, recorded: recorder.recorded });
  const steps = draft.slice(draft.indexOf('steps:'), draft.indexOf('expected:'));
  assert.match(
    steps,
    /- app\.press: "#open-home"\n {2}- app\.wait: Home\n {2}- app\.press: "#send-button"\n {2}# The list moved under this touch.*\n {2}# - app\.press: "#send-button"\n {2}- app\.swipe: \{ target: "#carousel", direction: left \}\n/,
  );
  assert.doesNotMatch(steps, /old|A drag that ended|A touch at/);
});

test('a touch on an open sheet is the sheet’s control, also when the screen read before the touch predates the sheet', async () => {
  const under = screen('Home', [el(1, 'button', { testId: 'card-button', frame: { x: 0, y: 500, w: 200, h: 60 } })]);
  const sheet = screen('Home', [
    el(1, 'button', { testId: 'card-button', frame: { x: 0, y: 500, w: 200, h: 60 }, covered: true }),
    el(2, 'button', { testId: 'sheet-close', text: 'Close', frame: { x: 0, y: 400, w: 390, h: 300 } }),
  ]);
  const { device, next } = app([
    { screen: under },
    { screen: sheet, events: [{ kind: 'touch', x: 50, y: 520, route: 'Home', testId: 'sheet-close', text: 'Close', moved: 0 }] },
  ]);
  const recorder = new Recorder(device);
  await recorder.start(0);
  next();
  await recorder.stop();
  assert.deepEqual(recorder.recorded, [{ kind: 'press', at: { target: '#sheet-close' }, route: 'Home' }]);
});
