// The cases config's `nativeMocks`: what a native SDK the host cannot run (identity verification, a messenger) answers, and the
// page it shows meanwhile. A mock keyed "Module.method" resolves the call with its `result`, or puts up a
// stand-in page whose buttons each resolve it with a result of their own, pressable as `#native-mock-<label>`.
// The page is drawn over the app's root, so a case sees and presses it like any other screen; fastsim's host
// answers the same `nativeMocks` command.
import { qa } from 'lynkeus-agent';
import { createElement, useSyncExternalStore, type ReactElement } from 'react';

import { log, onReset } from '../runtime.js';
import { applyNativeValues, type NativeValueEntry } from './nativeValues.js';

type Screen = { title?: string; subtitle?: string; image?: string; buttons?: Record<string, unknown> };
type NativeMock = { result?: unknown; callback?: unknown[]; sync?: boolean; screen?: Screen } & NativeValueEntry;
type Shown = { key: string; screen: Screen; resolve: (result: unknown) => void };

/**
 * A call answered with its value rather than a Promise of it: an entry that says `sync: true` (the CLI sets it from the
 * module's TurboModule spec), and `getConstants`, which React Native always calls synchronously.
 */
const isSync = (key: string, mock: NativeMock): boolean => mock.sync === true || key.endsWith('.getConstants');

// The call answers of the cases config's `nativeMocks`, which the CLI hands the host in LYNKEUS_NATIVE_VALUES: an
// app's first calls come before the driver's `nativeMocks` command does. Not `process.env.X`: a babel transform that
// inlines it would freeze the first run's value into jest's cache.
const fromEnv = (): Record<string, NativeMock> => {
  const env = process.env;
  try {
    const parsed = JSON.parse(env.LYNKEUS_NATIVE_VALUES ?? '{}') as Record<string, NativeMock>;
    return Object.fromEntries(
      Object.entries(parsed).filter(([key, entry]) => key.includes('.') && entry && typeof entry === 'object' && ('result' in entry || 'callback' in entry)),
    );
  } catch {
    return {};
  }
};

// Nothing else by default: which SDK screens an app has, and what they answer, is the app's to say in `nativeMocks`.
let DEFAULTS: Record<string, NativeMock> = {};

let mocks: Record<string, NativeMock> = { ...DEFAULTS };
let shown: Shown | null = null;
const watchers = new Set<() => void>();

const show = (next: Shown | null) => {
  shown = next;
  for (const watcher of watchers) watcher();
};

export const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

// What a launch from a notification answers (notifications.ts): the library's "initial notification" call, once per
// call, as the native side forgets it once read. Kept apart from `nativeMocks`, which the driver replaces after a relaunch.
let launch: Record<string, NativeMock> = {};

export const setLaunchAnswers = (answers: Record<string, NativeMock>): void => {
  launch = { ...answers };
  standIn();
};

export const callNative = (module: string, method: string): unknown => {
  const key = `${module}.${method}`;
  const once = mocks[key] ? undefined : launch[key];
  if (once) {
    delete launch[key];
    log(`notification launch: ${key} answered the notification the app was opened from`);
    return isSync(key, once) ? once.result : Promise.resolve(once.result);
  }
  const mock = mocks[key];
  if (!mock) return undefined;
  if (!mock.screen) return isSync(key, mock) ? mock.result : Promise.resolve(mock.result);
  log(`native mock: ${key} shows "${mock.screen.title ?? key}"`);
  return new Promise((resolve) => {
    // A second launch while one is up replaces it, as the SDKs present over themselves.
    shown?.resolve(mock.result);
    show({ key, screen: mock.screen!, resolve });
  });
};

// `replace` sets the whole table (the config's, at the start of a case); `set` merges keys into it; `null`
// for a key takes its mock away. The defaults stay unless replaced.
export const configureNativeMocks = (params: { replace?: Record<string, NativeMock | null>; set?: Record<string, NativeMock | null> } = {}) => {
  if (params.replace) mocks = { ...DEFAULTS, ...(params.replace as Record<string, NativeMock>) };
  for (const [key, mock] of Object.entries(params.set ?? {})) {
    if (mock === null) delete mocks[key];
    else mocks[key] = mock;
  }
  for (const [key, mock] of Object.entries(params.replace ?? {})) if (mock === null) delete mocks[key];
  standIn();
  applyNativeValues({ ...params.replace, ...params.set });
  return { mocked: Object.keys(mocks).sort() };
};

/**
 * A method in callback style answers through the function its caller passed last: `(null, result)`, or `(result)` when a
 * failure callback comes right before it, as React Native's own promise wrapper has them. `callback` gives the exact
 * arguments. The same rule as FastSim's.
 */
const callBack = (args: unknown[], mock: NativeMock | undefined): void => {
  const last = args.at(-1);
  if (typeof last !== 'function' || !mock || mock.sync || mock.screen || (mock.callback === undefined && mock.result === undefined)) return;
  const given = mock.callback ?? (typeof args.at(-2) === 'function' ? [mock.result] : [null, mock.result]);
  setTimeout(() => (last as (...a: unknown[]) => void)(...given), 0);
};

type RN = { NativeModules: Record<string, Record<string, unknown> | undefined> };

// A module the app has no native side for gets one whose mocked methods answer here. It is read when the
// SDK's JavaScript loads (`const { SNSMobileSDKModule } = NativeModules`), so this runs before the app does.
const standIn = () => {
  const rn = require('react-native') as RN;
  const table = { ...launch, ...mocks };
  for (const key of Object.keys(table)) {
    // An entry that sets a constant (`value`, `ios`, `android`, `absent`) is nativeValues.ts's, not a call.
    if (!('result' in table[key]!) && !('callback' in table[key]!) && !table[key]!.screen) continue;
    const [module, method] = key.split('.') as [string, string];
    // NativeEventEmitter asks a module for these before it listens.
    // `in` first: reading a missing module would make the fallback answer it as if the app had asked.
    const target = (module in rn.NativeModules ? rn.NativeModules[module] : undefined) ?? { addListener: () => undefined, removeListeners: () => undefined };
    rn.NativeModules[module] = target;
    // Own properties only: what the fallback hands out for a missing one is a no-op, not the app's.
    const own = Object.hasOwn(target, method) ? target[method] : undefined;
    if (typeof own !== 'function' || (own as { nativeMock?: boolean }).nativeMock) {
      const call = Object.assign(
        (...args: unknown[]) => {
          callBack(args, mocks[key] ?? launch[key]);
          const answer = callNative(module, method);
          return answer !== undefined || isSync(key, mocks[key] ?? launch[key] ?? {}) ? answer : Promise.resolve(undefined);
        },
        { nativeMock: true },
      );
      target[method] = call;
    }
  }
};

export const installNativeMocks = (): void => {
  DEFAULTS = fromEnv();
  mocks = { ...DEFAULTS, ...mocks };
  standIn();
  onReset(() => {
    mocks = { ...DEFAULTS };
    show(null);
  });
  qa.register('nativeMocks', (params) => configureNativeMocks((params ?? {}) as Parameters<typeof configureNativeMocks>[0]));
};

const subscribe = (watcher: () => void) => {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
};

// The page a mocked SDK shows, over everything the app draws.
export const NativeMockScreen = (): ReactElement | null => {
  const current = useSyncExternalStore(subscribe, () => shown);
  if (!current) return null;
  const { Pressable, Text, View } = require('react-native') as typeof import('react-native');
  const { title, subtitle, buttons = {} } = current.screen;
  const answer = (result: unknown) => {
    show(null);
    current.resolve(result);
  };
  return createElement(
    View,
    {
      testID: 'native-mock',
      accessibilityViewIsModal: true,
      style: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#ffffff' },
    },
    title ? createElement(Text, null, title) : null,
    subtitle ? createElement(Text, null, subtitle) : null,
    ...Object.entries(buttons).map(([label, result]) =>
      createElement(Pressable, { key: label, testID: `native-mock-${slug(label)}`, onPress: () => answer(result) }, createElement(Text, null, label)),
    ),
  );
};
