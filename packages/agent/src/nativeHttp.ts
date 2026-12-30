import { mockFor, type NetRule } from './netmock';
import { addDefault } from './registry';
import { trackNative } from './requests';

/**
 * Requests a native HTTP client sends (Nitro fetch, SSL pinning modules, an app's own network client) leave from native code, past the XMLHttpRequest the agent watches. Their modules are wrapped where
 * the app gets them, so each call that names a URL and answers a Promise is kept and traced as a request, the module
 * method named as `via`. Only modules whose names say HTTP are touched, and of them only calls with a URL among their
 * arguments that return a Promise: any other module (storage, analytics, the device) is returned as it is, and pays
 * nothing. A development build only.
 */
type Module = Record<string, unknown>;
type Registry = { get?: (name: string) => unknown; getEnforcing?: (name: string) => unknown };

// What a native HTTP client's module is called, by the words such names use (NetworkClient, HttpClient, ApiClient,
// NitroFetch, RNSslPinning, ReactNativeBlobUtil); a module named otherwise is observed once cases.nativeHttp names it.
export const HTTP_MODULE = /network|http|fetch|request|api.?client|ssl.?pinning|blob.?util/i;
// Looked up at once, for an app that got them before the agent loaded: the modules of widely used libraries only
// (react-native-nitro-fetch, react-native-ssl-pinning, rn-fetch-blob, react-native-blob-util).
const KNOWN = ['NitroFetch', 'RNSslPinning', 'RNFetchBlob', 'ReactNativeBlobUtil'];
// Modules the project's cases.nativeHttp names: observed whatever they are called.
const declared = new Set<string>();
let lookups: { registry?: Registry; legacy: Record<string, unknown> } = { legacy: {} };
const VERBS = /^(get|post|put|patch|delete|head|options)$/i;
// The methods that send a request: a verb, an upload, a download, a fetch. A client's other calls take its base URL
// too (`createClientFor`, `addClientHeadersFor`) and send nothing.
const SENDS = /^(get|post|put|patch|delete|head|options)$|^(upload|download|fetch|request|send)/i;

const isUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//i.test(v);

/** The URL a call names: one argument that is one, else a base URL and the path after it, else an object's url. */
export const urlOf = (args: unknown[]): string | undefined => {
  const at = args.findIndex(isUrl);
  if (at !== -1) {
    const next: unknown = args[at + 1];
    const path: string | undefined =
      typeof next === 'string' && next !== '' && !/^https?:\/\//i.test(next) && /^\/?[\w\-.~%!$&'()*+,;=:@/?#[\]]*$/.test(next) ? next : undefined;
    const base = args[at] as string;
    return path ? `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}` : base;
  }
  for (const arg of args)
    if (arg && typeof arg === 'object') {
      const o = arg as Record<string, unknown>;
      if (isUrl(o.url)) return o.url;
    }
  return undefined;
};

const methodOf = (name: string, args: unknown[]): string => {
  const verb = name.replace(/^method/i, '');
  if (VERBS.test(verb)) return verb.toUpperCase();
  if (/^upload/i.test(name)) return 'POST';
  for (const arg of args)
    if (arg && typeof arg === 'object' && typeof (arg as { method?: unknown }).method === 'string') return (arg as { method: string }).method.toUpperCase();
  return 'GET';
};

const statusOf = (answer: unknown): number => {
  const a = (answer ?? {}) as Record<string, unknown>;
  const status = [a.status, a.code, a.statusCode].find((v) => typeof v === 'number');
  return typeof status === 'number' ? status : a.ok === false ? 0 : 200;
};

const held: Module[] = [];

/**
 * How a client's answer is built, field by field, so a mock can answer in its shape (`cases.nativeHttp` in
 * lynkeus.config.json, sent by the runner), such as `{ status: 'code', ok: 'ok', headers: 'headers', body: 'data' }`.
 */
export type AnswerShape = { status: string; body: string; ok?: string; headers?: string };
let shapes: Record<string, AnswerShape> = {};
/** Mocks that matched a client with no shape: each failed the app's call, and fails the case's step. */
const unshaped: { via: string; method: string; url: string; said: string }[] = [];

addDefault('nativeHttp', (params) => {
  const p = (params ?? {}) as { shapes?: Record<string, AnswerShape>; take?: boolean };
  if (p.shapes) {
    shapes = p.shapes;
    // A client the project names is one, whatever its name says; the app may hold it already, so it is wrapped now.
    for (const name of Object.keys(shapes)) {
      declared.add(name);
      observeModule(name, moduleNamed(name));
    }
  }
  const out = { shapes: Object.keys(shapes), unshaped: [...unshaped] };
  if (p.take) unshaped.length = 0;
  return out;
});

const answerIn = (shape: AnswerShape, rule: NetRule): Record<string, unknown> => {
  let body: unknown = rule.body;
  try {
    body = rule.body === undefined ? undefined : JSON.parse(rule.body);
  } catch {
    // A body that is no JSON goes as the text it is.
  }
  return {
    [shape.status]: rule.status,
    ...(shape.ok ? { [shape.ok]: rule.status < 400 } : {}),
    ...(shape.headers ? { [shape.headers]: rule.headers ?? {} } : {}),
    [shape.body]: body,
  };
};

const later = (ms: number | undefined) => new Promise<void>((done) => (ms ? setTimeout(done, ms) : done()));

/** A case's mock answering a native client's call, in the client's own shape; it fails loudly when there is none. */
const mocked = async (name: string, method: string, verb: string, url: string, rule: NetRule, finish: ReturnType<typeof trackNative>) => {
  const shape = shapes[name];
  if (!shape) {
    const said = `lynkeus: app.mock matched ${name}.${method} (${verb} ${url}), a native HTTP client, and Lynkeus does not know the shape of its answer: set cases.nativeHttp.${name} in lynkeus.config.json, e.g. { "status": "code", "ok": "ok", "headers": "headers", "body": "data" }`;
    unshaped.push({ via: `${name}.${method}`, method: verb, url, said });
    const error = new Error(said);
    finish(0, error);
    throw error;
  }
  await later(rule.delayMs);
  if (rule.lost) {
    const error = new Error('Network request failed');
    finish(0, error);
    throw error;
  }
  const answer = answerIn(shape, rule);
  finish(rule.status, undefined, { headers: rule.headers, body: rule.body }, true);
  return answer;
};

const moduleNamed = (name: string): unknown => {
  try {
    return lookups.registry?.get?.(name) ?? lookups.legacy[name];
  } catch {
    return undefined;
  }
};

/** Wraps a module's methods in place, once; answers whether it did. */
export const observeModule = (name: string, module: unknown): boolean => {
  if (!module || typeof module !== 'object' || held.includes(module as Module) || !(HTTP_MODULE.test(name) || declared.has(name))) return false;
  const target = module as Module;
  // A TurboModule's methods sit on its prototype (a host object): `for in` finds them where Object.keys does not.
  const methods: string[] = [];
  for (const key in target) if (typeof target[key] === 'function' && SENDS.test(key)) methods.push(key);
  let any = false;
  for (const method of methods) {
    const original = target[method] as (...a: unknown[]) => unknown;
    const wrapped = (...args: unknown[]) => {
      const url = urlOf(args);
      if (!url) return original.apply(target, args);
      const startedAt = Date.now();
      const verb = methodOf(method, args);
      const options = args.find((a) => a && typeof a === 'object') as { headers?: Record<string, string>; body?: unknown } | undefined;
      // A case's mock answers before the native side is asked, as it does for XMLHttpRequest.
      const rule = mockFor(verb, url);
      if (rule) return mocked(name, method, verb, url, rule, trackNative(verb, url, `${name}.${method}`, startedAt, options));
      const result = original.apply(target, args);
      if (!result || typeof (result as Promise<unknown>).then !== 'function') return result;
      const finish = trackNative(verb, url, `${name}.${method}`, startedAt, options);
      return (result as Promise<unknown>).then(
        (answer) => {
          const a = (answer ?? {}) as { headers?: Record<string, string>; data?: unknown; body?: unknown };
          finish(statusOf(answer), undefined, { headers: a.headers, body: a.data ?? a.body });
          return answer;
        },
        (error: unknown) => {
          // A native module rejects with { code, message, domain } (an NSError): NSURLErrorDomain -1009, say.
          const e = (error ?? {}) as { message?: unknown; code?: unknown; domain?: unknown };
          const said =
            typeof e.message === 'string' ? new Error(`${e.message}${e.domain !== undefined ? ` (${String(e.domain)} ${String(e.code)})` : ''}`) : error;
          finish(0, said);
          throw error;
        },
      );
    };
    try {
      target[method] = wrapped;
    } catch {}
    // A module the runtime keeps frozen cannot be wrapped: its calls stay unseen.
    if (target[method] === wrapped) any = true;
  }
  if (any) held.push(target);
  return any;
};

/**
 * Wraps the native HTTP clients the app has: those already looked up (known names), and any looked up later through
 * the registry. Answers the names wrapped now.
 */
export const observeNativeHttp = (registry: Registry | undefined, legacy: Record<string, unknown> = {}): string[] => {
  if (typeof __DEV__ !== 'undefined' && !__DEV__) return [];
  const wrapped: string[] = [];
  lookups = { registry, legacy };
  for (const name of KNOWN) if (observeModule(name, moduleNamed(name))) wrapped.push(name);
  if (registry) {
    for (const key of ['get', 'getEnforcing'] as const) {
      const lookup = registry[key];
      if (typeof lookup !== 'function') continue;
      const looking = (name: string) => {
        const module = lookup.call(registry, name);
        // Only a name that says HTTP, or one the project named, is looked at any further: every other module comes back as it is.
        if (HTTP_MODULE.test(name) || declared.has(name)) observeModule(name, module);
        return module;
      };
      try {
        registry[key] = looking;
      } catch {}
    }
  }
  return wrapped;
};
