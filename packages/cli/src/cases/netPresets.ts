/**
 * A case's network rules handed to a host it starts (`LYNKEUS_NET_MOCKS`), so they answer the app's first requests:
 * those can leave before the app's agent attaches and the driver could send the case's `app.mock` steps. The host
 * keeps each such rule apart (`preset`) until the step sends the same rule, which then takes it over instead of adding
 * a second copy.
 */
import type { FlagValues } from '../args.js';
import { find, parseFor } from '../registry.js';

/** What `mock` sends the app for a rule (`add`) or a gate (`hold`), as the host's `netmock` takes it. */
export type NetRule = {
  action: 'add' | 'hold';
  method: string;
  path: string;
  status?: number;
  body?: string;
  delayMs?: number;
  times?: number;
  sticky?: true;
  lost?: true;
};

const escaped = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const globbed = (text: string, one: string) =>
  text
    .split(/(\*\*|\*)/)
    .map((part) => (part === '**' ? '.*' : part === '*' ? one : escaped(part)))
    .join('');

/**
 * A mock route's path as every host matches it. Hosts match a part of a request's path and query, or a regular
 * expression when it starts with `^`; `*` (one path segment or part of one) and `**` (any number of them), as
 * `app.wait` reads a request, are sent as the regular expression they mean, so a rule works on any host and agent,
 * older ones included. A path without them is sent as written.
 */
export const hostPathOf = (path: string): string => {
  if (path.startsWith('^') || !path.includes('*')) return path;
  const cut = path.indexOf('?');
  // A slash at the end is no part of what a rule names, as for a path without `*`.
  const route = (cut < 0 ? path : path.slice(0, cut)).replace(/\/+$/, '');
  const query = cut < 0 ? '' : `/?\\?${globbed(path.slice(cut + 1), '[^&#]*')}`;
  return `^.*${globbed(route, '[^/?#]*')}${query}`;
};

/** `METHOD /path` (or a bare path, any method) split as a host takes it, the path made one it matches. */
export const routeParts = (route: string): [string, string] => {
  const [method, path] = route.includes(' ') ? route.split(/\s+/, 2) : ['*', route];
  return [method!, hostPathOf(path!)];
};

/** The rule or gate a `mock` command line sets; undefined for one that sets neither (a patch, release, clear, list). */
export const mockRuleOf = (args: string[], flags: FlagValues): NetRule | undefined => {
  if (!args[0] || flags.clear || flags.list || flags.release || flags.patch !== undefined || flags.remove !== undefined) return undefined;
  const [method, path] = routeParts(args[0]);
  const sticky = flags.sticky ? ({ sticky: true } as const) : {};
  if (flags.hold) return { action: 'hold', method, path, times: flags.times as number | undefined, ...sticky };
  return {
    action: 'add',
    method,
    path,
    status: flags.status as number | undefined,
    body: flags.body as string | undefined,
    delayMs: flags.delay as number | undefined,
    times: flags.times as number | undefined,
    ...sticky,
    ...(flags.lost ? { lost: true as const } : {}),
  };
};

/**
 * The rules and gates in force after these `mock` command lines ran in order (`['mock', 'GET /x', '--status', '500']`),
 * as a host started now should have them; a line that is no rule (a patch, a release) leaves them as they are.
 */
export const rulesOf = (lines: string[][]): NetRule[] => {
  const mock = find('mock');
  if (!mock) return [];
  const rules: NetRule[] = [];
  for (const line of lines) {
    let parsed: ReturnType<typeof parseFor>;
    try {
      parsed = parseFor(mock, line.slice(line.indexOf('mock') + 1));
    } catch {
      // A line the command refuses sets nothing when it runs either.
      continue;
    }
    if (parsed.flags.clear) rules.length = 0;
    const rule = mockRuleOf(parsed.args, parsed.flags);
    if (rule) rules.push(rule);
  }
  return rules;
};

/** The environment a host takes them from; empty when there are none. */
export const netMocksEnv = (rules: NetRule[]): Record<string, string> => (rules.length ? { LYNKEUS_NET_MOCKS: JSON.stringify(rules) } : {});
