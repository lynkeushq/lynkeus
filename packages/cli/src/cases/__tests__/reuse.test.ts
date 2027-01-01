import assert from 'node:assert/strict';
import { test } from 'node:test';

import { coverageOf, impactOf, type Seen, withTextCases } from '../coverage.js';
import { draftCase } from '../draft.js';
import { type Case, parseCase, type Step } from '../format.js';
import { macroCall, macroLanding, macroSnippet, macroWay, repeatedOpening, stepLine, walkedRoute, wayTo } from '../reuse.js';
import { label } from '../runner.js';

const make = (id: string, setup: Step[], steps: Step[], file = `${id}.md`): Case => ({ file, id, meta: {}, setup, teardown: [], steps });

const login: Step[] = [
  { verb: 'app.type', value: { target: '#email', text: '{{u.email}}' } },
  { verb: 'app.type', value: { target: '#password', text: 'secret' } },
  { verb: 'app.press', value: '#sign-in' },
];
const user: Step = { verb: 'create_user', value: { as: 'u' } };

const pay = make('checkout', [user], [...login, { verb: 'app.press', value: '#pay' }, { verb: 'app.press', value: '#amount-10' }]);
// What the last passing run kept: the screen after each step.
const walked = (c: Case, routes: (string | undefined)[]): Seen => ({
  routes: routes.filter((r): r is string => !!r),
  steps: [...c.setup, ...c.steps].map((s, i) => ({ step: label(s), ...(routes[i] ? { route: routes[i] } : {}) })),
});
const paySeen = walked(pay, [undefined, 'Login.Main', 'Login.Main', 'Home.Main', 'Pay.Main', 'Pay.Amount']);

test('a case whose last passing run reached the screen offers its setup and its steps up to there', () => {
  const way = wayTo([pay], { checkout: paySeen }, 'Pay.Main');
  assert.equal(way?.source, 'checkout');
  assert.equal(way?.how, 'ran');
  assert.deepEqual(way?.setup, [user]);
  assert.deepEqual(way?.steps, [...login, { verb: 'app.press', value: '#pay' }]);
});

test('a run kept for a case that has changed since is not trusted; a step that names the screen still is', () => {
  const changed = make(
    'checkout',
    [user],
    [...login, { verb: 'app.press', value: '#pay-now' }, { verb: 'app.wait', value: { what: 'Pay.Main', timeoutMs: 5000 } }],
  );
  const way = wayTo([changed], { checkout: paySeen }, 'Pay.Main');
  assert.equal(way?.how, 'named');
  assert.equal(way?.steps.length, 5);
  assert.equal(wayTo([changed], { checkout: paySeen }, 'Pay.Amount'), undefined);
});

test('the shortest way wins, the case being drafted is left out, and --from takes only the steps after that screen', () => {
  const nav = make('settings', [], [{ verb: 'app.nav', value: 'Pay.Main' }]);
  assert.equal(wayTo([pay, nav], { checkout: paySeen }, 'Pay.Main')?.source, 'settings');
  assert.equal(wayTo([pay, nav], { checkout: paySeen }, 'Pay.Main', { skip: 'settings' })?.source, 'checkout');
  const fromHome = wayTo([pay], { checkout: paySeen }, 'Pay.Amount', { from: 'Home.Main' });
  assert.deepEqual(fromHome?.setup, []);
  assert.deepEqual(fromHome?.steps, [
    { verb: 'app.press', value: '#pay' },
    { verb: 'app.press', value: '#amount-10' },
  ]);
});

test('the macros a way calls are named', () => {
  const c = make(
    'a',
    [],
    [
      { verb: 'app.login', value: { as: 'u' } },
      { verb: 'app.see', value: { route: 'Home.Main' } },
    ],
  );
  assert.deepEqual(wayTo([c], {}, 'Home.Main', { macros: ['app.login'] })?.macros, ['app.login']);
});

test('a draft with a way from a case is a case that parses, says where the way comes from, and checks the screen once', () => {
  const way = wayTo([pay], { checkout: paySeen }, 'Pay.Main')!;
  const text = draftCase({ id: 'pay-other', from: 'Home.Main', to: 'Pay.Main', path: undefined, way });
  assert.match(text, /# The way to Pay\.Main from case checkout \(its last passing run was on Pay\.Main after these steps\):/);
  const c = parseCase(text, 'pay-other.md');
  assert.deepEqual(c.setup, [user]);
  assert.deepEqual(c.steps, [...login, { verb: 'app.press', value: '#pay' }, { verb: 'app.see', value: { route: 'Pay.Main' } }]);
  const named = wayTo(
    [
      make(
        'w',
        [],
        [
          { verb: 'app.press', value: '#go' },
          { verb: 'app.see', value: { route: 'Pay.Main' } },
        ],
      ),
    ],
    {},
    'Pay.Main',
  )!;
  const again = parseCase(draftCase({ id: 'x', from: 'Home.Main', to: 'Pay.Main', path: undefined, way: named }), 'x.md');
  assert.equal(again.steps.filter((s) => s.verb === 'app.see').length, 1);
});

test('a step goes back into a case as the YAML it came from', () => {
  for (const step of [
    { verb: 'app.press', value: '#refresh' },
    { verb: 'app.type', value: { target: '#name', text: '{{u.email}}', timeoutMs: 400 } },
    { verb: 'app.back', value: null },
    { verb: 'app.see', value: 'Count: 2' },
  ] as Step[]) {
    const c = parseCase(`---\nid: x\n---\nsteps:\n  ${stepLine(step)}\n`, 'x.md');
    assert.deepEqual(c.steps, [step]);
  }
  const on = parseCase(`---\nid: x\n---\nsteps:\n  ${stepLine({ verb: 'app.press', value: '#ok', on: 'ios' })}\n`, 'x.md');
  assert.deepEqual(on.steps, [{ verb: 'app.press', value: '#ok', on: 'ios' }]);
});

const opens = (id: string, extra: Step[] = [], file?: string) => make(id, [user], [...login, ...extra], file);

test('three case files that open with the same app steps get one macro to declare', () => {
  const late = { verb: 'app.type', value: { target: '#email', text: '{{u.email}}', timeoutMs: 9000 } } as Step;
  const cases = [
    opens('a', [{ verb: 'app.press', value: '#pay' }]),
    opens('b', [{ verb: 'app.press', value: '#cards' }]),
    make('c', [user], [late, ...login.slice(1)]),
    make('d', [], [{ verb: 'app.press', value: '#sign-up' }]),
  ];
  const r = repeatedOpening(cases);
  assert.deepEqual(r?.cases, ['a', 'b', 'c']);
  assert.equal(r?.steps.length, 3);
  // The alias each case makes in its setup is the macro's parameter, not a name the macro takes on trust.
  assert.equal(
    macroSnippet(r!),
    '"app.signIn": [{"app.type":{"target":"#email","text":"{{param.u.email}}"}},{"app.type":{"target":"#password","text":"secret"}},{"app.press":"#sign-in"}]',
  );
  assert.equal(macroCall(r!), '- app.signIn: { u: u }');
});

test('a macro hint is named from what its steps do, and passes on an alias handed to another macro', () => {
  const signUp: Step[] = [
    { verb: 'app.wait', value: { anyOf: ['Intro.Main', 'Intro.Start'] } },
    { verb: 'app.press', value: '#get-started-button' },
    { verb: 'app.press', value: '#intro-create-google' },
    { verb: 'app.type', value: { target: '#username', text: 'new{{p.phone_national}}' } },
    { verb: 'app.press', value: '#next-button' },
    { verb: 'app.wait', value: { what: 'Home.Main' } },
  ];
  const phone: Step = { verb: 'new_phone', value: { as: 'p' } };
  const up = repeatedOpening(['a', 'b', 'c'].map((id) => make(id, [phone], signUp)));
  assert.equal(up?.macro, 'app.createGoogle');
  assert.deepEqual(up?.params, ['p']);
  assert.match(macroSnippet(up!), /"text":"new\{\{param\.p\.phone_national\}\}"/);

  const payer: Step = { verb: 'create_user', value: { as: 'payer' } };
  const toSend: Step[] = [
    { verb: 'app.login', value: { as: 'payer' } },
    { verb: 'app.nav', value: 'Pay.Main' },
    { verb: 'app.press', value: '#numpad-1-button' },
    { verb: 'app.press', value: '#send-button' },
  ];
  const send = repeatedOpening(
    ['a', 'b', 'c'].map((id) => make(id, [payer], toSend)),
    { 'app.login': [{ 'app.press': '#sign-in' }] },
  );
  // It goes on past Pay.Main, so it is not named as if it stopped there.
  assert.equal(send?.macro, 'app.paySend');
  assert.equal(macroCall(send!), '- app.paySend: { payer: payer }');
  assert.match(macroSnippet(send!), /\{"app\.login":\{"as":"\{\{param\.payer\}\}"\}\}/);
});

test('two cases, one step, or matrix variants of one file are not worth a macro', () => {
  assert.equal(repeatedOpening([opens('a'), opens('b')]), undefined);
  const one = [0, 1, 2].map((n) =>
    make(
      `x${n}`,
      [],
      [
        { verb: 'app.press', value: '#go' },
        { verb: 'app.press', value: `#n${n}` },
      ],
    ),
  );
  assert.equal(repeatedOpening(one), undefined);
  assert.equal(repeatedOpening([opens('m[a=1]', [], 'm.md'), opens('m[a=2]', [], 'm.md'), opens('m[a=3]', [], 'm.md')]), undefined);
});

test('a macro is named after the sign-in it makes or the screen its steps reach, and one already declared is named instead', () => {
  const toHome = [...login, { verb: 'app.wait', value: { what: 'Home.Main' } }] as Step[];
  const cases = ['a', 'b', 'c'].map((id) => make(id, [], toHome));
  assert.equal(repeatedOpening(cases)?.macro, 'app.signIn');
  const browse = [
    { verb: 'app.press', value: '#tab-home' },
    { verb: 'app.press', value: '#see-all' },
    { verb: 'app.wait', value: { what: 'Home.List' } },
  ] as Step[];
  assert.equal(repeatedOpening(['a', 'b', 'c'].map((id) => make(id, [], browse)))?.macro, 'app.goToHomeList');
  const declared = repeatedOpening(cases, { 'app.login': toHome.map((s) => ({ [s.verb]: s.value })) });
  assert.equal(declared?.declared, 'app.login');
  assert.equal(declared?.call, '- app.login');
  // One that takes the user as a parameter is the same steps with the case's own alias, dotted or not.
  const link = (id: string) =>
    [
      { verb: 'app.deeplink', value: `app://login?id=${id}` },
      { verb: 'app.wait', value: { target: 'Home.Main', timeoutMs: 20000 } },
    ] as Step[];
  const byParam = { 'app.login': link('{{param.as.user_id}}').map((s) => ({ [s.verb]: s.value })) };
  const made = [{ verb: 'create_pair', value: { as: 'p' } }] as Step[];
  const same = repeatedOpening(
    ['a', 'b', 'c'].map((id) => make(id, made, link('{{p.user.user_id}}'))),
    byParam,
  );
  assert.equal(same?.call, '- app.login: { as: p.user }');
  const another = repeatedOpening(
    ['a', 'b', 'c'].map((id) => make(id, made, link('{{p.user.id}}'))),
    byParam,
  );
  assert.equal(another?.declared, undefined);
});

test('a macro that presses on after the route it waits for does not land there, and the way that does is taken', () => {
  const macros = {
    'app.signedIn': [{ 'app.call': { command: 'reset' } }, { 'app.call': { command: 'signIn' } }, { 'app.wait': 'Welcome' }],
    'app.emptyCatalog': ['app.signedIn', { 'app.mock': { route: 'GET /subjects/fiction.json', body: { works: [] } } }, { 'app.press': '#open-catalog' }],
    'app.inCatalog': ['app.emptyCatalog', { 'app.wait': 'Books' }],
  };
  assert.deepEqual(macroLanding('app.emptyCatalog', macros), { starts: 'app.call', moved: true });
  assert.equal(macroLanding('app.signedIn', macros).lands, 'Welcome');
  assert.equal(macroLanding('app.inCatalog', macros).lands, 'Books');
  const fromWelcome = [{ press: 'reading-goal-button', to: 'ReadingGoal' }] as never;
  const way = macroWay(macros, 'ReadingGoal', (r) => (r === 'Welcome' ? fromWelcome : null), undefined);
  assert.equal(way?.macro, 'app.signedIn');
});

test('a changed text is put down to the screen the case’s last run was on at that step, not to the last one it names', () => {
  const c = make(
    'pay',
    [],
    [
      { verb: 'app.wait', value: 'Home.Main' },
      { verb: 'app.press', value: '#pay' },
      { verb: 'app.see', value: { text: 'Pay now' } },
    ],
  );
  const cov = coverageOf([c], ['Home.Main', 'Pay.Main'], { pay: ['Home.Main', 'Pay.Main'] });
  const routes = (seen?: Seen) =>
    withTextCases(impactOf([], cov), [c], [{ text: 'Pay now', file: 'i18n/en.json' }], {}, cov, (k, at) => walkedRoute(k, at, seen)).cases[0]?.routes;
  assert.deepEqual(routes(walked(c, ['Home.Main', 'Pay.Main', 'Pay.Main'])), ['Pay.Main']);
  // With no run kept, or one of steps since changed, the last screen named is all there is.
  assert.deepEqual(routes(), ['Home.Main']);
  assert.deepEqual(routes({ routes: [], steps: [{ step: 'app.press #old', route: 'Pay.Main' }] }), ['Home.Main']);
});
