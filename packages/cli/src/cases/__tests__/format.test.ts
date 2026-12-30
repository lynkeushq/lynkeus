import assert from 'node:assert/strict';
import { test } from 'node:test';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  caseArtifactId,
  dig,
  duplicateIds,
  fullUrlRoute,
  interpolate,
  manyMethodsRoute,
  matcherOf,
  matches,
  parseCase,
  readCases,
  unanchoredRoute,
} from '../format.js';

const CASE = `---
id: gift
title: "A gift shows up"
---
setup:
  - create_user: { as: u, name: "Ana" }
steps:
  - app.press: "#open"
  - app.back
  - assert: { user: u, path: score, equals: 25 }
expected: |
  The score is 25.
`;

test('a case is its frontmatter, its setup, its steps and what it expects', () => {
  const c = parseCase(CASE, 'cases/gift.md');
  assert.equal(c.id, 'gift');
  assert.deepEqual(c.setup, [{ verb: 'create_user', value: { as: 'u', name: 'Ana' } }]);
  assert.deepEqual(
    c.steps.map((s) => s.verb),
    ['app.press', 'app.back', 'assert'],
  );
  assert.equal(c.expected, 'The score is 25.');
});

test('a file without frontmatter, or a step with two verbs, is refused with its place', () => {
  assert.throws(() => parseCase('steps: []', 'x.md'), /x\.md: no frontmatter/);
  assert.throws(() => parseCase('---\nid: x\nsteps:\n  - app.back\n', 'x.md'), /x\.md: the frontmatter never ends/);
  assert.throws(() => parseCase('---\nid: x\n---\nsteps:\n  - { a: 1, b: 2 }\n', 'x.md'), /steps\[0\] must be one step/);
});

test('a mock route that is a full URL is refused when the case is read, with the path to write', () => {
  assert.throws(
    () => parseCase('---\nid: x\n---\nsteps:\n  - app.mock: { route: "GET https://auth.example.com/api/v1/apps/abc?x=1", body: {} }\n', 'x.md'),
    /x\.md: steps\[0\]: the mock route "GET https:\/\/auth\.example\.com\/api\/v1\/apps\/abc\?x=1" is a full URL.* write "GET \/api\/v1\/apps\/abc\?x=1"/,
  );
  assert.throws(() => parseCase('---\nid: x\n---\nsetup:\n  - app.mock: "https://example.com"\n', 'x.md'), /write "\/"/);
  assert.equal(fullUrlRoute('GET /api/v1/apps/abc'), undefined);
  assert.equal(fullUrlRoute('^/api/.*'), undefined);
  assert.equal(parseCase('---\nid: x\n---\nsteps:\n  - app.mock: "POST /login"\n', 'x.md').steps.length, 1);
});

test('a mock route that ends in $ without a leading ^ is refused when the case is read, with the two routes it may mean', () => {
  assert.throws(
    () => parseCase('---\nid: x\n---\nsteps:\n  - app.mock: { route: "GET /membership/plans$", body: {} }\n', 'x.md'),
    /x\.md: steps\[0\]: the mock route "GET \/membership\/plans\$" ends in \$ but does not start with \^: .* Write "GET \^\.\*\/membership\/plans\$" for a path that ends there, or "GET \/membership\/plans" for one that contains it$/,
  );
  assert.equal(unanchoredRoute('GET ^/membership/plans$'), undefined);
  assert.equal(unanchoredRoute('/plans'), undefined);
});

test('a mock route with several methods is refused, with a route for each', () => {
  assert.equal(
    manyMethodsRoute('^(GET|PATCH) .+/user(/lang)?$'),
    'the mock route "^(GET|PATCH) .+/user(/lang)?$" would match nothing: a rule names one method before its path. Write one mock per method ("GET ^/user(/lang)?$", "PATCH ^/user(/lang)?$"), or "^/user(/lang)?$" alone for any method',
  );
  assert.match(manyMethodsRoute('GET|POST /user') ?? '', /"GET \/user", "POST \/user"/);
  assert.match(manyMethodsRoute('^GET /user$') ?? '', /Write "GET \^\/user\$"$/);
  for (const fine of ['GET /user', 'GET ^/user$', '^/(a|b) c', '* /user', '/user']) assert.equal(manyMethodsRoute(fine), undefined, fine);
  assert.throws(() => parseCase('---\nid: x\n---\nsteps:\n  - app.mock: { route: "^(GET|PUT) /a", body: {} }\n', 'x.md'), /one mock per method/);
});

test('a mock times of 0 is refused when the case is read, saying to leave it out for no limit', () => {
  assert.throws(
    () => parseCase('---\nid: x\n---\nsteps:\n  - app.mock: { route: "GET /cards", times: 0, body: {} }\n', 'x.md'),
    /x\.md: steps\[0\]: the mock's times is 0: .*whole number from 1\. Leave times out for a rule that answers every matching request/,
  );
  assert.throws(() => parseCase('---\nid: x\n---\nsteps:\n  - app.mock: { route: "GET /a", times: 1.5 }\n', 'x.md'), /times is 1\.5/);
  assert.equal(parseCase('---\nid: x\n---\nsteps:\n  - app.mock: { route: "GET /a", times: 2 }\n', 'x.md').steps.length, 1);
  assert.equal(parseCase('---\nid: x\n---\nsteps:\n  - app.mock: { route: "GET /a", times: "{{n}}" }\n', 'x.md').steps.length, 1);
});

test('a path reads into lists, and a star collects from every element', () => {
  const json = { accounts: [{ code: 'usd' }, { code: 'eur' }], user: { id: 7 } };
  assert.equal(dig(json, 'accounts.1.code'), 'eur');
  assert.deepEqual(dig(json, 'accounts.*.code'), ['usd', 'eur']);
  assert.equal(dig(json, 'user.name.first'), undefined);
});

test('a reference alone keeps its type; inside text it is text; a missing one says which', () => {
  const scope = { u: { user_id: 7, name: 'Ana' } };
  assert.deepEqual(interpolate({ id: '{{u.user_id}}', hi: 'hi {{u.name}}', n: 3 }, scope), { id: 7, hi: 'hi Ana', n: 3 });
  assert.match(interpolate('x{{random.letters}}', scope), /^x[a-z]{6}$/);
  assert.throws(() => interpolate('{{v.user_id}}', scope), /no alias 'v'/);
  assert.deepEqual(interpolate({ body: '{{u}}' }, scope), { body: scope.u });
  assert.equal(interpolate("echo '{{u}}'", scope), `echo '${JSON.stringify(scope.u)}'`);
  assert.equal(interpolate('{{range .}}{{end}}', scope), '{{range .}}{{end}}');
  assert.throws(() => interpolate('{{gone}}', { gone: null }), /\{\{gone\}\} is empty/);
  assert.throws(() => interpolate('{{u.phone}}', scope), /\{\{u\.phone\}\} is empty/);
});

test('false and 0 are values; an empty reference names the part of its path that is null or missing', () => {
  const scope = { l: { country: { before: null, after: { enabled: false, count: 0 } } } };
  assert.deepEqual(interpolate({ on: '{{l.country.after.enabled}}', n: '{{l.country.after.count}}', s: 'x {{l.country.after.enabled}}' }, scope), {
    on: false,
    n: 0,
    s: 'x false',
  });
  assert.throws(
    () => interpolate('{{l.country.before.enabled}}', scope),
    /^Error: \{\{l\.country\.before\.enabled\}\} is empty: l\.country\.before is null in what the step answered$/,
  );
  assert.throws(() => interpolate('day {{l.country.after.day_one}}', scope), /is empty: l\.country\.after has no day_one$/);
});

test('a named random value is one value for the whole case; an unnamed one is drawn at each use', () => {
  const scope = {};
  const typed = interpolate('{{random.letters.title}}', scope);
  assert.match(typed, /^[a-z]{6}$/);
  assert.equal(interpolate('Title {{random.letters.title}}', scope), `Title ${typed}`);
  assert.notEqual(interpolate('{{random.digits.code}}', scope), undefined);
  assert.equal(interpolate('{{random.digits.code}}', scope), interpolate('{{random.digits.code}}', scope));
  const draws = new Set(Array.from({ length: 5 }, () => interpolate('{{random.letters}}', scope)));
  assert.ok(draws.size > 1);
});

test('matchers compare numbers as numbers and lists by any element', () => {
  assert.equal(matches('25.0', { equals: 25 }), true);
  assert.equal(matches('abc', { equals: 'abc' }), true);
  assert.equal(matches(['usd', 'bridge_usd'], { includes: 'bridge' }), true);
  // An object is matched field by field, never as "[object Object]".
  const apps = [{ state: 'approved', kind: 'primary' }];
  assert.equal(matches(apps, { includes: { state: 'approved' } }), true);
  assert.equal(matches(apps, { includes: { state: 'not_a_state' } }), false);
  assert.equal(matches({ owner: { id: 7 } }, { includes: { owner: { id: '7' } } }), true);
  assert.equal(matches(apps, { includes: 'approved' }), true);
  assert.equal(matches(9, { gte: 10 }), false);
  assert.equal(matches(null, { absent: true }), true);
  assert.equal(matches('AUTORIZADO', { matches: '^AUT' }), true);
  assert.equal(matches('AUTORIZADO', { matches: '(?i)^aut' }), true);
  assert.equal(matches('AUTORIZADO', { matches: '^aut' }), false);
  // A list or an object is matched as its JSON, and a path ending in length counts a list.
  assert.equal(matches(apps, { matches: '"state":"approved"' }), true);
  assert.equal(matches(['usd', 'eur'], { matches: '^\\["usd","eur"\\]$' }), true);
  assert.equal(dig({ accounts: [{ id: 1 }, { id: 2 }] }, 'accounts.length'), 2);
  assert.equal(dig({ name: 'Ana' }, 'name.length'), 3);
  assert.equal(dig({ accounts: [{ length: 9 }] }, 'accounts.0.length'), 9);
  assert.deepEqual(matcherOf({ path: 'a', equals: 1, user: 'u' }), { equals: 1 });
  assert.equal(matcherOf({ path: 'a' }), undefined);
});

test('a case with a matrix runs once per combination, named after it', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-matrix-')), 'm.md');
  fs.writeFileSync(file, '---\nid: m\nmatrix: { locale: [en, fr], login: [phone] }\n---\nsteps:\n  - create_user: { locale: "{{matrix.locale}}" }\n');
  const cases = readCases(file);
  assert.deepEqual(
    cases.map((c) => c.id),
    ['m[locale=en,login=phone]', 'm[locale=fr,login=phone]'],
  );
  assert.deepEqual(cases[1]!.setup, []);
  assert.deepEqual(cases[1]!.steps[0]!.value, { locale: 'fr' });
});

test('a matrix takes objects, read by their keys and named by what tells them apart', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-matrix-')), 'm.md');
  const cases = (matrix: string, ref: string) => {
    fs.writeFileSync(file, `---\nid: m\nmatrix: ${matrix}\n---\nsteps:\n  - create_user: { country: "{{matrix.${ref}}}" }\n`);
    return readCases(file).map((c) => [c.id, c.steps[0]!.value]);
  };
  assert.deepEqual(cases('{ case: [{ country: peru, button: "#a" }, { country: chile, button: "#b" }] }', 'case.country'), [
    ['m[case=peru]', { country: 'peru' }],
    ['m[case=chile]', { country: 'chile' }],
  ]);
  assert.deepEqual(
    cases('{ case: [{ country: peru, n: 1 }, { country: peru, n: 2 }] }', 'case.n').map(([id]) => id),
    ['m[case=1]', 'm[case=2]'],
  );
  assert.throws(() => cases('{ case: [{ country: peru }] }', 'case'), /\{\{matrix\.case\}\} is an object \(it holds country\): name one of them/);
  assert.throws(() => cases('{ case: [{ country: peru }] }', 'case.city'), /is not in its matrix/);
});

test('case ids cannot escape artifact directories', () => {
  const root = path.join(os.tmpdir(), 'seen');
  for (const id of ['../escaped', '..\\escaped', '/tmp/absolute', 'nested/case']) {
    const file = path.join(root, `${caseArtifactId(id)}.json`);
    assert.equal(path.dirname(file), root);
  }
  assert.equal(caseArtifactId('m[locale=en,login=phone]'), 'm_locale=en_login=phone_');
});

test('a numbered comment opens a section of the steps, which every step after it falls under', () => {
  const c = parseCase(
    `---
id: pin
---
setup:
  - create_user: { as: u }
steps:
  # 1 A phone sign-in
  - app.reset:
  # Not a section: a note about the next step.
  - app.press: "#go"
  - on: device
    do:
      - app.launch
      - app.passcode

  # 2b The keypad, wrong twice
  # While the keypad is up …
  - app.press: "#numpad-9-button"
expected: |
  1. it works
`,
    'pin.md',
  );
  assert.equal(c.steps.length, 5);
  assert.deepEqual(c.sections, ['1 A phone sign-in', '1 A phone sign-in', '1 A phone sign-in', '1 A phone sign-in', '2b The keypad, wrong twice']);
});

test('steps before any numbered comment have no section', () => {
  const c = parseCase(CASE, 'gift.md');
  assert.deepEqual(c.sections, [undefined, undefined, undefined]);
});

test('a case says in its frontmatter that it runs alone', () => {
  assert.equal(parseCase(CASE.replace('id: gift', 'id: gift\nexclusive: true'), 'x.md').exclusive, true);
  assert.equal(parseCase(CASE, 'x.md').exclusive, undefined);
  // Only true itself: a string or a number is not read as a yes.
  assert.equal(parseCase(CASE.replace('id: gift', 'id: gift\nexclusive: "yes"'), 'x.md').exclusive, undefined);
});

test('caseArtifactId never yields an empty, dot or dotted-leading name', () => {
  for (const id of ['.', '..', '', '.hidden', '../x', '/']) {
    const safe = caseArtifactId(id);
    assert.ok(safe !== '' && !safe.startsWith('.'), `${JSON.stringify(id)} -> ${safe}`);
    assert.ok(!safe.includes('/'));
  }
  assert.equal(caseArtifactId('login.2'), 'login.2');
});

test('a teardown is read like steps and is empty when a case has none', () => {
  const none = parseCase(CASE, 'cases/gift.md');
  assert.deepEqual(none.teardown, []);
  const withIt = parseCase(CASE.replace('expected:', 'teardown:\n  - exec: "echo put back"\nexpected:'), 'cases/gift.md');
  assert.equal(withIt.teardown.length, 1);
  assert.equal(withIt.teardown[0]?.verb, 'exec');
});

test('two case files under one id are named with both files; variants of one file are not duplicates', () => {
  assert.equal(
    duplicateIds([
      { id: 'a[x=1]', file: 'cases/a.md' },
      { id: 'a[x=2]', file: 'cases/a.md' },
      { id: 'b', file: 'cases/b.md' },
    ]),
    undefined,
  );
  assert.equal(
    duplicateIds([
      { id: 'money-link', file: 'cases/money-link.md' },
      { id: 'money-link', file: 'cases/debug/money-link-inverted.md' },
      { id: 'b', file: 'cases/b.md' },
    ]),
    "case files share an id, so their results could not be told apart: money-link (cases/money-link.md, cases/debug/money-link-inverted.md). Give each its own id (the frontmatter's id, else the file name)",
  );
});

test('an empty reference one level down says where the part is, and how to pass it to a macro', () => {
  const p = { ok: true, user: { user_id: 'u_1' } };
  assert.throws(() => interpolate('{{p.user_id}}', { p }), /p has no user_id \(its user has one: \{\{p\.user\.user_id\}\}\)/);
  assert.throws(
    () => interpolate('{{param.as.user_id}}', { param: { as: p } }),
    /param\.as has no user_id \(its user has one: pass the macro that part, `as: <alias>\.user`\)/,
  );
});

test('a YAML error gives the line of the file and says when a text needs quotes', () => {
  assert.throws(
    () => parseCase('---\nid: a\ndescription: Deposit: the first one\n---\nsteps:\n  - app.wait: Home\n', 'a.md'),
    /^Error: a\.md: Nested mappings are not allowed in compact mappings at line 3, column 14:[\s\S]*\na text with ": " in it needs quotes/,
  );
  assert.throws(() => parseCase('---\nid: a\n---\nsteps:\n  - app.see: { text: "x"\n', 'a.md'), / at line [56], column/);
});
