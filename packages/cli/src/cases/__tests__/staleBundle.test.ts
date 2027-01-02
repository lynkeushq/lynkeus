import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  type Bundle,
  fastsimBundleDir,
  fastsimBundler,
  freshBundle,
  rebundleCommand,
  staleBundle,
  staleDeviceJs,
  staleJsWarning,
  withBundleLock,
} from '../staleBundle.js';

const at = (file: string, seconds: number, body = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  fs.utimesSync(file, seconds, seconds);
};

const project = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-bundle-'));
  at(path.join(root, 'app', 'screens', 'Home.tsx'), 1000);
  at(path.join(root, '.lynkeus', 'fastsim-ios', 'app.hbc'), 2000);
  return root;
};

test('the bundle folder is read from a fastsim-run host command, quoted or not', () => {
  assert.equal(fastsimBundleDir('/kit/bin/fastsim-run .lynkeus/b {port}', '/app'), '/app/.lynkeus/b');
  assert.equal(fastsimBundleDir('"/k it/bin/fastsim-run" "/a b/c" {port}', '/app'), '/a b/c');
  assert.equal(fastsimBundleDir('lynkeus headless start', '/app'), undefined);
  assert.equal(fastsimBundleDir('$KIT/bin/fastsim-run $BUNDLE {port}', '/app'), undefined);
});

const RUN = 'fastsim-run .lynkeus/fastsim-ios {port}';

test('a bundle newer than every source says nothing', () => {
  const root = project();
  assert.equal(staleBundle(RUN, root), undefined);
});

test('a source changed after the bundle names the file', () => {
  const root = project();
  at(path.join(root, 'app', 'screens', 'Login.tsx'), 3000);
  const stale = staleBundle(RUN, root);
  assert.equal(stale?.newest, path.join('app', 'screens', 'Login.tsx'));
  assert.equal(stale?.app, root);
  assert.equal(stale?.platform, 'ios');
});

test('dependencies, native projects, tests and the cases folder do not count', () => {
  const root = project();
  at(path.join(root, 'node_modules', 'x', 'index.js'), 3000);
  at(path.join(root, 'ios', 'Pods', 'a.json'), 3000);
  at(path.join(root, 'app', 'Home.test.tsx'), 3000);
  at(path.join(root, 'cases', 'fixtures.mjs'), 3000);
  assert.equal(staleBundle(RUN, root, [path.join(root, 'cases')]), undefined);
});

test('the app and platform fastsim-bundle recorded are the ones checked', () => {
  const root = project();
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-app-'));
  at(path.join(app, 'index.js'), 3000);
  fs.writeFileSync(path.join(root, '.lynkeus', 'fastsim-ios', 'bundle.json'), JSON.stringify({ app, platform: 'android' }));
  const stale = staleBundle(RUN, root);
  assert.equal(stale?.newest, 'index.js');
  assert.equal(stale?.app, app);
  assert.equal(stale?.platform, 'android');
});

test('an older bundle with no bundle.json takes its platform from host.args', () => {
  const root = project();
  fs.writeFileSync(path.join(root, '.lynkeus', 'fastsim-ios', 'host.args'), '--bundle app.hbc --platform android\n');
  at(path.join(root, 'index.js'), 3000);
  assert.equal(staleBundle(RUN, root)?.platform, 'android');
});

const kit = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-kit-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  for (const name of ['fastsim-run', 'fastsim-bundle']) fs.writeFileSync(path.join(dir, 'bin', name), '#!/bin/sh\n', { mode: 0o755 });
  return dir;
};

test("the bundler is the fastsim-bundle beside the command's fastsim-run, or on the PATH for a bare one", () => {
  const k = kit();
  assert.equal(fastsimBundler(`${k}/bin/fastsim-run b {port}`, '/app', ''), path.join(k, 'bin', 'fastsim-bundle'));
  assert.equal(fastsimBundler(`"${k}/bin/fastsim-run" "b c" {port}`, '/app', ''), path.join(k, 'bin', 'fastsim-bundle'));
  assert.equal(fastsimBundler('fastsim-run b {port}', '/app', path.join(k, 'bin')), path.join(k, 'bin', 'fastsim-bundle'));
  assert.equal(fastsimBundler('fastsim-run b {port}', '/app', ''), undefined);
  assert.equal(fastsimBundler('/nowhere/bin/fastsim-run b {port}', '/app', ''), undefined);
  assert.equal(fastsimBundler('$KIT/bin/fastsim-run b {port}', '/app', ''), undefined);
});

test('the command to bundle again is quoted for a shell', () => {
  assert.equal(
    rebundleCommand({ bundle: '/a b/out', app: '/app', platform: 'android' }, '/kit/bin/fastsim-bundle'),
    "/kit/bin/fastsim-bundle /app '/a b/out' android",
  );
  assert.match(rebundleCommand({ bundle: '/out', app: '/app', platform: 'ios' }, undefined), /^<FastSim folder>\/bin\/fastsim-bundle \/app \/out ios$/);
});

test('a current bundle runs as it is, without bundling', async () => {
  const root = project();
  let called = false;
  const bundle: Bundle = async () => {
    called = true;
    return { code: 0, output: '' };
  };
  assert.deepEqual(await freshBundle(RUN, root, { bundle }), { ok: true });
  assert.equal(called, false);
});

test('a stale bundle is bundled again with the kit, for the recorded app and platform, and the run goes on', async () => {
  const root = project();
  const k = kit();
  at(path.join(root, 'app', 'screens', 'Login.tsx'), 3000);
  const lines: string[] = [];
  const seen: { bundler: string; args: string[]; cwd: string }[] = [];
  const bundle: Bundle = async (bundler, args, o) => {
    seen.push({ bundler, args, cwd: o.cwd });
    fs.utimesSync(path.join(root, '.lynkeus', 'fastsim-ios', 'app.hbc'), 4000, 4000);
    return { code: 0, output: 'bundled' };
  };
  const fresh = await freshBundle(`${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`, root, { bundle, log: (l) => lines.push(l) });
  assert.equal(fresh.ok, true);
  assert.match(fresh.ok ? (fresh.note ?? '') : '', /bundled .*fastsim-ios again in .* s: it was older than app\/screens\/Login\.tsx/);
  assert.deepEqual(seen, [{ bundler: path.join(k, 'bin', 'fastsim-bundle'), args: [root, path.join(root, '.lynkeus', 'fastsim-ios'), 'ios'], cwd: root }]);
  assert.match(lines[0] ?? '', /older than app\/screens\/Login\.tsx; bundling it again: .*fastsim-bundle/);
});

test('a stale bundle with no fastsim-bundle at hand refuses the run and gives the command', async () => {
  const root = project();
  at(path.join(root, 'index.js'), 3000);
  const fresh = await freshBundle('/nowhere/bin/fastsim-run .lynkeus/fastsim-ios {port}', root, { envPath: '' });
  assert.equal(fresh.ok, false);
  const text = fresh.ok ? '' : fresh.text;
  assert.match(text, /older than index\.js/);
  assert.match(text, new RegExp(`<FastSim folder>/bin/fastsim-bundle ${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} .*fastsim-ios ios`));
});

test('a bundling that fails refuses the run with its output and the command', async () => {
  const root = project();
  const k = kit();
  at(path.join(root, 'index.js'), 3000);
  const bundle: Bundle = async () => ({ code: 1, output: 'react-native bundle failed; its output is in out/bundle.log\n' });
  const fresh = await freshBundle(`${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`, root, { bundle });
  assert.equal(fresh.ok, false);
  const text = fresh.ok ? '' : fresh.text;
  assert.match(text, /bundling it again failed \(exit 1\)/);
  assert.match(text, /fastsim-bundle /);
  assert.match(text, /react-native bundle failed/);
});

test('a bundle still older after bundling is refused, not run', async () => {
  const root = project();
  const k = kit();
  at(path.join(root, 'index.js'), 3000);
  const bundle: Bundle = async () => ({ code: 0, output: '' });
  const fresh = await freshBundle(`${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`, root, { bundle });
  assert.equal(fresh.ok, false);
  assert.match(fresh.ok ? '' : fresh.text, /still older than index\.js/);
});

test('the real bundler runs and its exit code decides', async () => {
  const root = project();
  const k = kit();
  at(path.join(root, 'index.js'), 3000);
  fs.writeFileSync(path.join(k, 'bin', 'fastsim-bundle'), `#!/bin/sh\ntouch "$2/app.hbc"\necho "bundled $1 for $3"\n`, { mode: 0o755 });
  const fresh = await freshBundle(`${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`, root);
  assert.equal(fresh.ok, true, fresh.ok ? '' : fresh.text);
  fs.writeFileSync(path.join(k, 'bin', 'fastsim-bundle'), '#!/bin/sh\necho "no node_modules" >&2\nexit 2\n', { mode: 0o755 });
  at(path.join(root, 'index.js'), Date.now() / 1000 + 5, '// edited');
  const failed = await freshBundle(`${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`, root);
  assert.match(failed.ok ? '' : failed.text, /exit 2[\s\S]*no node_modules/);
});

const app = (files: Record<string, string>, bundledAt = 2000) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-inputs-'));
  for (const [file, body] of Object.entries(files)) at(path.join(root, file), 1000, body);
  fs.mkdirSync(path.join(root, 'node_modules', 'react-native'), { recursive: true });
  at(path.join(root, '.lynkeus', 'fastsim-ios', 'app.hbc'), bundledAt);
  return root;
};

test('only what the bundle is made from counts, by content: lynkeus.config.json, a file nothing imports and a touch do not', () => {
  const root = app({
    'package.json': '{"main":"index.tsx"}',
    'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./app/*"] } } }',
    'index.tsx': "import { AppRegistry } from 'react-native'\nimport App from './app/App'\n",
    'app/App.tsx': "import {\n  Home, // the first screen's\n} from '@/screens/Home'\nconst logo = require('./logo.png')\n",
    'app/screens/Home.tsx': 'export const Home = 1\n',
    'app/logo.png': 'png',
    'app/utils/crashReporting.ts': 'export const report = 1\n',
    'lynkeus.config.json': '{}',
  });
  assert.equal(staleBundle(RUN, root), undefined);
  assert.ok(fs.existsSync(path.join(root, '.lynkeus', 'fastsim-ios', 'inputs.json')));
  at(path.join(root, 'lynkeus.config.json'), 3000, '{"cases":{}}');
  at(path.join(root, 'app', 'utils', 'crashReporting.ts'), 3000, 'export const report = 2\n');
  at(path.join(root, 'app', 'screens', 'Home.tsx'), 3000, 'export const Home = 1\n');
  assert.equal(staleBundle(RUN, root), undefined);
  at(path.join(root, 'app', 'logo.png'), 3000, 'png2');
  assert.equal(staleBundle(RUN, root)?.newest, path.join('app', 'logo.png'));
  at(path.join(root, 'app', 'logo.png'), 3000, 'png');
  at(path.join(root, 'app', 'screens', 'Home.tsx'), 3000, 'export const Home = 2\n');
  assert.equal(staleBundle(RUN, root)?.newest, path.join('app', 'screens', 'Home.tsx'));
});

test('a bundle with no kept inputs is judged by its inputs’ dates, and a dependency or app config is an input', () => {
  const root = app({ 'index.js': "import './App'\n", 'App.js': '', 'unused.js': '', 'package.json': '{}' });
  at(path.join(root, 'unused.js'), 3000, 'x');
  assert.equal(staleBundle(RUN, root), undefined);
  at(path.join(root, 'app.json'), 3000, '{"expo":{"name":"b"}}');
  assert.equal(staleBundle(RUN, root)?.newest, 'app.json');
});

test('a new route in an Expo Router app and a platform file beside an input make the bundle stale', () => {
  const root = app({ 'package.json': '{"main":"expo-router/entry"}', 'app/index.tsx': "import { B } from '../components/B'\n", 'components/B.tsx': '' });
  fs.mkdirSync(path.join(root, 'node_modules', 'expo-router'));
  assert.equal(staleBundle(RUN, root), undefined);
  at(path.join(root, 'app', 'settings.tsx'), 3000);
  assert.equal(staleBundle(RUN, root)?.newest, path.join('app', 'settings.tsx'));
  fs.rmSync(path.join(root, 'app', 'settings.tsx'));
  assert.equal(staleBundle(RUN, root), undefined);
  at(path.join(root, 'components', 'B.ios.tsx'), 3000);
  fs.utimesSync(path.join(root, 'components'), 3000, 3000);
  assert.equal(staleBundle(RUN, root)?.newest, path.join('components', 'B.ios.tsx'));
});

test('an import that is neither a file nor a package (a Babel alias) falls back to dates; a source map beside the bundle lists the inputs', () => {
  const root = app({ 'index.js': "import x from 'components/X'\n", 'components/X.js': '', 'other.js': '' });
  at(path.join(root, 'other.js'), 3000, 'x');
  assert.equal(staleBundle(RUN, root)?.newest, 'other.js');
  fs.writeFileSync(
    path.join(root, '.lynkeus', 'fastsim-ios', 'app.js.map'),
    JSON.stringify({
      sources: [path.join(root, 'index.js'), path.join(root, 'components', 'X.js'), path.join(root, 'node_modules', 'react-native', 'index.js')],
    }),
  );
  assert.equal(staleBundle(RUN, root), undefined);
  at(path.join(root, 'components', 'X.js'), 3000, 'y');
  assert.equal(staleBundle(RUN, root)?.newest, path.join('components', 'X.js'));
});

test('a URL imported inside a string (a WebView page) is no input and does not stop the walk', () => {
  const root = app({
    'index.js': "import './App'\n",
    'App.js': 'const html = `<script type="module">import \'https://cdn.example.com/widget.js\';</script>`\n',
    'other.js': '',
  });
  at(path.join(root, 'other.js'), 3000, 'x');
  assert.equal(staleBundle(RUN, root), undefined);
  assert.ok(fs.existsSync(path.join(root, '.lynkeus', 'fastsim-ios', 'inputs.json')));
});

test('when dates decide, root files of tools no bundle reads (jest, eslint, a danger file) do not make it old; the bundler’s own still do', () => {
  const root = app({ 'index.js': "import x from 'components/X'\n", 'components/X.js': '' });
  for (const file of ['jest.config.js', 'jest.setup.js', 'react-native.config.js', 'dangerfile.js', 'eslint.config.mjs']) at(path.join(root, file), 3000, 'x');
  assert.equal(staleBundle(RUN, root), undefined);
  at(path.join(root, 'babel.config.js'), 3000, 'x');
  assert.equal(staleBundle(RUN, root)?.newest, 'babel.config.js');
});

test('a bundle folder with no bundle yet is made with the kit, for the platform the kit draws, and the run goes on', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-missing-'));
  at(path.join(root, 'index.js'), 1000, '');
  const k = kit();
  fs.mkdirSync(path.join(k, 'share'));
  fs.writeFileSync(path.join(k, 'share', 'platform'), 'android\n');
  const lines: string[] = [];
  const seen: string[][] = [];
  const bundle: Bundle = async (_bundler, args) => {
    seen.push(args);
    at(path.join(args[1]!, 'app.hbc'), Date.now() / 1000);
    return { code: 0, output: '' };
  };
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-android {port}`;
  const fresh = await freshBundle(command, root, { bundle, log: (l) => lines.push(l) });
  assert.equal(fresh.ok, true, fresh.ok ? '' : fresh.text);
  assert.deepEqual(seen, [[root, path.join(root, '.lynkeus', 'fastsim-android'), 'android']]);
  assert.match(lines[0] ?? '', /there is no FastSim bundle at .*fastsim-android yet; making it for android: .*fastsim-bundle/);
  assert.match(fresh.ok ? (fresh.note ?? '') : '', /made the android FastSim bundle at .*fastsim-android in .* s: there was none/);
  // Made now, it runs as it is next time.
  assert.deepEqual(await freshBundle(command, root, { bundle }), { ok: true });
  assert.equal(seen.length, 1);
});

test('a bundle folder with no bundle is left to a host command with no fastsim-bundle beside it; a bundler that leaves none or fails refuses the run', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-missing-'));
  assert.deepEqual(await freshBundle('/nowhere/bin/fastsim-run .lynkeus/fastsim-ios {port}', root, { envPath: '', platform: 'ios' }), { ok: true });
  const k = kit();
  const empty = await freshBundle(`${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`, root, { bundle: async () => ({ code: 0, output: '' }), platform: 'ios' });
  assert.match(empty.ok ? '' : empty.text, /left no app\.hbc there/);
  const failed = await freshBundle(`${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`, root, {
    bundle: async () => ({ code: 1, output: 'no node_modules' }),
    platform: 'ios',
  });
  assert.match(failed.ok ? '' : failed.text, /making it for ios failed \(exit 1\)[\s\S]*no node_modules/);
});

test('a stale bundle bundled again keeps the inputs it was made from, read before the bundler ran', async () => {
  const root = app({ 'index.js': "import './App'\n", 'App.js': 'a' });
  const k = kit();
  at(path.join(root, 'App.js'), 3000, 'b');
  const bundle: Bundle = async () => {
    fs.utimesSync(path.join(root, '.lynkeus', 'fastsim-ios', 'app.hbc'), 4000, 4000);
    // Edited while the bundler ran: the bundle may not have it.
    at(path.join(root, 'App.js'), 3500, 'c');
    return { code: 0, output: '' };
  };
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`;
  // Refused: the bundle may hold the file as it was before the edit.
  const fresh = await freshBundle(command, root, { bundle });
  assert.match(fresh.ok ? '' : fresh.text, /still older than App\.js[^\n]*change while bundling/);
  const kept = JSON.parse(fs.readFileSync(path.join(root, '.lynkeus', 'fastsim-ios', 'inputs.json'), 'utf8')) as {
    built: number;
    files: Record<string, string>;
  };
  assert.equal(kept.built, 4_000_000);
  assert.deepEqual(Object.keys(kept.files).sort(), ['App.js', 'index.js']);
  at(path.join(root, 'App.js'), 5000, 'c');
  assert.equal(staleBundle(command, root)?.newest, 'App.js');
});

// Seconds on this computer's clock; the app's ages are measured at NOW.
const NOW = 10_000;
const device = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-js-'));
  at(path.join(root, 'app', 'screens', 'Home.tsx'), 9_000);
  return root;
};

test('an app on a device whose bundle loaded after the last edit runs current code', () => {
  const root = device();
  assert.equal(staleDeviceJs(root, { loadedMs: 500_000 }, NOW * 1000), undefined);
});

test('an edit after the load with no Fast Refresh since is old code on the device, and the warning names the file', () => {
  const root = device();
  at(path.join(root, 'app', 'i18n', 'en.ts'), 9_900);
  const stale = staleDeviceJs(root, { loadedMs: 600_000 }, NOW * 1000);
  assert.deepEqual(stale, { newest: path.join('app', 'i18n', 'en.ts'), changedAgoS: 100, codeAgoS: 600, refreshed: false });
  assert.match(
    staleJsWarning(stale!, 'iPhone 17 Pro'),
    /^⚠ the app on iPhone 17 Pro runs JavaScript older than app\/i18n\/en\.ts \(changed 100 s ago; .*no Fast Refresh since\)/,
  );
});

test('a Fast Refresh after the edit makes the code current again', () => {
  const root = device();
  at(path.join(root, 'app', 'i18n', 'en.ts'), 9_900);
  assert.equal(staleDeviceJs(root, { loadedMs: 600_000, refreshedMs: 50_000 }, NOW * 1000), undefined);
});

test('root config files, the cases folder and tests do not make the code on a device old', () => {
  const root = device();
  for (const file of ['package.json', 'lynkeus.config.json', 'tsconfig.json', 'babel.config.js', 'metro.config.js']) at(path.join(root, file), 9_990);
  at(path.join(root, 'cases', 'sign-in.json'), 9_990);
  at(path.join(root, 'app', 'screens', 'Home.test.tsx'), 9_990);
  assert.equal(staleDeviceJs(root, { loadedMs: 500_000 }, NOW * 1000, [path.join(root, 'cases')]), undefined);
  // A JSON the app imports (translations) is code.
  at(path.join(root, 'app', 'i18n', 'es.json'), 9_990);
  assert.equal(staleDeviceJs(root, { loadedMs: 500_000 }, NOW * 1000)?.newest, path.join('app', 'i18n', 'es.json'));
});

test('a bundle with no Lynkeus token is bundled again with the project token in the bundler environment, or refused with why', async () => {
  const root = project();
  const k = kit();
  const bundleDir = path.join(root, '.lynkeus', 'fastsim-ios');
  fs.writeFileSync(path.join(bundleDir, 'app.hbc'), 'hermes bytes with no token');
  fs.utimesSync(path.join(bundleDir, 'app.hbc'), 2000, 2000);
  const { bundleToken } = await import('../staleBundle.js');
  assert.equal(bundleToken(bundleDir, 'tok-123'), 'missing');
  assert.equal(bundleToken(bundleDir, undefined), undefined);
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`;
  let env: NodeJS.ProcessEnv | undefined;
  const inlines: Bundle = async (_b, _a, o) => {
    env = o.env;
    fs.writeFileSync(path.join(bundleDir, 'app.hbc'), `hermes bytes ${o.env?.EXPO_PUBLIC_LYNKEUS_TOKEN}`);
    fs.utimesSync(path.join(bundleDir, 'app.hbc'), 4000, 4000);
    return { code: 0, output: '' };
  };
  const fresh = await freshBundle(command, root, { bundle: inlines, token: 'tok-123' });
  assert.equal(fresh.ok, true, fresh.ok ? '' : fresh.text);
  assert.match(fresh.ok ? (fresh.note ?? '') : '', /again in .* s: it carried no Lynkeus token/);
  assert.equal(env?.EXPO_PUBLIC_LYNKEUS_TOKEN, 'tok-123');
  assert.equal(bundleToken(bundleDir, 'tok-123'), 'present');
  // An entry that does not read the token: still none after bundling, and the run is refused with what to change.
  fs.writeFileSync(path.join(bundleDir, 'app.hbc'), 'no token');
  const ignores: Bundle = async () => {
    fs.utimesSync(path.join(bundleDir, 'app.hbc'), 5000, 5000);
    return { code: 0, output: '' };
  };
  const refused = await freshBundle(command, root, { bundle: ignores, token: 'tok-123' });
  assert.equal(refused.ok, false);
  assert.match(
    refused.ok ? '' : refused.text,
    /still carries no Lynkeus token after bundling it again .*auto\({ token: process\.env\.EXPO_PUBLIC_LYNKEUS_TOKEN }\)/,
  );
  // A kit whose host hands the agent its token needs none in the bundle.
  fs.mkdirSync(path.join(k, 'share'), { recursive: true });
  fs.writeFileSync(path.join(k, 'share', 'capabilities'), 'host-token\n');
  let called = false;
  const never: Bundle = async () => {
    called = true;
    return { code: 0, output: '' };
  };
  assert.deepEqual(await freshBundle(command, root, { bundle: never, token: 'tok-123' }), { ok: true });
  assert.equal(called, false);
});

test('a changed input with an older date is still a change: content decides, not dates', () => {
  const root = app({ 'index.js': "import './About'\n", 'About.js': 'export const text = 1\n', 'package.json': '{}' });
  assert.equal(staleBundle(RUN, root), undefined);
  at(path.join(root, 'About.js'), 500, 'export const text = 2\n');
  assert.equal(staleBundle(RUN, root)?.newest, 'About.js');
});

test('a gitignored copy the app reads, older than its tracked source and different, is named; one current or alike is not', async () => {
  const { staleGeneratedCopies, staleCopiesWarning } = await import('../staleBundle.js');
  const { execFileSync } = await import('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-generated-'));
  const write = (rel: string, text: string, at?: number) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
    if (at) fs.utimesSync(path.join(root, rel), at, at);
  };
  const now = Date.now() / 1000;
  write('.gitignore', 'dist\nnode_modules\n');
  write('assets/base/i18n/en.json', '{"posts.comments":"1 note"}', now);
  write('assets/base/i18n/es.json', '{"posts.comments":"1 comentario"}', now);
  write('dist/assets/i18n/en.json', '{"posts.comments":"1 comment"}', now - 600);
  write('dist/assets/i18n/es.json', '{"posts.comments":"1 comentario"}', now - 600);
  write('node_modules/x/i18n/en.json', '{}', now - 600);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  const stale = staleGeneratedCopies(root);
  assert.deepEqual(stale, [{ copy: 'dist/assets/i18n/en.json', source: 'assets/base/i18n/en.json' }]);
  assert.match(
    staleCopiesWarning(stale),
    /^⚠ dist\/assets\/i18n\/en\.json is older than assets\/base\/i18n\/en\.json, and differs from it: the app reads a copy a script made/,
  );
  write('dist/assets/i18n/en.json', '{"posts.comments":"1 note"}', now + 5);
  assert.deepEqual(staleGeneratedCopies(root), []);
});

test("a bundle lacking the config's API address is bundled again with build.env, Metro's cache cleared, and recorded", async () => {
  const root = project();
  const k = kit();
  const bundleDir = path.join(root, '.lynkeus', 'fastsim-ios');
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`;
  // Made by a bundler that saw no build.env: the app's own fallback address is inlined.
  fs.writeFileSync(path.join(bundleDir, 'app.hbc'), 'hermes bytes http://localhost:3000/api/mobile');
  fs.utimesSync(path.join(bundleDir, 'app.hbc'), 2000, 2000);
  fs.mkdirSync(path.join(bundleDir, '.metro-tmp', 'metro-cache'), { recursive: true });
  const configEnv = { API_URL: 'http://localhost:3006/api/mobile', APP_ENV: 'qa' };
  const lines: string[] = [];
  let env: NodeJS.ProcessEnv | undefined;
  let cacheLeft: boolean | undefined;
  const inlines: Bundle = async (_b, _a, o) => {
    env = o.env;
    cacheLeft = fs.existsSync(path.join(bundleDir, '.metro-tmp'));
    fs.writeFileSync(path.join(bundleDir, 'app.hbc'), `hermes bytes ${o.env?.API_URL}`);
    fs.utimesSync(path.join(bundleDir, 'app.hbc'), 4000, 4000);
    return { code: 0, output: '' };
  };
  const fresh = await freshBundle(command, root, { bundle: inlines, env: configEnv, apiEnv: 'API_URL', log: (l) => lines.push(l) });
  assert.equal(fresh.ok, true, fresh.ok ? '' : fresh.text);
  assert.match(lines[0] ?? '', /does not carry API_URL=http:\/\/localhost:3006\/api\/mobile, the address lynkeus\.config\.json gives/);
  assert.match(lines[0] ?? '', /bundling it again: API_URL=http:\/\/localhost:3006\/api\/mobile APP_ENV=qa .*fastsim-bundle/);
  assert.match(fresh.ok ? (fresh.note ?? '') : '', /again in .* s: its environment was not lynkeus\.config\.json's$/);
  assert.equal(env?.API_URL, 'http://localhost:3006/api/mobile');
  assert.equal(env?.APP_ENV, 'qa');
  assert.equal(cacheLeft, false);
  assert.ok(fs.existsSync(path.join(bundleDir, 'build-env.json')));
  // Made with this environment: it runs as it is.
  let called = false;
  const never: Bundle = async () => {
    called = true;
    return { code: 0, output: '' };
  };
  assert.deepEqual(await freshBundle(command, root, { bundle: never, env: configEnv, apiEnv: 'API_URL' }), { ok: true });
  assert.equal(called, false);
  // build.env changed since: bundled again, though its bytes still hold the address.
  const changed = await freshBundle(command, root, { bundle: inlines, env: { ...configEnv, APP_ENV: 'dev' }, apiEnv: 'API_URL' });
  assert.equal(changed.ok, true);
  assert.match(changed.ok ? (changed.note ?? '') : '', /its environment was not lynkeus\.config\.json's/);
});

test('this process environment does not beat build.env in the bundler, and the token is still added', async () => {
  const { bundleEnv } = await import('../staleBundle.js');
  const saved = process.env.API_URL;
  process.env.API_URL = 'http://localhost:3000/api/mobile';
  try {
    const env = bundleEnv('tok', { API_URL: 'http://localhost:3006/api/mobile' });
    assert.equal(env.API_URL, 'http://localhost:3006/api/mobile');
    assert.equal(env.LYNKEUS_TOKEN, process.env.LYNKEUS_TOKEN || 'tok');
    assert.equal(bundleEnv(undefined).API_URL, 'http://localhost:3000/api/mobile');
  } finally {
    if (saved === undefined) delete process.env.API_URL;
    else process.env.API_URL = saved;
  }
});

test('an app that does not inline the address is bundled once, said, and not again; with no API variable nothing is judged by bytes', async () => {
  const root = project();
  const k = kit();
  const bundleDir = path.join(root, '.lynkeus', 'fastsim-ios');
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`;
  fs.writeFileSync(path.join(bundleDir, 'app.hbc'), 'hermes bytes, address read from native config');
  fs.utimesSync(path.join(bundleDir, 'app.hbc'), 2000, 2000);
  let calls = 0;
  const ignores: Bundle = async () => {
    calls++;
    fs.utimesSync(path.join(bundleDir, 'app.hbc'), 4000 + calls, 4000 + calls);
    return { code: 0, output: '' };
  };
  // No variable the app reads its address from: the bytes cannot say, the bundle runs.
  assert.deepEqual(await freshBundle(command, root, { bundle: ignores, env: { API_URL: 'http://x:1' } }), { ok: true });
  assert.equal(calls, 0);
  const env = { API_URL: 'http://localhost:3006' };
  const fresh = await freshBundle(command, root, { bundle: ignores, env, apiEnv: 'API_URL' });
  assert.equal(fresh.ok, true);
  assert.match(fresh.ok ? (fresh.note ?? '') : '', /⚠ it still does not carry API_URL=http:\/\/localhost:3006: the app does not inline process\.env\.API_URL/);
  assert.deepEqual(await freshBundle(command, root, { bundle: ignores, env, apiEnv: 'API_URL' }), { ok: true });
  assert.equal(calls, 1);
});

test("a bundle with the config's environment and no fastsim-bundle at hand is refused with the variables in the command", async () => {
  const root = project();
  fs.writeFileSync(path.join(root, '.lynkeus', 'fastsim-ios', 'app.hbc'), 'old address');
  fs.utimesSync(path.join(root, '.lynkeus', 'fastsim-ios', 'app.hbc'), 2000, 2000);
  const refused = await freshBundle(RUN, root, { envPath: '', env: { API_URL: 'http://localhost:3006/a b' }, apiEnv: 'API_URL' });
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? '' : refused.text, /\n {2}API_URL='http:\/\/localhost:3006\/a b' <FastSim folder>\/bin\/fastsim-bundle /);
});

test('two runs that find the same stale bundle bundle it once: the second waits for the first and runs on its bundle', async () => {
  const root = project();
  const k = kit();
  at(path.join(root, 'app', 'screens', 'Login.tsx'), 3000);
  let calls = 0;
  const bundle: Bundle = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 300));
    fs.utimesSync(path.join(root, '.lynkeus', 'fastsim-ios', 'app.hbc'), 4000, 4000);
    return { code: 0, output: 'bundled' };
  };
  const lines: string[] = [];
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`;
  const [a, b] = await Promise.all([
    freshBundle(command, root, { bundle, log: (l) => lines.push(l) }),
    freshBundle(command, root, { bundle, log: (l) => lines.push(l) }),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.ok && b.ok, true);
  assert.ok(lines.some((l) => /another run \(pid \d+\) is checking or bundling .*fastsim-ios.*: waiting for it and using its bundle/.test(l)));
  assert.equal(fs.existsSync(path.join(root, '.lynkeus', 'fastsim-ios.bundling')), false);
});

test('a bundle lock left by a process that is gone is taken over, and the wait says how long it took', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-lock-'));
  const lock = `${path.join(dir, 'b')}.bundling`;
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
  const { value, waitedMs } = await withBundleLock(path.join(dir, 'b'), async () => 'ran', { pollMs: 10 });
  assert.equal(value, 'ran');
  assert.ok(waitedMs < 1000);
  assert.equal(fs.existsSync(lock), false);
});

test('a kit that ships bytecode is matched by the digest fastsim-bundle wrote in bundle.json', async () => {
  const root = project();
  const k = kit();
  const dir = path.join(root, '.lynkeus', 'fastsim-ios');
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`;
  const bytecode = path.join(k, 'share', 'lynkeus-controls.hbc');
  fs.mkdirSync(path.dirname(bytecode), { recursive: true });
  fs.writeFileSync(bytecode, Buffer.from([0, 1, 2, 3]));
  const digest = crypto.createHash('sha256').update(fs.readFileSync(bytecode)).digest('hex');
  fs.writeFileSync(path.join(dir, 'bundle.json'), JSON.stringify({ app: path.join(root, 'app'), platform: 'ios', kit: digest }));
  let made = 0;
  const bundle: Bundle = async () => {
    made += 1;
    return { code: 0, output: '' };
  };
  const run = () => freshBundle(command, root, { bundle });
  assert.deepEqual(await run(), { ok: true }, 'the same kit: left alone');
  fs.writeFileSync(bytecode, Buffer.from([9, 9, 9]));
  const fresh = await run();
  assert.match(fresh.ok ? (fresh.note ?? '') : fresh.text, /bundled .*fastsim-ios again in .* s: another FastSim had made it/);
  assert.equal(made, 1);
});

test('a bundle another FastSim made is bundled again once, by its shims or by what Lynkeus recorded', async () => {
  const root = project();
  const k = kit();
  const dir = path.join(root, '.lynkeus', 'fastsim-ios');
  const command = `${k}/bin/fastsim-run .lynkeus/fastsim-ios {port}`;
  const script = path.join(k, 'share', 'lynkeus-controls.js');
  at(script, 500, 'controls of one\n');
  let made = 0;
  const bundle: Bundle = async () => {
    made += 1;
    // A FastSim that rewrites its script on the way into the bundle: the record tells, not the text.
    at(path.join(dir, 'shims.js'), 2000, '/* minified */');
    return { code: 0, output: '' };
  };
  const run = () => freshBundle(command, root, { bundle });

  assert.deepEqual(await run(), { ok: true }, 'a bundle with no shims to read is left alone');
  at(path.join(dir, 'shims.js'), 2000, 'modules\ncontrols of one\n');
  assert.deepEqual(await run(), { ok: true });

  fs.writeFileSync(script, 'controls of two\n');
  const fresh = await run();
  assert.match(fresh.ok ? (fresh.note ?? '') : fresh.text, /bundled .*fastsim-ios again in .* s: another FastSim had made it/);
  assert.deepEqual(await run(), { ok: true });
  assert.equal(made, 1);

  fs.writeFileSync(script, 'controls of three\n');
  await run();
  assert.equal(made, 2);
});
