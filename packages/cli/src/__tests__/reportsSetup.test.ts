import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { AgentServer } from 'lynkeus-client';

import { caseCommands } from '../commands/cases.js';
import { ciCommands, suiteArgs } from '../commands/ci.js';
import { driveCommands } from '../commands/drive.js';
import { reportCommands, reportsCheck } from '../commands/report.js';
import { loadConfig } from '../config.js';
import { Device } from '../device/driver.js';
import { type Base, register } from '../registry.js';
import { keyFile, pushes, service, setupReports } from '../reportsConfig.js';
import { execute } from '../runtime.js';
import { FakeApp, VirtualClock } from './goldens/fakeApp.js';

register(caseCommands);
register(reportCommands);
register(ciCommands);
register(driveCommands);

const KEY = 'lk_0123456789abcdef';
const saved = { key: process.env.LYNKEUS_REPORTS_KEY, url: process.env.LYNKEUS_REPORTS_URL };

/** A reports service: it takes runs from `KEY` alone, on the plan given, and keeps what it was asked. */
const fake = { plan: 'unlimited', projects: [] as string[], asked: [] as string[], created: [] as string[] };
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  fake.asked.push(`${request.method} ${url.pathname}`);
  let body = '';
  request.on('data', (chunk) => {
    body += chunk;
  });
  request.on('end', () => {
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.headers.authorization !== `Bearer ${KEY}`) return reply(401, { error: 'sign in, or send an API key: Authorization: Bearer lk_…' });
    const report = `${process.env.LYNKEUS_REPORTS_URL}/r/abc`;
    if (url.pathname === '/v1/billing')
      return reply(200, {
        name: 'Acme',
        plan: fake.plan,
        days: fake.plan === 'unlimited' ? 90 : 7,
        projects: fake.plan === 'unlimited' ? null : 1,
        film: fake.plan === 'unlimited',
      });
    if (url.pathname === '/v1/runs' && request.method === 'GET')
      return reply(200, {
        runs: fake.projects
          .filter((project) => !url.searchParams.get('project') || url.searchParams.get('project') === project)
          .map((project) => ({
            project,
            platform: 'ios',
            totals: { cases: 1, passed: 1 },
            createdAt: '2026-11-28T10:00:00Z',
            ...(project === 'shop' ? { startedAt: '2026-11-28T09:52:00Z' } : {}),
            changes: { events: [{ id: 'pay', gone: ['intercom: updateUser'] }] },
            url: report,
          })),
      });
    if (url.pathname === '/v1/runs') {
      fake.created.push((JSON.parse(body) as { project: string }).project);
      return reply(201, { id: 'r1', url: report });
    }
    if (url.pathname === '/v1/flakes') return reply(200, { runs: 3, cases: [] });
    if (url.pathname === '/v1/cases/history')
      return reply(200, {
        title: 'Pay',
        runs: [
          { at: '2026-11-28T10:00:00Z', outcome: 'failed', ms: 1200, branch: 'main', commit: 'd355411', changedCount: 2, url: report },
          { at: '2026-11-28T09:00:00Z', outcome: 'passed', ms: 1100, branch: 'main', commit: 'd355411', changedCount: 0, url: report },
        ],
      });
    if (url.pathname.endsWith('/finish')) return reply(200, { url: report });
    if (url.searchParams.has('part')) return reply(200, { cases: 1, part: Number(url.searchParams.get('part')) });
    return reply(200, {});
  });
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  process.env.LYNKEUS_REPORTS_URL = `http://127.0.0.1:${address.port}`;
  delete process.env.LYNKEUS_REPORTS_KEY;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const [name, value] of [
    ['LYNKEUS_REPORTS_KEY', saved.key],
    ['LYNKEUS_REPORTS_URL', saved.url],
  ] as const)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

const project = () => {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-reports-')), 'shop');
  fs.mkdirSync(path.join(root, 'cases'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' } }));
  return root;
};

const paste = (root: string, value = KEY) => fs.writeFileSync(keyFile(root), `# mine\nLYNKEUS_REPORTS_KEY="${value}"\n`);

test('setup writes the report block and an empty key file git ignores, never over a key, and prints none', () => {
  const root = project();
  execFileSync('git', ['init', '-q'], { cwd: root });
  fs.writeFileSync(path.join(root, 'lynkeus.config.json'), JSON.stringify({ port: 8200, report: { afterPush: 'delete' } }));
  const done = setupReports(root);
  assert.ok(done.ok, done.lines.join('\n'));
  assert.deepEqual(loadConfig(root), { port: 8200, report: { afterPush: 'delete', project: 'shop', push: { caseRun: false, evidence: true, ci: true } } });
  assert.match(fs.readFileSync(keyFile(root), 'utf8'), /^LYNKEUS_REPORTS_KEY=$/m);
  assert.equal(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' }).includes('reports.env'), false);
  assert.match(done.lines.join('\n'), /paste it after LYNKEUS_REPORTS_KEY= in .*reports\.env/);

  paste(root);
  const again = setupReports(root, { project: 'web', pushOn: 'case-run,ci' });
  assert.ok(fs.readFileSync(keyFile(root), 'utf8').includes(KEY));
  assert.deepEqual(loadConfig(root).report, { afterPush: 'delete', project: 'web', push: { caseRun: true, evidence: false, ci: true } });
  assert.match(again.lines.join('\n'), /already holds a key/);
  assert.ok(!again.lines.join('\n').includes(KEY));
  assert.equal(setupReports(root, { pushOn: 'nightly' }).ok, false);
});

test('a key file git tracks, or a .lynkeus/.gitignore of the project’s own, does not let a key be committed', () => {
  const root = project();
  execFileSync('git', ['init', '-q'], { cwd: root });
  fs.mkdirSync(path.join(root, '.lynkeus'));
  fs.writeFileSync(path.join(root, '.lynkeus', '.gitignore'), 'token\nruns/\n');
  assert.ok(setupReports(root).ok);
  assert.match(fs.readFileSync(path.join(root, '.lynkeus', '.gitignore'), 'utf8'), /^reports\.env$/m);

  execFileSync('git', ['add', '-f', '.lynkeus/reports.env'], { cwd: root });
  const tracked = setupReports(root);
  assert.equal(tracked.ok, false);
  assert.match(tracked.lines[0]!, /tracked by git/);
});

test('the environment wins over the file, and a key a request would echo is refused without being printed', () => {
  const root = project();
  assert.match(service(root) as string, /^set LYNKEUS_REPORTS_KEY .*lynkeus reports setup/);
  setupReports(root);
  assert.match(service(root) as string, /^no reports key: .*paste/);
  paste(root);
  assert.equal((service(root) as { key: string }).key, KEY);
  process.env.LYNKEUS_REPORTS_KEY = 'lk_env';
  try {
    assert.equal((service(root) as { key: string }).key, 'lk_env');
  } finally {
    delete process.env.LYNKEUS_REPORTS_KEY;
  }
  paste(root, 'lk_12 34');
  const bad = service(root) as string;
  assert.match(bad, /paste it again/);
  assert.ok(!bad.includes('lk_12'));
});

test('status says whether the key works: missing, refused, a plan that will not take the project, or fine', async () => {
  const root = project();
  const said = async () => JSON.stringify(await reportsCheck(root, loadConfig(root)));
  assert.match(await said(), /"optional":true/);
  setupReports(root);
  assert.match(await said(), /configured but there is no usable key/);
  paste(root, 'lk_dead');
  assert.match(await said(), /is refused by .*revoked or mistyped/);
  paste(root);
  assert.match(await said(), /"ok":true/);
  assert.match(await said(), /Acme, unlimited plan.*project \\"shop\\"; pushed by themselves: evidence, ci/);
  Object.assign(fake, { plan: 'basic', projects: ['other'] });
  try {
    assert.match(await said(), /the basic plan keeps one project and Acme already has \\"other\\"/);
  } finally {
    Object.assign(fake, { plan: 'unlimited', projects: [] });
  }
  assert.match(JSON.stringify(await reportsCheck(root, loadConfig(root), { offline: true })), /not checked \(--offline\)/);
  assert.ok(![await said()].join().includes(KEY));
});

const runCases = async (root: string, argv: string[], press: string) => {
  fs.writeFileSync(path.join(root, 'cases', 'home.md'), `---\nid: home\n---\nsteps:\n  - app.press: { target: "${press}", timeoutMs: 300 }\n`);
  const app = new FakeApp(new VirtualClock(), { hello: { native: true } });
  const device = new Device({ id: 'fake', name: 'Fake', platform: 'ios', type: 'simulator', connected: true }, { server: app as unknown as AgentServer });
  const errors: string[] = [];
  const base: Base = {
    root,
    config: { ...loadConfig(root), port: 40_000 + Math.floor(Math.random() * 10_000) },
    attached: true,
    err: (line) => errors.push(line),
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  const outcome = await execute(['case', 'run', '--once', ...argv], base);
  return { outcome, said: `${outcome.text}\n${errors.join('\n')}` };
};

test('case run pushes by itself when configured, with the address on the count line, and --no-push keeps it here', async () => {
  const root = project();
  setupReports(root, { pushOn: 'case-run' });
  paste(root);
  fake.created.length = 0;
  const { outcome, said } = await runCases(root, [], '#increment');
  assert.equal(outcome.code, 0, said);
  assert.match(said, /^1\/1 passed · report: http:\/\/127\.0\.0\.1:\d+\/r\/abc$/m);
  assert.equal(said.match(/^report: http.*\/r\/abc$/m), null, 'the address is said once in the answer');
  assert.deepEqual(fake.created, ['shop']);
  assert.equal(fs.readdirSync(path.join(root, '.lynkeus', 'runs', 'push')).length, 1);
  assert.ok(!said.includes(KEY));

  fake.asked.length = 0;
  const quiet = await runCases(root, ['--no-push'], '#increment');
  assert.equal(quiet.outcome.code, 0);
  assert.deepEqual(fake.asked, []);
  assert.equal((await runCases(root, ['--push', '--no-push'], '#increment')).outcome.code, 2);
});

test('an upload that fails leaves the results and the exit code, and says how to retry', async () => {
  const root = project();
  setupReports(root, { pushOn: 'case-run' });
  paste(root, 'lk_dead');
  const passed = await runCases(root, [], '#increment');
  assert.equal(passed.outcome.code, 0, passed.said);
  assert.match(passed.said, /✅ home/);
  assert.match(passed.said, /^1\/1 passed · ⚠ report not uploaded$/m);
  assert.match(passed.said, /^⚠ the report was not uploaded: creating the run: the service refused the key .*retry with `lynkeus report push \S+`/m);
  assert.ok(!passed.said.includes('lk_dead'));

  // No key at all: the cases run, and the failed one still fails the run.
  fs.writeFileSync(keyFile(root), 'LYNKEUS_REPORTS_KEY=\n');
  const failed = await runCases(root, ['--out', path.join(root, 'out')], '#missing');
  assert.equal(failed.outcome.code, 1, failed.said);
  assert.match(failed.said, /❌ home/);
  assert.match(failed.said, /this run will not be uploaded: no reports key/);
  assert.match(failed.said, /^⚠ the report was not uploaded: no reports key.*`lynkeus report push \S*out`/m);
});

test('ci pushes as ci.push or report.push.ci say, flags first, and tells a case run that pushes by itself not to', async () => {
  assert.equal(pushes({ report: { push: { ci: true } } }, 'ci'), true);
  assert.equal(pushes({ report: { push: { ci: true } }, ci: { push: false } }, 'ci'), false);
  const args = (o: { push: boolean; noPush?: boolean; extra?: string[] }) =>
    suiteArgs({ files: [], jobs: 1, ports: [1], hostCommand: 'h', ownHosts: false, out: 'o', ...o });
  assert.ok(args({ push: true }).includes('--push'));
  assert.deepEqual(args({ push: false, noPush: true, extra: ['--push', '--once'] }).slice(-2), ['--no-push', '--once']);

  const root = project();
  fs.writeFileSync(path.join(root, 'cases', 'home.md'), '---\nid: home\n---\nsteps:\n  - app.press: "#x"\n');
  setupReports(root, { pushOn: 'case-run,ci' });
  const base: Base = {
    root,
    config: loadConfig(root),
    attached: false,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: () => Promise.reject(new Error('no app')),
  };
  const planned = (await execute(['ci', '--dry-run'], base)).text ?? '';
  assert.match(planned, / --push\b/);
  const off = (await execute(['ci', '--dry-run', '--no-push'], base)).text ?? '';
  assert.match(off, / --no-push\b/);
  assert.doesNotMatch(off, / --push\b/);
});

test('the reports tool sets up and reads; billing is not one of its actions', async () => {
  const root = project();
  const base = (): Base => ({
    root,
    config: loadConfig(root),
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: () => Promise.reject(new Error('no app')),
  });
  assert.equal((await execute(['reports', 'setup', '--push-on', 'evidence'], base())).code, 0);
  paste(root);
  fake.projects = ['shop'];
  try {
    assert.match((await execute(['reports', 'list'], base())).text ?? '', /shop ios {2}1\/1 passed/);
  } finally {
    fake.projects = [];
  }
  const history = (await execute(['reports', 'history', 'pay'], base())).text ?? '';
  assert.match(history, /Pay \(shop\)\n✗/);
  // Two runs of one commit: the one with uncommitted files says so, the other does not.
  assert.match(history, /main @ d355411 \+2 uncommitted {2}/);
  assert.match(history, /✓ .*main @ d355411 {2}/);
  assert.match((await execute(['reports', 'flaky'], base())).text ?? '', /every case passed at the first try in the last 3 runs/);
  assert.equal((await execute(['reports', 'history'], base())).code, 2);
  assert.notEqual((await execute(['reports', 'plan'], base())).code, 0);
});

test('report list shows this project unless asked for all, dated by when the run ran; push takes a folder per target', async () => {
  const root = project();
  const base = (): Base => ({
    root,
    config: loadConfig(root),
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: () => Promise.reject(new Error('no app')),
  });
  assert.equal((await execute(['reports', 'setup', '--push-on', 'evidence'], base())).code, 0);
  paste(root);
  fake.projects = ['shop', 'other-app'];
  try {
    const mine = (await execute(['report', 'list'], base())).text ?? '';
    assert.match(mine, /^2026-11-28 09:52 {2}shop ios {2}1\/1 passed .* · 1 event change\(s\)$/m);
    assert.doesNotMatch(mine, /other-app/);
    assert.match((await execute(['report', 'list', '--all'], base())).text ?? '', /other-app/);
  } finally {
    fake.projects = [];
  }
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-targets-'));
  for (const target of ['fastsim-ios', 'fastsim-android']) {
    fs.mkdirSync(path.join(run, target));
    fs.writeFileSync(path.join(run, target, 'run.json'), JSON.stringify({ schema: 1, startedAt: `2026-11-28T09:5${target.length % 10}:00Z` }));
    fs.writeFileSync(path.join(run, target, 'cases.jsonl'), `${JSON.stringify({ id: 'pay', result: 'passed', steps: [] })}\n`);
  }
  const pushed = await execute(['report', 'push', run], base());
  assert.equal(pushed.code ?? 0, 0, pushed.text ?? pushed.error);
  assert.match(pushed.text ?? '', /^fastsim-android: http/m);
  assert.match(pushed.text ?? '', /^fastsim-ios: http/m);
});
