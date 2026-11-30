/**
 * Native HTTP clients: packages whose requests leave from native code, past the fetch and XMLHttpRequest the agent
 * watches. A case's mocks and request checks never see them (trial run 34: Mattermost sends every API call through
 * @mattermost/react-native-network-client), so a run says so instead of reporting "not requested".
 */
import fs from 'node:fs';
import path from 'node:path';

const NATIVE_HTTP = [
  '@mattermost/react-native-network-client',
  'react-native-nitro-fetch',
  'react-native-ssl-pinning',
  'react-native-cronet',
  'rn-fetch-blob',
  'react-native-blob-util',
];

/** The native HTTP clients the app depends on, by package name. */
export const nativeHttpClients = (root: string): string[] => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...manifest.devDependencies, ...manifest.dependencies };
    return NATIVE_HTTP.filter((name) => name in deps);
  } catch {
    return [];
  }
};

/** The sentence a request check, a mock or `why` adds when the app may send requests Lynkeus cannot see. */
export const nativeHttpNote = (clients: string[]): string | undefined =>
  clients.length
    ? `this app depends on ${clients.join(', ')}, a native HTTP client: requests it sends leave from native code; lynkeus-agent 0.7.7 and later sees those of the clients it knows (marked "via" their module), earlier agents none, and app.mock answers them once cases.nativeHttp gives the shape of the client's answer`
    : undefined;
