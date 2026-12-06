/**
 * Why a case's mock rule never matched, said from the requests the app sent: a rule names a method and a path, and the
 * request it was written for differs in one of them, or came before the rule was in place. Matching is the agent's and
 * the hosts' (`netmock`): the method, or `*`, and the path with its query containing the rule's (`^` for a regex), a
 * slash at the end of either aside. The host is never part of it.
 */
import type { RequestRecord } from 'lynkeus-protocol';

export type MockRule = { method?: string; path?: string };

/** When a rule was set: the app's last request id then, and whether it was set again after the app started anew. */
export type RuleSetAt = { from: number | undefined; again?: boolean };

/** The rule a `mock` command line sets, named as a host lists it (`GET /path`, `* /path` without a method); undefined for `--clear` and the like. */
export const ruleKeyOf = (argv: string[]): string | undefined => {
  const route = argv[argv.indexOf('mock') + 1];
  if (!route || route.startsWith('--')) return undefined;
  const [method, path] = route.includes(' ') ? route.split(/\s+/, 2) : ['*', route];
  return `${method!.toUpperCase()} ${path}`;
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

/**
 * The warning for a rule nothing matched. `requests` are what the app sent since the case's first mock; `setAt` is when
 * this rule was set (undefined: not known, every request counts as after it).
 */
export const describeMockMiss = (label: string, rule: MockRule, requests: RequestRecord[], setAt?: RuleSetAt): string => {
  const network = requests.filter((r) => !r.mocked);
  const from = setAt?.from;
  const after = from === undefined ? network : network.filter((r) => r.id > from);
  const before = from === undefined ? [] : network.filter((r) => r.id <= from);
  const fits = (r: RequestRecord) => methodFits(rule, r.method) && pathFits(rule, r.url);
  const head = `${label} never matched`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rule.path ?? '')) {
    return `${head}: its path names a scheme and host (${rule.path}), and a rule matches the path and query of a request only, whatever its host: write it from the path on`;
  }
  const fitsAfter = after.filter(fits);
  if (fitsAfter.length) {
    return `${head}, though ${list(fitsAfter)} went to the network after it was set and fits it by method and path: the request did not pass through the rules (a native HTTP client the agent does not answer for, or a host that started the app again and lost them)`;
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
  if (after.length === 0) return head;
  // A rule matches a request whose path and query contain it, a slash at its end aside: said where the paths differ.
  return `${head}; ${list(after)} went to the network, and none has a path that contains the rule's (a trailing slash on either does not matter)`;
};
