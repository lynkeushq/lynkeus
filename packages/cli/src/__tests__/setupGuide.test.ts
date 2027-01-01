import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { FIXTURES } from '../cases/templates.js';
import { findings, guideLine, STEPS, setupGuideCommands, standing, unprepared } from '../commands/setupGuide.js';
import { type LynkeusConfig, loadConfig } from '../config.js';
import { allowedHost } from '../knowledge/allowedHosts.js';
import { INSTRUCTIONS } from '../mcp/server.js';
import type { Ctx, Result } from '../registry.js';

const write = (root: string, files: Record<string, string | object>) => {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
};

/** A shop in a repository of its own: the app in `app/`, its backend beside it. */
const shop = (files: Record<string, string | object> = {}) => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-guide-')));
  write(top, {
    '.git/HEAD': 'ref: refs/heads/main',
    'package.json': { scripts: { backend: 'x', 'seed:users': 'x', lint: 'x' } },
    'app/package.json': { name: 'shop', dependencies: { 'react-native': '0.85.0' } },
    ...files,
  });
  return { top, root: path.join(top, 'app') };
};

const guide = async (root: string, args: string[] = [], flags: Record<string, unknown> = {}): Promise<{ text: string; code?: number; json?: unknown }> => {
  const [command] = setupGuideCommands;
  const ctx = { args, flags: { offline: true, ...flags }, passthrough: [], root, config: loadConfig(root), attached: false, err: () => {} } as unknown as Ctx;
  return (await command!.run(ctx)) as Result & { text: string };
};

const at = (root: string, config: LynkeusConfig = {}, o: { offline?: boolean; ready?: boolean } = {}) =>
  standing(root, config, { offline: o.offline ?? true, app: { ready: o.ready ?? true } });

const passedCase = (root: string, id: string, steps: string) =>
  write(root, {
    [`cases/${id}.md`]: `---\nid: ${id}\n---\n${steps}`,
    '.lynkeus/flakes.json': { [id]: { runs: 1, failed: 0, retried: 0, last: [{ at: '2026-01-01', result: 'passed', retried: false }] } },
  });

test('a project with nothing set up gets the list and the first step, and the person is asked before anything is chosen', async () => {
  const { root } = shop();
  const { text, json } = await guide(root);
  for (const id of STEPS) assert.match(text, new RegExp(`^[✗○✓●] ${id}: `, 'm'));
  assert.match(text, /^app: the app runs with Lynkeus in it$/m);
  assert.equal((json as { next: string }).next, 'app');
  assert.match(text, /never ask for a secret/);
  assert.ok(!fs.existsSync(path.join(root, 'lynkeus.config.json')), 'reading changes nothing');
});

test('a step says what to look at, what to ask, the options with their cost and what proves it', async () => {
  const { root } = shop();
  for (const id of STEPS) {
    const { text } = await guide(root, [id]);
    assert.match(text, /^done when: .+\.$/m, id);
    assert.match(text, /^(ask|do|ask, starting from what you found.*): /m, id);
    if (text.includes('options (')) assert.match(text, /^ {2}[a-z-]+: when .+ Gives: .+ Costs: .+\.$/m, id);
  }
});

test('what the project shows names files, scripts and hosts, up to the top of the repository, and never a value', () => {
  const { root } = shop({
    'docker-compose.yml': 'services: {}',
    'db/seeds.rb': '#',
    'app/src/api.ts': 'export const api = process.env.API_URL',
    'app/.env.staging': 'API_URL=https://ana:hunter2@api.staging.shop.com/v1?key=s3cret\nSENTRY_DSN=https://abc@o1.ingest.sentry.io/1\nSTRIPE_KEY=sk_live_1\n',
    'app/package.json': { dependencies: { 'react-native': '0.85.0', '@react-native-google-signin/google-signin': '1.0.0' } },
  });
  const backend = findings(root, 'backend').join('\n');
  assert.match(backend, /reads its backend's address from API_URL/);
  assert.match(backend, /\.\.\/docker-compose\.yml starts services with Docker/);
  assert.match(backend, /\.env\.staging points API_URL at api\.staging\.shop\.com$/m);
  assert.match(backend, /\.\.\/package\.json has the scripts backend$/m);
  assert.doesNotMatch(backend, /hunter2|s3cret|sk_live|sentry/);
  assert.deepEqual(findings(root, 'data'), ['../package.json has the scripts seed:users', '../db/seeds.rb is there']);
  assert.deepEqual(findings(root, 'sign-in'), ['the app depends on Google sign-in']);
});

test('outside a repository, folders above the app are not looked at', () => {
  const { top, root } = shop({ 'docker-compose.yml': 'services: {}' });
  fs.rmSync(path.join(top, '.git'), { recursive: true });
  assert.deepEqual(findings(root, 'backend'), []);
});

test('the answer is kept in the config beside what is there, and says what to do for it', async () => {
  const { root } = shop({ 'app/lynkeus.config.json': { cases: { targets: ['headless'] }, setup: { data: 'build' } } });
  const { text } = await guide(root, ['backend'], { choose: 'staging' });
  assert.match(text, /^chosen: staging \(to change it, choose local, mocked\)$/m);
  assert.match(text, /never use production/);
  assert.match(text, /"network": \{ "allow"/);
  const kept = JSON.parse(fs.readFileSync(path.join(root, 'lynkeus.config.json'), 'utf8'));
  assert.deepEqual(kept, { cases: { targets: ['headless'] }, setup: { data: 'build', backend: 'staging' } });
});

test('an unknown step, an option the step lacks and one without a step are refused, and nothing is written', async () => {
  const { root } = shop();
  assert.equal((await guide(root, ['login'])).code, 2);
  assert.match((await guide(root, ['backend'], { choose: 'prod' })).text, /local, staging, mocked/);
  assert.equal((await guide(root, ['app'], { choose: 'x' })).code, 2);
  assert.equal((await guide(root, [], { choose: 'local' })).code, 2);
  assert.ok(!fs.existsSync(path.join(root, 'lynkeus.config.json')));
});

test('a backend is done when its address answers, not when it is chosen', async () => {
  const { root } = shop();
  const server = http.createServer((_, res) => res.writeHead(404).end());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  assert.equal((await at(root, { setup: { backend: 'local' } })).backend.state, 'unproven');
  // One that answers is not prepared for the next person until the config says how to start it.
  const byHand = await at(root, { apiUrl }, { offline: false });
  assert.equal(byHand.backend.state, 'unproven');
  assert.match(byHand.backend.note, /^local: 127\.0\.0\.1 answers, but the config does not say how to start it: put \{ up, ready \} in `backend`/);
  const up = await at(root, { apiUrl, backend: { up: 'make backend', ready: apiUrl } }, { offline: false });
  assert.deepEqual(up.backend, { state: 'done', note: 'local: 127.0.0.1 answers' });
  await new Promise((resolve) => server.close(resolve));
  const down = await at(root, { apiUrl }, { offline: false });
  assert.equal(down.backend.state, 'unproven');
  assert.match(down.backend.note, /does not answer/);
});

test('an address elsewhere is asked about before it is used', async () => {
  const { root } = shop();
  const { backend } = await at(root, { apiUrl: 'https://api.shop.com' }, { offline: false });
  assert.equal(backend.state, 'unproven');
  assert.match(backend.note, /ask whether it is a test environment/);
});

test('data and sign-in are done once a case that uses them passed', async () => {
  const { root } = shop();
  const config: LynkeusConfig = {
    cases: { macros: { 'app.login': { steps: [] }, 'app.start': { steps: [{ 'app.login': {} }] } } as never },
    crawl: { login: 'app.login' },
  };
  assert.match((await at(root, config))['sign-in'].note, /no case that uses it/);
  passedCase(root, 'buy', 'steps:\n  - app.start: { as: u }\n');
  const after = await at(root, config);
  assert.equal(after['sign-in'].state, 'done');
  assert.equal(after.case.state, 'done');
  assert.equal(after.data.state, 'open', 'a case that prepared nothing proves no data');
  passedCase(root, 'buy', 'steps:\n  - app.mock: { route: "GET /me", body: {} }\n');
  const mocked = await at(root, { setup: { data: 'mocked', backend: 'mocked' } });
  assert.deepEqual([mocked.data.state, mocked.backend.state], ['done', 'done']);
});

test('data is not done while a command does not say what it makes', async () => {
  const { root } = shop();
  const command = 'node fixtures.mjs';
  const config: LynkeusConfig = { cases: { fixtures: { command } } };
  const describe = (details: object[]) =>
    write(root, { '.lynkeus/fixtures-described.json': { at: Date.now(), command, description: { commands: ['create_user', 'give_balance'], details } } });
  describe([{ name: 'create_user', summary: 'a signed-up user' }, { name: 'give_balance' }]);
  passedCase(root, 'buy', 'setup:\n  - create_user: { as: u }\nsteps:\n  - app.see: Home\n');
  const bare = (await at(root, config)).data;
  assert.equal(bare.state, 'unproven');
  assert.match(bare.note, /1 of 2 commands do not say what they make \(give_balance\)/);
  describe([
    { name: 'create_user', summary: 'a signed-up user' },
    { name: 'give_balance', summary: 'a balance for a user' },
  ]);
  assert.equal((await at(root, config)).data.state, 'done');
});

test('the guide says whether the project is prepared for whoever opens it, and whose job the rest is', async () => {
  const { root } = shop();
  const open = await guide(root);
  assert.match(open.text, /Not prepared yet: app, backend, data, sign-in are left, a one-time job for someone who can run the project’s backend/);
  assert.match(open.text, /do not walk them through it: tell them what is missing/);
  assert.deepEqual((open.json as { prepared: boolean; engineering: string[] }).engineering, ['app', 'backend', 'data', 'sign-in']);
  assert.equal((open.json as { prepared: boolean }).prepared, false);
  const now = await at(root);
  const done = { state: 'done' as const, note: '' };
  assert.deepEqual(unprepared({ ...now, app: done, backend: done, data: done, 'sign-in': done }), []);
  assert.deepEqual(unprepared({ ...now, app: done, backend: done, 'sign-in': done }), ['data']);
});

test('the example fixtures server is not this project’s data', async () => {
  const { root } = shop({ 'app/cases/fixtures.mjs': FIXTURES });
  const { data } = await at(root, { cases: { fixtures: { command: 'node cases/fixtures.mjs' } } });
  assert.equal(data.state, 'unproven');
  assert.match(data.note, /still the example/);
});

test('status says one line about it until a case can run on its own, and optional steps add none', async () => {
  const { root } = shop();
  const now = await at(root, {}, { ready: false });
  assert.match(guideLine(now) ?? '', /next is app .*setup_guide/);
  const done = Object.fromEntries(STEPS.map((id) => [id, { state: id === 'reports' || id === 'ci' ? 'open' : 'done', note: '' }])) as typeof now;
  assert.equal(guideLine(done), undefined);
});

test('a host is allowed by its name or under a wildcard, as FastSim reads the list', () => {
  assert.ok(allowedHost(['api.staging.shop.com'], 'API.staging.shop.com'));
  assert.ok(allowedHost(['*.staging.shop.com'], 'api.staging.shop.com'));
  assert.ok(!allowedHost(['*.staging.shop.com'], 'staging.shop.com'));
  assert.ok(!allowedHost(['shop.com'], 'api.shop.com'));
  assert.ok(!allowedHost(undefined, 'api.shop.com'));
});

test('a model that connects is told about the guide', () => {
  assert.match(INSTRUCTIONS, /setup_guide/);
});
