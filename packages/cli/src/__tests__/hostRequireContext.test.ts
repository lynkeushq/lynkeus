import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const jestBin = (() => {
  const manifest = createRequire(path.join(here, '../../../headless/package.json')).resolve('jest/package.json');
  return path.join(path.dirname(manifest), 'bin', 'jest.js');
})();

// Trial run 35: an RN CLI app mounts Expo Router from its own entry, `<ExpoRoot context={require.context('./app/routes')} />`,
// and under jest that died with "require.context is not a function".
test('under the headless host, a module’s require has a context over a folder’s files, as Metro’s does', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-reqctx-'));
  fs.mkdirSync(path.join(root, 'app', 'routes', '(auth)'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'routes', 'index.js'), "module.exports = 'home';\n");
  fs.writeFileSync(path.join(root, 'app', 'routes', '(auth)', 'login.js'), "module.exports = 'login';\n");
  fs.writeFileSync(path.join(root, 'app', 'routes', 'README.md'), '# not a module\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"app"}\n');
  fs.writeFileSync(
    path.join(root, 'entry.test.js'),
    `test('context', () => {
  const ctx = require.context('./app/routes');
  expect(ctx.keys()).toEqual(['./(auth)/login.js', './index.js']);
  expect(ctx('./(auth)/login.js')).toBe('login');
  expect(require.context('./app/routes', false).keys()).toEqual(['./index.js']);
  expect(require.context('./app/routes', true, /login/).keys()).toEqual(['./(auth)/login.js']);
});
`,
  );
  const run = (preload: boolean) =>
    spawnSync(
      process.execPath,
      [
        ...(preload ? ['--require', 'tsx/cjs', '--require', path.join(here, '..', 'hostRequireContext.cts')] : []),
        jestBin,
        '--rootDir',
        root,
        '--transform={}',
        '--runInBand',
        '--ci',
      ],
      { cwd: here, encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_OPTIONS: '' } },
    );
  const hosted = run(true);
  assert.equal(hosted.status, 0, hosted.stderr);
  const without = run(false);
  assert.match(without.stderr, /require\.context is not a function/);
});
