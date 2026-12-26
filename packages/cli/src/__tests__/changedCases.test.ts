import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { changedCases } from '../cases/changedCases.js';
import { readCases } from '../cases/format.js';
import { ciCommands } from '../commands/ci.js';
import { coverageCommands } from '../commands/coverage.js';
import { mapCommands } from '../commands/map.js';
import { loadConfig, loadGraph } from '../config.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...mapCommands, ...coverageCommands, ...ciCommands]);

const CONFIG = {
  port: 8300,
  cases: {
    dir: 'cases',
    fixtures: { command: 'node cases/fixtures.mjs' },
    macros: { 'app.signIn': [{ 'app.press': '#email' }], 'app.open': [{ 'app.signIn': null }], 'app.other': [{ 'app.press': '#x' }] },
  },
};

const project = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-changed-')));
  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body);
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  write('package.json', JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' } }));
  write('tsconfig.json', JSON.stringify({ compilerOptions: { jsx: 'react-jsx' }, include: ['src'] }));
  write('src/Home.tsx', `export const Home = () => <Button testID="go" />;\n`);
  write(
    'src/Nav.tsx',
    `import { Home } from './Home';\nexport const Nav = () => <Stack.Navigator><Stack.Screen name="Home" component={Home} /></Stack.Navigator>;\n`,
  );
  write('lynkeus.config.json', JSON.stringify(CONFIG));
  write('cases/sign-out.md', '---\nid: sign-out\n---\nsteps:\n  - app.open:\n  - app.see: { text: "Welcome" }\n');
  write('cases/about.md', '---\nid: about\n---\nsteps:\n  - app.press: "#about"\n');
  write('cases/fixtures.mjs', 'export {};\n');
  write('cases/README.md', '# cases\n');
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'app');
  const of = () => {
    const config = loadConfig(root);
    const cases = ['sign-out', 'about', 'new']
      .map((id) => path.join(root, 'cases', `${id}.md`))
      .filter((f) => fs.existsSync(f))
      .flatMap(readCases);
    return changedCases(root, 'main', config, cases);
  };
  const reset = () => {
    git('checkout', '-q', '--', '.');
    git('clean', '-qfd');
  };
  const config = (cases: object, rest: object = {}) =>
    write('lynkeus.config.json', JSON.stringify({ ...CONFIG, ...rest, cases: { ...CONFIG.cases, ...cases } }));
  return { root, write, of, reset, config };
};

test('an edited or new case file, and the cases calling a changed macro, are what changed', () => {
  const p = project();
  assert.deepEqual(p.of(), { cases: [] });
  p.write('cases/about.md', '---\nid: about\n---\nsteps:\n  - app.press: "#about"\n  - app.see: { text: "About" }\n');
  p.write('cases/new.md', '---\nid: new\n---\nsteps:\n  - app.press: "#x"\n');
  p.write('cases/README.md', '# cases, explained\n');
  assert.deepEqual(
    p
      .of()
      .cases.map((c) => `${c.id}: ${c.via}`)
      .sort(),
    ['about: cases/about.md changed', 'new: cases/new.md changed'],
  );
  p.reset();
  // Called through another macro: the case that opens signs in.
  p.config({ macros: { ...CONFIG.cases.macros, 'app.signIn': [{ 'app.press': '#mail' }] } });
  assert.deepEqual(
    p.of().cases.map((c) => `${c.id}: ${c.via}`),
    ['sign-out: macro app.signIn changed in lynkeus.config.json'],
  );
  // A macro no case calls, or a setting only reports read, reaches none.
  p.config({ macros: { ...CONFIG.cases.macros, 'app.other': [{ 'app.press': '#y' }] } }, { report: { project: 'shop' }, ci: { push: true }, device: 'x' });
  assert.deepEqual(p.of(), { cases: [] });
});

test('what every case runs with changing runs every case', () => {
  const p = project();
  p.config({ targets: ['headless'] });
  assert.match(p.of().everything ?? '', /lynkeus\.config\.json changed cases\.targets/);
  p.reset();
  p.config({ interruptions: [{ see: 'Allow', do: [{ 'app.open': null }] }] });
  assert.match(p.of().everything ?? '', /cases\.interruptions/);
  p.reset();
  p.write('cases/fixtures.mjs', 'export const x = 1;\n');
  assert.match(p.of().everything ?? '', /cases\/fixtures\.mjs changed, which the cases run with/);
});

test('case impact and ci --affected take the cases a pull request edits, with no app source changed', async () => {
  const p = project();
  const base: Base = {
    root: p.root,
    config: loadConfig(p.root),
    attached: false,
    err: () => undefined,
    graph: () => loadGraph(p.root)!,
    device: () => Promise.reject(new Error('no app')),
  };
  assert.equal((await execute(['map', 'build'], base)).code, 0);
  p.write('cases/about.md', '---\nid: about\n---\nsteps:\n  - app.press: "#about-row"\n');
  const impact = await execute(['case', 'impact'], base);
  assert.match(impact.text ?? '', /about\s+.*via cases\/about\.md changed/);
  const planned = await execute(['ci', '--affected', '--base', 'HEAD', '--dry-run'], base);
  assert.match(planned.text ?? '', /1 of 2 case files: .*and 1 the diff edits/);
});

test('against a base that holds the uncommitted setup, only what differs from that base changed', () => {
  // A project whose Lynkeus setup is not committed: a snapshot commit of the tree (on no branch) given as base still
  // answered "every case is affected: cases/fixtures.mjs changed", as the diff ran from where HEAD left the base.
  const p = project();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: p.root, encoding: 'utf8' }).trim();
  git('rm', '-rq', '--cached', 'cases');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'without the setup');
  assert.match(p.of().everything ?? '', /changed, which the cases run with \(it is not committed: commit the Lynkeus setup/);
  git('add', '-A');
  const tree = git('write-tree');
  const snapshot = git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', tree, '-p', 'HEAD', '-m', 'snapshot');
  git('reset', '-q');
  const config = loadConfig(p.root);
  const cases = ['sign-out', 'about'].map((id) => path.join(p.root, 'cases', `${id}.md`)).flatMap(readCases);
  assert.deepEqual(changedCases(p.root, snapshot, config, cases), { cases: [] });
  p.write('cases/about.md', '---\nid: about\n---\nsteps:\n  - app.press: "#about-row"\n');
  assert.deepEqual(
    changedCases(p.root, snapshot, config, cases).cases.map((c) => c.via),
    ['cases/about.md changed'],
  );
});
