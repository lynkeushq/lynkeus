import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appBuildEnv, projectBuildEnv } from '../commands/appEnv.js';
import { cacheFor } from '../commands/headless.js';

test('a host started against another API base gets a jest cache of its own', () => {
  const local = cacheFor('/app', { API_URL: 'http://localhost:3020/api' }, 'API_URL');
  assert.equal(local, cacheFor('/app', { API_URL: 'http://localhost:3020/api', OTHER: 'x' }, 'API_URL'));
  assert.notEqual(local, cacheFor('/app', { API_URL: 'http://localhost:3000/api' }, 'API_URL'));
  assert.notEqual(local, cacheFor('/app', {}, 'API_URL'));
  // An app that reads no address from the environment has one cache, whatever the environment holds.
  assert.equal(cacheFor('/app', { API_URL: 'a' }), cacheFor('/app', { API_URL: 'b' }));
  assert.notEqual(cacheFor('/app', { BACKEND: 'a' }, 'BACKEND'), cacheFor('/app', { BACKEND: 'b' }, 'BACKEND'));
  assert.match(local, /^\/app\/\.lynkeus\/jest-cache\/[0-9a-f]{12}$/);
});

test('a host started with another build.env value gets a jest cache of its own; one name keeps the cache it had', () => {
  const one = cacheFor('/app', { API_URL: 'u', APP_ENV: 'qa' }, 'API_URL');
  assert.equal(one, cacheFor('/app', { API_URL: 'u', APP_ENV: 'qa' }, 'API_URL', ['API_URL']));
  const qa = cacheFor('/app', { API_URL: 'u', APP_ENV: 'qa' }, 'API_URL', ['APP_ENV']);
  assert.notEqual(qa, one);
  assert.notEqual(qa, cacheFor('/app', { API_URL: 'u', APP_ENV: 'dev' }, 'API_URL', ['APP_ENV']));
  assert.equal(qa, cacheFor('/app', { APP_ENV: 'qa', API_URL: 'u' }, undefined, ['APP_ENV', 'API_URL']));
});

test("the bundler's environment from the config: apiUrl only where the shell sets no address, build.env over the shell", () => {
  const config = { apiEnv: 'API_URL', apiUrl: 'http://127.0.0.1:3006', build: { env: { APP_ENV: 'qa' } } };
  assert.deepEqual(projectBuildEnv(config, 'API_URL', {}), { API_URL: 'http://127.0.0.1:3006', APP_ENV: 'qa' });
  assert.deepEqual(projectBuildEnv(config, 'API_URL', { API_URL: 'http://shell' }), { APP_ENV: 'qa' });
  assert.deepEqual(projectBuildEnv({ ...config, build: { env: { API_URL: 'http://build' } } }, 'API_URL', { API_URL: 'http://shell' }), {
    API_URL: 'http://build',
  });
  assert.deepEqual(projectBuildEnv({ apiUrl: 'http://x' }, undefined, {}), {});
  assert.deepEqual(appBuildEnv({ apiEnv: 'BACKEND', build: { env: { A: '1' } } }, '/nowhere'), { apiEnv: 'BACKEND', env: { A: '1' } });
});
