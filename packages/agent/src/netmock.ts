// `netmock` on a simulator, an emulator or a phone: the same rules a host answers (`lynkeus mock`, a case's
// `app.mock`), answered here, in the app's own XMLHttpRequest, before a request reaches the network. A host that
// stands in for the network registers its own `netmock` and these rules stay empty.
import { addDefault } from './registry';

export type NetRule = {
  method: string;
  path: string;
  status: number;
  body?: string;
  headers?: Record<string, string>;
  delayMs?: number;
  times?: number;
  hits: number;
  lost?: boolean;
};

/** Requests that match wait where they are until the driver releases them; then a rule or the network answers. */
type Hold = { method: string; path: string; times?: number; hits: number };
type Held = { method: string; path: string; since: number; go: () => void };

let rules: NetRule[] = [];
let holds: Hold[] = [];
let held: Held[] = [];
let outside: () => number = () => 0;

/** A host that holds requests itself (the headless fence) says how many it holds, so they are counted as held. */
export const countHeldFrom = (count: () => number): void => {
  outside = count;
};

/** Requests waiting for a release: out as far as the app can tell, but not something a wait should wait for. */
export const heldCount = (): number => held.length + outside();

// Read from the text, not through `URL`: React Native's adds a slash to a URL with no query, so `/v3/user` would be
// `/v3/user/` and a rule anchored with `$` would never match it.
export const pathOf = (url: string) => {
  const rest = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(.*)$/i.exec(url)?.[1] ?? url;
  const path = rest.split('#')[0]!;
  return path.startsWith('/') ? path : `/${path}`;
};

// A slash that ends the path is no part of what a rule names: a route copied from a device's request list
// (`/eligibility/`) matches the same request elsewhere (`/eligibility?eligible=true`).
const looseSlash = (path: string) => path.replace(/\/(?=[?#]|$)/g, '');

export const matches = (rule: Pick<NetRule, 'method' | 'path'>, method: string, path: string) =>
  (rule.method === '*' || rule.method === method) &&
  (rule.path.startsWith('^') ? new RegExp(rule.path).test(path) : path.includes(rule.path) || looseSlash(path).includes(looseSlash(rule.path)));

/** The rule that answers this request instead of the network, counted as used; null when none does. */
export const mockFor = (method: string, url: string): NetRule | null => {
  if (rules.length === 0) return null;
  const path = pathOf(url);
  const rule = rules.find((r) => (r.times === undefined || r.hits < r.times) && matches(r, method.toUpperCase(), path));
  if (rule) rule.hits += 1;
  return rule ?? null;
};

/** A promise the driver settles by releasing the request, or null when no hold applies to it. */
export const holdFor = (method: string, url: string): Promise<void> | null => {
  if (holds.length === 0) return null;
  const path = pathOf(url);
  const gate = holds.find((h) => (h.times === undefined || h.hits < h.times) && matches(h, method.toUpperCase(), path));
  if (!gate) return null;
  gate.hits += 1;
  return new Promise<void>((go) => {
    held.push({ method: method.toUpperCase(), path, since: Date.now(), go });
  });
};

const releaseHeld = (route?: { method: string; path: string }): number => {
  const released = held.filter((h) => !route || matches(route, h.method, h.path));
  held = held.filter((h) => !released.includes(h));
  for (const h of released) h.go();
  return released.length;
};

type RnXhr = XMLHttpRequest & {
  __didCreateRequest?: (id: number) => void;
  __didReceiveResponse?: (id: number, status: number, headers?: Record<string, string>, url?: string) => void;
  __didReceiveData?: (id: number, data: unknown) => void;
  __didReceiveIncrementalData?: (id: number, data: string, progress: number, total: number) => void;
  __didReceiveDataProgress?: (id: number, progress: number, total: number) => void;
  __didCompleteResponse?: (id: number, error: string, timedOut: boolean) => void;
};

let fakeId = 0;

/**
 * Answers a request from a rule through React Native's own XMLHttpRequest callbacks, as its networking module would.
 * False when this is not React Native's XMLHttpRequest: the request then goes to the network.
 */
export const answer = (xhr: XMLHttpRequest, rule: NetRule, url: string): boolean => {
  const rn = xhr as RnXhr;
  if (!rn.__didCreateRequest || !rn.__didReceiveResponse || !rn.__didReceiveData || !rn.__didCompleteResponse) return false;
  // Below any id the native module hands out, so no real response is taken for this one.
  fakeId -= 1;
  const id = fakeId;
  const body = rule.body ?? (rule.status === 204 ? '' : '{}');
  setTimeout(() => {
    rn.__didCreateRequest!(id);
    rn.__didReceiveResponse!(id, rule.status, { 'content-type': 'application/json', ...rule.headers }, url);
    // fetch asks for a blob: React Native reads a blob's response from the data its Blob keeps.
    const data = xhr.responseType === 'blob' && typeof Blob !== 'undefined' ? (new Blob([body]) as Blob & { data?: unknown }).data : body;
    rn.__didReceiveData!(id, data);
    rn.__didCompleteResponse!(id, '', false);
  }, rule.delayMs ?? 0);
  return true;
};

/**
 * A lost connection loses the answer, not the request: the server still gets it and acts on it, as on a host. The
 * request goes to the network as usual, and whatever comes back reaches the app as a failed request. False when this
 * is not React Native's XMLHttpRequest: the request then goes out with its answer.
 */
export const loseAnswer = (xhr: XMLHttpRequest): boolean => {
  const rn = xhr as RnXhr;
  const complete = rn.__didCompleteResponse;
  if (!rn.__didCreateRequest || !rn.__didReceiveResponse || !rn.__didReceiveData || !complete) return false;
  rn.__didReceiveResponse = () => undefined;
  rn.__didReceiveData = () => undefined;
  rn.__didReceiveIncrementalData = () => undefined;
  rn.__didReceiveDataProgress = () => undefined;
  rn.__didCompleteResponse = (id) => complete.call(rn, id, 'Network request failed', false);
  return true;
};

export const installNetmock = (): void => {
  addDefault('netmock', (params) => {
    const p = (params ?? {}) as Partial<NetRule> & { action?: string };
    switch (p.action ?? 'add') {
      case 'add': {
        if (!p.path) throw new Error('netmock: add needs a path (substring, or ^regex)');
        rules.unshift({
          method: (p.method ?? '*').toUpperCase(),
          path: p.path,
          status: p.status ?? 200,
          body: typeof p.body === 'string' || p.body === undefined ? p.body : JSON.stringify(p.body),
          headers: p.headers,
          delayMs: p.delayMs,
          times: p.times,
          hits: 0,
          lost: p.lost,
        });
        return { rules: rules.length };
      }
      case 'hold':
        if (!p.path) throw new Error('netmock: hold needs a path (substring, or ^regex)');
        holds.unshift({ method: (p.method ?? '*').toUpperCase(), path: p.path, times: p.times, hits: 0 });
        return { holds: holds.length, held: held.length };
      case 'release':
        return {
          released: releaseHeld(p.path ? { method: (p.method ?? '*').toUpperCase(), path: p.path } : undefined),
          held: held.length,
        };
      case 'clear':
        rules = [];
        holds = [];
        releaseHeld();
        return { rules: 0 };
      case 'list':
        return { rules, holds, held: held.map((h) => ({ method: h.method, path: h.path, heldMs: Date.now() - h.since })) };
      default:
        throw new Error(`netmock: "${p.action}" is answered by a host only; add, hold, release, clear and list work on a device`);
    }
  });
};
