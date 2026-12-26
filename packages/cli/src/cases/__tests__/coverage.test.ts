import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  coverageOf,
  impactOf,
  keepSeen,
  pruneSeen,
  readSeen,
  readSeenRuns,
  routesNamed,
  UNRECORDED,
  walkedAndJumped,
  withTextCases,
  withTextScreens,
  withUnrecorded,
} from '../coverage.js';
import { isDeclared } from '../onTargets.js';
import { parseCase } from '../format.js';
import type { Case } from '../format.js';

const c = (id: string, steps: Case['steps']): Case => ({ file: `${id}.md`, id, meta: {}, setup: [], teardown: [], steps });

test('a case touches the routes it goes to, waits for or checks', () => {
  const k = c('a', [
    { verb: 'app.nav', value: 'Home.Main' },
    { verb: 'app.wait', value: { what: 'Pay.Main', timeoutMs: 1 } },
    { verb: 'app.see', value: { route: 'Pay.Done' } },
    { verb: 'app.see', value: { text: 'Hello' } },
    { verb: 'app.wait', value: '#button' },
  ]);
  assert.deepEqual(routesNamed(k), ['Home.Main', 'Pay.Main', 'Pay.Done']);
});

test('a case touches the routes its macros reach, through nested macros and their params', () => {
  const macros = {
    'app.inDemo': ['app.signedIn', { 'app.wait': 'Demo' }, { 'app.wait': '{{param.screen}}' }],
    'app.signedIn': [{ do: [{ 'app.nav': 'Welcome' }], unless: 'x' }],
    'app.loop': ['app.loop', { 'app.nav': 'Loop' }],
  };
  const k = c('showroom', [
    { verb: 'app.inDemo', value: { screen: 'DemoShowroom' } },
    { verb: 'app.loop', value: null },
  ]);
  assert.deepEqual(routesNamed(k), []);
  assert.deepEqual(routesNamed(k, macros), ['Welcome', 'Demo', 'DemoShowroom', 'Loop']);
  // Welcome is named only in a conditional block: touched once a passing run went there, not before.
  assert.deepEqual(coverageOf([k], ['Welcome', 'DemoShowroom'], {}, { macros }).covered, ['DemoShowroom']);
  const cov = coverageOf([k], ['Welcome', 'DemoShowroom'], { showroom: ['Welcome'] }, { macros });
  assert.deepEqual(cov.covered, ['Welcome', 'DemoShowroom']);
});

test('a screen a sign-in macro names only in a branch that did not run is neither touched nor walked', () => {
  const macros = {
    'app.login': [
      { when: 'switch', do: [{ 'app.nav': 'Profile.Main' }, { 'app.press': '#sign-out' }] },
      { 'app.wait': 'Intro.Main' },
      { 'app.deeplink': 'app://login' },
      { unless: 'wait', do: { 'app.wait': 'Home.Main' } },
      { when: 'wait', do: { 'app.wait': '{{param.wait}}' } },
    ],
  };
  const k = c('pay', [
    { verb: 'app.login', value: { as: 'u' } },
    { verb: 'app.press', value: '#pay' },
    { verb: 'app.wait', value: 'Pay.Main' },
  ]);
  const screens = ['Profile.Main', 'Intro.Main', 'Home.Main', 'Pay.Main'];
  const unrun = coverageOf([k], screens, {}, { macros });
  assert.deepEqual(unrun.covered, ['Intro.Main', 'Pay.Main']);
  assert.deepEqual(unrun.uncovered, ['Profile.Main', 'Home.Main']);
  assert.equal(unrun.byRoute['Profile.Main'], undefined);
  // The last passing run went through Home.Main: that branch ran, the switch branch did not.
  const ran = coverageOf(
    [k],
    screens,
    { pay: ['Intro.Main', 'Home.Main', 'Pay.Main'] },
    { macros, runs: { pay: { routes: ['Intro.Main', 'Home.Main', 'Pay.Main'] } } },
  );
  assert.deepEqual(ran.covered, ['Intro.Main', 'Home.Main', 'Pay.Main']);
  assert.deepEqual(ran.walked, ['Intro.Main', 'Home.Main', 'Pay.Main']);
  assert.deepEqual(ran.uncovered, ['Profile.Main']);
});

test('coverage counts named and seen routes, and flags names the app does not know', () => {
  const cov = coverageOf(
    [c('a', [{ verb: 'app.nav', value: 'Home.Main' }]), c('b', [{ verb: 'app.nav', value: 'Old.Screen' }])],
    ['Home.Main', 'Pay.Main', 'Pay.Done'],
    { b: ['Pay.Main'] },
  );
  assert.deepEqual(cov.covered, ['Home.Main', 'Pay.Main']);
  assert.deepEqual(cov.uncovered, ['Pay.Done']);
  assert.deepEqual(cov.unknown, ['Old.Screen']);
});

test('a route only a passing run went through is not "named by a case, unknown to the app"', () => {
  // Expo Router's root navigator, `__root`, is on every run's path and in no graph or step.
  const cov = coverageOf(
    [c('sign-in', [{ verb: 'app.see', value: { route: 'inbox' } }]), c('typo', [{ verb: 'app.see', value: { route: 'inbx' } }])],
    ['inbox', 'welcome'],
    { 'sign-in': ['__root', '(authenticated)', 'inbox'], typo: ['__root'] },
  );
  assert.deepEqual(cov.unknown, ['inbx']);
  assert.deepEqual(cov.byRoute.__root, ['sign-in', 'typo']);
});

test('impact runs the cases that touch a reached screen, nearest first, and lists reached screens nobody covers', () => {
  const cov = coverageOf(
    [c('far', [{ verb: 'app.nav', value: 'Home.Main' }]), c('near', [{ verb: 'app.nav', value: 'Pay.Main' }])],
    ['Home.Main', 'Pay.Main', 'Pay.Done'],
  );
  const impact = impactOf(
    [
      { route: 'Home.Main', distance: 3, via: 'a.ts', through: [] },
      { route: 'Pay.Main', distance: 1, via: 'b.ts', through: [] },
      { route: 'Pay.Done', distance: 1, via: 'b.ts', through: [] },
    ],
    cov,
  );
  assert.deepEqual(
    impact.cases.map((x) => x.id),
    ['near', 'far'],
  );
  assert.deepEqual(impact.untested, ['Pay.Done']);
});

test('a change to the app entry reaches every case, with the reason', () => {
  const cov = coverageOf([c('a', [{ verb: 'app.nav', value: 'Home.Main' }]), c('b', [{ verb: 'app.nav', value: 'Pay.Main' }])], ['Home.Main', 'Pay.Main']);
  const impact = impactOf([], cov, 'index.tsx starts the app, so every screen runs through it');
  assert.deepEqual(
    impact.cases.map((x) => x.id),
    ['a', 'b'],
  );
  assert.equal(impact.reason, 'index.tsx starts the app, so every screen runs through it');
  assert.deepEqual(impactOf([], coverageOf([], ['About']), 'index.tsx starts the app').untested, ['About']);
  assert.deepEqual(impactOf([], cov).cases, []);
});

test('a navigator is neither covered nor uncovered, and a change reaching it lists no untested screen', () => {
  const cov = coverageOf([c('a', [{ verb: 'app.nav', value: 'Articles' }])], ['Demo', 'Articles', 'Welcome'], {}, { navigators: ['Demo'] });
  assert.equal(cov.routes, 2);
  assert.deepEqual(cov.covered, ['Articles']);
  assert.deepEqual(cov.uncovered, ['Welcome']);
  assert.deepEqual(cov.navigators, ['Demo']);
  assert.deepEqual(cov.unknown, []);
  const impact = impactOf(
    [
      { route: 'Demo', distance: 1, via: 'x.ts', through: [] },
      { route: 'Articles', distance: 1, via: 'x.ts', through: [] },
    ],
    cov,
  );
  assert.deepEqual(impact.untested, []);
  assert.deepEqual(
    impact.cases.map((x) => x.id),
    ['a'],
  );
});

test('a capitalized target: that is no route is a text, not a screen the app lacks', () => {
  const k = parseCase(
    '---\nid: demos\n---\nsteps:\n  - app.wait: { target: "Button", scroll: true }\n  - app.wait: { target: Welcome }\n  - app.wait: Articles\n',
    'demos.md',
  );
  const cov = coverageOf([k], ['Welcome'], {});
  assert.deepEqual(cov.unknown, ['Articles']);
  assert.deepEqual(cov.covered, ['Welcome']);
});

test('a case with no record of its screens runs when the change reaches one: a press alone can lead there', () => {
  const cases = [
    c('named', [{ verb: 'app.nav', value: 'List' }]),
    c('pressed', [{ verb: 'app.press', value: 'Article' }]),
    c('recorded', [{ verb: 'app.press', value: 'x' }]),
  ];
  // A record with no screen counts as none.
  const seen = { recorded: ['Home'], pressed: [] };
  const coverage = coverageOf(cases, ['Home', 'List'], seen);
  const impact = impactOf([{ route: 'List', distance: 0, via: 'List.tsx', through: [] }], coverage);
  const told = withUnrecorded(impact, coverage, seen, true);
  assert.deepEqual(
    told.cases.map((x) => [x.id, x.via]),
    [
      ['named', 'List.tsx'],
      ['pressed', UNRECORDED],
    ],
  );
  assert.deepEqual(told.unrecorded, ['pressed']);
  assert.deepEqual(withUnrecorded(impactOf([], coverage), coverage, seen, false).cases, []);
});

test('a screen a changed string reaches is touched by no case only when coverage says so; else its cases are named as not checking it', () => {
  const cov = coverageOf([c('genres', [{ verb: 'app.nav', value: 'Genres' }])], ['Genres', 'Settings', 'Books']);
  const impact = withTextScreens(
    { cases: [], untested: [] },
    [
      { route: 'Genres', distance: 1, via: 'strings.ts', through: [] },
      { route: 'Settings', distance: 1, via: 'strings.ts', through: [] },
    ],
    [],
    cov,
  );
  assert.deepEqual(impact.untested, ['Settings']);
  assert.deepEqual(impact.unchecked, ['Genres']);
});
test('what case run kept for a case that no longer exists is removed, so its screens stop counting as covered', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-seen-'));
  fs.writeFileSync(path.join(dir, 'sign-in.json'), JSON.stringify({ id: 'sign-in', routes: ['Login'] }));
  fs.writeFileSync(path.join(dir, 'old-checkout.json'), JSON.stringify({ id: 'old-checkout', routes: ['Checkout'] }));
  assert.deepEqual(pruneSeen(dir, new Set(['sign-in'])), ['old-checkout']);
  assert.deepEqual(readSeen(dir), { 'sign-in': ['Login'] });
  assert.deepEqual(pruneSeen(path.join(dir, 'missing'), new Set()), []);
});

test('a screen reached through a press is walked; one only opened as the target of app.nav is jumped', () => {
  // 145 of 169 screens counted covered when about 104 were only ever opened by app.nav: coverage rewarded the jump.
  const flow = c('flow', [
    { verb: 'app.nav', value: 'Home.Main' },
    { verb: 'app.press', value: '#pay' },
    { verb: 'app.wait', value: 'Pay.Main' },
    { verb: 'app.see', value: { route: 'Pay.Main' } },
  ]);
  const screens = c('screens', [
    { verb: 'app.nav', value: 'Card.Main' },
    { verb: 'app.see', value: { route: 'Card.Main' } },
    { verb: 'app.nav', value: 'Profile.Main' },
    { verb: 'app.wait', value: 'Profile.Main' },
  ]);
  assert.deepEqual([...walkedAndJumped(flow).walked], ['Pay.Main']);
  assert.deepEqual([...walkedAndJumped(flow).jumped], ['Home.Main']);
  const cov = coverageOf([flow, screens], ['Home.Main', 'Pay.Main', 'Card.Main', 'Profile.Main', 'Settings.Main']);
  assert.deepEqual(cov.covered, ['Home.Main', 'Pay.Main', 'Card.Main', 'Profile.Main']);
  assert.deepEqual(cov.walked, ['Pay.Main']);
  assert.deepEqual(cov.jumped, ['Home.Main', 'Card.Main', 'Profile.Main']);
  // Another case walking to a screen one only jumps to makes it walked.
  const back = c('back', [
    { verb: 'app.wait', value: 'Pay.Main' },
    { verb: 'app.back', value: null },
    { verb: 'app.wait', value: 'Home.Main' },
  ]);
  assert.deepEqual(coverageOf([flow, back], ['Home.Main', 'Pay.Main']).jumped, []);
});

test('a sign-in macro or the app starting is walking; the screens of the last run are classed by the step that left them', () => {
  const macros = { 'app.login': [{ 'app.call': { command: 'devLogin' } }, { 'app.wait': 'Home.Main' }], 'app.goCard': [{ 'app.nav': 'Card.Main' }] };
  const k = c('tour', [
    { verb: 'app.login', value: null },
    { verb: 'app.press', value: '#tab-apps' },
    { verb: 'app.goCard', value: null },
  ]);
  // Its record: Apps after the press, Card.Main after the macro that jumps there, and a screen passed mid-step.
  const seen = {
    routes: ['Home.Main', 'Intro.DeepLink', 'Services.Apps', 'Card.Main'],
    steps: [
      { step: 'app.login', route: 'Home.Main' },
      { step: 'app.press #tab-apps', route: 'Services.Apps' },
      { step: 'app.goCard', route: 'Card.Main' },
    ],
  };
  const { walked, jumped } = walkedAndJumped(k, macros, undefined, seen);
  assert.deepEqual([...walked].sort(), ['Home.Main', 'Services.Apps']);
  assert.deepEqual([...jumped], ['Card.Main']);
  // A case that jumps nowhere walked every screen its run passed, between steps too.
  const plain = c('plain', [{ verb: 'app.press', value: '#a' }]);
  assert.deepEqual(
    [...walkedAndJumped(plain, {}, undefined, { routes: ['Home', 'Detail'], steps: [{ step: 'app.press #a', route: 'Detail' }] }).walked].sort(),
    ['Detail', 'Home'],
  );
});

test('a case a changed string reaches by its text counts the screen it checks that text on, else the screens it covers', () => {
  const withdraw = c('withdraw', [
    { verb: 'app.nav', value: 'Home.Main' },
    { verb: 'app.wait', value: 'Withdraw.Selector' },
    { verb: 'app.see', value: { text: 'Choose a destination' } },
    { verb: 'app.wait', value: 'Withdraw.Done' },
  ]);
  const loose = c('loose', [{ verb: 'app.see', value: { text: 'Choose a destination' } }]);
  const cov = coverageOf([withdraw, loose], ['Home.Main', 'Withdraw.Selector', 'Withdraw.Done'], { loose: ['Home.Main'] });
  const impact = withTextCases(impactOf([], cov), [withdraw, loose], [{ text: 'Choose a destination', file: 'i18n/en.json' }], {}, cov);
  assert.deepEqual(Object.fromEntries(impact.cases.map((k) => [k.id, k.routes])), { loose: ['Home.Main'], withdraw: ['Withdraw.Selector'] });
});

test('a case whose last run failed counts only what it reached before the failing step; what it names after is not walked', () => {
  const k = c('membership', [
    { verb: 'app.press', value: '#card' },
    { verb: 'app.wait', value: 'Card.Main' },
    { verb: 'app.press', value: '#slide' },
    { verb: 'app.wait', value: 'Membership.Main' },
    { verb: 'app.see', value: { text: 'Join' } },
  ]);
  const screens = ['Card.Main', 'Membership.Main', 'Activity.List'];
  // It failed at its fourth step: the wait for Membership.Main timed out on Activity.List.
  const failed = { routes: ['Card.Main', 'Activity.List'], failedAt: 3 };
  const cov = coverageOf([k], screens, { membership: failed.routes }, { runs: { membership: failed } });
  assert.deepEqual(cov.walked.sort(), ['Activity.List', 'Card.Main']);
  assert.deepEqual(cov.jumped, []);
  assert.deepEqual(cov.failing, { 'Membership.Main': ['membership'] });
  assert.ok(cov.uncovered.includes('Membership.Main'));
  // Impact still runs it when that screen changes: the case is about it.
  assert.deepEqual(cov.byRoute['Membership.Main'], ['membership']);
  // Passing, the same case walks it.
  const passed = coverageOf(
    [k],
    screens,
    { membership: ['Card.Main', 'Membership.Main'] },
    { runs: { membership: { routes: ['Card.Main', 'Membership.Main'] } } },
  );
  assert.ok(passed.walked.includes('Membership.Main'));
  assert.deepEqual(passed.failing, {});
});

test('a run off the targets a case must pass on never replaces one on them, and a failure there is not kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-seen-off-'));
  const kept = () => readSeenRuns(dir).pay;
  keepSeen(dir, 'pay', { routes: ['Login'], failedAt: 1, offTarget: 'headless' });
  assert.equal(kept(), undefined);
  keepSeen(dir, 'pay', { routes: ['Login', 'Pay'], offTarget: 'headless' });
  assert.deepEqual(kept(), { routes: ['Login', 'Pay'], offTarget: 'headless' });
  keepSeen(dir, 'pay', { routes: ['Login', 'Pay', 'Done'] });
  assert.deepEqual(kept(), { routes: ['Login', 'Pay', 'Done'] });
  keepSeen(dir, 'pay', { routes: ['Login'], offTarget: 'headless' });
  assert.deepEqual(kept(), { routes: ['Login', 'Pay', 'Done'] });
  keepSeen(dir, 'pay', { routes: ['Login'], failedAt: 2 });
  assert.deepEqual(kept(), { routes: ['Login'], failedAt: 2 });
});

test('a target as a run names it is matched against the declared ones, generic names included', () => {
  assert.ok(isDeclared('headless', undefined));
  assert.ok(isDeclared(undefined, ['ios']));
  assert.ok(isDeclared('fastsim-ios', ['fastsim:ios']));
  assert.ok(isDeclared('fastsim-android', ['fastsim']));
  assert.ok(isDeclared('android', ['simulator']));
  assert.ok(!isDeclared('headless', ['fastsim:ios', 'ios']));
  assert.ok(!isDeclared('fastsim-ios', ['ios', 'fastsim:android']));
});
