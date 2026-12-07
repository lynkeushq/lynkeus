import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { describeCommand, searchCommands } from '../../commands/fixtures.js';
import type { ScreenGraph } from '../../knowledge/types.js';
import { readDescription } from '../fixtures.js';
import { describeNeed, emptyAnswer, fixturesFor, lastRequests, pathOf, stateNeed, wordsOf } from '../stateHints.js';

test('an answer with nothing to show is told from one with content', () => {
  assert.equal(emptyAnswer('[]'), 'an empty list');
  assert.equal(emptyAnswer('{}'), 'an empty object');
  assert.equal(emptyAnswer('null'), 'null');
  assert.equal(emptyAnswer('{"data":{"items":[]},"meta":{"page":1}}'), 'an empty "items"');
  assert.equal(emptyAnswer('{"items":[],"total":0}'), 'an empty "items"');
  assert.equal(emptyAnswer('{"items":[{"id":1}],"archived":[]}'), undefined);
  assert.equal(emptyAnswer('{"name":"x"}'), undefined);
  assert.equal(emptyAnswer('not json'), undefined);
  assert.equal(emptyAnswer(undefined), undefined);
});

test('a request path drops the host, the query and ids', () => {
  assert.equal(pathOf('http://localhost:3006/api/v3/loans/123/payments?page=2'), '/api/v3/loans/:id/payments');
  assert.equal(pathOf('https://x.io/users/2c1d0c8e-5f8a-4d7e-9a43-1f4b3e2d6c7a'), '/users/:id');
});

test('words are lower case and singular, common ones dropped', () => {
  assert.deepEqual(wordsOf('CashAdvance.Archive'), ['cash', 'advance', 'archive']);
  assert.deepEqual(wordsOf('/api/mobile/v3/cash_advances/offers'), ['cash', 'advance', 'offer']);
  assert.deepEqual(wordsOf('user list', true), ['user', 'list']);
  assert.deepEqual(wordsOf('préstamos', true), ['prestamo']);
});

const commands = [
  { name: 'set_lending', summary: 'Gives the user a cash advance offer or a loan history', produces: ['loan history', 'cash advance offer'] },
  { name: 'set_card', summary: 'Activates or freezes the card' },
  { name: 'create_user', summary: 'Creates a user, signed in' },
  { name: 'set_membership' },
];

test('the fixtures matching a screen share its rarer words', () => {
  assert.deepEqual(
    fixturesFor(commands, wordsOf('CashAdvance.Archive')).map((c) => c.name),
    ['set_lending'],
  );
  assert.deepEqual(
    fixturesFor(commands, wordsOf('Card.Pin')).map((c) => c.name),
    ['set_card'],
  );
  assert.deepEqual(fixturesFor(commands, wordsOf('Profile.Theme')), []);
});

test('a screen behind a state names the request that answered empty, on itself or a screen that leads there, and the fixture', () => {
  const graph: ScreenGraph = {
    app: 'shop',
    root: '/app',
    extractedAt: '',
    format: 3,
    screens: {
      'CashAdvance.Main': { route: 'CashAdvance.Main', component: 'M', file: 'app/advance/Main.tsx', declaredIn: 'app/Root.tsx' },
      'CashAdvance.Archive': { route: 'CashAdvance.Archive', component: 'A', file: 'app/advance/Archive.tsx', declaredIn: 'app/Root.tsx' },
    },
    files: {
      'app/advance/Main.tsx': {
        selectors: [],
        imports: [],
        navigates: [{ to: 'CashAdvance.Archive', line: 4, confidence: 'static', via: { kind: 'testId', testId: 'history' } }],
      },
      'app/advance/Archive.tsx': { selectors: [], navigates: [], imports: [] },
    },
    warnings: [],
  };
  const requests = new Map([
    [
      'CashAdvance.Main',
      [
        { method: 'GET', path: '/api/banners', status: 500, source: 'smoke' },
        { method: 'GET', path: '/api/cash_advances', status: 200, empty: 'an empty list', source: 'case advance-offer' },
      ],
    ],
  ]);
  const need = stateNeed(graph, 'CashAdvance.Archive', requests, commands)!;
  assert.equal(need.on, 'CashAdvance.Main');
  assert.equal(
    describeNeed(need),
    'needs a state: GET /api/cash_advances answered an empty list on CashAdvance.Main (case advance-offer); fixtures that may build it: set_lending',
  );
  assert.equal(stateNeed(graph, 'CashAdvance.Main', new Map()), undefined);
});

test('the last runs give each screen its requests: case steps by the screen they ended on, and the newest smoke run', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-state-'));
  const run = path.join(root, '.lynkeus', 'runs', 'r1', 'headless');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(
    path.join(run, 'cases.jsonl'),
    `${JSON.stringify({
      id: 'offer',
      steps: [
        { route: 'Home', requests: [{ id: 1, method: 'GET', url: 'http://l/api/home', startedAt: 0, status: 200, response: { body: '{"a":1}' } }] },
        { requests: [{ id: 2, method: 'GET', url: 'http://l/api/loans', startedAt: 0, status: 200, response: { body: '[]' } }] },
      ],
    })}\n`,
  );
  const smoke = path.join(root, '.lynkeus', 'runs', 'smoke', '2026-12-07T00-00-00-000Z');
  fs.mkdirSync(smoke, { recursive: true });
  fs.writeFileSync(
    path.join(smoke, 'Card.Pin.json'),
    JSON.stringify({ screen: { route: 'Card.Pin' }, requests: [{ id: 3, method: 'GET', url: 'http://l/api/card', startedAt: 0, status: 403 }] }),
  );
  const seen = lastRequests(root);
  assert.deepEqual(
    seen.get('Home')?.map((o) => [o.path, o.empty]),
    [
      ['/api/home', undefined],
      ['/api/loans', 'an empty list'],
    ],
  );
  assert.deepEqual(seen.get('Card.Pin'), [{ method: 'GET', path: '/api/card', status: 403, source: 'smoke' }]);
});

test('a fixtures catalog describes the commands listed by name, params as one-line descriptions', () => {
  const d = readDescription({
    commands: ['create_user', 'set_lending'],
    catalog: [
      {
        name: 'set_lending',
        summary: 'Gives the user a loan history',
        params: { user: 'the user it applies to', state: { type: 'string', values: ['offer', 'history'] } },
        produces: ['loan history'],
        example: { state: 'history' },
      },
      { name: 'reset_all', summary: 'Empties the database' },
    ],
  })!;
  assert.deepEqual(d.commands, ['create_user', 'set_lending', 'reset_all']);
  assert.deepEqual(d.details[1], {
    name: 'set_lending',
    summary: 'Gives the user a loan history',
    params: { user: { summary: 'the user it applies to' }, state: { type: 'string', values: ['offer', 'history'] } },
    produces: ['loan history'],
    example: { state: 'history' },
  });
  assert.equal(
    describeCommand(d.details[1]!),
    'set_lending user? state?=offer|history\n    Gives the user a loan history\n    user: the user it applies to\n    produces: loan history\n    example: {"state":"history"}',
  );
  assert.deepEqual(
    searchCommands(d.details, 'loans').map((c) => c.name),
    ['set_lending'],
  );
  assert.deepEqual(
    searchCommands(d.details, 'user').map((c) => c.name),
    ['create_user', 'set_lending'],
  );
  // Names only, from a server before catalogs, stay valid.
  assert.deepEqual(readDescription({ commands: ['a', { name: 'b', summary: 'B' }] })?.details, [{ name: 'a' }, { name: 'b', summary: 'B' }]);
});
