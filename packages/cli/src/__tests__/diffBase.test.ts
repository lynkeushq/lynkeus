/**
 * A diff against a base git cannot make (a ref that is not there, a shallow checkout without the base) is an error in
 * every command that picks cases or screens from it: "nothing changed" from it would pass a branch untested.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ciCommands } from '../commands/ci.js';
import { coverageCommands } from '../commands/coverage.js';
import { changedSources, DiffError, mapCommands, onlyLynkeusSetup } from '../commands/map.js';
import type { ScreenGraph } from '../knowledge/types.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...mapCommands, ...coverageCommands, ...ciCommands]);

const SOURCES = { pattern: /\.[jt]sx?$/, relative: true };

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', '-c', 'protocol.file.allow=always', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** An app on `main`, a `feature` branch that changed a screen, and `main` gone on past where they split. */
const upstream = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-diff-up-'));
  git(root, 'init', '-q');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"app","dependencies":{"react-native":"0.80.0"}}');
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'home.md'), '---\nid: home\n---\nsteps:\n  - app.wait: Home\n');
  fs.writeFileSync(path.join(root, 'Home.tsx'), 'export const Home = 1\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'app');
  git(root, 'checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(root, 'Home.tsx'), 'export const Home = 2\n');
  git(root, 'commit', '-q', '-am', 'feature');
  git(root, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(root, 'Other.tsx'), 'export const Other = 1\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'main goes on');
  git(root, 'checkout', '-q', 'feature');
  return root;
};

/** A checkout of `feature` with a route map of one screen, as a CI job has after `map build`. */
const checkout = (from: string, ...cloneArgs: string[]) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-diff-ci-'));
  git(os.tmpdir(), 'clone', '-q', ...cloneArgs, '--branch', 'feature', `file://${from}`, root);
  fs.mkdirSync(path.join(root, '.lynkeus'), { recursive: true });
  const graph: ScreenGraph = {
    app: root,
    root,
    extractedAt: new Date().toISOString(),
    screens: { Home: { route: 'Home', component: 'Home', file: 'Home.tsx', declaredIn: 'Home.tsx' } },
    files: {},
    warnings: [],
  };
  fs.writeFileSync(path.join(root, '.lynkeus', 'graph.json'), JSON.stringify(graph));
  return root;
};

const base = (root: string): Base => ({
  root,
  config: { cases: { dir: 'cases', base: root } },
  attached: false,
  err: () => undefined,
  graph: () => JSON.parse(fs.readFileSync(path.join(root, '.lynkeus', 'graph.json'), 'utf8')) as ScreenGraph,
  device: async () => {
    throw new Error('no app');
  },
});

test('a diff against a ref that is not there throws, naming the base, what git said and how to fix it', () => {
  const root = checkout(upstream());
  assert.deepEqual(changedSources(root, 'origin/main', SOURCES), ['Home.tsx']);
  assert.throws(
    () => changedSources(root, 'origin/does-not-exist', SOURCES),
    (error: unknown) =>
      error instanceof DiffError &&
      /^could not diff against origin\/does-not-exist: fatal: .*does-not-exist/.test(error.message) &&
      /origin\/does-not-exist is not a ref in this checkout: pass --base .*git fetch origin does-not-exist/.test(error.message),
  );
});

test('a branch that is only on the remote is named as such', () => {
  const root = checkout(upstream());
  assert.throws(() => changedSources(root, 'main', SOURCES), /main is not a ref in this checkout, and origin\/main is: pass --base origin\/main/);
});

test('a shallow checkout that does not hold where the branch left its base says to fetch the history', () => {
  const root = checkout(upstream(), '--depth', '1', '--no-single-branch');
  assert.equal(git(root, 'rev-parse', '--is-shallow-repository').trim(), 'true');
  assert.throws(
    () => changedSources(root, 'origin/main', SOURCES),
    (error: unknown) => error instanceof DiffError && /the checkout is shallow .*git fetch --unshallow.*fetch-depth: 0/.test(error.message),
  );
  // Only the branch fetched, shallow: the base is not there at all, and both fixes are named.
  const single = checkout(upstream(), '--depth', '1');
  assert.throws(
    () => changedSources(single, 'origin/main', SOURCES),
    (error: unknown) =>
      error instanceof DiffError && /is not a ref in this checkout.*the checkout is also shallow: `git fetch --unshallow`/.test(error.message),
  );
});

test('case impact, map check and ci --affected fail on a diff they cannot make, instead of finding nothing to run', async () => {
  const root = checkout(upstream());
  const ref = 'origin/does-not-exist';
  for (const argv of [
    ['case', 'impact', '--base', ref],
    ['map', 'check', '--base', ref],
  ]) {
    const outcome = await execute(argv, base(root));
    assert.equal(outcome.code, 1, argv.join(' '));
    assert.match(outcome.error ?? '', /^could not diff against origin\/does-not-exist: fatal:/);
    assert.doesNotMatch(outcome.text ?? '', /no case touches them/);
  }
  const ci = await execute(['ci', '--affected', '--base', ref, '--dry-run'], base(root));
  assert.equal(ci.code, 1);
  assert.match(ci.text ?? '', /^could not diff against origin\/does-not-exist[\s\S]*--affected ran no case: .*--on-diff-error all/);
  const all = await execute(['ci', '--affected', '--base', ref, '--dry-run', '--on-diff-error', 'all'], base(root));
  assert.equal(all.code, 0, all.text);
  assert.match(all.text ?? '', /All 1 case files: the diff against origin\/does-not-exist failed, and --on-diff-error all runs them all/);
  assert.equal((await execute(['ci', '--affected', '--on-diff-error', 'some'], base(root))).code, 2);
  // A base that is there still picks the cases its changes reach.
  const impact = await execute(['case', 'impact', '--base', 'origin/main'], base(root));
  assert.equal(impact.code, 0, impact.error);
  assert.match(impact.text ?? '', /^1 source file changed against origin\/main/);
});

test('ci --affected fails when the cases have no target CI can run, instead of passing a pull request untested', async () => {
  const root = checkout(upstream());
  const devices = { ...base(root), config: { cases: { dir: 'cases', targets: ['ios', 'android'] } } } as Base;
  const outcome = await execute(['ci', '--dry-run'], devices);
  assert.equal(outcome.code, 1, outcome.text);
  assert.match(outcome.text ?? '', /no declared target CI can run .*Add headless or FastSim to cases\.targets/);
  const comment = fs.readFileSync(path.join(root, 'lynkeus-run', 'comment.md'), 'utf8');
  assert.match(
    comment,
    /^<!-- lynkeus results -->\n### ❌ lynkeus: nothing was tested\n\nNothing in this pull request was tested, so this check fails: no declared target CI can run/,
  );
});

test('case impact on a route map with no screen narrows by what cases name instead of refusing, and says what it cannot tell', async () => {
  const root = checkout(upstream());
  const graph = JSON.parse(fs.readFileSync(path.join(root, '.lynkeus', 'graph.json'), 'utf8')) as ScreenGraph;
  fs.writeFileSync(
    path.join(root, '.lynkeus', 'graph.json'),
    JSON.stringify({ ...graph, screens: {}, warnings: ['share_extension/index.tsx: route "Share" has no resolvable component'] }),
  );
  // The graph is newer than every source: it is read as it is, not built again.
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(root, '.lynkeus', 'graph.json'), later, later);
  const impact = await execute(['case', 'impact', '--base', 'origin/main'], base(root));
  assert.equal(impact.code ?? 0, 0, impact.error);
  assert.match(
    impact.text ?? '',
    /the route map has no screen \(share_extension\/index\.tsx: route "Share" has no resolvable component\): a change to code is traced to no case/,
  );
});

test("a file changed only by Lynkeus's own setup is not a change: the agent's mount, Metro's blockList, the token plugin", () => {
  const root = checkout(upstream());
  fs.writeFileSync(path.join(root, 'index.js'), "import { AppRegistry } from 'react-native'\nAppRegistry.registerComponent('app', () => App)\n");
  fs.writeFileSync(path.join(root, 'babel.config.js'), "module.exports = { presets: ['rn'], plugins: ['reanimated'] }\n");
  git(root, 'add', '.');
  git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'entry');
  git(root, 'push', '-q', 'origin', 'HEAD:main', '--force');
  git(root, 'fetch', '-q', 'origin');
  // What init writes, uncommitted.
  fs.writeFileSync(
    path.join(root, 'index.js'),
    "import { AppRegistry } from 'react-native'\nimport { auto } from 'lynkeus-agent/auto'\n// Dev-only QA agent; a release build never evaluates the client.\nauto({ token: process.env.LYNKEUS_TOKEN })\nAppRegistry.registerComponent('app', () => App)\n",
  );
  fs.writeFileSync(path.join(root, 'babel.config.js'), "module.exports = { presets: ['rn'], plugins: ['lynkeus-agent/babel', 'reanimated'] }\n");
  const setupOnly: string[] = [];
  assert.deepEqual(changedSources(root, 'origin/main', SOURCES, setupOnly), []);
  assert.deepEqual(setupOnly.sort(), ['babel.config.js', 'index.js']);
  // A change of the app's own beside it counts.
  fs.appendFileSync(path.join(root, 'index.js'), 'export const flag = true\n');
  assert.deepEqual(changedSources(root, 'origin/main', SOURCES), ['index.js']);
  assert.equal(onlyLynkeusSetup('-const a = 1\n+const a = 2\n'), false);
  assert.equal(onlyLynkeusSetup(''), false);
});

test('ci --affected and case impact pick the same cases on a tree with nothing committed, and both name what they left out', async () => {
  const root = checkout(upstream());
  fs.writeFileSync(path.join(root, 'cases', 'other.md'), '---\nid: other\n---\nsteps:\n  - app.wait: Other\n');
  fs.writeFileSync(path.join(root, 'index.js'), "import { AppRegistry } from 'react-native'\nAppRegistry.registerComponent('app', () => App)\n");
  git(root, 'add', 'cases', 'index.js');
  git(root, 'commit', '-q', '-m', 'entry and another case');
  const picks = async () => {
    const ci = await execute(['ci', '--affected', '--base', 'HEAD', '--dry-run'], base(root));
    const impact = await execute(['case', 'impact', '--base', 'HEAD', '--files'], base(root));
    const files = (ci.json as { files: string[] }).files.map((f) => path.basename(f)).sort();
    const listed = (impact.text ?? '').split('\n').filter(Boolean);
    assert.deepEqual(files, listed.map((f) => path.basename(f)).sort(), ci.text);
    return { files, ci: ci.text ?? '' };
  };
  assert.deepEqual((await picks()).files, []);

  fs.writeFileSync(
    path.join(root, 'index.js'),
    "import { AppRegistry } from 'react-native'\nimport { auto } from 'lynkeus-agent/auto'\nauto({ token: process.env.LYNKEUS_TOKEN })\nAppRegistry.registerComponent('app', () => App)\n",
  );
  const mounted = await picks();
  assert.deepEqual(mounted.files, []);
  assert.match(mounted.ci, /not counted, changed only by Lynkeus's own setup .*: index\.js/);

  fs.appendFileSync(path.join(root, 'cases', 'other.md'), '  - app.press: "#x"\n');
  assert.deepEqual((await picks()).files, ['other.md']);

  // The headless entry, never added to git: every case runs on it.
  fs.mkdirSync(path.join(root, '.lynkeus'), { recursive: true });
  fs.mkdirSync(path.join(root, 'qa'), { recursive: true });
  fs.writeFileSync(path.join(root, 'qa', 'headless.tsx'), 'export const entry = 1\n');
  assert.deepEqual((await picks()).files, ['home.md', 'other.md']);
});

test('case impact says when no case names the element a changed text stands on', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-diff-unnamed-')));
  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body);
  };
  write('package.json', '{"name":"app","dependencies":{"react-native":"0.80.0"}}');
  write('en.json', '{"home":{"deposit":"Add funds"}}');
  write('Home.tsx', `import en from './en.json';\nexport const Home = () => <Button testID="deposit-button" title={t('home.deposit')} />;\n`);
  write('cases/other.md', '---\nid: other\n---\nsteps:\n  - app.see: Add funds\n');
  write('.lynkeus/graph.json', '{}');
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'app');
  write('en.json', '{"home":{"deposit":"Top up"}}');
  const graph: ScreenGraph = {
    app: root,
    root,
    extractedAt: new Date().toISOString(),
    screens: { Home: { route: 'Home', component: 'Home', file: 'Home.tsx', declaredIn: 'Home.tsx' } },
    files: { 'Home.tsx': { imports: ['en.json'] } } as unknown as ScreenGraph['files'],
    warnings: [],
  };
  const impact = async () => (await execute(['case', 'impact', '--base', 'HEAD'], { ...base(root), graph: () => graph })).text ?? '';
  const said = /no case names the testID of a changed element \(#deposit-button in Home\.tsx\)/;
  const first = await impact();
  assert.match(first, said);
  assert.match(first, /cases to run \(1\):\n {2}other/);
  write('cases/deposit.md', '---\nid: deposit\n---\nsteps:\n  - app.press: "#deposit-button"\n');
  assert.doesNotMatch(await impact(), said);
});
