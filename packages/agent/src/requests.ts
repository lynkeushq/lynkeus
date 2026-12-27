import type { Exchange, RequestRecord } from './protocol';
import { record as trace } from './trace';
import { answer, heldCount, holdFor, installNetmock, loseAnswer, mockFor } from './netmock';
import { installNetpatch, PATCHED_HEADER, patchingFetch, patchResponse, patchXhr } from './netpatch';
import { installSocketmock } from './socketmock';
import { redactString, redactText, SENSITIVE, sensitiveKey } from './redact';

const KEEP = 200;
/**
 * Set on an answer a mock gave instead of the server, by a layer below the app the agent cannot see into (the
 * headless host's network fence, a host's own netmock): such a request is the case's doing, not the backend's.
 */
export const MOCKED_HEADER = 'x-lynkeus-mocked';

const records: RequestRecord[] = [];
// The test step a driver is running, as W3C trace context: a backend that traces files what it did under it.
let traceparent: string | null = null;

/** The `traceContext` command: `{ traceparent }` for the step about to run, null when the case ends. */
export const setTraceContext = (params: unknown): { traceparent: string | null } => {
  const given = (params as { traceparent?: unknown } | undefined)?.traceparent;
  traceparent = typeof given === 'string' && /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/.test(given) ? given : null;
  return { traceparent };
};
// Ids go on rising when the app reloads its JavaScript (`app.refresh`, a fast refresh): a runner asks for the
// requests after the last id it saw, and a counter back at 1 would answer none for the rest of the case.
let nextId = Date.now() * 1000;
let inFlight = 0;
let installed = false;

const decoded = (key: string): string => {
  try {
    return decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    return key;
  }
};

// Query strings are kept for their shape (page, filters), never for secrets. Read as text, not through `URL`: React
// Native's URL adds a slash to the path and, once its searchParams are read, writes the query a second time
// (`/eligibility/?a=1&a=1`), where the same request on another host reads `/eligibility?a=1`.
export const redactUrl = (input: string): string => {
  const hashAt = input.indexOf('#');
  const beforeHash = hashAt === -1 ? input : input.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : input.slice(hashAt);
  const queryAt = beforeHash.indexOf('?');
  const base = (queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt)).replace(
    /^([a-z][a-z0-9+.-]*:\/\/)([^/@?#]*)@/i,
    (_, scheme: string, info: string) => `${scheme}…${info.includes(':') ? ':…' : ''}@`,
  );
  const pairs = queryAt === -1 ? [] : beforeHash.slice(queryAt + 1).split('&');
  const kept = pairs.flatMap((pair) => {
    if (pair === '') return [];
    const eq = pair.indexOf('=');
    const key = decoded(eq === -1 ? pair : pair.slice(0, eq));
    // An encoded '=' makes the value part of the decoded key: only the name before it is kept.
    if (key.includes('=')) return [`${key.slice(0, key.indexOf('='))}=…`];
    return sensitiveKey(key) ? [`${key}=…`] : [pair];
  });
  return redactString(`${base}${kept.length ? `?${kept.join('&')}` : ''}${hash}`.replace(SENSITIVE, '$1=…'));
};

// Bodies are kept only while a driver asks for them: a test run's report shows what was sent and answered.
let keepBodies = false;
const MOST = 16_000;
/** The `networkBodies` command: `{ on }` keeps headers and bodies of the requests that follow. */
export const setNetworkBodies = (params: unknown): { bodies: boolean } => {
  keepBodies = (params as { on?: unknown } | undefined)?.on === true;
  return { bodies: keepBodies };
};

/** A body as text a report can show: JSON with its secrets replaced, a form's secret fields too, anything else named. */
export const redactBody = (body: unknown): (Exchange['body'] & {}) | undefined => {
  if (body === undefined || body === null || body === '') return undefined;
  if (typeof body !== 'string') return `[${(body as object).constructor?.name ?? typeof body}]`;
  // Called from the app's own request listeners: an error here would surface as the app's.
  try {
    return redactText(body);
  } catch {
    return '[unreadable body removed]';
  }
};

export const redactHeaders = (headers: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), sensitiveKey(k) ? '…' : v]));

const exchange = (headers: Record<string, string>, body: unknown): Exchange => {
  const text = redactBody(body);
  return {
    ...(Object.keys(headers).length ? { headers: redactHeaders(headers) } : {}),
    ...(text !== undefined ? { body: text.length > MOST ? text.slice(0, MOST) : text, ...(text.length > MOST ? { truncated: true } : {}) } : {}),
  };
};

const parseHeaderBlock = (block: string): Record<string, string> =>
  Object.fromEntries(
    block
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf(':');
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );

// A development build asks Metro to symbolicate its errors (React Native's LogBox, Sentry): the tooling's requests,
// not the app's.
const DEV_TOOLING = /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?\/(symbolicate|__sentry\/)/;

/**
 * Makes room in the log: the oldest read goes first. An app that polls sends hundreds of them, and a write pushed out
 * by reads would look never sent, so the press that sent it would be pressed again.
 */
export const dropOne = (log: RequestRecord[]): void => {
  const read = log.findIndex((r) => ['GET', 'HEAD'].includes(r.method.toUpperCase()));
  log.splice(Math.max(read, 0), 1);
};

// Method, URL, status and duration; headers and bodies only while a driver asked for them.
const track = (method: string, url: string, startedAt = Date.now()) => {
  const record: RequestRecord = { id: nextId++, method, url: redactUrl(url), startedAt };
  inFlight += 1;
  if (!DEV_TOOLING.test(url)) records.push(record);
  if (records.length > KEEP) dropOne(records);
  const finish = (status: number, error?: unknown) => {
    inFlight -= 1;
    record.status = status;
    record.ms = Date.now() - record.startedAt;
    if (status === 0) record.error = error instanceof Error ? error.message : 'network error or aborted';
    if ((error as { lynkeusMocked?: unknown } | null | undefined)?.lynkeusMocked === true) record.mocked = true;
    trace({
      kind: 'request',
      method: record.method,
      url: record.url,
      status,
      ms: record.ms,
      error: record.error,
      ...(record.mocked ? { mocked: true } : {}),
      ...(record.patched ? { patched: true } : {}),
    });
  };
  return { record, finish };
};

// Node hosts have a native fetch and no XMLHttpRequest.
const trackFetch = (): void => {
  const g = globalThis as { fetch?: typeof fetch };
  const original = g.fetch;
  if (typeof original !== 'function') return;
  const tracked = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const { record, finish } = track(method.toUpperCase(), url);
    if (traceparent) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set('traceparent', traceparent);
      init = { ...init, headers };
    }
    const bodies = keepBodies;
    if (bodies) {
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => {
        headers[k] = v;
      });
      record.request = exchange(headers, init?.body);
    }
    try {
      const response = await patchResponse(method, url, await original(input, init));
      if (response.headers?.get?.(MOCKED_HEADER)) record.mocked = true;
      if (response.headers?.get?.(PATCHED_HEADER)) record.patched = true;
      finish(response.status);
      if (bodies) {
        const headers: Record<string, string> = {};
        response.headers.forEach((v, k) => {
          headers[k] = v;
        });
        // Read from a copy, after the app has its response: the app's own read is never held up.
        response
          .clone()
          .text()
          .then((text) => {
            record.response = exchange(headers, text);
          })
          .catch(() => {
            record.response = exchange(headers, undefined);
          });
      }
      return response;
    } catch (error) {
      finish(0, error);
      throw error;
    }
  }) as typeof fetch;
  g.fetch = tracked;
  // What a Node host's fetch-backed XMLHttpRequest sends through: its requests are already counted.
  (g as { __lynkeusUntrackedFetch?: typeof fetch }).__lynkeusUntrackedFetch = patchingFetch(original);
};

// In React Native every request, fetch included, goes through XMLHttpRequest.
const trackXhr = (): void => {
  const proto = XMLHttpRequest.prototype;
  const open = proto.open;
  const send = proto.send;
  const setHeader = proto.setRequestHeader;
  const opened = new WeakMap<XMLHttpRequest, [method: string, url: string]>();
  const sentHeaders = new WeakMap<XMLHttpRequest, Record<string, string>>();
  proto.open = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['open']>) {
    opened.set(this, [args[0], String(args[1])]);
    sentHeaders.set(this, {});
    return open.apply(this, args);
  } as typeof proto.open;
  proto.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
    const headers = sentHeaders.get(this);
    if (headers) headers[name] = value;
    return setHeader.call(this, name, value);
  };
  proto.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
    const request = opened.get(this);
    const gate = request ? holdFor(...request) : null;
    const rule = request ? mockFor(...request) : null;
    let tracked: RequestRecord | undefined;
    if (request) {
      const { record, finish } = track(...request);
      tracked = record;
      const bodies = keepBodies;
      if (bodies) record.request = exchange(sentHeaders.get(this) ?? {}, args[0]);
      this.addEventListener('loadend', () => {
        if (this.getResponseHeader?.(MOCKED_HEADER)) record.mocked = true;
        if (this.getResponseHeader?.(PATCHED_HEADER)) record.patched = true;
        finish(this.status);
        if (!bodies) return;
        let body: unknown;
        try {
          body =
            this.responseType === '' || this.responseType === 'text'
              ? this.responseText
              : this.responseType === 'json'
                ? JSON.stringify(this.response)
                : this.response;
        } catch {
          body = undefined;
        }
        record.response = exchange(parseHeaderBlock(this.getAllResponseHeaders?.() ?? ''), body);
      });
      if (traceparent) {
        try {
          this.setRequestHeader('traceparent', traceparent);
        } catch {
          // A request already sent by hand takes no more headers; it goes untraced.
        }
      }
    }
    const dispatch = () => {
      if (rule?.lost) {
        loseAnswer(this);
        if (tracked) tracked.mocked = true;
      } else if (rule && request && answer(this, rule, request[1])) {
        if (tracked) tracked.mocked = true;
        return;
      } else if (request) {
        patchXhr(this, ...request, () => {
          if (tracked) tracked.patched = true;
        });
      }
      return send.apply(this, args);
    };
    if (!gate) return dispatch();
    // A request the driver holds is out as far as the app can tell; one aborted meanwhile is not sent when released.
    void gate.then(() => {
      if ((this.readyState ?? 1) === 1) dispatch();
    });
  } as typeof proto.send;
};

/**
 * A request a native HTTP client sent, seen through the module method that sent it: kept and traced as fetch's are.
 * `finish` with the status it answered (0 when it failed), and the response's headers and body when known.
 */
export const trackNative = (method: string, url: string, via: string, startedAt: number, sent?: { headers?: Record<string, string>; body?: unknown }) => {
  const { record, finish } = track(method, url, startedAt);
  record.via = via;
  const bodies = keepBodies;
  if (bodies && sent) record.request = exchange(sent.headers ?? {}, sent.body);
  return (status: number, error?: unknown, answered?: { headers?: Record<string, string>; body?: unknown }, mocked = false) => {
    if (mocked) record.mocked = true;
    finish(status, error);
    if (bodies && answered)
      record.response = exchange(
        answered.headers ?? {},
        typeof answered.body === 'string' || answered.body === undefined ? answered.body : JSON.stringify(answered.body),
      );
  };
};

export const trackRequests = (): void => {
  if (installed) return;
  installed = true;
  installNetmock();
  installNetpatch();
  installSocketmock();
  if (typeof XMLHttpRequest === 'undefined') {
    trackFetch();
    return;
  }
  trackXhr();
  // A host whose fetch is not built on XMLHttpRequest (headless, on Node's own) says so: it is counted apart.
  if ((globalThis as { __lynkeusDirectFetch?: boolean }).__lynkeusDirectFetch) trackFetch();
};

export const recentRequests = (since?: number): RequestRecord[] => (since === undefined ? [...records] : records.filter((r) => r.id > since));

// A host's reset stands for a new process: what the case before asked for is not this one's. Ids keep counting.
export const forgetRequests = (): void => {
  records.length = 0;
};

// A held request is kept out of this count: the point of holding it is to look at the loading state, so `idle`, a
// frame's settle and `clock --settle` must not wait for it. It is reported apart, by `requestsHeld`.
export const requestsInFlight = (): number => Math.max(0, inFlight - heldCount());

export const requestsHeld = (): number => heldCount();
