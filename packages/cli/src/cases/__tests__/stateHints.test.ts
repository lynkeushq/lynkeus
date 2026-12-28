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
  assert.deepEqual(wordsOf('Loans.Archive'), ['loan', 'archive']);
  assert.deepEqual(wordsOf('/api/mobile/v3/loan_offers/archived'), ['loan', 'offer', 'archived']);
  assert.deepEqual(wordsOf('user list', true), ['user', 'list']);
  assert.deepEqual(wordsOf('préstamos', true), ['prestamo']);
});

const commands = [
  { name: 'set_loans', summary: 'Gives the user a loan offer or a loan history', produces: ['loan history', 'loan offer'] },
  { name: 'set_card', summary: 'Activates or freezes the card' },
  { name: 'create_user', summary: 'Creates a user, signed in' },
  { name: 'set_membership' },
];

test('the fixtures matching a screen share its rarer words', () => {
  assert.deepEqual(
    fixturesFor(commands, wordsOf('Loans.Archive')).map((c) => c.name),
    ['set_loans'],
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
      'Loans.Main': { route: 'Loans.Main', component: 'M', file: 'app/loans/Main.tsx', declaredIn: 'app/Root.tsx' },
      'Loans.Archive': { route: 'Loans.Archive', component: 'A', file: 'app/loans/Archive.tsx', declaredIn: 'app/Root.tsx' },
    },
    files: {
      'app/loans/Main.tsx': {
        selectors: [],
        imports: [],
        navigates: [{ to: 'Loans.Archive', line: 4, confidence: 'static', via: { kind: 'testId', testId: 'history' } }],
      },
      'app/loans/Archive.tsx': { selectors: [], navigates: [], imports: [] },
    },
    warnings: [],
  };
  const requests = new Map([
    [
      'Loans.Main',
      [
        { method: 'GET', path: '/api/banners', status: 500, source: 'smoke' },
        { method: 'GET', path: '/api/loans', status: 200, empty: 'an empty list', source: 'case loan-offer' },
      ],
    ],
  ]);
  const need = stateNeed(graph, 'Loans.Archive', requests, commands)!;
  assert.equal(need.on, 'Loans.Main');
  assert.equal(
    describeNeed(need),
    'needs a state: GET /api/loans answered an empty list on Loans.Main (case loan-offer); fixtures that may build it: set_loans',
  );
  assert.equal(stateNeed(graph, 'Loans.Main', new Map()), undefined);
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
    JSON.stringify({
      screen: { route: 'Card.Pin' },
      requests: [
        { id: 3, method: 'GET', url: 'http://l/api/card', startedAt: 0, status: 403 },
        // Answered by read-only smoke itself.
        { id: 4, method: 'POST', url: 'http://l/api/pins', startedAt: 0, status: 403, mocked: true },
      ],
    }),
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
    commands: ['create_user', 'set_loans'],
    catalog: [
      {
        name: 'set_loans',
        summary: 'Gives the user a loan history',
        params: { user: 'the user it applies to', state: { type: 'string', values: ['offer', 'history'] } },
        produces: ['loan history'],
        example: { state: 'history' },
      },
      { name: 'reset_all', summary: 'Empties the database' },
    ],
  })!;
  assert.deepEqual(d.commands, ['create_user', 'set_loans', 'reset_all']);
  assert.deepEqual(d.details[1], {
    name: 'set_loans',
    summary: 'Gives the user a loan history',
    params: { user: { summary: 'the user it applies to' }, state: { type: 'string', values: ['offer', 'history'] } },
    produces: ['loan history'],
    example: { state: 'history' },
  });
  assert.equal(
    describeCommand(d.details[1]!),
    'set_loans user? state?=offer|history\n    Gives the user a loan history\n    user: the user it applies to\n    produces: loan history\n    example: {"state":"history"}',
  );
  assert.deepEqual(
    searchCommands(d.details, 'loans').map((c) => c.name),
    ['set_loans'],
  );
  assert.deepEqual(
    searchCommands(d.details, 'user').map((c) => c.name),
    ['create_user', 'set_loans'],
  );
  // A command's own name finds it, not every command that shares one of its words; a word most commands hold (a param
  // nearly all take) only counts when nothing rarer is asked for.
  const many = readDescription({
    commands: [],
    catalog: [
      { name: 'create_user', summary: 'Creates a user', params: { country: 'where the user lives' } },
      { name: 'deposit', summary: 'Adds funds', params: { user: 'the user' } },
      { name: 'set_feature', summary: 'Turns a flag on for a user', params: { user: 'the user', flag: 'its name' } },
      { name: 'create_card', summary: 'Issues a card', params: { user: 'the user' } },
      { name: 'banner', summary: 'Shows a banner on Home', params: { user: 'the user' } },
    ],
  })!;
  assert.deepEqual(
    searchCommands(many.details, 'create_user country').map((c) => c.name),
    ['create_user'],
  );
  assert.deepEqual(
    searchCommands(many.details, 'feature flag').map((c) => c.name),
    ['set_feature'],
  );
  assert.deepEqual(
    searchCommands(many.details, 'banner user').map((c) => c.name),
    ['banner'],
  );
  assert.equal(searchCommands(many.details, 'user').length, 5);
  // Names only, from a server before catalogs, stay valid.
  assert.deepEqual(readDescription({ commands: ['a', { name: 'b', summary: 'B' }] })?.details, [{ name: 'a' }, { name: 'b', summary: 'B' }]);
});
