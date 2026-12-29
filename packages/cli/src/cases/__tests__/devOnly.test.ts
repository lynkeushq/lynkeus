import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { devOnlyNote, devOnlyReason } from '../devOnly.js';

const app = (files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-dev-only-'));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
};

// A sign-in that opens a test sheet only in a development build: the sheet's file says nothing of __DEV__, the hook that
// opens it decides through a function of its own.
const SHEET = `export const useSandbox = () => () => <TextInput testID="sandbox-email" />;\n`;
const HOOK = `import { useSandbox } from './useSandbox'

const sandboxActive = () =>
  __DEV__ && settings.sandbox === true

export const useToken = () => {
  const sandbox = useSandbox()
  return async () => {
    if (sandboxActive()) return sandbox()
    return oauth()
  }
}
`;

test('a control drawn only through a __DEV__ check is named with the check, on a FastSim failure that never saw it', () => {
  const root = app({ 'src/auth/useSandbox.tsx': SHEET, 'src/auth/token.ts': HOOK, 'src/App.tsx': `export default () => null;\n` });
  assert.equal(
    devOnlyNote(root, 'sandbox-email'),
    '#sandbox-email is drawn in src/auth/useSandbox.tsx, which src/auth/token.ts uses under a __DEV__ check (line 4)',
  );
  const why = devOnlyReason(root, 'app.wait target: #sandbox-email: Timed out waiting for  {"testId":"sandbox-email"} (on Intro.Main) (never in the tree)');
  assert.match(why ?? '', /release bundle, where __DEV__ is false, .* keep the case to headless \(targets: \[headless\]\)/);
  // Seen but covered, or on screen: not this.
  assert.equal(devOnlyReason(root, 'Timed out waiting for  {"testId":"sandbox-email"}: it is in the tree but inert'), undefined);
});

test('a file that checks __DEV__ for something else does not make every control it imports dev-only', () => {
  const root = app({
    'src/Home.tsx': `export const Home = () => <Button testID="pay" />;\n`,
    'src/App.tsx': `import { Home } from './Home'\n\nexport const App = () => <Home />\n\nconst logger = () => {\n  if (__DEV__) console.log('dev')\n}\n`,
    'src/Debug.tsx': `export const Debug = () => (__DEV__ ? <Button testID="debug-menu" /> : null);\n`,
  });
  assert.equal(devOnlyNote(root, 'pay'), undefined);
  assert.equal(devOnlyNote(root, 'debug-menu'), '#debug-menu is drawn in src/Debug.tsx under a __DEV__ check (line 1)');
  assert.equal(devOnlyNote(root, 'nowhere'), undefined);
});

test('a __DEV__ check that also accepts a build-time value tells how to bundle with it', () => {
  const hook = HOOK.replace('__DEV__ && settings', "(__DEV__ || process.env.TEST_BUILD === '1') && settings");
  const root = app({ 'src/auth/useSandbox.tsx': SHEET, 'src/auth/token.ts': hook });
  const why = devOnlyReason(root, 'app.wait target: #sandbox-email: Timed out waiting for  {"testId":"sandbox-email"} (never in the tree)');
  assert.match(why ?? '', /under a __DEV__ check \(line 4\), which also accepts TEST_BUILD=1 from the bundle's environment/);
  assert.match(why ?? '', /build: \{ env: \{ "TEST_BUILD": "1" \} \}/);
  assert.doesNotMatch(why ?? '', /targets: \[headless\]/);
});
