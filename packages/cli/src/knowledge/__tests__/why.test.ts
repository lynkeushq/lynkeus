import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as whyModule from '../why.js';
import { coverName, explain } from '../why.js';
import type { Element, RequestRecord, Screen, TraceEvent } from 'lynkeus-protocol';

const el = (p: Partial<Element>, i: number): Element =>
  ({ i, kind: 'button', frame: { x: 0, y: 0, w: 10, h: 10 }, enabled: true, depth: 1, tag: i + 1, ...p }) as Element;
const screen = (elements: Element[], route?: string): Screen => ({ route, path: route ? [route] : [], elements, commit: 5, costMs: 1 }) as unknown as Screen;
const req = (status: number | undefined, url: string, error?: string): RequestRecord => ({ id: 1, method: 'GET', url, status, startedAt: 0, ms: 10, error });
const rules = (f: ReturnType<typeof explain>) => f.map((x) => x.rule);

test('a dead navigator and a gone session are named', () => {
  assert.deepEqual(rules(explain({ screen: screen([]), requests: [], inFlight: 0 })), ['dead-navigator']);
  assert.ok(
    rules(explain({ screen: screen([el({}, 0)], 'Home'), requests: [req(401, 'http://x/a'), req(401, 'http://x/b')], inFlight: 0 })).includes('session-gone'),
  );
});

test('a covered target, a near text and a capped list', () => {
  const s = screen([el({ testId: 'submit', covered: true }, 0), el({ kind: 'text', text: 'Café Ünïcode wörks here' }, 1)], 'Home');
  assert.ok(rules(explain({ screen: s, requests: [], inFlight: 0, target: { testId: 'submit' } })).includes('covered'));
  assert.ok(rules(explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Cafe Unicode works here' } })).includes('near-match'));
  assert.ok(rules(explain({ screen: s, requests: [], inFlight: 0, target: { text: 'cafe unicode works here' } })).includes('near-match'));
  assert.ok(!rules(explain({ screen: s, requests: [], inFlight: 0, target: { text: 'A completely different sentence' } })).includes('near-match'));
  const list = screen(
    Array.from({ length: 12 }, (_, i) => el({ testId: `row-${i}-item`, text: `Item${i}` }, i)),
    'Search',
  );
  assert.ok(rules(explain({ screen: list, requests: [req(200, 'http://x/search')], inFlight: 0, target: { text: 'itemabc' } })).includes('capped-list'));
});

test('of two controls with one testID, the one on screen is explained, not the one behind a sheet', () => {
  const s = screen([el({ testId: 'confirm', hidden: 'inert' }, 0), el({ testId: 'confirm', enabled: false }, 1)], 'Home');
  const said = rules(explain({ screen: s, requests: [], inFlight: 0, target: { testId: 'confirm' } }));
  assert.ok(said.includes('disabled'), said.join());
  assert.ok(!said.includes('hidden'), said.join());
});

test('backend and loading conditions', () => {
  const s = screen([el({}, 0)], 'Home');
  assert.ok(rules(explain({ screen: s, requests: [req(500, 'http://x/api/a')], inFlight: 0 })).includes('backend-error'));
  assert.ok(rules(explain({ screen: s, requests: [req(200, 'http://x/a')], inFlight: 2, target: { testId: 'x' } })).includes('in-flight'));
  const stall: TraceEvent = { seq: 1, t: 1, kind: 'stall', renders: 2000, windowMs: 3000, component: 'Feed' };
  assert.ok(rules(explain({ screen: s, requests: [], inFlight: 0, trace: [stall] })).includes('render-loop'));
  assert.deepEqual(rules(explain({ screen: s, requests: [req(200, 'http://x/a')], inFlight: 0 })), []);
});

test('an answer the case mocked is not blamed on the backend', () => {
  const s = screen([el({}, 0)], 'Home');
  const mocked = (status: number, url: string): RequestRecord => ({ ...req(status, url), mocked: true });
  const blamed = ['backend-error', 'session-gone', 'forbidden', 'rate-limited'];
  const found = rules(
    explain({
      screen: s,
      requests: [mocked(500, 'http://x/api/limit'), mocked(403, 'http://x/a'), mocked(403, 'http://x/b'), mocked(429, 'http://x/c'), req(200, 'http://x/d')],
      inFlight: 0,
    }),
  );
  assert.deepEqual(
    found.filter((r) => blamed.includes(r)),
    [],
  );
  assert.ok(!rules(explain({ screen: s, requests: [mocked(401, 'http://x/a'), mocked(401, 'http://x/b')], inFlight: 0 })).includes('session-gone'));
  // The server's own 500 next to a mocked one is still named, and it is the one named.
  const both = explain({ screen: s, requests: [mocked(500, 'http://x/api/mocked'), req(502, 'http://x/api/real')], inFlight: 0 });
  assert.match(both.find((f) => f.rule === 'backend-error')?.message ?? '', /502 on GET \/api\/real/);
});

test('a request still in flight is named, with how long it has been open, even if it started before the command', () => {
  const hung = { ...req(undefined, 'http://localhost:3000/api/profile/?x=1'), startedAt: 1_000 };
  const found = explain({ screen: screen([el({}, 0)], 'Home'), requests: [], inFlight: 1, pending: [hung], now: 21_500 });
  const message = found.find((f) => f.rule === 'in-flight')?.message ?? '';
  assert.match(message, /GET \/api\/profile\/ \(open 20\.5 s\)/);
  // On a virtual clock the age would be nonsense: the request is still named, without it.
  const virtual = explain({ screen: screen([el({}, 0)], 'Home'), requests: [], inFlight: 1, pending: [hung], now: 1_800_000_000_000 });
  assert.match(virtual.find((f) => f.rule === 'in-flight')?.message ?? '', /\(GET \/api\/profile\/\):/);
  // Without the records, the count alone, as before.
  const bare = explain({ screen: screen([el({}, 0)], 'Home'), requests: [], inFlight: 2 });
  assert.match(bare.find((f) => f.rule === 'in-flight')?.message ?? '', /^2 request\(s\) still in flight when the command gave up:/);
});

test('a request that fails in most passing cases explains no missing element; a mocked one still may', () => {
  const s = screen([el({ kind: 'text', text: '$5' }, 0)], 'Pay');
  const usual = new Set(['GET /api/check failed: 409']);
  const checked = req(409, 'http://x/api/check?a=1');
  const blames = (requests: ReturnType<typeof req>[]) =>
    explain({ screen: s, requests, inFlight: 0, target: { text: 'Not enough' }, usual }).find((f) => f.rule === 'request-failed')?.message;
  assert.equal(blames([checked]), undefined);
  assert.match(blames([checked, req(500, 'http://x/api/orders')]) ?? '', /and GET \/api\/orders 500 failed/);
  assert.match(blames([{ ...checked, mocked: true }]) ?? '', /check 409/);
  assert.match(blames([req(500, 'http://x/api/check')]) ?? '', /check 500/);
});

test('a write accepted with an outcome that failed explains the error on screen; the state of a record inside it does not', () => {
  const s = screen([el({ kind: 'text', text: 'Something went wrong' }, 0)], 'Transfer');
  const sent = (body: string, method = 'POST') => ({ ...req(201, 'http://x/api/transfers'), method, response: { body } }) as ReturnType<typeof req>;
  const said = (r: ReturnType<typeof req>) =>
    explain({ screen: s, requests: [r], inFlight: 0, target: { testId: 'done-button' } }).find((f) => f.rule === 'answered-failed')?.message;
  assert.match(
    said(sent('{"id":"1","status":"canceled"}')) ?? '',
    /^POST \/api\/transfers answered 201, and its body says "status": "canceled": accepted and not done/,
  );
  // A long body is kept cut short.
  assert.match(said(sent('{\n  "id": "1",\n  "state": "failed",\n  "amount": {\n    "cur')) ?? '', /"state": "failed"/);
  assert.equal(said(sent('{"id":"1","amount":{"status":"failed"},"no')), undefined);
  assert.equal(said(sent('{"id":"1","status":"pending","last_attempt":{"status":"failed"}}')), undefined);
  assert.equal(said(sent('{"status":"canceled"}', 'GET')), undefined);
});

test('a missing element next to a failed request is put down to that request, mocked or not', () => {
  const s = screen([el({ kind: 'text', text: 'Orders' }, 0)], 'Orders');
  const mocked = { ...req(500, 'http://x/api/orders'), mocked: true };
  const found = explain({ screen: s, requests: [mocked], inFlight: 0, target: { testId: 'order-0' } });
  const linked = found.find((f) => f.rule === 'request-failed');
  assert.match(
    linked?.message ?? '',
    /^#order-0 is not on screen and GET \/api\/orders 500 \(mocked\) failed: the screen is likely showing its empty or error state/,
  );
  assert.ok(
    rules(
      explain({ screen: s, requests: [req(undefined, 'http://x/api/orders', 'Network request failed')], inFlight: 0, target: { text: 'Order #1' } }),
    ).includes('request-failed'),
  );
  // An element that is there is not explained by a request.
  assert.ok(!rules(explain({ screen: s, requests: [mocked], inFlight: 0, target: { text: 'Orders' } })).includes('request-failed'));
});

test('an error the app reported leads; a refusal beside it is said as one it may ignore, after it', () => {
  const s = screen([el({ testId: 'card-button' }, 0)], 'Home');
  const refused = req(403, 'http://x/api/applications');
  const found = explain({
    screen: s,
    requests: [refused, req(200, 'http://x/api/cards/eligibility')],
    inFlight: 0,
    target: { testId: 'show-card-details' },
    sdkEvents: ["error: Cannot read property 'line_1' of undefined", 'view_screen'],
    logs: [{ level: 'error', text: '[Tracking] Error: TypeError: Cannot read property \'line_1\' of undefined {"Method":"cards.fetch"}' }],
  });
  const order = rules(found);
  assert.ok(order.indexOf('app-error') < order.indexOf('request-refused'), order.join(', '));
  assert.ok(!order.includes('request-failed') && !order.includes('bad-body'));
  const error = found.find((f) => f.rule === 'app-error')?.message ?? '';
  // The tracker's words and the console's line are one error: said once, with the console's context.
  assert.equal((error.match(/line_1/g) ?? []).length, 1, error);
  assert.match(error, /^#show-card-details is not on screen, and the app reported ".*TypeError: Cannot read property 'line_1' of undefined.*" while this ran/);
  assert.match(error, /A field it reads was missing/);
  // A server error is no refusal: it stays the request's doing.
  const five = explain({
    screen: s,
    requests: [req(502, 'http://x/api/cards')],
    inFlight: 0,
    target: { testId: 'show-card-details' },
    sdkEvents: ['error: boom'],
  });
  assert.ok(rules(five).includes('request-failed'));
  // Without an error reported, a 4xx is blamed as before.
  assert.ok(rules(explain({ screen: s, requests: [refused], inFlight: 0, target: { testId: 'show-card-details' } })).includes('request-failed'));
});

test('a failed request an earlier screen sent is not blamed for what this screen lacks', () => {
  const s = screen([el({ kind: 'text', text: 'Wallet' }, 0)], 'Wallet');
  const early = { ...req(404, 'http://x/api/promos'), startedAt: 1_000 };
  const trace = [
    { seq: 1, t: 4_000, kind: 'touch' as const, x: 1, y: 1, testId: 'wallet-tab' },
    { seq: 2, t: 4_100, kind: 'route' as const, route: 'Wallet', path: ['Wallet'] },
  ];
  const found = explain({ screen: s, requests: [early], inFlight: 0, trace, target: { testId: 'balance' } });
  assert.ok(!rules(found).includes('request-failed'), rules(found).join());
  assert.match(
    found.find((f) => f.rule === 'request-unrelated')?.message ?? '',
    /^GET \/api\/promos 404 failed before the app reached this screen: likely unrelated to #balance missing/,
  );
  // One sent after the press that led here is this screen's.
  const own = { ...req(500, 'http://x/api/balance'), startedAt: 4_050 };
  const linked = explain({ screen: s, requests: [early, own], inFlight: 0, trace, target: { testId: 'balance' } });
  assert.match(linked.find((f) => f.rule === 'request-failed')?.message ?? '', /GET \/api\/balance 500/);
  assert.doesNotMatch(linked.find((f) => f.rule === 'request-failed')?.message ?? '', /promos/);
});

test('a missing element whose screen got its data says so, when nothing else explains it', () => {
  const s = screen([el({ kind: 'text', text: 'No orders yet' }, 0)], 'Orders');
  const found = explain({ screen: s, requests: [req(200, 'http://x/api/orders'), req(304, 'http://x/api/me')], inFlight: 0, target: { testId: 'order-0' } });
  assert.deepEqual(rules(found), ['requests-ok']);
  assert.match(found[0]!.message, /GET \/api\/orders 200, GET \/api\/me 304\): the data came/);
  assert.ok(
    !rules(explain({ screen: s, requests: [req(200, 'http://x/api/orders')], inFlight: 0, target: { text: 'No orders yet' } })).includes('requests-ok'),
  );
});

test('a sought text that is not on screen names the closest one there, by edits, containment or shared words', () => {
  const at = (texts: string[]) =>
    screen(
      texts.map((text, i) => el({ kind: 'text', text }, i)),
      'Home',
    );
  const near = (texts: string[], text: string) =>
    explain({ screen: at(texts), requests: [], inFlight: 0, target: { text } }).find((f) => f.rule === 'near-match')?.message;
  assert.equal(near(['Articles', 'Meet the community'], 'Community'), '"Community" is not on screen; "Meet the community" is (the text may have changed)');
  assert.equal(
    near(['Sign in to continue', 'Help'], 'Sign in to your account'),
    '"Sign in to your account" is not on screen; "Sign in to continue" is (the text may have changed)',
  );
  // The closest wins over the first close one.
  assert.match(near(['Communities near you', 'Comunity'], 'Community') ?? '', /; "Comunity" is/);
  assert.equal(near(['Articles', 'Settings'], 'Community'), undefined);
  assert.equal(near(['Book'], 'ok'), undefined);
});

test('texts as close as each other are told apart by the testId holding the sought words, then by being a control, not a header', () => {
  const profile = screen(
    [
      el({ kind: 'text', text: 'Settings', testId: 'header-title' }, 0),
      el({ kind: 'button', text: 'Security', testId: 'preference-security-settings-item' }, 1),
      el({ kind: 'button', text: 'Notifications', testId: 'preference-notifications-item' }, 2),
    ],
    'Profile.Main',
  );
  const message = (s: Screen, text: string) =>
    explain({ screen: s, requests: [], inFlight: 0, target: { text } }).find((f) => f.rule === 'near-match')?.message;
  assert.equal(
    message(profile, 'Security settings'),
    '"Security settings" is not on screen; "Security" (#preference-security-settings-item) is (the text may have changed)',
  );
  // With no testId to go by, the control wins over the label.
  const bare = screen([el({ kind: 'text', text: 'Settings' }, 0), el({ kind: 'button', text: 'Security' }, 1)], 'Profile.Main');
  assert.equal(message(bare, 'Security settings'), '"Security settings" is not on screen; "Security" is (the text may have changed)');
  // A text that is closer still wins, whatever its kind.
  const closer = screen([el({ kind: 'text', text: 'Security setting' }, 0), el({ kind: 'button', text: 'Security', testId: 'security-settings' }, 1)], 'X');
  assert.match(message(closer, 'Security settings') ?? '', /; "Security setting" is/);
});

const DIFF = `diff --git a/app/i18n/en.ts b/app/i18n/en.ts
index 1..2 100644
--- a/app/i18n/en.ts
+++ b/app/i18n/en.ts
@@ -3 +3 @@ const en = {
-  common: { ok: "OK!" },
+  common: { ok: "Okay" },
@@ -12 +12 @@ const en = {
-    title: "Community",
+    title: "Meet the community",
`;

test('a diff that took the sought text out names its file and line, and what replaced it', () => {
  const { textChangeIn } = whyModule;
  assert.deepEqual(textChangeIn(DIFF, 'Community'), {
    file: 'app/i18n/en.ts',
    line: 12,
    before: 'title: "Community",',
    after: 'title: "Meet the community",',
  });
  // Still there in another case: nothing took it out. Gone in any case: the same line.
  assert.equal(textChangeIn(DIFF, 'community'), undefined);
  assert.equal(textChangeIn('+++ b/en.ts\n@@ -3 +3 @@\n-  ready: "Your app, almost ready",\n+  ready: "Ready",\n', 'your app, almost ready')?.line, 3);
  assert.equal(textChangeIn(DIFF, 'Articles'), undefined);
  const s = screen([el({ kind: 'text', text: 'Meet the community' }, 0)], 'Home');
  const found = explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Community' }, sourceDiff: DIFF });
  assert.equal(
    found[0]?.message,
    '"Community" is not on screen; "Meet the community" is (the text may have changed)\n    app/i18n/en.ts:12 changed it in the working tree: title: "Community", → title: "Meet the community",',
  );
  const elsewhere = explain({
    screen: screen([el({ kind: 'text', text: 'Articles' }, 0)], 'Home'),
    requests: [],
    inFlight: 0,
    target: { text: 'Community' },
    sourceDiff: DIFF,
  });
  assert.equal(elsewhere[0]?.rule, 'text-changed');
  assert.match(elsewhere[0]?.message ?? '', /^"Community" is not on screen; app\/i18n\/en\.ts:12 changed it/);
});

test('a 2xx the app logged an error about is named as a body of the wrong shape', () => {
  const s = screen([el({ kind: 'text', text: 'So empty... so sad' }, 0)], 'ArticleList');
  const feed = { ...req(200, 'http://x/v1/api.json'), mocked: true };
  const found = explain({
    screen: s,
    requests: [feed],
    inFlight: 0,
    target: { text: 'Issue 1: Article' },
    logs: [
      { level: 'info', text: 'loaded' },
      { level: 'error', text: 'Error fetching articles: bad-data\n  at getArticles' },
    ],
  });
  assert.deepEqual(rules(found), ['bad-body']);
  assert.match(found[0]!.message, /GET \/v1\/api\.json 200 \(mocked\) answered, and then the app logged "Error fetching articles: bad-data"/);
  assert.match(found[0]!.message, /mocked body is the case’s own/);
  // Without the console, a mocked 2xx still says the data came and that its body is the case's.
  const quiet = explain({ screen: s, requests: [feed], inFlight: 0, target: { text: 'Issue 1: Article' } });
  assert.deepEqual(rules(quiet), ['requests-ok']);
  assert.match(quiet[0]!.message, /mocked body is the case’s own/);
  // A request that failed outright is that request's doing, not its body's.
  assert.ok(
    !rules(
      explain({
        screen: s,
        requests: [req(500, 'http://x/v1/a'), req(200, 'http://x/v1/b')],
        inFlight: 0,
        target: { text: 'X' },
        logs: [{ level: 'error', text: 'boom' }],
      }),
    ).includes('bad-body'),
  );
});

test('a probe Lynkeus sends itself is never the last command that failed', () => {
  const s = screen([el({}, 0)], 'Home');
  const probe: TraceEvent = { seq: 1, t: 1, kind: 'command', method: 'memory', ms: 1, error: 'Unknown method memory' };
  assert.deepEqual(rules(explain({ screen: s, requests: [], inFlight: 0, trace: [probe] })), []);
  const own: TraceEvent = { seq: 2, t: 2, kind: 'command', method: 'signOut', ms: 1, error: 'Unknown method signOut' };
  assert.deepEqual(rules(explain({ screen: s, requests: [], inFlight: 0, trace: [own, probe] })), ['last-error']);
});

test('a request a host with no network could not send says so and to mock it, not that the network failed', () => {
  const s = screen([el({ kind: 'text', text: 'So empty... so sad' }, 0)], 'ArticleList');
  const feed = req(0, 'https://api.rss2json.com/v1/api.json?rss_url=x', 'network error or aborted');
  const local = req(0, 'http://localhost:3000/health', 'network error or aborted');
  const found = explain({ screen: s, requests: [feed, local], inFlight: 0, target: { text: 'Article One' }, noNetwork: true });
  assert.deepEqual(rules(found), ['host-offline', 'request-failed']);
  assert.equal(
    found[0]?.message,
    'this host has no network: GET /v1/api.json never left it (it reaches only this machine); mock the request (app.mock: { route: "GET /v1/api.json", body: … }) or, when it is the app\'s own test backend, name its host in network.allow in lynkeus.config.json',
  );
  // A host the project lets it reach did get the request: its silence is a failure, not the host's limit.
  assert.deepEqual(
    rules(explain({ screen: s, requests: [feed], inFlight: 0, target: { text: 'Article One' }, noNetwork: true, allowHosts: ['*.rss2json.com'] })),
    ['request-failed'],
  );
  // Only the local request, which this host does send, is left for request-failed.
  assert.match(found[1]?.message ?? '', /GET \/health network error or aborted failed/);
  assert.doesNotMatch(found[1]?.message ?? '', /api\.json/);
  // A mocked answer is the case's own; a host with network is not told it has none.
  assert.ok(
    !rules(explain({ screen: s, requests: [{ ...feed, mocked: true }], inFlight: 0, target: { text: 'Article One' }, noNetwork: true })).includes(
      'host-offline',
    ),
  );
  assert.ok(!rules(explain({ screen: s, requests: [feed], inFlight: 0, target: { text: 'Article One' } })).includes('host-offline'));
});

test("with the app's own backend on this machine answering, a third-party host the host cannot reach is said after the rest", () => {
  const s = screen([el({ kind: 'text', text: 'So empty... so sad' }, 0)], 'ArticleList');
  const sdk = req(0, 'https://chat.example/api/v1/apps/abc', 'network error or aborted');
  const own = req(500, 'http://localhost:3000/api/articles');
  const ok = req(200, 'http://localhost:3000/api/me');
  const found = explain({ screen: s, requests: [ok, sdk, own], inFlight: 0, target: { text: 'Article One' }, noNetwork: true });
  assert.equal(rules(found).at(-1), 'host-offline');
  assert.notEqual(rules(found)[0], 'host-offline');
});

test("React's act() warnings on the headless host are never given as why", () => {
  const s = screen([el({ kind: 'text', text: 'Login' }, 0)], 'Login');
  const act = {
    level: 'error',
    text: 'Warning: An update to ForwardRef(Screen) inside a test was not wrapped in act(...).\n\nWhen testing, code that causes React state updates should be wrapped into act(...)',
  };
  assert.deepEqual(rules(explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Welcome' }, logs: [act] })), []);
  assert.deepEqual(
    rules(explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Welcome' }, logs: [act, { level: 'error', text: 'TypeError: x is undefined' }] })),
    ['app-error'],
  );
});

test('a missing item whose kind is on screen says the case points at another item, before blaming the body', () => {
  const s = screen(
    [
      el({ kind: 'text', text: 'Issue 902 - Mocked Second Article' }, 0),
      el({ kind: 'text', text: 'Issue 903 - Mocked Third Article' }, 1),
      el({ kind: 'button', text: 'Log In' }, 2),
    ],
    'ArticleList',
  );
  const feed = { ...req(200, 'https://api.rss2json.com/v1/api.json'), mocked: true };
  const logs = [{ level: 'error', text: 'Error fetching articles: {"kind":"server"}' }];
  const found = explain({ screen: s, requests: [feed], inFlight: 0, target: { text: 'Issue 901 - Mocked First Article' }, logs });
  assert.deepEqual(rules(found), ['same-kind']);
  assert.match(
    found[0]!.message,
    /^"Issue 901 - Mocked First Article" is not on screen, but others of its kind are \("Issue 902 - Mocked Second Article", "Issue 903 - Mocked Third Article"\): the data came/,
  );
  // Two words are not a kind: a missing "Log Out" is not put down to "Log In".
  assert.ok(!rules(explain({ screen: s, requests: [feed], inFlight: 0, target: { text: 'Log Out' } })).includes('same-kind'));
});

test("a missing control's nearest ones share the words that say which control, not the kind it is", () => {
  const s = screen(
    [
      el({ kind: 'button', testId: 'header-back-button' }, 0),
      el({ kind: 'button', testId: 'header-chat-button' }, 1),
      el({ kind: 'button', testId: 'show-card-details' }, 2),
      el({ kind: 'button', testId: 'freeze-card-item' }, 3),
      el({ kind: 'button', testId: 'limits-item' }, 4),
    ],
    'Card.Main',
  );
  const found = explain({ screen: s, requests: [], inFlight: 0, target: { testId: 'card-limits-button' } });
  assert.match(found.find((f) => f.rule === 'on-screen' || f.rule === 'renamed-id')?.message ?? '', /nearest there: #limits-item \(button\)/);
  assert.doesNotMatch(found.map((f) => f.message).join('\n'), /header-back-button/);
});

test('a missing control names the nearest ones on screen, so why needs no verbose', () => {
  const s = screen(
    [el({ kind: 'button', text: 'Log Out' }, 0), el({ kind: 'text', text: 'Welcome' }, 1), el({ kind: 'button', text: 'Settings' }, 2)],
    'Welcome',
  );
  const found = explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Sign Out' } });
  assert.equal(found.find((f) => f.rule === 'on-screen')?.message, '"Sign Out" is not on screen; nearest there: "Log Out" (button)');
  const none = explain({ screen: s, requests: [], inFlight: 0, target: { testId: 'zzz' } });
  assert.equal(none.find((f) => f.rule === 'on-screen')?.message, '#zzz is not on screen; its controls are: "Log Out" (button), "Settings" (button)');
});

test('a request is judged by its latest answer: a failure asked again with success is not blamed', () => {
  const s = screen([el({ kind: 'text', text: 'Article' }, 0)], 'Article');
  const url = 'https://api.example.com/v1/api.json';
  const offline = { ...req(0, url, 'Network request failed'), startedAt: 1 };
  const mocked = { ...req(200, url), startedAt: 2, mocked: true, response: { body: '{"status":"ok","items":[]}' } };
  const found = explain({ screen: s, requests: [offline, mocked], inFlight: 0, noNetwork: true, target: { testId: 'article-1' } });
  assert.ok(!rules(found).includes('host-offline') && !rules(found).includes('request-failed'), rules(found).join());
  assert.equal(
    found.find((f) => f.rule === 'request-recovered')?.message,
    '#article-1 is not on screen; GET /v1/api.json failed earlier and was then answered (mocked) 200 with 0 item(s): what the screen shows comes from that answer, not from the failure',
  );
  // The other order still blames it.
  const later = explain({
    screen: s,
    requests: [
      { ...mocked, startedAt: 1 },
      { ...req(500, url), startedAt: 2 },
    ],
    inFlight: 0,
    target: { testId: 'x' },
  });
  assert.ok(rules(later).includes('request-failed') && rules(later).includes('backend-error'));
});

test('a target scrolled out of the window is said to be, and which way', () => {
  const s = { ...screen([el({ kind: 'text', text: 'Color', frame: { x: 0, y: 1400, w: 100, h: 20 } }, 0)], 'Home'), window: { w: 390, h: 844 } };
  const found = explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Color' } });
  assert.match(found.find((f) => f.rule === 'off-window')?.message ?? '', /^"Color" is in the tree but below the window/);
});

test('in CI, why reads the branch’s committed changes against its base', async () => {
  const { changesSinceBase } = await import('../../runtime.js');
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-why-base-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'en.ts'), 'ready: "Almost ready",\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'en.ts'), 'ready: "Ready",\n');
  git('commit', '-qam', 'change');
  assert.equal(changesSinceBase(root, undefined), '');
  const found = explain({
    screen: screen([], 'Home'),
    requests: [],
    inFlight: 0,
    target: { text: 'Almost ready' },
    sourceDiff: changesSinceBase(root, base),
    sinceBase: true,
  });
  assert.ok(
    found.some((f) => /en\.ts:1 changed it on this branch/.test(f.message)),
    JSON.stringify(found),
  );
});

test('only the latest request on a route speaks: offline, then a mocked 500 after a retry', () => {
  const asked = [
    { ...req(0, 'https://api.x.io/v1/api.json', 'Network request failed'), id: 1, startedAt: 10 },
    { ...req(500, 'https://api.x.io/v1/api.json'), id: 2, startedAt: 20, mocked: true },
  ];
  const found = explain({
    screen: screen([el({ kind: 'text', text: 'So empty' }, 0)], 'Article'),
    requests: asked,
    inFlight: 0,
    noNetwork: true,
    target: { text: 'Issue 101' },
  });
  assert.ok(!rules(found).includes('host-offline'), JSON.stringify(found));
  assert.match(found.find((f) => f.rule === 'request-failed')?.message ?? '', /500.*mocked/);
});

test('a contains check finds the element that holds the text, not a changed one', () => {
  const s = screen([el({ kind: 'text', text: 'Cards are useful for displaying related information in a contained way' }, 0)], 'Showroom');
  const found = explain({ screen: s, requests: [], inFlight: 0, target: { text: 'cards are useful for displaying related information', contains: true } });
  assert.ok(!rules(found).includes('near-match'), JSON.stringify(found));
});

test('an error logged before an answer came is not blamed on it', () => {
  const asked = [
    { ...req(503, 'http://x/v1/api.json'), id: 1, startedAt: 1000 },
    { ...req(200, 'http://x/v1/api.json'), id: 2, startedAt: 5000, mocked: true },
  ];
  const found = explain({
    screen: screen([el({ kind: 'text', text: 'So empty' }, 0)], 'Article'),
    requests: asked,
    inFlight: 0,
    target: { testId: 'favorite-button-ep-1' },
    logs: [{ level: 'error', text: 'Error fetching articles: {"kind":"server"}', at: 1020 }],
  });
  assert.ok(!rules(found).includes('bad-body'), JSON.stringify(found));
});

test('one reworded heading is a changed text, not another item of a list', () => {
  const s = screen([el({ kind: 'text', text: 'Your shop is almost ready to open!' }, 0)], 'Welcome');
  const found = explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Your app, almost ready for launch!' } });
  assert.deepEqual(rules(found), ['near-match']);
  assert.match(found[0]!.message, /"Your shop is almost ready to open!" is \(the text may have changed\)/);
});

test('a connectivity probe and a missing translation are not named as a body of the wrong shape', () => {
  const s = screen([el({ kind: 'text', text: 'No bookmarks yet' }, 0)], 'bookmarks');
  const probe = { ...req(204, 'https://connectivitycheck.gstatic.com/generate_204'), method: 'HEAD' };
  const found = explain({
    screen: s,
    requests: [probe],
    inFlight: 0,
    target: { text: 'Design review notes' },
    logs: [{ level: 'warn', text: '[@formatjs/intl Error MISSING_TRANSLATION] Missing message: "bookmarks.empty.title"' }],
  });
  assert.ok(!rules(found).includes('bad-body'), JSON.stringify(found));
  assert.doesNotMatch(JSON.stringify(found), /not the shape the app reads/);
});

test('an app with a native HTTP client is told that what why says of requests covers only those it can see', () => {
  const note = 'this app depends on @acme/react-native-network-client, a native HTTP client: …';
  const none = explain({ screen: screen([el({}, 0)], 'bookmarks'), requests: [], inFlight: 0, target: { route: 'inbox' }, nativeHttp: note });
  assert.match(
    none.find((f) => f.rule === 'no-requests')?.message ?? '',
    /no request was seen while this ran, and this app depends on @acme\/react-native-network-client/,
  );
  const other = explain({
    screen: screen([el({ kind: 'text', text: 'x' }, 0)], 'bookmarks'),
    requests: [],
    inFlight: 0,
    target: { text: 'Design review' },
    nativeHttp: note,
  });
  assert.ok(
    other.some((f) => f.rule === 'native-http'),
    JSON.stringify(other),
  );
});

test('a control covered by nothing the app drew while a field has the focus is under the software keyboard, and says how to close it', () => {
  const frame = { x: 0, y: 0, w: 100, h: 40 };
  const field = { i: 0, kind: 'input', testId: 'search-input', focused: true, enabled: true, depth: 0, frame } as Element;
  const row = { i: 1, kind: 'button', testId: 'recent-item-0', covered: true, enabled: true, depth: 0, frame: { ...frame, y: 600 } } as Element;
  assert.match(coverName([field, row], row), /software keyboard is up \(#search-input has the focus\).*app\.call: \{ command: dismissKeyboard \}/);
  assert.equal(coverName([{ ...field, focused: undefined }, row], row), 'covered: something is over it');
});

test('an amount not on screen names the amount there in the same unit, and an app error then is not blamed', () => {
  const s = screen(
    [el({ testId: 'balance', text: '$50.00001729' }, 0), el({ testId: 'apy-button', text: '2%' }, 1), el({ kind: 'text', text: 'Balance' }, 2)],
    'Home.Main',
  );
  const found = explain({
    screen: s,
    requests: [req(404, 'http://x/api/membership/enrollment')],
    inFlight: 0,
    target: { text: '$500' },
    logs: [{ level: 'error', text: '[Tracking] Error: TypeError: undefined is not a function {"Type":"FCM"}' }],
  });
  assert.match(
    found.find((f) => f.rule === 'near-match')?.message ?? '',
    /^"\$500" is not on screen; "\$50\.00001729" \(#balance\) is \(the amount may have changed\)/,
  );
  assert.ok(!rules(found).includes('app-error'), rules(found).join(', '));
  assert.doesNotMatch(found.find((f) => f.rule === 'request-refused')?.message ?? '', /likelier cause/);
});

test('a text no file of the app holds is said first, with the texts in its place, and background errors come after it', () => {
  const s = screen(
    [
      el({ testId: 'tab-Home.Main', text: 'HomeHome', hidden: 'inert' }, 0),
      el({ kind: 'text', text: 'Activity' }, 1),
      el({ testId: 'activity-1-item', text: 'Cash withdrawalEnviando$40' }, 2),
      el({ kind: 'text', text: 'Cash withdrawal', hidden: 'a11y' }, 3),
      el({ kind: 'text', text: 'Enviando', hidden: 'a11y' }, 4),
      el({ kind: 'text', text: '$40', hidden: 'a11y' }, 5),
      el({ testId: 'activity-2-item', text: 'Cash depositCompletado+$300' }, 6),
      el({ kind: 'text', text: 'Completado', hidden: 'a11y' }, 7),
    ],
    'Home.History',
  );
  const found = explain({
    screen: s,
    requests: [{ ...req(403, 'http://x/api/account_application'), startedAt: 5 }],
    inFlight: 0,
    target: { text: 'Procesando' },
    textInSource: false,
    noNetwork: true,
    nativeHttp: 'this app depends on some-blob-lib, a native HTTP client',
    logs: [{ level: 'error', text: "[Tracking] Error: TypeError: Cannot read property 'line_1' of undefined" }],
  });
  assert.equal(found[0]?.rule, 'text-absent', rules(found).join(', '));
  assert.match(found[0]!.message, /^"Procesando" is not on screen, and no file of the app's source holds it: .*the screen shows "Enviando", "Completado"/);
  assert.ok(!rules(found).includes('app-error'), rules(found).join(', '));
  assert.ok(!rules(found).includes('native-http'), rules(found).join(', '));
  assert.ok(rules(found).indexOf('app-error-aside') > 0, rules(found).join(', '));
  // Where the source still holds it, nothing changes.
  assert.ok(!rules(explain({ screen: s, requests: [], inFlight: 0, target: { text: 'Procesando' }, textInSource: true })).includes('text-absent'));
});

test('a testID a few edits from the one sought is said as renamed first, and an app error then is only an aside', () => {
  const s = screen(
    [
      el({ testId: 'activity-button', text: 'Transactions' }, 0),
      el({ testId: 'card-button', text: 'Get card' }, 1),
      el({ testId: 'apy-button', text: '2%' }, 2),
    ],
    'Home.Main',
  );
  const found = explain({
    screen: s,
    requests: [],
    inFlight: 0,
    target: { testId: 'activities-button' },
    logs: [{ level: 'error', text: "TypeError: Cannot read property 'line_1' of undefined" }],
  });
  assert.equal(found[0]?.rule, 'renamed-id', rules(found).join(', '));
  assert.match(found[0]!.message, /^#activities-button is not on screen; nearest there: #activity-button \(button\).*\(the testID may have been renamed\)/);
  assert.ok(!rules(found).includes('app-error'), rules(found).join(', '));
  assert.ok(rules(found).includes('app-error-aside'), rules(found).join(', '));
  // A testID like no other on screen still leaves the error to explain the miss.
  const other = explain({ screen: s, requests: [], inFlight: 0, target: { testId: 'withdraw-sheet' }, logs: [{ level: 'error', text: 'TypeError: x' }] });
  assert.ok(rules(other).includes('app-error'), rules(other).join(', '));
});

test('the last command that failed is neither the failure restated nor one tried on an earlier screen', () => {
  const s = screen([el({}, 0)], 'Home.Main');
  const touch: TraceEvent = { seq: 2, t: 20, kind: 'touch', x: 1, y: 1 };
  const arrived: TraceEvent = { seq: 3, t: 25, kind: 'route', route: 'Home.Main', path: ['Home.Main'] };
  // An optional step's wait that timed out before the press that brought the app to this screen.
  const before: TraceEvent = { seq: 1, t: 10, kind: 'command', method: 'waitFor', ms: 1, error: 'Timed out waiting for Promo.Sheet' };
  // The failing step's own wait.
  const own: TraceEvent = { seq: 4, t: 30, kind: 'command', method: 'waitFor', ms: 1, error: 'Timed out waiting for Card.Intro  (on Home.Main)' };
  const failed = { screen: s, requests: [req(200, 'http://x/api/home')], inFlight: 0, target: { route: 'Card.Intro' } };
  assert.ok(!rules(explain({ ...failed, trace: [before, touch, arrived, own] })).includes('last-error'));
  const here: TraceEvent = { seq: 5, t: 28, kind: 'command', method: 'press', ms: 1, error: 'No element matches #card-button' };
  assert.match(
    explain({ ...failed, trace: [before, touch, arrived, here, own] }).find((f) => f.rule === 'last-error')?.message ?? '',
    /press: No element matches #card-button/,
  );
});

test("a case's step that looked for nothing (a request wait, an absent check) blames no optional step of an earlier screen", () => {
  const s = screen([el({}, 0)], 'Profile.Main');
  const optional: TraceEvent = {
    seq: 1,
    t: 10,
    kind: 'command',
    method: 'waitFor',
    ms: 1,
    error: 'Timed out waiting for {"testId":"numpad-1-button"} (on Home.Main)',
  };
  const touch: TraceEvent = { seq: 2, t: 20, kind: 'touch', x: 1, y: 1 };
  const arrived: TraceEvent = { seq: 3, t: 25, kind: 'route', route: 'Profile.Main', path: ['Profile.Main'] };
  const failed = { screen: s, requests: [req(200, 'http://x/api/profile')], inFlight: 0, trace: [optional, touch, arrived] };
  assert.ok(!rules(explain({ ...failed, inCase: true })).includes('last-error'));
  // On this same screen too, when the case says that was a step it could skip.
  const here = { ...failed, trace: [touch, arrived, { ...optional, seq: 4, t: 30 }], inCase: true };
  assert.ok(rules(explain(here)).includes('last-error'));
  assert.ok(!rules(explain({ ...here, skipped: ['{"testId":"numpad-1-button"}'] })).includes('last-error'));
  // A bare why after a command still names the last one that failed, wherever it was.
  assert.ok(rules(explain(failed)).includes('last-error'));
});

test('a refusal is not said beside a testID the app renamed, which explains the miss alone', () => {
  const s = screen([el({ testId: 'activity-button', text: 'Transactions' }, 0), el({ testId: 'card-button', text: 'Get card' }, 1)], 'Home.Main');
  const found = explain({ screen: s, requests: [req(403, 'http://x/api/transfer/quote')], inFlight: 0, target: { testId: 'activities-button' } });
  assert.deepEqual(rules(found), ['renamed-id']);
  // Beside an amount the screen shows in its place, the data may be the cause: the refusal is still said.
  const amount = screen([el({ testId: 'balance', text: '$50.00001729' }, 0)], 'Home.Main');
  const near = explain({ screen: amount, requests: [req(403, 'http://x/api/membership/enrollment')], inFlight: 0, target: { text: '$500' } });
  assert.ok(rules(near).includes('request-refused'), rules(near).join(', '));
  // Beside the same row in other words, it is not.
  const row = screen([el({ testId: 'activity-1-item', text: 'Card used5565' }, 0)], 'Home.Main');
  const other = explain({ screen: row, requests: [req(409, 'http://x/api/risk/reference')], inFlight: 0, target: { text: 'Card used5555' } });
  assert.deepEqual(rules(other), ['near-match']);
});

const post = (status: number, path: string, at: number, body?: string): RequestRecord => ({
  id: at,
  method: 'POST',
  url: `http://localhost:3000${path}`,
  status,
  startedAt: at,
  ms: 20,
  ...(body === undefined ? {} : { response: { body } }),
});
const get = (status: number, path: string, at: number): RequestRecord => ({ ...post(status, path, at), method: 'GET' });

test('a refusal whose body says why is quoted in full, not blamed on the shape of an earlier answer', () => {
  // A request wait failed on a payout card form: the backend passed on a provider's sandbox error as a 422.
  const s = screen([el({ kind: 'text', text: 'SOMETHING WENT WRONG' }, 0), el({ testId: 'try-again', text: 'Try again' }, 1)], 'Payout.Card');
  const reason =
    'Card validation failed at the payout provider: the card number is not accepted in sandbox mode for this destination country; use one of the sandbox test cards';
  const body = JSON.stringify({ type: 'Banking', code: 'card_rejected', message: reason, request_id: 'req_0001' });
  const requests = [get(200, '/api/v1/campaigns', 1), post(200, '/api/v1/cards/validate', 2), post(422, '/api/v1/cards', 3, body)];
  const logs = [{ level: 'error', text: `[Tracking] Error: ResponseError: provider task Error (code=card_rejected) ${body}`, at: 40 }];
  const found = explain({ screen: s, requests, inFlight: 0, logs, inCase: true });
  assert.ok(!rules(found).includes('bad-body'), JSON.stringify(found));
  assert.equal(found[0]?.rule, 'refused-said');
  assert.equal(
    found[0]?.message,
    `POST /api/v1/cards answered 422 and said: ${JSON.stringify(reason)}. That is the backend's own reason (or a service's it passed on): check it against what the case set up and the request sent, before the screen or the case's steps`,
  );
  // With the body the request sent, both sides are there to compare: cut, and as the agent masked it.
  const sending = (sent: string) => requests.map((r) => (r.status === 422 ? { ...r, request: { body: sent } } : r));
  const both = explain({ screen: s, requests: sending('{"number":"[redacted]","country":"AR"}'), inFlight: 0, logs, inCase: true });
  assert.match(both[0]!.message, /before the screen or the case's steps\. The request sent \{"number":"\[redacted\]","country":"AR"\}$/);
  const long = explain({ screen: s, requests: sending('x'.repeat(5000)), inFlight: 0, logs, inCase: true });
  assert.ok(long[0]!.message.length < 1200);
  // Without the body (a run that kept none), the error the app logged after the refusal is quoted from its JSON on.
  const unkept = explain({ screen: s, requests: requests.map((r) => ({ ...r, response: undefined })), inFlight: 0, logs, inCase: true });
  assert.equal(unkept[0]?.rule, 'refused-said');
  assert.match(unkept[0]!.message, /answered 422 and said: ".*the card number is not accepted in sandbox mode.*"/);
  assert.ok(!rules(unkept).includes('bad-body'));
});

test('a 400 body is quoted past its first line: the message fields first, else the body up to a cap', () => {
  const s = screen([el({ testId: 'resume-button', text: 'Resume membership' }, 0)], 'Membership.Cancel');
  const body = JSON.stringify({ Type: 'RequestError', Message: 'The membership cannot be enrolled again within 24 hours of a cancellation', Data: { id: 7 } });
  const requests = [post(200, '/api/v1/membership/enrollment', 1), post(400, '/api/v1/membership/enrollment', 2)];
  const logs = [{ level: 'error', text: `[Tracking] Error: ResponseError: Error 400 returned by the server. ${body}`, at: 30 }];
  const found = explain({ screen: s, requests, inFlight: 0, logs, inCase: true });
  assert.equal(found[0]?.rule, 'refused-said');
  assert.match(found[0]!.message, /answered 400 and said: "The membership cannot be enrolled again within 24 hours of a cancellation"/);
  assert.ok(!rules(found).includes('bad-body'));

  assert.equal(
    whyModule.bodySays(JSON.stringify({ errors: { amount: ['is too large'], currency: ['is not supported'] } })),
    'amount is too large; currency is not supported',
  );
  assert.equal(whyModule.bodySays(JSON.stringify({ error: { code: 'x', message: 'Insufficient funds' } })), 'Insufficient funds');
  assert.equal(whyModule.bodySays('<!DOCTYPE html><html><body>Bad Request</body></html>'), undefined);
  const long = whyModule.bodySays(JSON.stringify({ id: 1, rows: 'x'.repeat(1000) }))!;
  assert.equal(long.length, 300);
  assert.ok(long.endsWith('…'));
});

test('a refused request a target rule names carries what its body said', () => {
  const s = screen([el({ kind: 'text', text: 'Could not load' }, 0)], 'Wallet');
  const body = JSON.stringify({ message: 'account is frozen' });
  const found = explain({
    screen: s,
    requests: [{ ...get(409, '/api/v1/balance', 1), response: { body } }],
    inFlight: 0,
    target: { testId: 'balance' },
  });
  const failed = found.find((f) => f.rule === 'request-failed');
  assert.match(failed?.message ?? '', /GET \/api\/v1\/balance 409 \(it said "account is frozen"\) failed/);
  assert.ok(!rules(found).includes('refused-said'));
});

test('a testID cut short names the ones on screen that begin with it', () => {
  const found = explain({
    screen: screen([el({ testId: 'row-42' }, 0), el({ testId: 'row-43' }, 1)], 'List'),
    requests: [],
    inFlight: 0,
    target: { testId: 'row-' },
  });
  assert.match(
    found.map((f) => f.message).join('\n'),
    /^#row- is not on screen: a testID is matched whole, not by how it begins; #row-42, #row-43 are there\. Name one of them, or match part of it: \{ testId: row-, contains: true \}$/m,
  );
});

test('a backend that answered many requests late is named, and one late answer is not', () => {
  const late = [6000, 9000, 17400].map((ms, i) => ({ ...req(200, `http://localhost:1/${'abc'[i]}`), ms }));
  const of = (requests: RequestRecord[]) =>
    explain({ screen: screen([el({ testId: 'x' }, 0)], 'Home'), requests, inFlight: 0, target: { testId: 'card' } }).find((f) => f.rule === 'slow-backend');
  assert.match(of(late)?.message ?? '', /^the backend was slow: 3 requests took 5 s or more \(GET \/c 17\.4 s, GET \/b 9\.0 s\)/);
  assert.equal(of(late.slice(1)), undefined);
});

test('a refusal nobody mocked is a reason only if the screen needs that answer; a server error or a mocked one is said as before', () => {
  const s = screen([el({ kind: 'text', text: 'Orders' }, 0)], 'Orders');
  const said = (...requests: RequestRecord[]) =>
    explain({ screen: s, requests, inFlight: 0, target: { testId: 'order-0' } }).find((f) => f.rule === 'request-failed')?.message ?? '';
  assert.match(said(req(404, 'http://x/api/promo')), /404 failed: if this screen needs that answer, .*; if not, the cause is elsewhere\.$/);
  assert.match(said(req(404, 'http://x/api/promo'), req(500, 'http://x/api/orders')), /the screen is likely showing its empty or error state/);
  assert.match(said({ ...req(404, 'http://x/api/orders'), mocked: true }), /the screen is likely showing its empty or error state/);
});

test('a request waiting for a host this host cannot reach is not a matter of a longer timeout', () => {
  const s = screen([el({ kind: 'text', text: 'Loading' }, 0)], 'Orders');
  const far = req(undefined, 'https://api.example.com/orders');
  const near = req(undefined, 'http://localhost:3000/me');
  const of = (pending: RequestRecord[], more = {}) =>
    explain({ screen: s, requests: pending, pending, inFlight: pending.length, target: { text: 'Order #1' }, noNetwork: true, ...more });
  const alone = of([far]);
  assert.match(alone.find((f) => f.rule === 'host-offline-pending')?.message ?? '', /^GET \/orders still waits for a host off this machine/);
  assert.ok(!rules(alone).includes('in-flight'));
  assert.match(of([far, near]).find((f) => f.rule === 'in-flight')?.message ?? '', /^1 request\(s\) still in flight .*\(GET \/me\)/);
  assert.ok(!rules(of([far], { allowHosts: ['*.example.com'] })).includes('host-offline-pending'));
  assert.ok(!rules(of([far], { noNetwork: false })).includes('host-offline-pending'));
});
