import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ObservedEdge } from '../edges.js';
import { describePlan, fixedEdges, plan } from '../plan.js';
import type { ScreenGraph } from '../types.js';

const graph = (routes: string[]): ScreenGraph => ({
  app: 'test',
  root: '/tmp',
  extractedAt: '2026-01-01',
  screens: Object.fromEntries(routes.map((route) => [route, { route, component: route, file: null, declaredIn: 'nav.tsx' }])),
  files: {},
  warnings: [],
});

const edge = (e: Partial<ObservedEdge> & Pick<ObservedEdge, 'from' | 'to' | 'via'>): ObservedEdge => ({ seen: 1, last: '2026-01-01', ...e });

test('a sheet is a place the directions can reach', () => {
  const steps = plan(graph(['Settings.Main', 'Account.Delete']), 'Settings.Main', 'Account.Delete', [
    edge({ from: 'Settings.Main', to: 'Settings.Main', via: 'account-button', toLayer: 'account-button' }),
    edge({ from: 'Settings.Main', to: 'Account.Delete', via: 'delete-account-button', fromLayer: 'account-button' }),
  ]);

  assert.deepEqual(
    steps?.map((s) => [s.from, s.press, s.to]),
    [
      ['Settings.Main', 'account-button', 'Settings.Main#account-button'],
      ['Settings.Main#account-button', 'delete-account-button', 'Account.Delete'],
    ],
  );
  assert.match(describePlan(steps!), /opens a layer/);
});

test('what a screen offers does not apply while a sheet covers it', () => {
  const steps = plan(graph(['Settings.Main', 'Profile.Edit']), 'Settings.Main#account-button', 'Profile.Edit', [
    edge({ from: 'Settings.Main', to: 'Profile.Edit', via: 'profile-button' }),
  ]);

  assert.equal(steps, null);
});

test('asking for a route accepts arriving with something open over it', () => {
  const steps = plan(graph(['Settings.Main', 'Checkout.Main']), 'Settings.Main', 'Checkout.Main', [
    edge({ from: 'Settings.Main', to: 'Checkout.Main', via: 'send-button', toLayer: 'send-button' }),
  ]);

  assert.deepEqual(
    steps?.map((s) => s.to),
    ['Checkout.Main#send-button'],
  );
});

test('a draft can ask for only the ways with a control to press, leaving out navigations the source shows no trigger for', () => {
  const g = graph(['Home.Main', 'Promo.Main', 'Wallet.Main']);
  for (const route of ['Home.Main', 'Promo.Main']) g.screens[route]!.file = `${route}.tsx`;
  g.files = {
    // Home sends the app to Promo from an effect, and Promo has a button to Wallet.
    'Home.Main.tsx': { imports: [], selectors: [], navigates: [{ to: 'Promo.Main', line: 9, confidence: 'static', via: { kind: 'unknown' } }] },
    'Promo.Main.tsx': {
      imports: [],
      selectors: [],
      navigates: [{ to: 'Wallet.Main', line: 4, confidence: 'static', via: { kind: 'testId', testId: 'wallet-button' } }],
    },
  } as unknown as ScreenGraph['files'];
  assert.deepEqual(
    plan(g, 'Home.Main', 'Wallet.Main')?.map((s) => s.hint ?? s.press),
    ['navigated from Home.Main.tsx:9 without a visible trigger', 'wallet-button'],
  );
  assert.equal(plan(g, 'Home.Main', 'Wallet.Main', [], 6, { triggered: true }), null);
});

test('a back control, or one seen leading from one place to several, is no way to any of them', () => {
  const observed = [
    edge({ from: 'Offer.Intro', via: 'intro-back-button', to: 'Profile.Main' }),
    edge({ from: 'Settings.Main', via: 'help-button', to: 'Help.Main' }),
    edge({ from: 'Settings.Main', via: 'help-button', to: 'Help.Faq' }),
    edge({ from: 'Home.Main', via: 'rewards-button', to: 'Rewards.Main' }),
  ];
  assert.deepEqual(
    fixedEdges(observed).map((e) => e.via),
    ['rewards-button'],
  );
  assert.equal(plan(graph(['Offer.Intro', 'Profile.Main']), 'Offer.Intro', 'Profile.Main', observed), null);
});
