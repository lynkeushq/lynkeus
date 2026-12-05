/** React Native, bare or Expo: the runtime Lynkeus started with. */
import fs from 'node:fs';
import path from 'node:path';

import {
  type BuildChoice,
  type BuildDevice,
  headlessMissing,
  installAgent,
  mountAgent,
  reactNativeExtractor,
  readRouteParams,
  type RuntimeAdapter,
  setupChecks,
} from '../api.js';
import { readIdentifierChange } from './identifiers.js';
import { readStringTable } from './strings.js';

type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };

const manifestOf = (root: string): Manifest | undefined => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Manifest;
  } catch {
    return undefined;
  }
};

/**
 * Whether the app builds and bundles with Expo's CLI. An app that only uses Expo modules (expo installed, its own
 * scripts on `react-native start` and `run-ios`) builds with React Native's: Expo's run:ios and start broke its pods
 * and its bundle ("Property 'require' doesn't exist"). The project's scripts say which.
 */
export const isExpo = (root: string): boolean => {
  const manifest = manifestOf(root);
  if (!(manifest?.dependencies?.expo ?? manifest?.devDependencies?.expo)) return false;
  const scripts = Object.values(manifest.scripts ?? {}).join('\n');
  if (/\bexpo\s+(start|run:|prebuild)/.test(scripts)) return true;
  return !/\breact-native\s+(start|run-ios|run-android)\b/.test(scripts);
};

/**
 * Expo's `run:android --device` takes an emulator's AVD name, not its adb serial; a phone is named by its model, which
 * adb does not say reliably, so with one device up none is named. React Native's CLI takes the serial and the udid.
 * A scheme, configuration or variant the project names goes to each CLI under its own flag (React Native's calls the
 * configuration and the variant `--mode`).
 */
const devBuild = (root: string, device: BuildDevice, choice: BuildChoice = {}): string[] => {
  const ios = device.platform === 'ios';
  if (isExpo(root)) {
    const named = ios ? device.id : (device.avd ?? (device.only ? undefined : device.name));
    const picked = ios
      ? [...(choice.scheme ? ['--scheme', choice.scheme] : []), ...(choice.configuration ? ['--configuration', choice.configuration] : [])]
      : choice.variant
        ? ['--variant', choice.variant]
        : [];
    return ['npx', 'expo', `run:${device.platform}`, ...(named ? ['--device', named] : []), ...picked, '--no-bundler'];
  }
  return ios
    ? [
        ...['npx', 'react-native', 'run-ios', '--udid', device.id],
        ...(choice.scheme ? ['--scheme', choice.scheme] : []),
        ...(choice.configuration ? ['--mode', choice.configuration] : []),
        '--no-packager',
      ]
    : [
        ...['npx', 'react-native', 'run-android', '--deviceId', device.id],
        ...(choice.variant ? ['--mode', choice.variant] : []),
        ...(choice.appId ? ['--appId', choice.appId] : []),
        '--no-packager',
      ];
};

/**
 * Why a bare app's CocoaPods need `pod install` before an iOS build, or undefined: no Pods, no Podfile.lock, Pods out
 * of step with it, or a native module of the app's dependencies (lynkeus-agent, once init added it) that the lock does
 * not have. An Expo app's `run:ios` installs them itself.
 */
export const podsStale = (root: string): string | undefined => {
  const ios = path.join(root, 'ios');
  if (isExpo(root) || !fs.existsSync(path.join(ios, 'Podfile'))) return undefined;
  if (!fs.existsSync(path.join(ios, 'Pods'))) return 'ios/Pods is missing';
  const lock = path.join(ios, 'Podfile.lock');
  if (!fs.existsSync(lock)) return 'ios/Podfile.lock is missing';
  const locked = fs.readFileSync(lock, 'utf8');
  const manifest = path.join(ios, 'Pods', 'Manifest.lock');
  if (!fs.existsSync(manifest) || fs.readFileSync(manifest, 'utf8') !== locked) return 'ios/Pods is out of step with ios/Podfile.lock';
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return undefined;
  }
  const missing = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).flatMap((name) => {
    let specs: string[] = [];
    try {
      specs = fs.readdirSync(path.join(root, 'node_modules', name)).filter((f) => f.endsWith('.podspec'));
    } catch {
      return [];
    }
    return specs.map((f) => f.replace(/\.podspec$/, '')).filter((pod) => !new RegExp(`^\\s*- ${pod}[ (/:]`, 'm').test(locked));
  });
  return missing.length ? `ios/Podfile.lock lacks ${missing.join(', ')}` : undefined;
};

export const reactNative: RuntimeAdapter = {
  id: 'react-native',
  init: (root, { install }) => {
    const installed = install ? installAgent(root) : undefined;
    // An app that imports a package it does not have does not build: the mount waits for the install.
    if (installed && !installed.ok) return [installed.text];
    const lines = [...(installed ? [installed.text] : []), ...mountAgent(root)];
    lines.push('next: build the app again and open it, then `lynkeus status` (over MCP: the status tool) to see that it attaches');
    lines.push('      or, with no native build at all: `lynkeus headless init` runs the app in Node in a minute');
    return lines;
  },
  setupChecks,
  attachFix: 'open a development build made after `lynkeus init`, with Metro restarted (`--reset-cache`); or `lynkeus headless start` for no simulator',
  headlessCheck: (root, entry) => {
    const unloadable = headlessMissing(root);
    return {
      what: unloadable.length ? 'the app can run headless, in Node with no simulator' : 'the app can run headless (jest, Testing Library, lynkeus-headless)',
      ok: !unloadable.length && fs.existsSync(path.join(root, entry)),
      fix: '`lynkeus headless init` installs what it needs and writes its entry; optional',
    };
  },
  graphMissing: (root) =>
    fs.existsSync(path.join(root, 'tsconfig.json')) ? undefined : `No tsconfig.json under ${root}: run this inside a React Native app (or pass --root).`,
  buildGraph: async (root) => (await reactNativeExtractor()).extractScreenGraph({ root }),
  sources: { pattern: /\.[cm]?[jt]sx?$/, relative: false },
  stringTable: readStringTable,
  identifierChange: readIdentifierChange,
  routeParams: (appRoot, paramsFile, graph) => readRouteParams(appRoot, paramsFile, graph),
  fastsimBuild: (platform) => {
    if (platform !== 'ios' && platform !== 'android') throw new Error(`the platform is ios or android, not ${platform}`);
    return platform;
  },
  hostCommandEnv: () => ({}),
  devBuild,
  beforeBuild: (root, device) => {
    const why = device.platform === 'ios' ? podsStale(root) : undefined;
    if (!why) return [];
    // The project's own pod install knows what its pods need (one may set RCT_NEW_ARCH_ENABLED=1).
    const own = ['pod-install', 'pods', 'ios:pods'].find((name) => manifestOf(root)?.scripts?.[name]);
    if (own) return [{ argv: ['npm', 'run', own], cwd: root, why }];
    const ios = path.join(root, 'ios');
    // The template pins CocoaPods in a Gemfile: Bundler's, not whatever pod is on the PATH.
    const gemfile = [root, ios].find((dir) => fs.existsSync(path.join(dir, 'Gemfile')));
    return gemfile
      ? [
          { argv: ['bundle', 'install'], cwd: gemfile, why },
          { argv: ['bundle', 'exec', 'pod', 'install'], cwd: ios, why },
        ]
      : [{ argv: ['pod', 'install'], cwd: ios, why }];
  },
  bundler: (root, { port, resetCache }) =>
    isExpo(root)
      ? ['npx', 'expo', 'start', '--dev-client', '--port', String(port), ...(resetCache ? ['--clear'] : [])]
      : ['npx', 'react-native', 'start', '--port', String(port), ...(resetCache ? ['--reset-cache'] : [])],
  runner: { shortPullsBelow: false, waitTextIsText: false },
};
