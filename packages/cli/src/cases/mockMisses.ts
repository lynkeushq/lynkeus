/**
 * Why a case's mock rule never matched, said from the requests the app sent: a rule names a method and a path, and the
 * request it was written for differs in one of them, or came before the rule was in place. Matching is the agent's and
 * the hosts' (`netmock`): the method, or `*`, and the path with its query containing the rule's (`^` for a regex), a
 * slash at the end of either aside. The host is never part of it.
 */
import type { RequestRecord } from 'lynkeus-protocol';
import { routeParts } from './netPresets.js';

export type MockRule = { method?: string; path?: string; times?: number };

/** When a rule was set: the app's last request id then, and whether it was set again after the app started anew. */
export type RuleSetAt = { from: number | undefined; again?: boolean };

/**
 * The rule a `mock` command line sets, named as a host lists it (`GET /path`, `* /path` without a method, a path with
 * `*` as the regular expression it was sent as); undefined for `--clear` and the like.
 */
export const ruleKeyOf = (argv: string[]): string | undefined => {
  const route = argv[argv.indexOf('mock') + 1];
  if (!route || route.startsWith('--')) return undefined;
  const [method, path] = routeParts(route);
  return `${method.toUpperCase()} ${path}`;
};

export type SocketRule = { socket: string; message?: string; does: string; hits: number; arrived: number; patched?: number; unchanged?: string };

export const socketRuleName = (r: Pick<SocketRule, 'socket' | 'message' | 'does'>): string =>
  `mock ${r.does} socket ${r.socket}${r.message ? ` message ${r.message}` : ''}`;

/** What a route's data is called where a push names it: the last fixed part of its path (`active_campaigns`). */
export const routeWord = (route: string): string | undefined =>
  route
    .replace(/^[A-Z|*]+\s+/, '')
    .split('?')[0]!
    .split('/')
    .map((part) => part.replace(/[\^$\\]/g, ''))
    .filter((part) => /^[A-Za-z][\w-]{3,}$/.test(part))
    .at(-1);

/** Why a mocked answer may not be what the screen shows: a WebSocket brought the app messages about the same data. */
export const describePushes = (named: { word: string; socket: string; messages: number }[]): string[] =>
  named.map(
    (n) =>
      `the WebSocket ${n.socket} brought the app ${n.messages} message${n.messages === 1 ? '' : 's'} naming ${n.word}, whose route this case mocks: a push may have undone the mocked answer. If the screen shows the server's data, keep it out: app.mock: { socket: "${n.socket}", message: "${n.word}", drop: true }`,
  );

/**
 * A write under a route the case mocks for reading (`PATCH /user/preferred_language` with `GET /user` mocked), answered
 * by the server: apps put such an answer in the same store, which undoes the mocked one.
 */
export const describeWrites = (routes: string[], requests: Pick<RequestRecord, 'method' | 'url' | 'status' | 'mocked' | 'patched'>[]): string[] =>
  [...new Set(routes)].flatMap((route) => {
    const [method, given] = routeParts(route);
    if (method.toUpperCase() !== 'GET') return [];
    // `^/user$` and `**/user` (sent as `^.*/user`) name one path as `/user` does.
    const source = given.startsWith('^') ? given.slice(1).replace(/(?:\/\?)?\\\?.*$/, '') : given.split('?')[0]!.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    const path = source.replace(/(\\)?\$$/, (end, literal) => (literal ? end : '')).replace(/\/+$/, '');
    if (!path.includes('/')) return [];
    let under: RegExp;
    try {
      under = new RegExp(`(?:${path})(?:/|$)`);
    } catch {
      return [];
    }
    const writes = requests.filter((r) => {
      const at = r.url.replace(/^\w+:\/\/[^/]*/, '').split('?')[0]!;
      const ok = r.status !== undefined && r.status >= 200 && r.status < 300;
      return ok && !r.mocked && !r.patched && /^(POST|PUT|PATCH)$/i.test(r.method) && under.test(at);
    });
    if (writes.length === 0) return [];
    return [
      `${list(writes as RequestRecord[])} answered from the server while this case mocks ${route}: if the app keeps that answer as the same data, it undid the mocked one. If the screen shows the server's data, mock that request too, with the same values`,
    ];
  });

/** Patched answers the server gave with an error status: the patch changes the body, so the app still sees a failure. */
export const describePatchedErrors = (requests: RequestRecord[]): string[] => {
  const seen = new Map<string, RequestRecord>();
  for (const r of requests) if (r.patched && (r.status ?? 0) >= 400) seen.set(`${r.method} ${r.url}`, r);
  return [...seen.values()].map(
    (r) =>
      `the case's patch reached ${r.method} ${r.url.replace(/^\w+:\/\/[^/]*/, '').split('?')[0]}, but the server had answered ${r.status}: a patch changes the body and leaves the status, so the app takes it as a failure. Put the server in a state that answers, or mock the whole answer (status and body)`,
  );
};

/** The warning for a rule on a socket's messages that did nothing; undefined for one that did. */
export const describeSocketMiss = (r: SocketRule): string | undefined => {
  const messages = (n: number) => `${n} message${n === 1 ? '' : 's'}`;
  if (r.hits > 0)
    return r.does === 'patch' && !r.patched
      ? `${socketRuleName(r)} matched ${messages(r.hits)} and changed none: ${r.unchanged ?? 'none was JSON'}`
      : undefined;
  if (r.arrived > 0)
    return `${socketRuleName(r)} never matched: ${messages(r.arrived)} came on that socket, and none was one it takes (message is compared with the text as the server sent it)`;
  return `${socketRuleName(r)} never matched: no message came on a socket whose URL holds ${r.socket} (the headless host keeps every socket silent unless it is set up with real ones)`;
};

const looseSlash = (path: string) => path.replace(/\/(?=[?#]|$)/g, '');

const pathAndQuery = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
};

const shown = (url: string) => pathAndQuery(url).split('?')[0]!;

const pathFits = (rule: MockRule, url: string): boolean => {
  const want = rule.path ?? '';
  const path = pathAndQuery(url);
  if (want.startsWith('^')) {
    try {
      return new RegExp(want).test(path);
    } catch {
      return false;
    }
  }
  return path.includes(want) || looseSlash(path).includes(looseSlash(want));
};

const methodFits = (rule: MockRule, method: string) => !rule.method || rule.method === '*' || rule.method.toUpperCase() === method.toUpperCase();

const list = (requests: RequestRecord[]) => {
  const names = [...new Set(requests.map((r) => `${r.method.toUpperCase()} ${shown(r.url)}`))];
  return `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
};

/** Whether a rule names this request: its method, and a path its own contains or matches. */
export const ruleFits = (rule: MockRule, r: RequestRecord): boolean => methodFits(rule, r.method) && pathFits(rule, r.url);

export type HeldRequest = { method: string; path: string; heldMs?: number };

const samePath = (h: HeldRequest, r: RequestRecord) => h.method.toUpperCase() === r.method.toUpperCase() && h.path.split('?')[0] === shown(r.url);

/**
 * The requests a hold still keeps that the app no longer waits for: its own timeout ran out, so they failed in the app
 * with nothing sent. The host lists what it holds and the app what it still waits for; of more held than waited for,
 * the rest are the last ones that failed.
 */
export const givenUpWhileHeld = (held: HeldRequest[], requests: RequestRecord[]): RequestRecord[] => {
  const routes = new Map(held.map((h) => [`${h.method.toUpperCase()} ${h.path.split('?')[0]}`, h]));
  return [...routes.values()].flatMap((route) => {
    const asked = requests.filter((r) => !r.mocked && samePath(route, r));
    const kept = held.filter((h) => asked.length > 0 && samePath(h, asked[0]!)).length;
    const waiting = asked.filter((r) => r.status === undefined && r.error === undefined).length;
    const failed = asked.filter((r) => r.status === 0 || (r.status === undefined && r.error !== undefined));
    return kept > waiting ? failed.slice(waiting - kept) : [];
  });
};

export const describeGivenUp = (r: RequestRecord): string =>
  `${r.method.toUpperCase()} ${shown(r.url)} was held by the case's mock when the app gave up on it${r.ms === undefined ? '' : ` after ${(r.ms / 1000).toFixed(1)} s`} (the app's own timeout): it failed in the app and never reached the network, and a release after that answers nobody. Release it sooner: fewer steps between the hold and the release`;

/**
 * What the app sent before the case's mocks were given again after a relaunch, that one of them names: answered by the
 * server, whatever the case says. `held` are the requests a hold already kept.
 */
export const describeEscapes = (rules: MockRule[], requests: RequestRecord[], held: HeldRequest[]): string | undefined => {
  // A rule with `times` may have been spent by then, so a request it let by is no escape.
  const escaped = requests.filter(
    (r) => !r.mocked && !r.patched && !r.via && rules.some((rule) => rule.times === undefined && ruleFits(rule, r)) && !held.some((h) => samePath(h, r)),
  );
  if (!escaped.length) return undefined;
  return `${list(escaped)} went to the network as the app started again, before the case's mocks were in force: they answer from the first request only on a host the run starts for the case, and a patch only on one of this version or later. What the case checks about it is the server's answer`;
};

/**
 * The warning for a rule nothing matched. `requests` are what the app sent since the case's first mock; `setAt` is when
 * this rule was set (undefined: not known, every request counts as after it).
 */
export const describeMockMiss = (label: string, rule: MockRule, requests: RequestRecord[], setAt?: RuleSetAt, sockets: string[] = []): string => {
  const miss = describe(label, rule, requests, setAt);
  // Nothing over HTTP fits the rule, and the app keeps a WebSocket open: the route may well be that socket's.
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(rule.path ?? '');
  if (!sockets.length || scheme || (rule.times !== undefined && rule.times < 1) || requests.some((r) => pathFits(rule, r.url))) return miss;
  return `${miss}. If it is a WebSocket endpoint (this app depends on ${sockets.join(', ')}, which talks over one), a route does not name it: rules answer HTTP requests (fetch and XMLHttpRequest), and a socket opened on a device or FastSim reaches its server while the headless host keeps every socket silent. Hold, drop or change the messages it brings with app.mock: { socket: "/path", message: "part of its text", drop: true } (or hold, patch, remove)`;
};

const describe = (label: string, rule: MockRule, requests: RequestRecord[], setAt?: RuleSetAt): string => {
  const network = requests.filter((r) => !r.mocked);
  const from = setAt?.from;
  const after = from === undefined ? network : network.filter((r) => r.id > from);
  const before = from === undefined ? [] : network.filter((r) => r.id <= from);
  const fits = (r: RequestRecord) => ruleFits(rule, r);
  const head = `${label} never matched`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rule.path ?? '')) {
    return `${head}: its path names a scheme and host (${rule.path}), and a rule matches the path and query of a request only, whatever its host: write it from the path on`;
  }
  const fitsAfter = after.filter(fits);
  // A rule allowed no answer at all: nothing else is wrong with it (an older host took `times: 0` as given).
  if (rule.times !== undefined && rule.times < 1) {
    const sent = fitsAfter.length ? `; ${list(fitsAfter)} fits it and went to the network` : '';
    return `${head}: its times is ${rule.times}, so it may answer no request${sent}. Leave times out for a rule that answers every matching request`;
  }
  if (fitsAfter.length) {
    const native = fitsAfter.filter((r) => r.via);
    if (native.length === fitsAfter.length) {
      return `${head}, though ${list(fitsAfter)} went to the network after it was set and fits it by method and path: the app sent it through a native HTTP client (${[...new Set(native.map((r) => r.via))].slice(0, 3).join(', ')}), which the rules do not answer unless the project describes that client's answer (nativeHttp)`;
    }
    // The request went through fetch or XMLHttpRequest, where the rules answer: the rule was not in place at that moment.
    return `${head}, though ${list(fitsAfter.filter((r) => !r.via))} went to the network after it was set, through fetch, and fits it by method and path, yet no rule answered it: the rule was most likely not in place when it was sent (an app reset or a relaunch between the mock and the request dropped it before it was given again). Check the steps between the two`;
  }
  const fitsBefore = before.filter(fits);
  if (fitsBefore.length) {
    const when = setAt?.again ? 'before the rule was set again after the app started anew' : 'before the rule was set';
    return `${head}: the app asked for ${list(fitsBefore)} ${when}, so it went to the network then, and did not ask again; set the mock before the step that makes the request`;
  }
  const otherMethod = after.filter((r) => pathFits(rule, r.url) && !methodFits(rule, r.method));
  if (otherMethod.length) {
    return `${head}: ${list(otherMethod)} went to the network; its path fits the rule, its method does not (the rule says ${rule.method?.toUpperCase()})`;
  }
  // Another rule of the case answered it: the first that fits does, and a path is found anywhere in the request's.
  const taken = requests.filter((r) => r.mocked && (from === undefined || r.id > from) && fits(r));
  if (taken.length) {
    return `${head}: ${list(taken)} fits it and another mock rule answered it first, whose path is a part of this one's too. End the shorter path so that it fits only its own request (route: "GET ^/orders$"), or give this rule before it`;
  }
  if (after.length === 0) return head;
  // A rule matches a request whose path and query contain it, a slash at its end aside: said where the paths differ.
  return `${head}; ${list(after)} went to the network, and none has a path that contains the rule's (a trailing slash on either does not matter)`;
};
