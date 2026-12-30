import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { Device } from '../device/driver.js';
import type { ScreenGraph } from '../knowledge/types.js';
import type { Base } from '../registry.js';
import { duringCommand, sourceHolds } from '../runtime.js';

test("a failure's evidence is the requests made while the command ran, not minutes before", () => {
  const now = 1_800_000_000_000;
  const old = { id: 1, startedAt: now - 5 * 60_000 };
  const recent = { id: 2, startedAt: now - 1500 };
  assert.deepEqual(duringCommand([old, recent], now - 1000, now), [recent]);
  // A host on a clock of its own (fastsim's virtual time) keeps them all.
  const virtual = [{ id: 1, startedAt: 5_000 }];
  assert.deepEqual(duringCommand(virtual, now - 1000, now), virtual);
  assert.deepEqual(duringCommand([old], undefined, now), [old]);
});

test('a failed check of a text names the closest text on screen and the uncommitted line that changed it', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-why-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    fs.mkdirSync(path.join(root, 'app'));
    const en = (title: string) => `const en = {\n  demoCommunityScreen: {\n    title: "${title}",\n  },\n}\nexport default en\n`;
    fs.writeFileSync(path.join(root, 'app', 'en.ts'), en('Community'));
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'app');
    fs.writeFileSync(path.join(root, 'app', 'en.ts'), en('Meet the community'));
    const elements = [
      { i: 0, kind: 'text', text: 'Meet the community', frame: { x: 0, y: 0, w: 100, h: 20 }, enabled: true, depth: 1, tag: 1 },
      { i: 1, kind: 'button', text: 'Articles', frame: { x: 0, y: 40, w: 100, h: 20 }, enabled: true, depth: 1, tag: 2 },
    ];
    const device = {
      server: { connected: true, hello: null, port: 19_999, call: async () => null },
      screen: async () => ({ route: 'Community', path: ['Community'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements }),
      trace: async () => ({ last: 0, events: [] }),
      requests: async () => ({ inFlight: 0, requests: [] }),
      waitFor: async () => undefined,
      idle: async () => ({ idle: true }),
      command: async () => ({}),
    } as unknown as Device;
    const base: Base = { root, config: {}, attached: true, err: () => undefined, graph: () => ({}) as ScreenGraph, device: async () => device };
    const c = parseCase('---\nid: demo-tabs\n---\nsteps:\n  - app.see: { target: "Community", timeoutMs: 50 }\n', 'demo-tabs.md');
    const report = await runCase(c, { base, config: {} });
    assert.equal(report.result, 'failed');
    assert.equal(
      report.evidence?.why,
      '  • "Community" is not on screen; "Meet the community" is (the text may have changed)\n    app/en.ts:3 changed it in the working tree: title: "Community", → title: "Meet the community",',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an absent check of something still in a list is unsupported headless, where nothing leaves a window; outside a list it fails', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const elements = [
    { i: 0, kind: 'scroll', frame: { x: 0, y: 0, w: 390, h: 844 }, enabled: true, depth: 1, tag: 1 },
    { i: 1, kind: 'text', text: 'Renders a boolean input.', frame: { x: 0, y: 2000, w: 300, h: 20 }, enabled: true, depth: 2, tag: 2, parent: 0 },
    { i: 2, kind: 'text', text: 'Invalid email', frame: { x: 0, y: 100, w: 300, h: 20 }, enabled: true, depth: 1, tag: 3 },
  ];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: false, commands: [] }, port: 19_998, call: async () => null },
    screen: async () => ({ route: 'DemoShowroom', path: ['DemoShowroom'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => [],
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as ScreenGraph, device: async () => device };
  const inList = await runCase(
    parseCase('---\nid: showroom\n---\nsteps:\n  - app.see: { text: "Renders a boolean input.", absent: true, timeoutMs: 50 }\n', 'showroom.md'),
    {
      base,
      config: {},
    },
  );
  assert.equal(inList.result, 'unsupported');
  assert.match(inList.steps[0]?.error ?? '', /^this host has no window \(headless moves no row out of a list, so .*Renders a boolean input/);
  const alone = await runCase(parseCase('---\nid: sign-in\n---\nsteps:\n  - app.see: { text: "Invalid email", absent: true, timeoutMs: 50 }\n', 'sign-in.md'), {
    base,
    config: {},
  });
  assert.equal(alone.result, 'failed');
  assert.match(alone.steps[0]?.error ?? '', /^still on screen: .*\(headless moves no row out of a list: see why\)/);
  assert.match(alone.evidence?.why ?? alone.diagnosis?.join('\n') ?? '', /headless has no window to leave/);
});

test("a failed case's why reads only what the app logged during that case, not an earlier case's lines in the same app log", async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  // A FastSim host's log runs on its own clock, far from this machine's: time cannot tell the cases apart.
  let clock = 1_000;
  const log: { at: number; level: string; text: string }[] = [];
  const print = (level: string, text: string) => {
    clock += 100;
    log.push({ at: clock, level, text });
  };
  let shown = ['Articles'];
  let onScreenRead: (() => void) | undefined;
  const elements = () => shown.map((text, i) => ({ i, kind: 'text', text, frame: { x: 0, y: i * 30, w: 100, h: 20 }, enabled: true, depth: 1, tag: i + 1 }));
  const requests = [{ id: 1, method: 'GET', url: 'https://api.rss2json.com/v1/api.json', status: 200, startedAt: 500, mocked: true }];
  const device = {
    server: {
      connected: true,
      hello: { platform: 'ios', native: true, commands: ['logs', 'clock'] },
      port: 19_997,
      call: async (method: string, target?: { text?: string }) => (method === 'find' ? (elements().find((e) => e.text === target?.text) ?? null) : null),
    },
    screen: async () => {
      onScreenRead?.();
      return { route: 'ArticleList', path: ['ArticleList'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements: elements() };
    },
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async (name: string) => (name === 'logs' ? [...log] : {}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as ScreenGraph, device: async () => device };
  // feed-error runs and passes; the app logs its error while it runs.
  onScreenRead = () => {
    if (!log.length) print('error', 'Error fetching articles: {"kind":"server"}');
  };
  const earlier = await runCase(parseCase('---\nid: feed-error\n---\nsteps:\n  - app.see: "Articles"\n', 'feed-error.md'), { base, config: {} });
  assert.equal(earlier.result, 'passed', JSON.stringify(earlier.steps));
  assert.equal(log.length, 1);
  // article-favorite fails on a missing article; nothing it did logged an error.
  onScreenRead = undefined;
  shown = ['Issue 902 - Mocked Second Article', 'Issue 903 - Mocked Third Article'];
  const later = await runCase(
    parseCase('---\nid: article-favorite\n---\nsteps:\n  - app.see: { text: "Issue 901 - Mocked First Article", timeoutMs: 50 }\n', 'article-favorite.md'),
    { base, config: {} },
  );
  assert.equal(later.result, 'failed');
  assert.doesNotMatch(later.evidence?.why ?? '', /Error fetching articles/);
  assert.match(later.evidence?.why ?? '', /others of its kind are \("Issue 902 - Mocked Second Article", "Issue 903 - Mocked Third Article"\)/);
  // A line the app prints during the failing case is read.
  shown = ['Articles'];
  onScreenRead = () => {
    if (log.length < 2) print('warn', 'Failed to parse feed item');
  };
  const own = await runCase(parseCase('---\nid: third\n---\nsteps:\n  - app.see: { text: "Welcome back", timeoutMs: 50 }\n', 'third.md'), { base, config: {} });
  assert.match(own.evidence?.why ?? '', /Failed to parse feed item/);
  assert.doesNotMatch(own.evidence?.why ?? '', /Error fetching articles/);
});

test('a failure right after a swipe that changed nothing names that swipe first, before an unrelated request error', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  const { register } = await import('../registry.js');
  const { driveCommands } = await import('../commands/drive.js');
  register(driveCommands);
  const elements = [{ i: 0, kind: 'text', text: 'Offers', frame: { x: 0, y: 100, w: 300, h: 200 }, enabled: true, depth: 1, tag: 1 }];
  const swiped: unknown[] = [];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] }, port: 19_995, call: async () => null },
    screen: async () => ({ route: 'Home', path: ['Home'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({
      inFlight: 0,
      requests: [{ id: 1, method: 'GET', url: 'https://geo.example.net/json', status: 429, startedAt: Date.now(), endedAt: Date.now() }],
    }),
    swipe: async (o: unknown) => {
      swiped.push(o);
    },
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as ScreenGraph, device: async () => device };
  const c = parseCase(
    '---\nid: offers-carousel\n---\nsteps:\n  - app.swipe: left\n  - app.see: { text: "Second offer", timeoutMs: 50 }\n',
    'offers-carousel.md',
  );
  const report = await runCase(c, { base, config: {} });
  assert.equal(report.result, 'failed');
  assert.deepEqual(swiped[0], { direction: 'left' });
  const why = report.evidence?.why ?? '';
  assert.match(why.split('\n')[0]!, /^ {2}• the step before it changed nothing on screen \(step 1, app\.swipe left\)/);
});

test('why names what a step looked for with its references filled, not the template', async () => {
  const { runCase } = await import('../cases/runner.js');
  const { parseCase } = await import('../cases/format.js');
  process.env.LYNKEUS_WHY_USER = 'ana_lopez';
  const elements = [{ i: 0, kind: 'text', text: 'ana_lopes', frame: { x: 0, y: 0, w: 100, h: 20 }, enabled: true, depth: 1, tag: 1 }];
  const device = {
    server: { connected: true, hello: null, port: 19_994, call: async () => null },
    screen: async () => ({ route: 'Profile', path: ['Profile'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => undefined,
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = { root: os.tmpdir(), config: {}, attached: true, err: () => undefined, graph: () => ({}) as ScreenGraph, device: async () => device };
  const c = parseCase('---\nid: profile-name\n---\nsteps:\n  - app.see: { text: "{{env.LYNKEUS_WHY_USER}}", timeoutMs: 50 }\n', 'profile-name.md');
  const report = await runCase(c, { base, config: {} });
  delete process.env.LYNKEUS_WHY_USER;
  assert.equal(report.result, 'failed');
  assert.match(report.evidence?.why ?? '', /"ana_lopez" is not on screen/);
  assert.doesNotMatch(report.evidence?.why ?? '', /\{\{/);
});

test("whether the app's source holds a text: its longest word, case aside, never in the cases or tests that quote it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-holds-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    fs.mkdirSync(path.join(root, 'i18n'));
    fs.mkdirSync(path.join(root, 'qa'));
    fs.writeFileSync(path.join(root, 'i18n', 'es.json'), '{ "status": { "sending": "Enviando" } }\n');
    fs.writeFileSync(path.join(root, 'qa', 'withdraw.md'), '---\nid: w\n---\nsteps:\n  - app.see: { text: Procesando }\n');
    git('init', '-q');
    git('add', '.');
    assert.equal(sourceHolds(root, 'enviando'), true);
    assert.equal(sourceHolds(root, 'Procesando'), false);
    // Nothing long enough to say: not told.
    assert.equal(sourceHolds(root, 'OK $40'), undefined);
    assert.equal(sourceHolds(os.tmpdir(), 'Procesando'), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
