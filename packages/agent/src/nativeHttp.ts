import { trackNative } from './requests';

/**
 * Requests a native HTTP client sends (Mattermost's @mattermost/react-native-network-client, Nitro fetch, SSL
 * pinning modules) leave from native code, past the XMLHttpRequest the agent watches. Their modules are wrapped where
 * the app gets them, so each call that names a URL and answers a Promise is kept and traced as a request, the module
 * method named as `via`. Only modules whose names say HTTP are touched, and of them only calls with a URL among their
 * arguments that return a Promise: any other module (storage, analytics, the device) is returned as it is, and pays
 * nothing. A development build only.
 */
type Module = Record<string, unknown>;
type Registry = { get?: (name: string) => unknown; getEnforcing?: (name: string) => unknown };

// What a native HTTP client's module is called: ApiClient and GenericClient (@mattermost/react-native-network-client;
// its WebSocketClient is no HTTP client), NitroFetch, RNSslPinning, RNFetchBlob, ReactNativeBlobUtil, Cronet…
export const HTTP_MODULE = /network|http|fetch|request|api.?client|generic.?client|ssl.?pinning|cronet|blob.?util/i;
const KNOWN = ['ApiClient', 'GenericClient', 'NetworkClient', 'NitroFetch', 'RNSslPinning', 'RNFetchBlob', 'ReactNativeBlobUtil', 'Cronet'];
const VERBS = /^(get|post|put|patch|delete|head|options)$/i;
// The methods that send a request: a verb (network-client's DELETE is `methodDelete`), an upload, a download, a fetch.
// A client's other calls take its base URL too (`createClientFor`, `addClientHeadersFor`) and send nothing.
const SENDS = /^(method)?(get|post|put|patch|delete|head|options)$|^(upload|download|fetch|request|send)/i;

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

/** Wraps a module's methods in place, once; answers whether it did. */
export const observeModule = (name: string, module: unknown): boolean => {
  if (!module || typeof module !== 'object' || held.includes(module as Module) || !HTTP_MODULE.test(name)) return false;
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
      const result = original.apply(target, args);
      if (!result || typeof (result as Promise<unknown>).then !== 'function') return result;
      const options = args.find((a) => a && typeof a === 'object') as { headers?: Record<string, string>; body?: unknown } | undefined;
      const finish = trackNative(methodOf(method, args), url, `${name}.${method}`, startedAt, options);
      return (result as Promise<unknown>).then(
        (answer) => {
          const a = (answer ?? {}) as { headers?: Record<string, string>; data?: unknown; body?: unknown };
          finish(statusOf(answer), undefined, { headers: a.headers, body: a.data ?? a.body });
          return answer;
        },
        (error: unknown) => {
          // network-client rejects with { code, message, domain }: NSURLErrorDomain -1009, say.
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
  for (const name of KNOWN) {
    let module: unknown;
    try {
      module = registry?.get?.(name) ?? legacy[name];
    } catch {
      continue;
    }
    if (observeModule(name, module)) wrapped.push(name);
  }
  if (registry) {
    for (const key of ['get', 'getEnforcing'] as const) {
      const lookup = registry[key];
      if (typeof lookup !== 'function') continue;
      const looking = (name: string) => {
        const module = lookup.call(registry, name);
        // Only a name that says HTTP is looked at any further: every other module comes back as it is.
        if (HTTP_MODULE.test(name)) observeModule(name, module);
        return module;
      };
      try {
        registry[key] = looking;
      } catch {}
    }
  }
  return wrapped;
};
