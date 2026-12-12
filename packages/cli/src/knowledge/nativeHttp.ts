/**
 * Native HTTP clients: packages whose requests leave from native code, past the fetch and XMLHttpRequest the agent
 * watches. A case's mocks and request checks never see them unless the agent does, so a run says so instead of
 * reporting "not requested" (an app may send every API call through its own network client package).
 */
import fs from 'node:fs';
import path from 'node:path';

// The words such packages are named by (`react-native-network-client`, `@scope/http-client`), and the widely used ones
// (react-native-nitro-fetch, react-native-ssl-pinning, rn-fetch-blob, react-native-blob-util).
const NATIVE_HTTP = /(^|[-/])(network|http)-client$|nitro-fetch$|ssl-pinning$|fetch-blob$|blob-util$/;

/** Whether an installed package has native code; a package not installed yet is taken at its name. */
const native = (root: string, name: string): boolean => {
  const dir = path.join(root, 'node_modules', name);
  if (!fs.existsSync(dir)) return true;
  try {
    return fs.readdirSync(dir).some((e) => e === 'ios' || e === 'android' || e === 'expo-module.config.json' || e.endsWith('.podspec'));
  } catch {
    return true;
  }
};

/** The native HTTP clients the app depends on, by package name. */
export const nativeHttpClients = (root: string): string[] => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...manifest.devDependencies, ...manifest.dependencies };
    return Object.keys(deps).filter((name) => NATIVE_HTTP.test(name) && native(root, name));
  } catch {
    return [];
  }
};

/** The sentence a request check, a mock or `why` adds when the app may send requests Lynkeus cannot see. */
export const nativeHttpNote = (clients: string[]): string | undefined =>
  clients.length
    ? `this app depends on ${clients.join(', ')}, a native HTTP client: requests it sends leave from native code; lynkeus-agent 0.7.7 and later sees those of a client whose module name says HTTP, or that cases.nativeHttp names (marked "via" their module), earlier agents none, and app.mock answers them once cases.nativeHttp gives the shape of the client's answer`
    : undefined;

// Clients that talk to their server over a WebSocket (Action Cable, Socket.IO, GraphQL subscriptions, SignalR, Pusher,
// Phoenix channels, Centrifugo), whose endpoint a case may try to mock as if it were an HTTP route.
const WEBSOCKET =
  /^(@rails\/actioncable|actioncable|@anycable\/.+|socket\.io-client|graphql-ws|subscriptions-transport-ws|@microsoft\/signalr|pusher-js|@pusher\/.+|phoenix|centrifuge|reconnecting-websocket|partysocket|@supabase\/realtime-js)$/;

/** The WebSocket clients the app depends on, by package name. */
export const websocketClients = (root: string): string[] => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    return Object.keys(manifest.dependencies ?? {}).filter((name) => WEBSOCKET.test(name));
  } catch {
    return [];
  }
};
