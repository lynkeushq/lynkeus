// `netpatch`: the request reaches the real server, and the JSON its answer carries is changed before the app reads it
// (`lynkeus mock --patch`, a case's `app.mock` with `patch`). Applied here, in the agent's own wrappers of
// XMLHttpRequest and fetch, on every host: a host's own `netmock` answers before the network and never sees a real
// answer, so patches cannot be one of its rules.
import { matches, pathOf } from './netmock';
import { addDefault } from './registry';

type Json = Record<string, unknown>;

export type PatchRule = {
  method: string;
  path: string;
  patch: Json;
  /** Dotted paths deleted from the answer after the merge (`data.user`, `items.0.price`): a patch's null sets null. */
  remove?: string[];
  times?: number;
  /** Requests the rule matched. */
  hits: number;
  /** Answers it changed: fewer than hits when an answer was no JSON object, or never came. */
  patched: number;
  /** Why the last matched answer went to the app unchanged. */
  unchanged?: string;
  /** Given when the host started the app, until the driver sends the same patch. */
  preset?: boolean;
};

/**
 * The patches a host started the app with (`LYNKEUS_NET_PATCHES`: those of a case's mocks), as JSON text the host puts
 * here before the app's code runs: the app's first request leaves before the driver could send them.
 */
const PRESETS = '__lynkeusNetPatches';

/** Marks an answer a patch changed on a Node host, where the app's XMLHttpRequest reads it through fetch. */
export const PATCHED_HEADER = 'x-lynkeus-patched';
const MOCKED_HEADER = 'x-lynkeus-mocked';

let rules: PatchRule[] = [];

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `{ $add: [...] }`, `{ $remove: [...] }` or both: a change to the list that is there, which a plain list replaces. */
const isListChange = (value: unknown): value is { $add?: unknown[]; $remove?: unknown[] } =>
  isObject(value) && Object.keys(value).length > 0 && Object.entries(value).every(([k, v]) => (k === '$add' || k === '$remove') && Array.isArray(v));

const changeList = (base: unknown, change: { $add?: unknown[]; $remove?: unknown[] }): unknown[] => {
  const texts = (items: unknown[] = []) => new Set(items.map((item) => JSON.stringify(item)));
  const gone = texts(change.$remove);
  const kept = (Array.isArray(base) ? base : []).filter((item) => !gone.has(JSON.stringify(item)));
  const there = texts(kept);
  return [...kept, ...(change.$add ?? []).filter((item) => !there.has(JSON.stringify(item)))];
};

/** Objects merge key by key; anything else in the patch, a list or null included, takes the place of what was there. */
export const mergePatch = (base: unknown, patch: unknown): unknown => {
  if (isListChange(patch)) return changeList(base, patch);
  if (!isObject(patch)) return patch;
  const from = isObject(base) ? base : {};
  const out: Json = { ...from };
  for (const [key, value] of Object.entries(patch)) {
    const merged = mergePatch(Object.hasOwn(from, key) ? from[key] : undefined, value);
    // Defined, not assigned: a "__proto__" key in the JSON is a key, not the object's prototype.
    Object.defineProperty(out, key, { value: merged, enumerable: true, writable: true, configurable: true });
  }
  return out;
};

/** The answer with the key at a dotted path deleted (a list's item by its index, the list closing up); nothing when absent. */
export const removePath = (body: unknown, path: string): void => {
  const parts = path.split('.');
  let at: unknown = body;
  for (const part of parts.slice(0, -1)) {
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, part)) return;
    at = (at as Json)[part];
  }
  const last = parts.at(-1)!;
  if (Array.isArray(at)) {
    if (/^\d+$/.test(last) && Number(last) < at.length) at.splice(Number(last), 1);
  } else if (isObject(at) && Object.hasOwn(at, last)) delete at[last];
};

/** The rule that patches this request's answer, counted as used; null when none does. */
export const patchFor = (method: string, url: string): PatchRule | null => {
  if (rules.length === 0) return null;
  const path = pathOf(url);
  const rule = rules.find((r) => (r.times === undefined || r.hits < r.times) && matches(r, method.toUpperCase(), path));
  if (rule) rule.hits += 1;
  return rule ?? null;
};

/** The answer's text with the rule's patch merged in, or null (and the reason kept on the rule) when it is no JSON object. */
export const patchText = (rule: PatchRule, text: unknown): string | null => {
  if (typeof text !== 'string') {
    rule.unchanged = 'the answer was not read as text';
    return null;
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    rule.unchanged = text.trim() === '' ? 'the answer had no body' : 'the answer was not JSON';
    return null;
  }
  // A list answer has no keys to merge into, but `remove` alone can still take its items out (`0`, `0.price`).
  const listRemoval = Array.isArray(body) && (rule.remove?.length ?? 0) > 0 && Object.keys(rule.patch).length === 0;
  if (!isObject(body) && !listRemoval) {
    rule.unchanged = Array.isArray(body)
      ? 'the answer was a JSON list, which a patch cannot merge into (remove alone takes its items out)'
      : 'the answer was JSON but not an object';
    return null;
  }
  rule.patched += 1;
  const merged = listRemoval ? body : mergePatch(body, rule.patch);
  for (const path of rule.remove ?? []) removePath(merged, path);
  return JSON.stringify(merged);
};

type RnXhr = XMLHttpRequest & {
  __didCreateRequest?: (id: number) => void;
  __didReceiveResponse?: (id: number, status: number, headers?: Record<string, string>, url?: string) => void;
  __didReceiveData?: (id: number, data: unknown) => void;
  __didReceiveIncrementalData?: (id: number, data: string, progress: number, total: number) => void;
  __didReceiveDataProgress?: (id: number, progress: number, total: number) => void;
  __didCompleteResponse?: (id: number, error: string, timedOut: boolean) => void;
};

/**
 * Patches the answer a request sent through React Native's own XMLHttpRequest gets: true when a rule applies, and
 * `onPatched` is called once the body is changed. False when this is not React Native's XMLHttpRequest (a Node host's,
 * whose fetch is patched instead) or no rule matches.
 */
export const patchXhr = (xhr: XMLHttpRequest, method: string, url: string, onPatched: () => void): boolean => {
  const rn = xhr as RnXhr;
  const create = rn.__didCreateRequest;
  const response = rn.__didReceiveResponse;
  const data = rn.__didReceiveData;
  const complete = rn.__didCompleteResponse;
  if (!create || !response || !data || !complete) return false;
  const rule = patchFor(method, url);
  if (!rule) return false;
  // fetch asks for a blob, which the native module keeps on its side; as text, the body is here to change, and
  // whatwg-fetch builds its Response from a string as well. '' and 'json' are read as text already.
  if (xhr.responseType === 'blob') xhr.responseType = 'text';
  let id: number | undefined;
  let mocked = false;
  let chunks: string | undefined;
  // React Native's networking events reach every XMLHttpRequest it has; each keeps only its own request's.
  const mine = (requestId: number) => requestId === (id ?? (rn as { _requestId?: number })._requestId);
  const deliver = (requestId: number, body: unknown) => {
    const text = mocked ? null : patchText(rule, body);
    if (mocked) rule.unchanged = 'a mock answered it, not the server';
    if (text !== null) onPatched();
    data.call(rn, requestId, text ?? body);
  };
  rn.__didCreateRequest = (requestId) => {
    id = requestId;
    create.call(rn, requestId);
  };
  rn.__didReceiveResponse = (requestId, status, headers, responseUrl) => {
    if (mine(requestId) && headers && Object.keys(headers).some((k) => k.toLowerCase() === MOCKED_HEADER)) mocked = true;
    response.call(rn, requestId, status, headers, responseUrl);
  };
  rn.__didReceiveData = (requestId, body) => (mine(requestId) ? deliver(requestId, body) : data.call(rn, requestId, body));
  const incremental = rn.__didReceiveIncrementalData;
  if (incremental) {
    // With incremental events the body comes in pieces and no whole one follows: the pieces are kept and the app gets
    // the patched whole when the request completes.
    rn.__didReceiveIncrementalData = (requestId, text, progress, total) => {
      if (!mine(requestId)) return incremental.call(rn, requestId, text, progress, total);
      chunks = (chunks ?? '') + text;
      rn.__didReceiveDataProgress?.call(rn, requestId, progress, total);
    };
  }
  rn.__didCompleteResponse = (requestId, error, timedOut) => {
    if (mine(requestId) && chunks !== undefined && !error) deliver(requestId, chunks);
    complete.call(rn, requestId, error, timedOut);
  };
  return true;
};

/** The answer a Node host's fetch gave, with the patch of the rule that matches it merged into its JSON. */
export const patchResponse = async (method: string, url: string, response: Response): Promise<Response> => {
  if (rules.length === 0 || response.headers?.get?.(MOCKED_HEADER)) return response;
  const rule = patchFor(method, url);
  if (!rule) return response;
  const Built = (globalThis as { Response?: typeof Response }).Response;
  if (typeof Built !== 'function') {
    rule.unchanged = 'this host has no Response to build the patched answer with';
    return response;
  }
  let text: string | null;
  try {
    text = patchText(rule, await response.clone().text());
  } catch {
    rule.unchanged = 'the answer could not be read';
    return response;
  }
  if (text === null) return response;
  const headers = new Headers(response.headers);
  headers.set(PATCHED_HEADER, '1');
  headers.delete('content-length');
  // The body is read as text already: the encoding the server named was undone on the way.
  headers.delete('content-encoding');
  const patched = new Built(text, { status: response.status, statusText: response.statusText, headers });
  if (response.url) Object.defineProperty(patched, 'url', { value: response.url });
  return patched;
};

/** A fetch whose answers are patched, for what a Node host's XMLHttpRequest sends through. */
export const patchingFetch =
  (original: typeof fetch): typeof fetch =>
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await original(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
    return patchResponse(method, url, response);
  };

const removeOf = (value: unknown): string[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string' || p === '' || p.split('.').includes('')))
    throw new Error('netpatch: remove is a list of dotted paths into the answer, like ["user", "data.items.0.price"]');
  return value as string[];
};

const patchOf = (value: unknown): Json => {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!isObject(parsed)) throw new Error('netpatch: patch is a JSON object, merged into the JSON body of the answer');
  return parsed;
};

type NetPatch = { action?: string; method?: string; path?: string; patch?: unknown; remove?: unknown; times?: number; keep?: string };

const patchRuleOf = (p: NetPatch & { path: string }): PatchRule => {
  const remove = removeOf(p.remove);
  return {
    method: (p.method ?? '*').toUpperCase(),
    path: p.path,
    patch: p.patch === undefined && remove ? {} : patchOf(p.patch),
    ...(remove ? { remove } : {}),
    times: p.times,
    hits: 0,
    patched: 0,
  };
};

const shapeOf = (r: PatchRule) => JSON.stringify([r.method, r.path, r.patch, r.remove, r.times]);

const takePresets = (): void => {
  const host = globalThis as Record<string, unknown>;
  const given = host[PRESETS];
  if (typeof given !== 'string') return;
  delete host[PRESETS];
  try {
    for (const p of JSON.parse(given) as NetPatch[]) if (p?.path) rules.unshift({ ...patchRuleOf({ ...p, path: p.path }), preset: true });
  } catch {
    console.warn('[lynkeus] LYNKEUS_NET_PATCHES is not a JSON list of patches; ignored');
  }
};

export const installNetpatch = (): void => {
  takePresets();
  addDefault('netpatch', (params) => {
    const p = (params ?? {}) as NetPatch;
    switch (p.action ?? 'add') {
      case 'add': {
        if (!p.path) throw new Error('netpatch: add needs a path (substring, or ^regex)');
        const rule = patchRuleOf({ ...p, path: p.path });
        const { remove } = rule;
        // The same patch the host started the app with: in force since the launch, hits and all.
        const preset = rules.find((r) => r.preset && shapeOf(r) === shapeOf(rule));
        if (preset) delete preset.preset;
        else rules.unshift(rule);
        // Said back, so a caller knows the paths were kept (an older agent drops what it does not read).
        return { patches: rules.length, ...(remove ? { removes: remove.length } : {}) };
      }
      case 'clear':
        // `keep: 'preset'`: what an earlier case left goes, what this case's host started with stays.
        rules = p.keep === 'preset' ? rules.filter((r) => r.preset) : [];
        return { patches: rules.length };
      case 'list':
        return { patches: rules };
      default:
        throw new Error(`netpatch: "${p.action}" is not an action; add, clear and list are`);
    }
  });
};
