import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { osCommands, pickedUri } from '../../commands/os.js';
import { find, parseFor, register } from '../../registry.js';
import { parseCase } from '../format.js';
import { hostPathOf, mockRuleOf, netMocksEnv, patchesOf, rulesOf } from '../netPresets.js';
import { argvFor, firstMocks } from '../runner.js';

register(osCommands);

const caseOf = (body: string) => parseCase(`---\ntitle: t\n---\n${body}`, 'c.md');

test('a host started for a case is given the rules of its first app.mock steps, as the steps send them', () => {
  const c = caseOf(`setup:
  - create_user: {}
steps:
  - app.mock: { route: "GET /v1/flags", body: { on: true }, times: 1 }
  - app.mock: "/v1/user"
  - app.mock: { route: "GET /v1/feed", hold: true }
  - app.press: Continue
  - app.mock: { route: "GET /v1/late", status: 500 }
`);
  const config = {};
  const lines = firstMocks(c, config);
  assert.deepEqual(lines, [
    ['mock', 'GET /v1/flags', '--body', '{"on":true}', '--times', '1', '--sticky'],
    ['mock', '/v1/user', '--sticky'],
    ['mock', 'GET /v1/feed', '--hold', '--sticky'],
  ]);
  const rules = rulesOf(lines);
  assert.deepEqual(rules, [
    { action: 'add', method: 'GET', path: '/v1/flags', status: 200, body: '{"on":true}', delayMs: undefined, times: 1, sticky: true },
    { action: 'add', method: '*', path: '/v1/user', status: 200, body: undefined, delayMs: undefined, times: undefined, sticky: true },
    { action: 'hold', method: 'GET', path: '/v1/feed', times: undefined, sticky: true },
  ]);
  // What the mock command sends for the same line, so the host takes the step's rule for the one it started with.
  const parsed = parseFor(find('mock')!, lines[0]!.slice(1));
  assert.deepEqual(mockRuleOf(parsed.args, parsed.flags), rules[0]);
  assert.deepEqual(JSON.parse(netMocksEnv(lines).LYNKEUS_NET_MOCKS!), JSON.parse(JSON.stringify(rules)));
  assert.deepEqual(netMocksEnv([]), {});
});

test('a host starts with the patches in force too, apart from the rules', () => {
  const mock = find('mock')!;
  const lines = [
    argvFor(mock, { route: 'GET /v1/user', patch: { plan: 'pro' }, times: 2 }),
    argvFor(mock, { route: '/v1/feed', remove: ['items.0'] }),
    argvFor(mock, { route: '/v1/flags' }),
  ];
  assert.deepEqual(patchesOf(lines), [
    { action: 'add', method: 'GET', path: '/v1/user', patch: { plan: 'pro' }, times: 2 },
    { action: 'add', method: '*', path: '/v1/feed', patch: {}, remove: ['items.0'], times: undefined },
  ]);
  assert.deepEqual(Object.keys(netMocksEnv(lines)), ['LYNKEUS_NET_MOCKS', 'LYNKEUS_NET_PATCHES']);
  assert.deepEqual(Object.keys(netMocksEnv(lines.slice(0, 2))), ['LYNKEUS_NET_PATCHES']);
  assert.deepEqual(netMocksEnv([...lines, ['mock', '--clear']]), {});
});

test('only steps that read the same at launch: none under a condition, with a {{…}} value, a patch or after a clear', () => {
  const config = {};
  assert.deepEqual(firstMocks(caseOf('steps:\n  - on: fastsim\n    do:\n      - app.mock: "/a"\n  - app.mock: "/b"\n'), config), []);
  assert.deepEqual(firstMocks(caseOf('steps:\n  - app.mock: { route: "/u/{{user.id}}" }\n  - app.mock: "/b"\n'), config), []);
  assert.deepEqual(firstMocks(caseOf('steps:\n  - app.press: Go\n  - app.mock: "/b"\n'), config), []);
  // A patch is the agent's: it sets no rule, and the rules before it still count.
  const lines = firstMocks(caseOf('steps:\n  - app.mock: "/a"\n  - app.mock: { route: "/b", patch: { x: 1 } }\n  - app.mock: { clear: true }\n'), config);
  assert.equal(lines.length, 3);
  assert.deepEqual(rulesOf(lines), []);
  assert.deepEqual(
    rulesOf([argvFor(find('mock')!, { route: '/a' }), argvFor(find('mock')!, { route: '/b', patch: { x: 1 } }), ['mock', '--release']]).map((r) => r.path),
    ['/a'],
  );
});

test('a bare word app.mock takes as a flag stays that flag; a bare route becomes a sticky rule', () => {
  const mock = find('mock')!;
  const lines = firstMocks(caseOf('steps:\n  - app.mock: "/a"\n  - app.mock: clear\n  - app.mock: list\n  - app.mock: release\n'), {});
  assert.deepEqual(lines, [
    ['mock', '/a', '--sticky'],
    ['mock', '--clear'],
    ['mock', '--list'],
    ['mock', '--release'],
  ]);
  assert.deepEqual(rulesOf(lines), []);
  assert.deepEqual(argvFor(mock, 'clear'), ['mock', '--clear']);
});

test('the image picker hands FastSim a file on this machine as its file URI, headless the path as given', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-gallery-'));
  fs.mkdirSync(path.join(dir, 'fixtures'));
  fs.writeFileSync(path.join(dir, 'fixtures', 'id.jpg'), 'x');
  const fastsim = { native: true, commands: ['clock', 'gallery'] };
  assert.equal(pickedUri('./fixtures/id.jpg', fastsim, dir), pathToFileURL(path.join(dir, 'fixtures', 'id.jpg')).href);
  assert.equal(pickedUri('./fixtures/id.jpg', { native: false, commands: ['clock'] }, dir), './fixtures/id.jpg');
  assert.equal(pickedUri('https://example.com/a.png', fastsim, dir), 'https://example.com/a.png');
  assert.throws(() => pickedUri('./missing.jpg', fastsim, dir), /gallery: no such file: \.\/missing\.jpg/);
  assert.equal(pickedUri(undefined, fastsim, dir), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a mock route with * or ** is sent as the regular expression it means, matched as every host matches a ^ path', () => {
  // As the agent, headless and FastSim match: a path that starts with ^ is a regular expression on the path and query.
  const hits = (route: string, path: string) => new RegExp(hostPathOf(route)).test(path);
  assert.equal(hits('/v3/steps/*/complete', '/api/v3/steps/stp_8/complete'), true);
  assert.equal(hits('/v3/steps/*/complete', '/api/v3/steps/stp_8/more/complete'), false);
  assert.equal(hits('/v3/**/receipt', '/api/v3/orders/9/receipt?full=1'), true);
  assert.equal(hits('/v3/orders/*/', '/v3/orders/9'), true);
  assert.equal(hits('/v3/orders/*?page=*', '/v3/orders/9?page=2'), true);
  assert.equal(hits('/v3/orders/*?page=*', '/v3/orders/9?size=2'), false);
  assert.equal(hits('/v3/orders.json*', '/v3/ordersXjson'), false);
  // Anything else is sent as written.
  assert.equal(hostPathOf('/v3/orders'), '/v3/orders');
  assert.equal(hostPathOf('^/v3/orders/.*$'), '^/v3/orders/.*$');
  const parsed = parseFor(find('mock')!, ['POST /v3/steps/*/complete', '--status', '500']);
  assert.equal(mockRuleOf(parsed.args, parsed.flags)?.path, '^.*/v3/steps/[^/?#]*/complete');
});
