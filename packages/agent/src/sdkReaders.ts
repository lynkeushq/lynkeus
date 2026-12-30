// What each analytics, crash and RUM SDK's native call says: the event name and its properties. Shared by the agent,
// which wraps the modules on a simulator or a device, and by the headless host, which stands in for them.

/** The event a call made: `[name, properties]`. A call that is not one (a read, setup, an SDK's own noise) answers []. */
export type SdkEvents = (args: unknown[]) => [unknown, unknown?][];

export type SdkModule = {
  sdk: string;
  methods?: Record<string, SdkEvents>;
  /** Every other call of the module is kept too, for SDKs whose calls are not events (support chat, crash breadcrumbs). */
  every?: true;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const lastObject = (args: unknown[]) => [...args].reverse().find(isObject);

/**
 * A call to an SDK with no event of its own, named as fastsim names it: the method, then its first text argument; its
 * last object argument as the properties.
 */
export const asCall =
  (method: string): SdkEvents =>
  (args) => {
    const text = args.find((a) => typeof a === 'string') as string | undefined;
    return [[text === undefined ? method : `${method}: ${text.slice(0, 120)}`, lastObject(args)]];
  };

const one =
  (read: (args: unknown[]) => [unknown, unknown?]): SdkEvents =>
  (args) => [read(args)];

const none: SdkEvents = () => [];

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const base64Bytes = (text: string): number[] => {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const c of text) {
    const value = B64.indexOf(c);
    if (value < 0) continue;
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return out;
};

// Hermes has no TextDecoder everywhere; an attachment's bytes that are not UTF-8 become replacement characters.
const utf8 = (bytes: number[]): string => {
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i]!;
    const length = b < 0x80 ? 1 : b >> 5 === 6 ? 2 : b >> 4 === 14 ? 3 : b >> 3 === 30 ? 4 : 0;
    if (!length || i + length > bytes.length) {
      out += '�';
      i += 1;
      continue;
    }
    let code = length === 1 ? b : b & (0xff >> (length + 1));
    for (let k = 1; k < length; k++) code = (code << 6) | (bytes[i + k]! & 0x3f);
    out += String.fromCodePoint(code);
    i += length;
  }
  return out;
};

const json = (bytes: number[]): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(utf8(bytes)) as unknown;
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** The items of a Sentry envelope: a header line, then each item's header line and payload. */
const envelopeItems = (bytes: number[]): { type: string; payload: number[] }[] => {
  const items: { type: string; payload: number[] }[] = [];
  let at = 0;
  const line = () => {
    const end = bytes.indexOf(10, at);
    const out = bytes.slice(at, end < 0 ? bytes.length : end);
    at = end < 0 ? bytes.length : end + 1;
    return out;
  };
  line();
  while (at < bytes.length) {
    const header = json(line());
    if (!header) break;
    let payload: number[];
    if (typeof header.length === 'number') {
      payload = bytes.slice(at, at + header.length);
      at += header.length + 1;
    } else payload = line();
    items.push({ type: String(header.type), payload });
  }
  return items;
};

type SentryEvent = {
  message?: string | { formatted?: string; message?: string };
  level?: string;
  transaction?: string;
  tags?: Record<string, unknown>;
  exception?: { values?: { type?: string; value?: string; mechanism?: { handled?: boolean; synthetic?: boolean } }[] };
};

const sentryEvent = (type: string, event: SentryEvent): [unknown, unknown?] | undefined => {
  const tags = event.tags && Object.keys(event.tags).length ? { tags: event.tags } : {};
  if (type === 'transaction') return [`transaction: ${event.transaction ?? 'unnamed'}`, tags];
  const message = typeof event.message === 'string' ? event.message : (event.message?.formatted ?? event.message?.message);
  // The thrown error is the last of its causes. A captured message carries a stand-in one, for its stack.
  const thrown = event.exception?.values?.at(-1);
  if (thrown && !(message && thrown.mechanism?.synthetic)) {
    const handled = thrown.mechanism?.handled;
    return [
      `error: ${thrown.type ?? 'Error'}: ${String(thrown.value ?? '').slice(0, 200)}`,
      { level: event.level ?? 'error', ...(handled === undefined ? {} : { handled }), ...tags },
    ];
  }
  return message ? [`message: ${message.slice(0, 200)}`, { level: event.level ?? 'info', ...tags }] : undefined;
};

/** The errors, messages and transactions an envelope carries; sessions, replays and client reports are the SDK's own. */
export const sentryEnvelope = (bytes: unknown): [unknown, unknown?][] => {
  const raw = typeof bytes === 'string' ? base64Bytes(bytes) : Array.isArray(bytes) ? (bytes as number[]) : [];
  return envelopeItems(raw).flatMap(({ type, payload }) => {
    if (type !== 'event' && type !== 'transaction') return [];
    const event = json(payload) as SentryEvent | undefined;
    const said = event && sentryEvent(type, event);
    return said ? [said] : [];
  });
};

// The SDK leaves a breadcrumb for every console line, request and touch: the run already keeps those as its own.
const SENTRY_AUTOMATIC = /^(console|xhr|fetch|http|touch|sentry|ui\b|app\.)/;

const SENTRY: SdkModule = {
  sdk: 'sentry',
  methods: {
    captureEnvelope: (a) => sentryEnvelope(a[0]),
    addBreadcrumb: (a) => {
      const crumb = isObject(a[0]) ? a[0] : {};
      if (typeof crumb.category === 'string' && SENTRY_AUTOMATIC.test(crumb.category)) return [];
      return [[`breadcrumb: ${String(crumb.message ?? crumb.category ?? '').slice(0, 120)}`, crumb]];
    },
    setUser: (a) => (a[0] || a[1] ? [['$identify', a[0] ?? a[1]]] : []),
    crash: one(() => ['crash']),
  },
};

const named =
  (label: string, nameAt: number): SdkEvents =>
  (args) => [[`${label}: ${String(args[nameAt]).slice(0, 200)}`, lastObject(args)]];

const DATADOG: Record<string, SdkModule> = {
  DdRum: {
    sdk: 'datadog',
    methods: {
      startView: named('view', 1),
      addAction: named('action', 1),
      startAction: named('action', 1),
      addError: (a) => [[`error: ${String(a[0]).slice(0, 200)}`, { source: a[1], ...lastObject(a) }]],
      addFeatureFlagEvaluation: named('feature flag', 0),
    },
  },
  DdLogs: {
    sdk: 'datadog',
    methods: Object.fromEntries(['debug', 'info', 'warn', 'error'].flatMap((level) => [level, `${level}WithError`].map((m) => [m, named(`log ${level}`, 0)]))),
  },
  DdTrace: { sdk: 'datadog', methods: { startSpan: named('span', 0) } },
  DdSdk: { sdk: 'datadog', methods: { setUserInfo: (a) => [['$identify', a[0]]] } },
};

const firebaseAnalytics: SdkModule = {
  sdk: 'firebase',
  methods: { logEvent: one((a) => [a[0], a[1]]), setUserId: (a) => (a[0] ? [['$identify', { user_id: a[0] }]] : []) },
};

const crashlytics: SdkModule = {
  sdk: 'crashlytics',
  methods: Object.fromEntries(
    ['log', 'logPromise', 'recordError', 'recordErrorPromise', 'setUserId', 'crash'].map((m) => [m, asCall(m.replace('Promise', ''))]),
  ),
};

const appsFlyer: SdkModule = {
  sdk: 'appsflyer',
  methods: {
    logEvent: one((a) => [a[0], a[1]]),
    // AppsFlyer 7 sends every call through one method, as JSON naming the method it means.
    executeRpc: (a) => {
      const request = JSON.parse(String(a[0])) as { method?: string; params?: Record<string, unknown> };
      if (request.method === 'logEvent') return [[request.params?.eventName, request.params?.eventValues]];
      if (request.method === 'setCustomerUserId') return [['$identify', request.params]];
      return [];
    },
  },
};

/** Native module → how to read its calls. Mixpanel passes its token first. */
export const SDK_MODULES: Record<string, SdkModule> = {
  MixpanelReactNative: {
    sdk: 'mixpanel',
    methods: {
      track: one((a) => [a[1], a[2]]),
      trackWithGroups: one((a) => [a[1], a[2]]),
      identify: one((a) => ['$identify', { distinct_id: a[1] }]),
      reset: one(() => ['$reset']),
    },
  },
  RNAppsFlyer: appsFlyer,
  RNFBAnalyticsModule: firebaseAnalytics,
  NativeRNFBTurboAnalytics: firebaseAnalytics,
  RNFBCrashlyticsModule: { sdk: 'crashlytics', every: true },
  NativeRNFBTurboCrashlytics: crashlytics,
  RNSentry: SENTRY,
  ...DATADOG,
  IntercomModule: { sdk: 'intercom', every: true },
};

// Reads that answer the SDK something and the event emitter's bookkeeping.
const QUIET = /^(get|fetch|is|has|addListener$|removeListeners$|getConstants$)/;

/** The reader for one call of a module, if the call can be an event. */
export const sdkReader = (module: SdkModule, method: string): SdkEvents | undefined => {
  const own = module.methods?.[method];
  if (own) return own;
  if (!module.every) return undefined;
  return QUIET.test(method) ? none : asCall(method);
};
