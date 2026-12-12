import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { failureGif, GIF_FILE } from '../cases/failureGif.js';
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
  assert.match(workflow, /id: run\n {8}if: always\(\)\n {8}uses: actions\/upload-artifact@v4/);
  assert.match(workflow, /ARTIFACT: \$\{\{ steps\.run\.outputs\.artifact-url \}\}/);
  const run = (artifact = '') => {
    fs.rmSync(ghLog, { force: true });
    const r = spawnSync('bash', ['-e', '-c', script], {
      cwd: root,
      env: { ...process.env, RUNNER_TEMP: root, GITHUB_REPOSITORY: 'acme/shop', PR: '7', ARTIFACT: artifact },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return fs.readFileSync(ghLog, 'utf8');
  };
  fs.rmSync(path.join(bin, 'existing'), { force: true });
  assert.match(run(), /^pr comment 7 --repo acme\/shop --body-file/m);
  const body = fs.readFileSync(path.join(root, 'lynkeus-comment.md'), 'utf8');
  assert.match(body, /^<!-- lynkeus results -->\n### lynkeus did not finish/);
  fs.writeFileSync(path.join(bin, 'existing'), '41\n');
  assert.match(run(), /api --method PATCH repos\/acme\/shop\/issues\/comments\/41 -F body=@/);
  // The comment links the artifact's zip once it is uploaded, and the run's page without it.
  fs.mkdirSync(path.join(root, 'lynkeus-run'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'lynkeus-run', 'comment.md'),
    '<!-- lynkeus results -->\n· [Download this run (zip)](https://github.com/acme/shop/actions/runs/9) (report.html) · lynkeus\n',
  );
  run('https://github.com/acme/shop/actions/runs/9/artifacts/42');
  assert.match(
    fs.readFileSync(path.join(root, 'lynkeus-comment.md'), 'utf8'),
    /\[Download this run \(zip\)\]\(https:\/\/github\.com\/acme\/shop\/actions\/runs\/9\/artifacts\/42\) \(report\.html\)/,
  );
  run();
  assert.match(fs.readFileSync(path.join(root, 'lynkeus-comment.md'), 'utf8'), /actions\/runs\/9\) \(report\.html\)/);
});

const runDir = (cases: object[], target = 'fastsim-ios', pictures?: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-comment-'));
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ schema: 1, target }));
  fs.writeFileSync(path.join(dir, 'cases.jsonl'), cases.map((l) => JSON.stringify(l)).join('\n'));
  if (pictures) fs.writeFileSync(path.join(dir, 'pictures.json'), JSON.stringify(pictures));
  return dir;
};
const welcome = {
  id: 'sign-in',
  title: 'Signing in shows the welcome screen',
  file: 'cases/sign-in.md',
  result: 'failed',
  ms: 3200,
  diagnosis: ['"Your app, almost ready for launch!" is not on screen; "Your app is ready!" is (the text may have changed)'],
  evidence: { screen: 'Welcome\n    text "Your app is ready!"\n    button "Let\'s go!"' },
  steps: [
    { step: 'app.press #login-button', status: 'passed', ms: 300 },
    {
      step: 'app.see text: Your app, almost ready for launch!',
      status: 'failed',
      ms: 3000,
      error: 'not on screen: {"text":"Your app, almost ready for launch!"}',
      screenshot: 'sign-in/02.avif',
    },
  ],
};
const change = {
  files: ['app/i18n/en.ts'],
  strings: [{ file: 'app/i18n/en.ts', key: 'welcomeScreen.readyForLaunch', before: 'Your app, almost ready for launch!', after: 'Your app is ready!' }],
  ids: [],
  screens: ['Welcome'],
  ran: 1,
  total: 3,
  notRun: ['articles', 'demo'],
};

test('one failure is told whole: the change behind it, expected against on screen, the picture, the steps and what to do', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-root-'));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'sign-in.md'), '---\nid: sign-in\n---\nsteps:\n  - app.see: { text: "Your app, almost ready for launch!" }\n');
  const text = commentOf({
    lanes: [{ dir: runDir([welcome], 'fastsim-ios', { 'sign-in/02.avif': 'https://lynkeus.io/p/aa.avif' }), report: 'https://lynkeus.io/r/abc' }],
    change,
    root,
    artifactUrl: 'https://github.com/a/b/actions/runs/7',
  });
  assert.match(
    text,
    /^<!-- lynkeus results -->\n### ❌ 1 case broke: “Signing in shows the welcome screen”\n\nThis PR changed `welcomeScreen\.readyForLaunch` in `app\/i18n\/en\.ts`, and the case still checks the old text\./,
  );
  assert.match(text, /```diff\n- expected {3}"Your app, almost ready for launch!"\n\+ on screen {2}"Your app is ready!"\n```/);
  assert.match(text, /<img src="https:\/\/lynkeus\.io\/p\/aa\.avif" width="220"/);
  assert.match(text, /✓ 1 {2}press #login-button\n✗ 2 {2}see Your app, almost ready for launch! {3}\(waited 3\.0 s\)/);
  assert.match(text, /\*\*Is the new text intended\?\*\*\n- Yes → update line 5 of `cases\/sign-in\.md`/);
  assert.match(text, /- No → restore it in `app\/i18n\/en\.ts`\.\n```sh\nnpx lynkeus case run cases\/sign-in\.md --on fastsim:ios\n```/);
  assert.match(
    text,
    /\nRan 1 of 3 cases: only what checks the change · FastSim iOS · 3\.2 s · \[Report\]\(https:\/\/lynkeus\.io\/r\/abc\) · \[Download this run \(zip\)\]\(https:\/\/github\.com\/a\/b\/actions\/runs\/7\) \(report\.html, with the screen at each failure\) · lynkeus/,
  );
  assert.match(text, /<details><summary>2 not affected<\/summary>/);
  assert.doesNotMatch(text, /No screenshot/);
});

test('headless says why there is no picture and shows the screen as text instead; several failures are grouped by cause', () => {
  const one = commentOf({ lanes: [{ dir: runDir([welcome], 'headless') }], change });
  assert.match(one, /On screen at the failure \(Welcome\):\n```\ntext "Your app is ready!"\nbutton "Let's go!"\n```/);
  assert.match(one, /No screenshot: headless draws no screen\. Run on FastSim or a device to see it\./);
  assert.doesNotMatch(one, /<img/);
  const gone = (id: string) => ({
    id,
    file: `cases/${id}.md`,
    result: 'failed',
    steps: [{ step: 'app.press #login-button', status: 'failed', ms: 100, error: 'No element matches {"testId":"login-button"}' }],
  });
  const renamed = {
    ...change,
    ids: [{ id: 'login-button', file: 'app/Login.tsx' }],
    renamed: [{ from: 'login-button', to: 'sign-in-button', file: 'app/Login.tsx' }],
    ran: 3,
  };
  const several = commentOf({ lanes: [{ dir: runDir([welcome, gone('sign-out'), gone('demo-tabs')]) }], change: renamed });
  assert.match(several, /### ❌ 3 of 3 cases broke, from 2 changes\n\nChanged: `app\/i18n\/en\.ts` \(1 string\) → screen `Welcome` → 3 of 3 cases\./);
  assert.match(several, /\*\*2\. testID renamed: `#login-button → #sign-in-button` in `app\/Login\.tsx`\*\*/);
  assert.match(several, /\| `sign-out` \| step 1, `press #login-button` \|/);
  assert.match(several, /No screenshot here: the runs are not pushed/);
});

test('grouped failures show each screen side by side, one per target', () => {
  const text = commentOf({
    lanes: [
      { dir: runDir([welcome], 'fastsim-ios', { 'sign-in/02.avif': 'https://lynkeus.io/p/ios.avif' }), report: 'https://lynkeus.io/r/ios' },
      { dir: runDir([welcome], 'fastsim-android', { 'sign-in/02.avif': 'https://lynkeus.io/p/android.avif' }), report: 'https://lynkeus.io/r/android' },
    ],
    change,
  });
  assert.match(text, /\*\*1\. Copy changed: `welcomeScreen\.readyForLaunch` in `app\/i18n\/en\.ts`\*\*/);
  assert.match(
    text,
    /\| `sign-in` · FastSim iOS, step 2 \| `sign-in` · FastSim Android, step 2 \|\n\|---\|---\|\n\| <img src="https:\/\/lynkeus\.io\/p\/ios\.avif" width="200"[^|]*\| <img src="https:\/\/lynkeus\.io\/p\/android\.avif"/,
  );
  // A pushed run with no links (a private report, a service from before them) shows no picture rather than a broken one.
  const none = commentOf({ lanes: [{ dir: runDir([welcome]), report: 'https://lynkeus.io/r/abc' }], change });
  assert.doesNotMatch(none, /<img/);
});

test('a pass says what was reached in a sentence; titles and errors ping nobody', () => {
  const passed = commentOf({ lanes: [{ dir: runDir([{ id: 'a', result: 'passed', steps: [], ms: 900 }], 'headless') }], change });
  assert.match(passed, /### ✅ 1 affected case passes\n\nYour change reaches `Welcome`; the cases that check it ran and passed\.\n/);
  const loud = commentOf({
    lanes: [
      {
        dir: runDir([
          {
            id: 'pay',
            title: 'Pay @owner <b>',
            file: 'c.md',
            result: 'failed',
            steps: [{ step: 'app.see Hi @team | now', status: 'failed', ms: 1, error: 'no <b> @here' }],
          },
        ]),
      },
    ],
    picked: '2 of 9 case files.',
  });
  assert.doesNotMatch(loud.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, ''), /@[a-z]|<b>/i);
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
  // A pre-release missing from the registry is expected, and said so: never "publish it first".
  assert.match(refused.lines[0]!, /that is a pre-release of Lynkeus[^;]*, as expected for a pre-release/);
  assert.doesNotMatch(refused.lines.join('\n'), /[Pp]ublish it first/);
  assert.match(refused.lines.join('\n'), /runs lynkeus@0\.7\.7-dev\.20261128182530, the same build[\s\S]*not written/);
  assert.ok(!fs.existsSync(path.join(top, WORKFLOW)));
  assert.deepEqual(asked.sort(), [`lynkeus-agent@${dev} https://registry.npmjs.org/`, `lynkeus@${dev} https://registry.npmjs.org/`]);
  assert.equal(setupCi(root, config, { write: true, force: true }).ok, true);
  // Forced, the workflow runs the CLI build the agent is.
  assert.match(fs.readFileSync(path.join(top, WORKFLOW), 'utf8'), new RegExp(`'lynkeus@${dev.replaceAll('.', '\\.')}'`));
  assert.doesNotMatch(fs.readFileSync(path.join(top, WORKFLOW), 'utf8'), /lynkeus@\^0\.7\.6/);
  fs.writeFileSync(path.join(top, '.npmrc'), 'node-linker=hoisted\nregistry=http://localhost:4873/\n');
  assert.match(setupCi(root, config).lines[0]!, /installs from http:\/\/localhost:4873\/, which CI cannot reach/);
  registry.published = () => ({ matches: true });
});

test('the seconds before a failure become a GIF within its cap, shown in the comment unless the plan did not keep it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-gif-'));
  const film = path.join(dir, 'video.mp4');
  fs.writeFileSync(film, '');
  const tried: string[][] = [];
  const gif = failureGif(
    film,
    9,
    (args) => {
      tried.push(args);
      fs.writeFileSync(args.at(-1)!, Buffer.alloc(tried.length < 2 ? 3000 : 900));
    },
    1000,
  );
  assert.equal(gif, path.join(dir, GIF_FILE));
  assert.equal(tried.length, 2);
  assert.deepEqual(tried[0]!.slice(0, 4), ['-ss', '5.00', '-t', '4.50']);
  assert.equal(
    failureGif(film, 9, (args) => fs.writeFileSync(args.at(-1)!, Buffer.alloc(5000)), 1000),
    undefined,
  );
  assert.ok(!fs.existsSync(path.join(dir, GIF_FILE)));

  const run = runDir([{ ...welcome, gif: 'sign-in/before-failure.gif' }], 'fastsim-ios', { 'sign-in/before-failure.gif': 'https://lynkeus.io/p/bf.gif' });
  const shown = commentOf({ lanes: [{ dir: run, report: 'https://lynkeus.io/r/abc' }], change });
  assert.match(shown, /<summary>Watch the failure \(4 s before it\)<\/summary>\n\n<img src="https:\/\/lynkeus\.io\/p\/bf\.gif"/);
  fs.writeFileSync(path.join(run, 'not-kept.json'), JSON.stringify(['sign-in/before-failure.gif']));
  fs.rmSync(path.join(run, 'pictures.json'));
  const free = commentOf({ lanes: [{ dir: run, report: 'https://lynkeus.io/r/abc' }], change });
  assert.doesNotMatch(free, /before-failure/);
  assert.match(free, /A GIF of the seconds before it is not kept on this plan \(see the plans at https:\/\/lynkeus\.io\/pricing\)\./);
});

test('a failing step is shown beside how it looked on the base branch, and a macro that stops several is named', () => {
  const at = runDir([{ ...welcome, steps: [welcome.steps[0], { ...welcome.steps[1], baseScreenshot: 'sign-in/base-2.avif' }] }], 'fastsim-ios', {
    'sign-in/02.avif': 'https://lynkeus.io/p/now.avif',
    'sign-in/base-2.avif': 'https://lynkeus.io/p/base.avif',
  });
  const text = commentOf({ lanes: [{ dir: at, report: 'https://lynkeus.io/r/abc' }], change });
  assert.match(
    text,
    /\| Base branch \(passed\) \| This PR \(failed at step 2\) \|\n\|---\|---\|\n\| <img src="https:\/\/lynkeus\.io\/p\/base\.avif" width="220" alt="base branch"> \| <img src="https:\/\/lynkeus\.io\/p\/now\.avif"/,
  );
  const stopped = (id: string) => ({
    id,
    file: `cases/${id}.md`,
    result: 'failed',
    steps: [{ step: 'app.signIn', status: 'failed', ms: 1, error: 'No element matches {"testId":"login-button"}' }],
  });
  const ids = [{ id: 'login-button', file: 'app/Login.tsx' }];
  const both = commentOf({ lanes: [{ dir: runDir([stopped('a'), stopped('b')]) }], change: { ...change, ids, macros: ['app.signIn'] } });
  assert.match(both, /One fix covers both: the `app\.signIn` macro in lynkeus\.config\.json\./);
});

test('base frames are kept from passing cases and put beside the same failed step', async () => {
  const { attachBaseFrame, keepFrames } = await import('../cases/baseFrames.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-base-'));
  const shot = path.join(dir, 's.avif');
  fs.writeFileSync(shot, 'img');
  keepFrames(path.join(dir, 'base'), 'fastsim-ios', { id: 'x', result: 'passed', steps: [{ step: 'app.see A', status: 'passed', ms: 1, screenshot: shot }] });
  const failing = (step: string) => [{ step, status: 'failed' as const, ms: 1, baseScreenshot: undefined as string | undefined }];
  const same = failing('app.see A');
  attachBaseFrame(path.join(dir, 'base'), 'fastsim-ios', { id: 'x', result: 'failed', steps: same }, path.join(dir, 'run', 'x'));
  assert.equal(same[0]!.baseScreenshot, path.join(dir, 'run', 'x', 'base-1.avif'));
  const edited = failing('app.see B');
  attachBaseFrame(path.join(dir, 'base'), 'fastsim-ios', { id: 'x', result: 'failed', steps: edited }, path.join(dir, 'run', 'x'));
  assert.equal(edited[0]!.baseScreenshot, undefined);
});

test('ci setup --base-frames also runs the default branch, keeping its frames, and comments only on pull requests', () => {
  const { top, root, config } = repo('', { cases: { targets: ['fastsim:ios'] } });
  assert.equal(setupCi(root, config, { write: true, baseFrames: true }).ok, true);
  const workflow = fs.readFileSync(path.join(top, WORKFLOW), 'utf8');
  assert.match(workflow, /pull_request:\n {2}push:\n {4}branches: \[main\]/);
  assert.match(workflow, /path: \|\n {12}\.lynkeus\/seen\n {12}\.lynkeus\/base-frames\n {12}\.lynkeus\/events-baseline\.json/);
  assert.match(workflow, /if \[ "\$GITHUB_EVENT_NAME" = push \]; then .* ci --keep-base-frames\n {10}else .* ci --affected/);
  assert.match(workflow, /if: always\(\) && github\.event_name == 'pull_request'/);
});

test('a headless-only plan promises no picture', () => {
  const { root, config } = repo('', { cases: { targets: ['headless'] }, report: { push: { ci: true } } });
  const said = setupCi(root, config).lines.join('\n');
  assert.match(said, /reports: pushed, so the comment links each failed case\n/);
  assert.match(said, /headless draws no screen: the comment carries no picture/);
});

test('a run that stopped says so, and claims nothing passed', () => {
  const dir = runDir([]);
  fs.writeFileSync(path.join(dir, 'progress.ndjson'), JSON.stringify({ type: 'run-end', stopped: 'the host on port 8123 exited (1)' }));
  const text = commentOf({ lanes: [{ dir }], change: { files: ['a.ts'], strings: [], ids: [], screens: ['Welcome'], ran: 1, total: 3 } as never });
  assert.match(text, /### ⚪ No case ran\n\nThe run could not finish: the host on port 8123 exited \(1\)\. The job log says why\./);
  assert.doesNotMatch(text, /ran and passed/);
});

test('status says a workflow that lacks a secret the job needs now', () => {
  const { root, config } = repo('', { cases: { targets: ['headless'] } });
  assert.ok(setupCi(root, config, { write: true }).ok);
  assert.equal(ciCheck(root, { offline: true, config }).ok, true);
  const said = ciCheck(root, { offline: true, config: { ...config, report: { push: { ci: true } } } });
  assert.equal(said.ok, false);
  assert.match(said.what, /does not pass LYNKEUS_REPORTS_KEY/);
});

test('on screen is the text the changed string became, when the screen shows it, not the nearest text the run guessed', () => {
  const errorCase = {
    id: 'books-error',
    title: 'A failed request shows the error state',
    file: 'cases/books-error.md',
    result: 'failed',
    ms: 3100,
    diagnosis: ['"Could not load books" is not on screen; "Books" is (the text may have changed)'],
    evidence: { screen: 'Books\n    text "Books"\n    view #error-state\n      text "Books are unavailable"\n      button "Try again"' },
    steps: [{ step: 'app.see Could not load books', status: 'failed', ms: 3000, error: 'not on screen: {"text":"Could not load books"}' }],
  };
  const changed = {
    ...change,
    strings: [{ file: 'src/strings.ts', key: 'books.errorTitle', before: 'Could not load books', after: 'Books are unavailable' }],
    screens: ['Books'],
  };
  const text = commentOf({ lanes: [{ dir: runDir([errorCase], 'headless') }], change: changed });
  assert.match(text, /```diff\n- expected {3}"Could not load books"\n\+ on screen {2}"Books are unavailable"\n```/);
});

test('the time estimate leaves out runs that kept frames or film, and says which runs it comes from', async () => {
  const { Flakes } = await import('../cases/flakes.js');
  const { root, config } = repo('', { cases: { targets: ['headless'] } });
  const ledger = new Flakes(path.join(root, '.lynkeus', 'flakes.headless.json'));
  const passed = (ms: number) => ({ id: 'home', file: 'home.md', result: 'passed' as const, ms, steps: [] });
  ledger.note(passed(4000), new Date('2026-11-28T10:00:00Z'));
  // An evidence run after it: frames and a film, nine times as slow.
  ledger.note(passed(36000), new Date('2026-11-29T10:00:00Z'), undefined, { evidence: true });
  ledger.save();
  const said = setupCi(root, config).lines.join('\n');
  assert.match(
    said,
    /all 1 cases about 2 s on 2 hosts \(from the last passing run of 1 of them on this machine, 2026-11-28, leaving out runs that kept frames or film;/,
  );
  // Hosts side by side share the backend: the estimate says it divides by hosts only if the backend keeps up.
  assert.match(said, /it assumes the backend keeps up with 2 apps at once: a development server often serves about 2 .* time `--jobs 1` and `--jobs 2`/);
});

test('the time estimate counts only the cases whose targets include the CI target', async () => {
  const { Flakes } = await import('../cases/flakes.js');
  const { root, config } = repo('', { cases: { targets: ['headless'] } });
  fs.writeFileSync(path.join(root, 'cases', 'camera.md'), '---\nid: camera\ntargets: [ios, android]\n---\nsteps:\n  - app.press: "#x"\n');
  const ledger = new Flakes(path.join(root, '.lynkeus', 'flakes.headless.json'));
  const passed = (id: string, ms: number) => ({ id, file: `${id}.md`, result: 'passed' as const, ms, steps: [] });
  ledger.note(passed('home', 4000), new Date('2026-11-28T10:00:00Z'));
  // Timed on a device once, with the plain ledger: not a headless case.
  const plain = new Flakes(path.join(root, '.lynkeus', 'flakes.json'));
  plain.note(passed('camera', 60000), new Date('2026-11-28T10:00:00Z'));
  plain.save();
  ledger.save();
  const said = setupCi(root, config).lines.join('\n');
  assert.match(said, /all 1 cases about 2 s on 2 hosts .*; 1 more are not run in CI \(their targets: name no CI target\)/);
});

test('ci setup warns that a headless job would fail every case when no case ever passed on headless here', async () => {
  const { Flakes } = await import('../cases/flakes.js');
  const { root, config } = repo('', {});
  const ledger = new Flakes(path.join(root, '.lynkeus', 'flakes.json'));
  ledger.note(
    { id: 'home', file: 'home.md', result: 'failed', ms: 9000, steps: [{ step: 'app.see #home', status: 'failed', ms: 9000, error: 'x' }] },
    new Date(),
    undefined,
    { where: 'host:ios' },
  );
  ledger.save();
  assert.match(
    setupCi(root, config).lines[0]!,
    /^⚠ no case has passed on headless for this app \(1 failed, in the flake ledgers and the runs under \.lynkeus\/runs\): a CI job there would fail every case/,
  );
  // A pass another run kept in its own folder (`--out .lynkeus/runs/<name>`, a target's folder of an --on run) counts.
  const run = path.join(root, '.lynkeus', 'runs', 'nightly', 'headless');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'run.json'), JSON.stringify({ schema: 1, startedAt: '2026-12-01T00:00:00Z', target: 'headless' }));
  fs.writeFileSync(path.join(run, 'cases.jsonl'), `${JSON.stringify({ id: 'login', result: 'passed' })}\n`);
  assert.doesNotMatch(setupCi(root, config).lines.join('\n'), /no case has passed on headless/);
  fs.rmSync(path.join(root, '.lynkeus', 'runs'), { recursive: true });
  ledger.note({ id: 'home', file: 'home.md', result: 'passed', ms: 900, steps: [] }, new Date(), undefined, { where: 'host:ios' });
  ledger.save();
  assert.doesNotMatch(setupCi(root, config).lines.join('\n'), /no case has passed on headless/);
});

test('ci setup refuses a plan that would run nothing, and writes no workflow for it', () => {
  const { top, root, config } = repo('', { cases: { targets: ['ios', 'android'] } });
  const done = setupCi(root, config, { write: true });
  const said = done.lines.join('\n');
  assert.equal(done.ok, false);
  assert.match(
    said,
    /^per pull request: nothing: cases\.targets names only targets a CI job cannot start \(ios, android\); add headless or a FastSim target$/m,
  );
  assert.doesNotMatch(said, /rough time|on headless/);
  assert.match(said, /nothing written: a workflow would run no case$/);
  assert.equal(fs.existsSync(path.join(top, '.github', 'workflows', 'lynkeus.yml')), false);
});

test('the time estimate counts only passes on the CI target, and says how many cases never passed there', async () => {
  const { Flakes } = await import('../cases/flakes.js');
  const { root, config } = repo('', { cases: { targets: ['headless'] } });
  for (const id of ['a', 'b', 'c']) fs.writeFileSync(path.join(root, 'cases', `${id}.md`), `---\nid: ${id}\n---\nsteps:\n  - app.press: "#x"\n`);
  const plain = new Flakes(path.join(root, '.lynkeus', 'flakes.json'));
  const ran = (id: string, result: 'passed' | 'failed', ms: number, where: string) =>
    plain.note({ id, file: `${id}.md`, result, ms, steps: [] }, new Date('2026-12-01T10:00:00Z'), undefined, { where });
  // One signed-out case passes on headless in a second; the others fail there early, and pass on the Simulator.
  ran('home', 'passed', 1000, 'host:ios');
  for (const id of ['a', 'b', 'c']) {
    ran(id, 'failed', 300, 'host:ios');
    ran(id, 'passed', 30000, 'ios');
  }
  plain.save();
  const said = setupCi(root, config).lines.join('\n');
  assert.match(said, /^⚠ only 1 of 4 cases have passed on headless on this machine: as they stand, a CI job there would fail the others/m);
  assert.match(
    said,
    /1 of 4 cases about 1 s on 2 hosts \(from the last passing run of 1 of them .*\); the other 3 have not passed on these targets here, so the estimate leaves them out/,
  );
});
