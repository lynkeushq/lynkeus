import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ageGateHint, headlessMissing, init, installFailure, mountAgent, preapproveLynkeus, setupChecks } from '../commands/init.js';
import { LYNKEUS_GITIGNORE } from '../config.js';
import { explainError } from '../knowledge/errors.js';

const tmpApp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-init-'));
  fs.mkdirSync(path.join(root, 'app'));
  fs.writeFileSync(path.join(root, 'app', 'App.tsx'), 'export default () => null');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo' }));
  fs.writeFileSync(
    path.join(root, 'index.js'),
    "import { AppRegistry } from 'react-native'\nimport App from './app/App'\n\nAppRegistry.registerComponent('demo', () => App)\n",
  );
  return root;
};

test('init writes an entry that runs the app’s own entry and takes the component it registers', () => {
  const root = tmpApp();
  const notes = init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: false, force: false });
  const entry = fs.readFileSync(path.join(root, 'qa/headless.tsx'), 'utf8');
  assert.match(entry, /const App = registeredApp\(\(\) => require\('\.\.\/index'\)\)/);
  assert.match(entry, /\/\/ {3}const \{ default: App \} = require\('\.\.\/app\/App'\)/);
  assert.match(entry, /import \{ installDefaultMocks, registeredApp \} from 'lynkeus-headless\/mocks'/);
  // No backend is assumed: the host's network fence keeps a hosted app off non-local hosts.
  assert.doesNotMatch(entry, /process\.env\.API_URL|only drives a local backend/);
  assert.ok(notes.some((n) => n.includes('wrote qa/headless.tsx')));
  // Second run leaves it alone.
  const again = init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: false, force: false });
  assert.ok(again.some((n) => n.includes('left as is')));
});

test('headless init lets its packages through in a jest config that lists what to transform, once', () => {
  const root = tmpApp();
  const file = path.join(root, 'jest.config.js');
  fs.writeFileSync(file, "module.exports = { transformIgnorePatterns: ['node_modules/(?!(react-native|expo)/)'] };\n");
  const run = () => init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: false, force: false });
  assert.ok(run().some((n) => /^jest: added 'lynkeus-.* in jest\.config\.js/.test(n)));
  const opened = "module.exports = { transformIgnorePatterns: ['node_modules/(?!lynkeus-[^/]+/|(react-native|expo)/)'] };\n";
  assert.equal(fs.readFileSync(file, 'utf8'), opened);
  assert.ok(!run().some((n) => n.startsWith('jest: added')));
  assert.equal(fs.readFileSync(file, 'utf8'), opened);
});

test('headless init makes the token headless start needs, once', () => {
  const root = tmpApp();
  const env = process.env.LYNKEUS_TOKEN;
  delete process.env.LYNKEUS_TOKEN;
  try {
    const notes = init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: false, force: false });
    assert.ok(notes.some((n) => n.startsWith('made a token')));
    assert.match(fs.readFileSync(path.join(root, '.lynkeus/token'), 'utf8'), /^[0-9a-f]{48}\n$/);
    const again = init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: false, force: false });
    assert.ok(!again.some((n) => n.startsWith('made a token')));
  } finally {
    if (env !== undefined) process.env.LYNKEUS_TOKEN = env;
  }
});

test('init --auto adds the mount after the imports, once', () => {
  const root = tmpApp();
  init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: true, force: false });
  init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: true, force: false });
  const index = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  assert.equal(index.split('lynkeus-agent/auto').length, 2);
  assert.ok(index.indexOf('auto(') < index.indexOf('registerComponent'));
  assert.ok(index.indexOf("import App from './app/App'") < index.indexOf('lynkeus-agent/auto'));
});

test('the error catalog names the module behind a TurboModule crash', () => {
  const [e] = explainError(
    "Invariant Violation: TurboModuleRegistry.getEnforcing(...): 'RNCWebView' could not be found. Verify that a module by this name is registered",
  );
  assert.ok(e);
  assert.match(e.cause, /RNCWebView/);
  assert.equal(explainError('all good').length, 0);
  const [esm] = explainError(
    'Error [ERR_REQUIRE_ESM]: require() of ES Module /app/node_modules/react-native-builder-bob/babel-config.js from /app/babel.config.js not supported.',
  );
  assert.ok(esm);
  assert.match(esm.cause, /builder-bob\/babel-config\.js/);
  assert.match(esm.fix, /22\.12/);
});

test('an Expo Router app gets an entry that mounts the agent, then the router, and reads the token Expo lets through', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-expo-'));
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'demo', main: 'expo-router/entry', dependencies: { expo: '~57.0.0', 'expo-router': '~57.0.0' } }),
  );
  const notes = mountAgent(root);
  const index = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  assert.match(index, /auto\(\{ token: process\.env\.EXPO_PUBLIC_LYNKEUS_TOKEN \}\)/);
  assert.ok(index.indexOf('lynkeus-agent/auto') < index.indexOf("import 'expo-router/entry'"));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.main, 'index.js');
  assert.equal(manifest.dependencies.expo, '~57.0.0');
  assert.ok(notes.some((n) => n.includes('not in Expo Go')));
  assert.ok(notes.some((n) => n.includes('EXPO_PUBLIC_LYNKEUS_TOKEN')));
  // The token is made once, kept out of git, and handed to Expo the only way it takes one.
  const token = fs.readFileSync(path.join(root, '.lynkeus', 'token'), 'utf8').trim();
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal(fs.readFileSync(path.join(root, '.lynkeus', '.gitignore'), 'utf8'), LYNKEUS_GITIGNORE);
  // The app had no .gitignore: the token's env file is kept out of git all the same.
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /^\.env\*\.local$/m);
  assert.ok(notes.some((n) => n.includes('added .env*.local to .gitignore')));
  assert.equal(fs.readFileSync(path.join(root, '.env.local'), 'utf8'), `EXPO_PUBLIC_LYNKEUS_TOKEN=${token}\n`);
  assert.ok(notes.some((n) => n.includes('made a token')));
  // What git will list, and what is meant to be committed, so nobody ignores .lynkeus/ from the root.
  assert.ok(notes.some((n) => n.includes('`git status` showing .lynkeus/ as new is expected')));
  assert.ok(notes.some((n) => n.includes('commit: .lynkeus/.gitignore now, and lynkeus.config.json')));
  // A second run changes nothing.
  assert.ok(mountAgent(root).some((n) => n.includes('already mounts the agent')));
  assert.equal(fs.readFileSync(path.join(root, '.lynkeus', 'token'), 'utf8').trim(), token);
  assert.equal(fs.readFileSync(path.join(root, '.env.local'), 'utf8'), `EXPO_PUBLIC_LYNKEUS_TOKEN=${token}\n`);
  assert.equal(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), index);
});

test('an Expo app with its own entry keeps it, and a bare React Native app reads LYNKEUS_TOKEN', () => {
  const expo = tmpApp();
  fs.writeFileSync(path.join(expo, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { expo: '~57.0.0' } }));
  mountAgent(expo);
  assert.match(fs.readFileSync(path.join(expo, 'index.js'), 'utf8'), /EXPO_PUBLIC_LYNKEUS_TOKEN/);
  const bare = tmpApp();
  const notes = mountAgent(bare);
  assert.match(fs.readFileSync(path.join(bare, 'index.js'), 'utf8'), /auto\(\{ token: process\.env\.LYNKEUS_TOKEN \}\)/);
  assert.ok(!notes.some((n) => n.includes('Expo')));
  assert.ok(notes.some((n) => n.includes("add 'lynkeus-agent/babel' to the plugins")));
});

test('a bare React Native app gets the plugin that carries the token into the bundle', () => {
  const withPlugins = tmpApp();
  fs.writeFileSync(
    path.join(withPlugins, 'babel.config.js'),
    "module.exports = {\n  presets: ['module:@react-native/babel-preset'],\n  plugins: ['react-native-worklets/plugin'],\n};\n",
  );
  const notes = mountAgent(withPlugins);
  assert.match(fs.readFileSync(path.join(withPlugins, 'babel.config.js'), 'utf8'), /plugins: \['lynkeus-agent\/babel', 'react-native-worklets\/plugin'\]/);
  assert.ok(notes.some((n) => n.includes('added lynkeus-agent/babel to babel.config.js')));
  assert.ok(notes.some((n) => n.includes('--reset-cache')));

  // A list of one entry per line gets the plugin on a line of its own, with no space left at a line's end.
  const multiline = tmpApp();
  fs.writeFileSync(
    path.join(multiline, 'babel.config.js'),
    "module.exports = {\n  plugins: [\n    [\n      'babel-plugin-react-compiler',\n      {},\n    ],\n  ],\n};\n",
  );
  mountAgent(multiline);
  const written = fs.readFileSync(path.join(multiline, 'babel.config.js'), 'utf8');
  assert.match(written, /^ {2}plugins: \[\n {4}'lynkeus-agent\/babel',\n {4}\[\n/m);
  assert.doesNotMatch(written, /[ \t]$/m);

  const presetsOnly = tmpApp();
  fs.writeFileSync(path.join(presetsOnly, 'babel.config.js'), "module.exports = {\n  presets: ['module:@react-native/babel-preset'],\n};\n");
  mountAgent(presetsOnly);
  const config = fs.readFileSync(path.join(presetsOnly, 'babel.config.js'), 'utf8');
  assert.match(config, /^ {2}plugins: \['lynkeus-agent\/babel'\],\n {2}presets:/m);
  // A second run changes nothing.
  assert.ok(mountAgent(presetsOnly).some((n) => n.includes('already has lynkeus-agent/babel')));
  assert.equal(fs.readFileSync(path.join(presetsOnly, 'babel.config.js'), 'utf8'), config);
});

test('status names what a project lacks, and nothing once init has run', () => {
  const root = tmpApp();
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { 'react-native': '0.83.0' } }));
  fs.writeFileSync(path.join(root, 'babel.config.js'), "module.exports = { presets: ['module:@react-native/babel-preset'] };\n");
  const before = setupChecks(root);
  assert.deepEqual(
    before.filter((c) => !c.ok).map((c) => c.what),
    ['lynkeus-agent is a dependency', 'the app mounts the agent', 'babel.config.js has lynkeus-agent/babel', 'the project has a token'],
  );
  assert.ok(before.every((c) => c.ok || c.fix));
  mountAgent(root);
  const after = setupChecks(root).filter((c) => !c.ok);
  assert.deepEqual(
    after.map((c) => c.what),
    ['lynkeus-agent is a dependency'],
  );
});

test('a failed install says why, not where npm keeps its logs', () => {
  const stderr = [
    'npm error code ERESOLVE',
    'npm error ERESOLVE unable to resolve dependency tree',
    'npm error',
    'npm error While resolving: demo@1.0.0',
    'npm error Found: react@19.2.0',
    'npm error node_modules/react',
    'npm error   react@"19.2.0" from the root project',
    'npm error Could not resolve dependency:',
    'npm error peer react@"^19.2.3" from react-native@0.86.0',
    'npm error node_modules/react-native',
    'npm error Fix the upstream dependency conflict, or retry',
    'npm error For a full report see:',
    'npm error /Users/me/.npm/_logs/2026-10-14T11_12_04_388Z-eresolve-report.txt',
    'npm error A complete log of this run can be found in: /Users/me/.npm/_logs/debug-0.log',
  ].join('\n');
  assert.equal(
    installFailure({ stderr }),
    'ERESOLVE unable to resolve dependency tree; While resolving: demo@1.0.0; Found: react@19.2.0; react@"19.2.0" from the root project; Could not resolve dependency:; peer react@"^19.2.3" from react-native@0.86.0',
  );
  assert.equal(installFailure({ stderr: '', error: new Error('spawnSync yarn ENOENT') }), 'spawnSync yarn ENOENT');
});

test('a Yarn 2+ install failure is read from stdout, without its progress lines', () => {
  // As Yarn 4 prints it into a pipe, on stdout, with nothing on stderr.
  const stdout = [
    '➤ YN0000: · Yarn 4.18.0',
    '➤ YN0000: ┌ Resolution step',
    '➤ YN0016: │ lynkeus-agent@npm:1.2.3: All versions satisfying "1.2.3" are quarantined',
    '➤ YN0000: └ Completed',
    '➤ YN0000: · Failed with errors in 0s 19ms',
  ].join('\n');
  assert.equal(installFailure({ stdout, stderr: '' }), 'lynkeus-agent@npm:1.2.3: All versions satisfying "1.2.3" are quarantined');
});

test('a release held back by the package manager’s minimum age says the exception that package manager takes', () => {
  const yarn = ageGateHint(
    'yarn',
    'YN0016: │ lynkeus-agent@npm:1.2.3: All versions satisfying "1.2.3" are quarantined',
    ['lynkeus-agent@1.2.3'],
    ['yarn', 'add', 'lynkeus-agent@1.2.3'],
  );
  assert.match(yarn ?? '', /: run it once as `YARN_NPM_MINIMAL_AGE_GATE=0 yarn add lynkeus-agent@1\.2\.3`/);
  assert.match(yarn ?? '', /npmPreapprovedPackages: \["lynkeus-agent", "lynkeus-headless"\]` to \.yarnrc\.yml/);
  assert.match(yarn ?? '', /older than that age/);
  const pnpm = ageGateHint('pnpm', 'ERR_PNPM_NO_MATURE_MATCHING_VERSION No matching version found', ['lynkeus-headless@1.2.3'], []);
  assert.match(pnpm ?? '', /minimumReleaseAgeExclude: \["lynkeus-headless", "lynkeus-agent"\]` to pnpm-workspace\.yaml/);
  const npm = ageGateHint('npm', 'No matching version found for lynkeus-agent@1.2.3 with a date before 12/1/2026', ['lynkeus-agent@1.2.3'], []);
  assert.match(npm ?? '', /min-release-age-exclude\[\]=lynkeus-agent` and `min-release-age-exclude\[\]=lynkeus-headless` to \.npmrc/);
  // Any other failure is the package manager's own to explain.
  assert.equal(ageGateHint('yarn', 'YN0035: │ lynkeus-agent@npm:1.2.3: Package not found', ['lynkeus-agent@1.2.3'], []), undefined);
});

test('headless init hosts an Expo Router app through its router, with jest-expo', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-router-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'routed', main: 'expo-router/entry', dependencies: { expo: '~57.0.0' } }));
  fs.mkdirSync(path.join(root, 'src/app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/app/_layout.tsx'), 'export default () => null');
  for (const name of ['expo-router', 'react-native']) {
    fs.mkdirSync(path.join(root, 'node_modules', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: name === 'react-native' ? '0.86.3' : '57.0.0' }));
  }
  const notes = init(root, { entry: 'qa/headless.tsx', apiEnv: 'API_URL', auto: false, force: false });
  assert.ok(notes.includes('wrote qa/headless.tsx (Expo Router, routes in src/app)'));
  const entry = fs.readFileSync(path.join(root, 'qa/headless.tsx'), 'utf8');
  assert.match(entry, /getMockContext\(require\('path'\)\.resolve\(__dirname, '\.\.\/src\/app'\)\)/);
  assert.match(entry, /createElement\(ExpoRoot, \{ context: routes \}\)/);
  // Expo's modules need jest-expo's setup; React Native's own preset is not asked for beside it.
  assert.ok(headlessMissing(root).includes('jest-expo'));
  assert.ok(!headlessMissing(root).includes('@react-native/jest-preset'));
});

test('headless init asks for React Native’s jest preset from 0.86 on', () => {
  const root = tmpApp();
  fs.mkdirSync(path.join(root, 'node_modules', 'react-native'), { recursive: true });
  const version = (v: string) =>
    fs.writeFileSync(path.join(root, 'node_modules/react-native/package.json'), JSON.stringify({ name: 'react-native', version: v }));
  version('0.85.2');
  assert.ok(!headlessMissing(root).includes('@react-native/jest-preset'));
  version('0.86.0');
  assert.ok(headlessMissing(root).includes('@react-native/jest-preset'));
});

test('init tells Metro to leave .lynkeus alone, keeping the FastSim folders, and once', () => {
  const root = tmpApp();
  const file = path.join(root, 'metro.config.js');
  fs.writeFileSync(file, 'const config = { resolver: { blockList: /old/ } };\nmodule.exports = config;\n');
  assert.ok(
    setupChecks(root).every((c) => !c.what.startsWith('Metro watches')),
    'not mounted yet',
  );
  assert.match(mountAgent(root).join('\n'), /told Metro to leave \.lynkeus alone/);
  const module = { exports: {} as { resolver: { blockList: RegExp[] } } };
  new Function('module', fs.readFileSync(file, 'utf8'))(module);
  const blocked = (p: string) => module.exports.resolver.blockList.some((r) => r.test(p));
  assert.ok(blocked('/app/.lynkeus/runs/a/frame.json') && blocked('/app/old'));
  assert.ok(!blocked('/app/.lynkeus/fastsim-ios/entry.js') && !blocked('/app/src/a.ts'));
  assert.ok(!mountAgent(root).join('\n').includes('.lynkeus alone'));
  // An Expo app with no config of its own gets one; a status line says an older setup still watches it.
  const expo = tmpApp();
  fs.writeFileSync(path.join(expo, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { expo: '55.0.0' } }));
  fs.writeFileSync(path.join(expo, 'index.js'), "import { auto } from 'lynkeus-agent/auto'\nauto()\n");
  assert.ok(setupChecks(expo).some((c) => c.what.startsWith('Metro watches')));
  mountAgent(expo);
  assert.match(fs.readFileSync(path.join(expo, 'metro.config.js'), 'utf8'), /expo\/metro-config/);
});

test('the cases README says what app.relaunch keeps, as the guide does', async () => {
  const { FORMAT } = await import('../cases/templates.js');
  assert.doesNotMatch(FORMAT, /mocks go with it/);
  assert.match(FORMAT, /so do the case's mocks/);
});

test("Lynkeus's packages are preapproved in .yarnrc.yml past Yarn's age gate, keeping what the file had", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-yarnrc-'));
  const file = path.join(root, '.yarnrc.yml');
  fs.writeFileSync(file, '# the project settings\nnodeLinker: node-modules\nnpmMinimalAgeGate: 3d\nnpmPreapprovedPackages:\n  - left-pad\n');
  assert.match(preapproveLynkeus(root) ?? '', /^added lynkeus-agent, lynkeus-headless to npmPreapprovedPackages in \.yarnrc\.yml/);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^# the project settings\nnodeLinker: node-modules\nnpmMinimalAgeGate: 3d\n/);
  assert.match(text, /npmPreapprovedPackages:\n {2}- left-pad\n {2}- lynkeus-agent\n {2}- lynkeus-headless\n/);
  assert.equal(preapproveLynkeus(root), undefined);
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-yarnrc-'));
  preapproveLynkeus(fresh, ['lynkeus-agent']);
  assert.equal(fs.readFileSync(path.join(fresh, '.yarnrc.yml'), 'utf8'), 'npmPreapprovedPackages:\n  - lynkeus-agent\n');
});
