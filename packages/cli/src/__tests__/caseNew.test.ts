import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { Screen } from 'lynkeus-protocol';

import { coverageCommands } from '../commands/coverage.js';
import type { Device } from '../device/driver.js';
import type { ScreenGraph } from '../knowledge/types.js';
import type { Ctx, Result } from '../registry.js';

const screen = (route: string, file: string, declaredIn = 'app/AppNavigator.tsx') => ({ route, component: route, file, declaredIn });
const facts = (selectors: string[], navigates: { to: string; testId: string }[] = []) => ({
  selectors: selectors.map((id, line) => ({ id, line })),
  navigates: navigates.map((n, line) => ({ to: n.to, line, confidence: 'static' as const, via: { kind: 'testId' as const, testId: n.testId } })),
  imports: [],
});

// Welcome leads to About and to the Demo tabs; nothing leads back out of DemoShowroom.
const graph: ScreenGraph = {
  app: 'shop',
  root: '/app',
  extractedAt: '2026-11-27T00:00:00Z',
  screens: {
    Welcome: screen('Welcome', 'app/Welcome.tsx'),
    About: screen('About', 'app/About.tsx'),
    DemoShowroom: screen('DemoShowroom', 'app/Showroom.tsx'),
  },
  files: {
    'app/Welcome.tsx': facts(['about-button'], [{ to: 'About', testId: 'about-button' }]),
    'app/About.tsx': facts(['about-title', 'about-close'], [{ to: 'Welcome', testId: 'about-close' }]),
    'app/Showroom.tsx': facts([]),
  },
  warnings: [],
};

const caseNew = coverageCommands.find((c) => c.name === 'case new')!;

const run = async (flags: Record<string, unknown>, shown?: string) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-case-new-'));
  fs.mkdirSync(path.join(root, '.lynkeus', 'screens'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.lynkeus', 'screens', 'About.json'),
    JSON.stringify({ route: 'About', path: ['About'], seen: 1, date: '2026-11-27', elements: [{ i: 0, kind: 'text', text: 'Version 1.0', depth: 0 }] }),
  );
  const device = { screen: async () => ({ route: shown, elements: [] }) as unknown as Screen } as unknown as Device;
  const ctx = {
    root,
    config: {},
    device: async () => device,
    graph: () => graph,
    err: () => undefined,
    attached: shown !== undefined,
    args: ['about'],
    flags,
    passthrough: [],
  } as unknown as Ctx;
  return ((await caseNew.run(ctx)) as Result).text ?? '';
};

test('case new begins elsewhere when the screen the app shows has no known way, and says where', async () => {
  const text = await run({ to: 'About' }, 'DemoShowroom');
  assert.match(text, /Begins on Welcome: the first screen the navigator declares; no known way from DemoShowroom \(the screen the app shows now\)/);
  assert.match(text, /- app\.press: "#about-button"/);
  assert.doesNotMatch(text, /No known way/);
});

test('an author-named start is kept, even with no known way', async () => {
  const text = await run({ to: 'About', from: 'DemoShowroom' }, 'DemoShowroom');
  assert.match(text, /No known way from DemoShowroom to About/);
});

test('a draft with no case through the screen offers what the source and runs know is on it', async () => {
  const text = await run({ to: 'About' });
  assert.match(text, /# What is on About, from its source \(app\/About\.tsx\) and runs that saw it/);
  assert.match(text, /# - app\.see: "#about-title"/);
  assert.match(text, /# - app\.see: "Version 1\.0"/);
  assert.match(text, /# - app\.press: "#about-close" {4}# leads to Welcome/);
});

test('case here drafts the way to the screen as case new does, not a jump that only works where the route is mounted', async () => {
  const caseHere = coverageCommands.find((c) => c.name === 'case here')!;
  const here = async (shown: string, cases: Record<string, string>, config: Record<string, unknown> = {}) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-case-here-'));
    fs.mkdirSync(path.join(root, 'cases'), { recursive: true });
    for (const [file, text] of Object.entries(cases)) fs.writeFileSync(path.join(root, 'cases', file), text);
    const device = {
      server: { hello: null },
      screen: async () =>
        ({
          route: shown,
          path: [shown],
          elements: [{ i: 0, kind: 'text', text: 'About us', depth: 0, frame: { x: 0, y: 0, w: 9, h: 9 } }],
        }) as unknown as Screen,
    } as unknown as Device;
    const ctx = {
      root,
      config: { cases: { dir: 'cases', base: root, ...config } },
      device: async () => device,
      graph: () => graph,
      err: () => undefined,
      attached: true,
      args: ['about-here'],
      flags: {},
      passthrough: [],
    } as unknown as Ctx;
    return ((await caseHere.run(ctx)) as Result).text ?? '';
  };
  // A case that signs in and reaches About lends its way, sign-in included.
  const reused = await here('About', {
    'about.md': '---\nid: about\n---\nsetup:\n  - app.signIn\nsteps:\n  - app.press: "#about-button"\n  - app.wait: About\n',
  });
  assert.match(reused, /setup:\n {2}# The way to About from case about [^\n]*\n {2}- app\.signIn\n {2}- app\.press: "#about-button"\n {2}- app\.wait: About\n/);
  assert.doesNotMatch(reused, /app\.nav/);
  // No case goes there: the route map's presses from cases.start.
  const planned = await here('About', {}, { start: 'Welcome' });
  assert.match(
    planned,
    /setup:\n {2}- app\.press: "#about-button" {4}# from the source: confirm it on screen\n {2}- app\.wait: \{ target: About, timeoutMs: 10000 \}/,
  );
  // No known way at all: the jump, saying where it works.
  const jump = await here('DemoShowroom', {}, { start: 'Welcome' });
  assert.match(jump, /# No known way from Welcome to DemoShowroom: .*app\.nav works only where DemoShowroom is mounted .*\n {2}- app\.nav: DemoShowroom/);
});

test('case new drops a press whose testID the source no longer writes, and takes a project macro for the way there', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-case-new-ids-'));
  fs.mkdirSync(path.join(root, '.lynkeus'), { recursive: true });
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'Login.tsx'), ['<Button testID="login-submit-button" />', '<Row testID={`row-$' + '{id}`} />', ''].join('\n'));
  const login: ScreenGraph = {
    ...graph,
    screens: { Login: screen('Login', 'app/Login.tsx'), Welcome: screen('Welcome', 'app/Welcome.tsx'), About: screen('About', 'app/About.tsx') },
    files: { 'app/Login.tsx': facts(['login-submit-button']), 'app/Welcome.tsx': facts(['about-button']), 'app/About.tsx': facts([]) },
  };
  fs.writeFileSync(
    path.join(root, '.lynkeus', 'edges.jsonl'),
    ['{"from":"Login","to":"Welcome","via":"login-button","seen":9}', '{"from":"Welcome","to":"About","via":"about-button","seen":1}']
      .map((l) => `${l}\n`)
      .join(''),
  );
  const draft = async (macros: Record<string, unknown[]>) => {
    const ctx = {
      root,
      config: { cases: { macros, start: 'Login' } },
      device: async () => ({ screen: async () => ({ route: undefined, elements: [] }) }) as unknown as Device,
      graph: () => login,
      err: () => undefined,
      attached: false,
      args: ['about'],
      flags: { to: 'About' },
      passthrough: [],
    } as unknown as Ctx;
    return ((await caseNew.run(ctx)) as Result).text ?? '';
  };
  // The stale edge is not drafted: no way from Login is known any more.
  const stale = await draft({});
  assert.doesNotMatch(stale, /#login-button/);
  assert.doesNotMatch(stale, /what:/);
  // The project's macro signs in and lands on Welcome: the draft calls it, then presses on.
  const macro = await draft({ 'app.signedIn': [{ 'app.call': 'reset' }, { 'app.call': 'signIn' }, { 'app.wait': 'Welcome' }] });
  assert.match(
    macro,
    /# app\.signedIn gets to Welcome:\n {2}- app\.signedIn\n {2}- app\.press: "#about-button"[^\n]*\n {2}- app\.wait: \{ target: About, timeoutMs: 10000 \}/,
  );
});

test('case new from the first declared screen takes the macro that gets there, sign-in included', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-case-new-signin-'));
  fs.mkdirSync(path.join(root, '.lynkeus'), { recursive: true });
  const app: ScreenGraph = {
    ...graph,
    screens: { Welcome: screen('Welcome', 'app/Welcome.tsx'), About: screen('About', 'app/About.tsx') },
    files: { 'app/Welcome.tsx': facts(['about-button']), 'app/About.tsx': facts([]) },
  };
  fs.writeFileSync(path.join(root, '.lynkeus', 'edges.jsonl'), '{"from":"Welcome","to":"About","via":"about-button","seen":1}\n');
  const ctx = {
    root,
    config: { cases: { macros: { 'app.signedIn': [{ 'app.call': 'signIn' }, { 'app.wait': 'Welcome' }] } } },
    device: async () => ({ screen: async () => ({ route: undefined, elements: [] }) }) as unknown as Device,
    graph: () => app,
    err: () => undefined,
    attached: false,
    args: ['about'],
    flags: { to: 'About' },
    passthrough: [],
  } as unknown as Ctx;
  assert.match(((await caseNew.run(ctx)) as Result).text ?? '', / {2}- app\.signedIn\n {2}- app\.press: "#about-button"/);
});

test('case new never drafts a press that went somewhere only after typing; the sign-in macro that waits for route:Welcome is taken', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-case-new-typed-'));
  fs.mkdirSync(path.join(root, '.lynkeus'), { recursive: true });
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'SignIn.tsx'), '<Button testID="sign-in-button" />\n');
  fs.writeFileSync(path.join(root, 'app', 'Welcome.tsx'), '<Button testID="tips-button" />\n');
  const app: ScreenGraph = {
    ...graph,
    screens: { SignIn: screen('SignIn', 'app/SignIn.tsx'), Welcome: screen('Welcome', 'app/Welcome.tsx'), Tips: screen('Tips', 'app/Tips.tsx') },
    files: { 'app/SignIn.tsx': facts(['sign-in-button']), 'app/Welcome.tsx': facts(['tips-button']), 'app/Tips.tsx': facts([]) },
  };
  // A case typed the email and password, then pressed Sign in: the press alone signs nobody in.
  fs.writeFileSync(
    path.join(root, '.lynkeus', 'edges.jsonl'),
    ['{"from":"SignIn","to":"Welcome","via":"sign-in-button","typed":true,"seen":53}', '{"from":"Welcome","to":"Tips","via":"tips-button","seen":2}']
      .map((l) => `${l}\n`)
      .join(''),
  );
  const ctx = {
    root,
    config: {
      cases: { macros: { 'app.signedIn': [{ 'app.call': { command: 'reset' } }, { 'app.call': { command: 'signIn' } }, { 'app.wait': 'route:Welcome' }] } },
      crawl: { login: 'app.signedIn' },
    },
    device: async () => ({ screen: async () => ({ route: 'SignIn', elements: [] }) }) as unknown as Device,
    graph: () => app,
    err: () => undefined,
    attached: false,
    args: ['tips'],
    flags: { to: 'Tips' },
    passthrough: [],
  } as unknown as Ctx;
  const text = ((await caseNew.run(ctx)) as Result).text ?? '';
  assert.doesNotMatch(text, /#sign-in-button/);
  assert.match(text, /# app\.signedIn gets to Welcome:\n {2}- app\.signedIn\n {2}- app\.press: "#tips-button"/); // With no macro to sign in, the typed press is still not a way: no draft presses Sign in with empty fields.
  const bare = ((await caseNew.run({ ...ctx, config: { cases: {} } } as Ctx)) as Result).text ?? '';
  assert.doesNotMatch(bare, /app\.press: "#sign-in-button"/);
});

test('case new takes no edge pressed through a lock screen keypad, and starts from the sign-in macro that begins on the start screen', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-case-new-lock-'));
  fs.mkdirSync(path.join(root, '.lynkeus'), { recursive: true });
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'Lock.tsx'), '<Button testID="numpad-1-button" />\n<Button testID="numpad-back-button" />\n');
  fs.writeFileSync(path.join(root, 'app', 'Home.tsx'), '<Button testID="cards-button" />\n');
  const app: ScreenGraph = {
    ...graph,
    screens: { Lock: screen('Lock', 'app/Lock.tsx'), Home: screen('Home', 'app/Home.tsx'), Cards: screen('Cards', 'app/Cards.tsx') },
    files: { 'app/Lock.tsx': facts(['numpad-1-button', 'numpad-back-button']), 'app/Home.tsx': facts(['cards-button']), 'app/Cards.tsx': facts([]) },
  };
  // Recorded while a passcode was typed on launch: one press of the keypad looked like the way to Home.
  fs.writeFileSync(
    path.join(root, '.lynkeus', 'edges.jsonl'),
    ['{"from":"Lock","to":"Home","via":"numpad-1-button","seen":40}', '{"from":"Home","to":"Cards","via":"cards-button","seen":2}']
      .map((l) => `${l}\n`)
      .join(''),
  );
  const ctx = {
    root,
    config: {
      cases: {
        start: 'Lock',
        interruptions: [{ see: '#numpad-1-button', do: [{ 'app.press': '#numpad-1-button' }, { 'app.press': '#numpad-1-button' }] }],
        macros: { 'app.unlock': [{ 'app.wait': 'Lock' }, { 'app.type': { into: '#pin', text: '1111' } }, { 'app.wait': 'Home' }] },
      },
    },
    device: async () => ({ screen: async () => ({ route: 'Lock', elements: [] }) }) as unknown as Device,
    graph: () => app,
    err: () => undefined,
    attached: false,
    args: ['cards'],
    flags: { to: 'Cards' },
    passthrough: [],
  } as unknown as Ctx;
  const text = ((await caseNew.run(ctx)) as Result).text ?? '';
  assert.doesNotMatch(text, /numpad/);
  assert.match(text, /# app\.unlock gets to Home:\n {2}- app\.unlock\n {2}- app\.press: "#cards-button"/);
});

test('a low coverage ends with the uncovered screens nearest a covered one, grouped under it with its macro, then the unreached and smoke', async () => {
  const { describeNext, nextScreens } = await import('../commands/coverage.js');
  const wide: ScreenGraph = {
    ...graph,
    screens: {
      ...graph.screens,
      Settings: screen('Settings', 'app/Settings.tsx'),
      Profile: screen('Profile', 'app/Profile.tsx'),
      Language: screen('Language', 'app/Language.tsx'),
      Licenses: screen('Licenses', 'app/Licenses.tsx'),
    },
    files: {
      ...graph.files,
      'app/Welcome.tsx': facts(
        ['about-button', 'settings-button'],
        [
          { to: 'About', testId: 'about-button' },
          { to: 'Settings', testId: 'settings-button' },
        ],
      ),
      'app/Settings.tsx': facts(
        ['profile', 'language'],
        [
          { to: 'Profile', testId: 'profile' },
          { to: 'Language', testId: 'language' },
        ],
      ),
      'app/Language.tsx': facts(['licenses'], [{ to: 'Licenses', testId: 'licenses' }]),
      'app/Profile.tsx': facts([]),
      'app/Licenses.tsx': facts([]),
    },
  };
  const macros = { openSettings: [{ 'app.press': '#settings-button' }, { 'app.wait': 'Settings' }] };
  const next = nextScreens(wide, ['Welcome', 'Settings'], ['About', 'Profile', 'Language', 'Licenses', 'DemoShowroom'], [], macros);
  assert.deepEqual(
    next.groups.map((g) => [g.presses, g.from, g.macro, g.screens]),
    [
      [1, 'Settings', 'openSettings', ['Profile', 'Language']],
      [1, 'Welcome', undefined, ['About']],
      [2, 'Settings', 'openSettings', ['Licenses']],
    ],
  );
  assert.deepEqual(next.unreached, ['DemoShowroom']);
  const text = describeNext(next).join('\n');
  assert.match(text, /^ {2}1 press from Settings \(macro openSettings\): Profile, Language$/m);
  assert.match(text, /^ {2}no path known \(1\): DemoShowroom; crawl it first/m);
  assert.match(text, /^ {2}Licenses: from Settings press #language → Language, press #licenses → Licenses$/m);
  assert.match(text, /map_plan/);
  assert.match(text, /^smoke opens every route it can reach in one run/m);
});

test('case coverage lists the next screens in place of the plain list only when coverage is low', async () => {
  const coverage = coverageCommands.find((c) => c.name === 'case coverage')!;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-coverage-'));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'welcome.md'), '---\nid: welcome\n---\nsteps:\n  - app.wait: Welcome\n');
  const ctx = (cases: string[]) => {
    for (const id of cases)
      fs.writeFileSync(path.join(root, 'cases', `${id}.md`), `---\nid: ${id}\n---\nsteps:\n  - app.wait: ${id === 'about' ? 'About' : 'DemoShowroom'}\n`);
    return { root, config: { cases: { dir: 'cases' } }, graph: () => graph, err: () => undefined, args: [], flags: {}, passthrough: [] } as unknown as Ctx;
  };
  const low = ((await coverage.run(ctx([]))) as Result).text ?? '';
  // Nothing opens DemoShowroom: left out of the figure with why, not ranked as a screen to walk to.
  assert.match(low, /^1 of 2 reachable screens walked to by a case \(50%\).*1 of the app's 3 left out, listed below$/m);
  assert.match(low, /^why it can differ from a count of your own: only screens walked to count .*in this branch's route graph \(3 routes\)$/m);
  assert.match(low, /^1 screen no case touches$/m);
  assert.match(low, /^ {2}1 press from Welcome: About$/m);
  assert.match(low, /^1 left out of the figure, no way in: dead or dev-only/m);
  assert.match(low, /^ {2}DemoShowroom: dead, declared in app\/AppNavigator\.tsx, and no navigation/m);
  assert.doesNotMatch(low, /no path known/);
  const full = ((await coverage.run(ctx(['about', 'showroom']))) as Result).text ?? '';
  assert.doesNotMatch(full, /^next/m);
  assert.doesNotMatch(full, /smoke/);
});

test('case coverage counts screens walked to, and lists those only jumped to with the presses that walk there', async () => {
  const coverage = coverageCommands.find((c) => c.name === 'case coverage')!;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-coverage-jumped-'));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'welcome.md'), '---\nid: welcome\n---\nsteps:\n  - app.wait: Welcome\n');
  fs.writeFileSync(path.join(root, 'cases', 'about.md'), '---\nid: about\n---\nsteps:\n  - app.nav: About\n  - app.see: { route: About }\n');
  const ctx = { root, config: { cases: { dir: 'cases' } }, graph: () => graph, err: () => undefined, args: [], flags: {}, passthrough: [] } as unknown as Ctx;
  const answer = (await coverage.run(ctx)) as Result;
  const text = answer.text ?? '';
  assert.match(text, /^1 of \d+ reachable screens walked to by a case/m);
  assert.match(text, /^1 more only jumped to \(the target of an app\.nav/m);
  assert.match(text, /^ {2}About \(now only jumped to\): from Welcome press #about-button → About$/m);
  const json = answer.json as { walked: string[]; jumped: string[] };
  assert.deepEqual(json.walked, ['Welcome']);
  assert.deepEqual(json.jumped, ['About']);
});
