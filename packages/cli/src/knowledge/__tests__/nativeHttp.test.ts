import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { nativeHttpClients } from '../nativeHttp.js';

test('native HTTP clients are told by their package name and their native code, not by a list of apps', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-native-http-names-'));
  const install = (name: string, native: boolean) => {
    fs.mkdirSync(path.join(root, 'node_modules', name, native ? 'ios' : 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name }));
  };
  install('@acme/react-native-network-client', true);
  install('react-native-blob-util', true);
  // A JavaScript client named like one sends through fetch, which the agent sees already.
  install('openapi-http-client', false);
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      dependencies: {
        '@acme/react-native-network-client': '1.0.0',
        'react-native-blob-util': '0.19.0',
        'openapi-http-client': '2.0.0',
        'react-native-ssl-pinning': '1.6.0',
        axios: '1.7.0',
      },
    }),
  );
  assert.deepEqual(nativeHttpClients(root).sort(), ['@acme/react-native-network-client', 'react-native-blob-util', 'react-native-ssl-pinning']);
});
