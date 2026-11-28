import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { commentOf } from '../commands/ciComment.js';
import { ciCheck, detectCi, planCi, setupCi, WORKFLOW, workflowOf } from '../commands/ciSetup.js';
import { ciInstall } from '../commands/init.js';
import { registry } from '../commands/map.js';

const published = registry.published;
const PATH = process.env.PATH;
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-gh-'));
const ghLog = path.join(bin, 'calls');

// gh as the person has it signed in: the token's secret set, one comment on the pull request when asked for one.
before(() => {
  registry.published = () => ({ matches: true });
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/bin/sh
echo "$@" >> "${ghLog}"
case "$*" in
  "secret list"*) echo '[{"name":"LYNKEUS_TOKEN"}]' ;;
  "run list"*) echo '[{"conclusion":"failure","headBranch":"fix","createdAt":"2026-11-28T10:00:00Z","url":"https://github.com/a/b/actions/runs/1"}]' ;;
  "api repos/"*comments*--paginate*) cat "${bin}/existing" 2>/dev/null ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
});
after(() => {
  registry.published = published;
  process.env.PATH = PATH;
});

const repo = (sub = '', config: object = {}) => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-ci-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: top, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/shop.git');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  const root = path.join(top, sub);
  fs.mkdirSync(path.join(root, 'cases'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' } }));
  fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), '');
  fs.writeFileSync(path.join(root, 'cases', 'home.md'), '---\nid: home\n---\nsteps:\n  - app.press: "#x"\n');
  fs.writeFileSync(path.join(root, 'lynkeus.config.json'), JSON.stringify(config));
  return { top, root, config };
};

test('ci setup proposes the plan and the secrets, writes only when asked, and leaves what is there', () => {
  const { top, root, config } = repo('', { cases: { targets: ['headless', 'fastsim:ios', 'ios'] }, ci: { push: true }, apiEnv: 'API_URL' });
  const proposed = setupCi(root, config);
  const said = proposed.lines.join('\n');
  assert.match(said, /^CI: GitHub Actions/);
  assert.match(said, /package manager: pnpm/);
  assert.match(said, /on fastsim:ios, headless|on headless, fastsim:ios/);
  assert.match(said, /runner: macos-latest/);
  assert.match(said, /backend: the app reads API_URL/);
  assert.match(said, /✓ LYNKEUS_TOKEN is set/);
  assert.match(said, /✗ LYNKEUS_CLOUD_KEY: gh secret set LYNKEUS_CLOUD_KEY/);
  assert.match(said, /✗ LYNKEUS_REPORTS_KEY: gh secret set LYNKEUS_REPORTS_KEY/);
  assert.match(said, /nothing written/);
  assert.equal(fs.existsSync(path.join(top, WORKFLOW)), false);

  assert.ok(setupCi(root, config, { write: true }).ok);
  const workflow = fs.readFileSync(path.join(top, WORKFLOW), 'utf8');
  assert.match(workflow, /runs-on: macos-latest/);
  assert.match(workflow, /ci --affected --base origin\/\$\{\{ github.base_ref \}\}/);
  assert.match(workflow, /LYNKEUS_REPORTS_KEY: \$\{\{ secrets.LYNKEUS_REPORTS_KEY \}\}/);
  const again = setupCi(root, config, { write: true });
  assert.equal(again.ok, false);
  assert.match(again.lines.join('\n'), /exists: left as it is/);
  assert.deepEqual(detectCi(root).wired, [WORKFLOW.split(path.sep).join('/')]);
  assert.match(ciCheck(root).what, /last run: failure on fix/);
  assert.equal(ciCheck(root, { offline: true }).what, `CI runs the cases (${WORKFLOW})`);
});

test('another workflow that runs Lynkeus is not doubled, an app in a folder runs there, and other CIs are told', () => {
  const { top, root, config } = repo('apps/shop');
  fs.mkdirSync(path.join(top, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(top, '.github', 'workflows', 'e2e.yml'), "run: npx --yes 'lynkeus@^0.7.0' ci\n");
  fs.writeFileSync(path.join(top, '.gitlab-ci.yml'), 'stages: [test]\n');
  const done = setupCi(root, config, { write: true });
  assert.equal(done.ok, false);
  assert.match(done.lines.join('\n'), /already runs Lynkeus/);
  assert.match(done.lines.join('\n'), /GitLab CI: not written.*CI_MERGE_REQUEST_TARGET_BRANCH_NAME/);
  const forced = setupCi(root, config, { write: true, force: true });
  assert.ok(forced.ok, forced.lines.join('\n'));
  const workflow = fs.readFileSync(path.join(top, WORKFLOW), 'utf8');
  assert.match(workflow, /working-directory: apps\/shop/);
  assert.match(workflow, /path: apps\/shop\/lynkeus-run/);
  // gh not signed in: every secret comes with its command, and no value is involved.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-nogh-'));
  fs.writeFileSync(path.join(out, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const signedIn = process.env.PATH;
  process.env.PATH = `${out}${path.delimiter}${signedIn}`;
  try {
    assert.match(setupCi(root, config).lines.join('\n'), /· LYNKEUS_TOKEN: gh secret set LYNKEUS_TOKEN < apps\/shop\/\.lynkeus\/token/);
  } finally {
    process.env.PATH = signedIn;
  }
});

test("the workflow's comment step creates one comment and updates it after", () => {
  const { root, config } = repo();
  const plan = planCi(root, config);
  assert.notEqual(typeof plan, 'string');
  const workflow = workflowOf(plan as Exclude<typeof plan, string>);
  const script = workflow.slice(workflow.indexOf('run: |', workflow.indexOf('Comment on the pull request')) + 'run: |\n'.length).replace(/^ {10}/gm, '');
  const run = () => {
    fs.rmSync(ghLog, { force: true });
    const r = spawnSync('bash', ['-e', '-c', script], {
      cwd: root,
      env: { ...process.env, RUNNER_TEMP: root, GITHUB_REPOSITORY: 'acme/shop', PR: '7' },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return fs.readFileSync(ghLog, 'utf8');
  };
  fs.rmSync(path.join(bin, 'existing'), { force: true });
  fs.writeFileSync(path.join(root, 'map-check.txt'), 'Home\n');
  assert.match(run(), /^pr comment 7 --repo acme\/shop --body-file/m);
  const body = fs.readFileSync(path.join(root, 'lynkeus-comment.md'), 'utf8');
  assert.match(body, /^<!-- lynkeus results -->\n### lynkeus did not finish/);
  assert.match(body, /<summary>Screens this diff reaches<\/summary>\n\n```\nHome\n```\n<\/details>/);
  fs.writeFileSync(path.join(bin, 'existing'), '41\n');
  assert.match(run(), /api --method PATCH repos\/acme\/shop\/issues\/comments\/41 -F body=@/);
});

test('the comment names each failure with its step, picture and report, and pings nobody', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-comment-'));
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ schema: 1, target: 'fastsim-ios' }));
  const step = { step: 'app.see Hi @team | now', status: 'failed', error: 'no <b> here\nsecond line', screenshot: 'pay/01-failed.avif' };
  fs.writeFileSync(
    path.join(dir, 'cases.jsonl'),
    [
      { id: 'pay', title: 'Pay @owner | card', result: 'failed', steps: [step] },
      { id: 'home', result: 'passed', steps: [] },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n'),
  );
  const text = commentOf({ lanes: [{ dir, report: 'https://lynkeus.io/r/abc' }], picked: '2 of 9 case files.' });
  assert.match(text, /^<!-- lynkeus results -->\n### lynkeus: 1\/2 cases passed, 1 failed/);
  assert.match(text, /\[`pay`\]\(https:\/\/lynkeus\.io\/r\/abc\/#pay\)/);
  assert.match(text, /<img src="https:\/\/lynkeus\.io\/r\/abc\/files\/pay\/01-failed\.avif" width="120"/);
  assert.match(text, /fastsim-ios \| `app\.see Hi @team \\\| now`<br>`no <b> here`/);
  // Outside a code span, an @name would notify a person.
  assert.doesNotMatch(text.replace(/`[^`]*`/g, ''), /@[a-z]/i);
  const unpushed = commentOf({ lanes: [{ dir }], picked: 'x', artifact: true });
  assert.match(unpushed, /artifact holds each run/);
  assert.doesNotMatch(unpushed, /<img/);
});

test('an app that depends on lynkeus runs what it installed, an unpublished tarball too', () => {
  const { root, config } = repo();
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' }, devDependencies: { lynkeus: 'file:vendor/lynkeus-0.7.7-dev.tgz' } }),
  );
  registry.published = () => {
    throw new Error('npm is not asked');
  };
  try {
    const workflow = workflowOf(planCi(root, config) as Exclude<ReturnType<typeof planCi>, string>);
    assert.match(workflow, /run: npx --no-install lynkeus ci --affected/);
    assert.doesNotMatch(workflow, /npx --yes 'lynkeus/);
  } finally {
    registry.published = () => ({ matches: true });
  }
});

test('a pnpm project with no packageManager installs in CI with the pnpm that wrote its lockfile', () => {
  const { root } = repo();
  fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  assert.equal(ciInstall(root), 'npx --yes pnpm@9 install --frozen-lockfile');
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules', '.modules.yaml'), 'packageManager: pnpm@9.15.9\n');
  assert.equal(ciInstall(root), 'npx --yes pnpm@9.15.9 install --frozen-lockfile');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shop', packageManager: 'pnpm@10.1.0' }));
  assert.equal(ciInstall(root), 'corepack enable && pnpm install --frozen-lockfile');
});

test('ci setup does not write a workflow whose install the CI registry cannot serve, and asks that registry, not this machine’s', () => {
  const { top, root, config } = repo();
  const dev = '0.7.7-dev.20261128182530';
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'shop', dependencies: { 'lynkeus-agent': dev, 'lynkeus-headless': 'file:../h.tgz' } }),
  );
  const asked: string[] = [];
  registry.published = (range, o) => {
    asked.push(`${o?.name ?? 'lynkeus'}@${range} ${o?.registry}`);
    return { matches: false, latest: '0.7.6' };
  };
  const refused = setupCi(root, config, { write: true });
  assert.equal(refused.ok, false);
  assert.match(refused.lines[0]!, /would fail at install: https:\/\/registry\.npmjs\.org\/ has no lynkeus-agent@0\.7\.7-dev\.20261128182530, which/);
  assert.match(refused.lines.join('\n'), /runs lynkeus@\^0\.7\.6, the last release[\s\S]*not written/);
  assert.ok(!fs.existsSync(path.join(top, WORKFLOW)));
  assert.deepEqual(asked.sort(), [`lynkeus-agent@${dev} https://registry.npmjs.org/`, 'lynkeus@^0.7.7 https://registry.npmjs.org/']);
  assert.equal(setupCi(root, config, { write: true, force: true }).ok, true);
  fs.writeFileSync(path.join(top, '.npmrc'), 'node-linker=hoisted\nregistry=http://localhost:4873/\n');
  assert.match(setupCi(root, config).lines[0]!, /installs from http:\/\/localhost:4873\/, which CI cannot reach/);
  registry.published = () => ({ matches: true });
});
