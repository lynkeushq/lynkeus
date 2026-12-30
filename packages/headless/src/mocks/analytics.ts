// What the app tells its analytics, crash and attribution SDKs, kept per SDK. In Node an SDK's native half
// does not exist, so its calls land here instead: nothing is sent anywhere, and the `analytics` command hands
// them to the driver, which files each under the step that caused it. Calls are read as the agent reads them on
// a device (lynkeus-agent's SDK_MODULES), so a case asserts the same event name on every host.
import { asCall, qa, redactValue, SDK_MODULES, sdkReader, type SdkEvents } from 'lynkeus-agent';

import { onReset } from '../runtime.js';

export type SentEvent = { sdk: string; name: string; properties?: Record<string, unknown> };

const sent: SentEvent[] = [];
const KEEP = 5000;

export const noteEvent = (sdk: string, name: unknown, properties?: unknown): void => {
  // React's act() warnings are the test renderer's: an SDK that reports console errors would file each as the app's.
  if (typeof name !== 'string' || !name || name.includes('inside a test was not wrapped in act')) return;
  sent.push({
    sdk,
    name,
    ...(properties && typeof properties === 'object' && !Array.isArray(properties) ? { properties: redactValue(properties) as Record<string, unknown> } : {}),
  });
  if (sent.length > KEEP) sent.shift();
};

type Calls = Record<string | symbol, unknown>;

const note = (sdk: string, read: SdkEvents | undefined, args: unknown[]) => {
  try {
    for (const [name, properties] of read?.(args) ?? []) noteEvent(sdk, name, properties);
  } catch {}
};

// What an SDK's JavaScript awaits from its native side, where an empty answer would stop it.
const ANSWERS: Record<string, unknown> = {
  'RNAppsFlyer.executeRpc': '{"success":true,"data":null}',
  'RNSentry.initNativeSdk': true,
};

/** A native module standing in for its SDK: each call is read as the agent reads it, and promises resolve. */
const recorded = (sdk: string, module?: string): Calls => {
  const spec = module ? SDK_MODULES[module] : undefined;
  return new Proxy({} as Calls, {
    get: (_target, method) => {
      if (typeof method !== 'string' || method === 'then' || method === '$$typeof') return undefined;
      if (method === 'getConstants') return () => ({});
      if (method === 'addListener' || method === 'removeListeners') return () => undefined;
      const read = spec ? sdkReader(spec, method) : asCall(method);
      return (...args: unknown[]) => {
        note(sdk, read, args);
        return Promise.resolve(ANSWERS[`${module}.${method}`]);
      };
    },
  });
};

// React Native Firebase copies its modules' methods with `for in`, which finds none on a proxy: a plain object
// with the spec's methods.
const listed = (sdk: string, module: string, methods: string[], constants: Record<string, unknown> = {}): Calls => {
  const spec = SDK_MODULES[module];
  return {
    getConstants: () => constants,
    ...Object.fromEntries(
      methods.map((method) => [
        method,
        (...args: unknown[]) => {
          note(sdk, spec && sdkReader(spec, method), args);
          return Promise.resolve(null);
        },
      ]),
    ),
  };
};

const firebaseApp = (): Calls =>
  listed(
    'firebase',
    'NativeRNFBTurboApp',
    [
      'initializeApp',
      'setAutomaticDataCollectionEnabled',
      'deleteApp',
      'eventsNotifyReady',
      'eventsGetListeners',
      'eventsPing',
      'eventsAddListener',
      'eventsRemoveListener',
      'addListener',
      'removeListeners',
      'metaGetAll',
      'jsonGetAll',
      'preferencesSetBool',
      'preferencesSetString',
      'preferencesGetAll',
      'preferencesClearAll',
      'setLogLevel',
    ],
    {
      NATIVE_FIREBASE_APPS: [{ appConfig: { name: '[DEFAULT]' }, options: { apiKey: 'hosted', appId: 'hosted', projectId: 'hosted', messagingSenderId: '0' } }],
      FIREBASE_RAW_JSON: '{}',
    },
  );

const FIREBASE_ANALYTICS = [
  'logEvent',
  'setAnalyticsCollectionEnabled',
  'setSessionTimeoutDuration',
  'getAppInstanceId',
  'getSessionId',
  'setUserId',
  'setUserProperty',
  'setUserProperties',
  'resetAnalyticsData',
  'setDefaultEventParameters',
  'setConsent',
  'logTransaction',
];

const CRASHLYTICS = [
  'checkForUnsentReports',
  'crash',
  'crashWithStackPromise',
  'deleteUnsentReports',
  'didCrashOnPreviousExecution',
  'log',
  'logPromise',
  'sendUnsentReports',
  'setAttribute',
  'setAttributes',
  'setUserId',
  'recordError',
  'recordErrorPromise',
  'setCrashlyticsCollectionEnabled',
];

const mixpanel = (): Calls => recorded('mixpanel', 'MixpanelReactNative');

/** Native module name → what stands in for it. A module the app or the preset already provides is left alone. */
export const ANALYTICS_MODULES: Record<string, () => Calls> = {
  MixpanelReactNative: mixpanel,
  RNAppsFlyer: () => recorded('appsflyer', 'RNAppsFlyer'),
  IntercomModule: () => recorded('intercom', 'IntercomModule'),
  RNSentry: () => recorded('sentry', 'RNSentry'),
  DdSdk: () => recorded('datadog', 'DdSdk'),
  DdRum: () => recorded('datadog', 'DdRum'),
  DdLogs: () => recorded('datadog', 'DdLogs'),
  DdTrace: () => recorded('datadog', 'DdTrace'),
  DdFlags: () => recorded('datadog'),
  RNFBAnalyticsModule: () => recorded('firebase', 'RNFBAnalyticsModule'),
  RNFBCrashlyticsModule: () => recorded('crashlytics', 'RNFBCrashlyticsModule'),
  NativeRNFBTurboApp: firebaseApp,
  NativeRNFBTurboUtils: () => listed('firebase', 'NativeRNFBTurboUtils', ['androidGetPlayServicesStatus']),
  NativeRNFBTurboAnalytics: () => listed('firebase', 'NativeRNFBTurboAnalytics', FIREBASE_ANALYTICS),
  NativeRNFBTurboCrashlytics: () => listed('crashlytics', 'NativeRNFBTurboCrashlytics', CRASHLYTICS, { isCrashlyticsCollectionEnabled: true }),
  AmplitudeReactNative: () => recorded('amplitude'),
  BrazeReactBridge: () => recorded('braze'),
  RNBranch: () => recorded('branch'),
  Adjust: () => recorded('adjust'),
  BugsnagReactNative: () => recorded('bugsnag'),
  CleverTapReact: () => recorded('clevertap'),
  OneSignal: () => recorded('onesignal'),
  RNOneSignal: () => recorded('onesignal'),
  // The names these SDKs' React Native packages register their native modules under.
  FBAppEventsLogger: () => recorded('meta'),
  RNIterableAPI: () => recorded('iterable'),
  MoEReactBridge: () => recorded('moengage'),
  RNKochavaTracker: () => recorded('kochava'),
  SingularBridge: () => recorded('singular'),
  EmbraceManager: () => recorded('embrace'),
  Instabug: () => recorded('instabug'),
  RTNAirship: () => recorded('airship'),
  RNSnowplowTracker: () => recorded('snowplow'),
  FullStory: () => recorded('fullstory'),
  MParticle: () => recorded('mparticle'),
  RNPendoSDK: () => recorded('pendo'),
  NRMModularAgent: () => recorded('newrelic'),
  CountlyReactNative: () => recorded('countly'),
  RNHeap: () => recorded('heap'),
  PosthogReactNative: () => recorded('posthog'),
};

export const installAnalytics = (): string[] => {
  const rn = require('react-native') as {
    NativeModules: Record<string, unknown>;
    TurboModuleRegistry?: { get?: (name: string) => unknown; getEnforcing?: (name: string) => unknown };
  };
  const standing: Record<string, Calls> = {};
  for (const [name, make] of Object.entries(ANALYTICS_MODULES)) {
    if (rn.NativeModules[name]) continue;
    standing[name] = make();
    rn.NativeModules[name] = standing[name];
  }
  // A new-architecture SDK asks the registry rather than NativeModules.
  const registry = rn.TurboModuleRegistry;
  if (registry?.get) {
    const get = registry.get.bind(registry);
    registry.get = (name: string) => get(name) ?? standing[name] ?? null;
  }
  if (registry?.getEnforcing) {
    const getEnforcing = registry.getEnforcing.bind(registry);
    registry.getEnforcing = (name: string) => standing[name] ?? getEnforcing(name);
  }
  onReset(() => {
    sent.length = 0;
  });
  // The same command fastsim answers: what the app sent since the last `{ take: true }`.
  qa.register('analytics', (params) => {
    const out = sent.slice();
    if ((params as { take?: boolean } | undefined)?.take) sent.length = 0;
    return out;
  });
  return Object.keys(standing);
};
