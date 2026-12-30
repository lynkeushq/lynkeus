/**
 * A case's network rules (`LYNKEUS_NET_MOCKS`) and patches (`LYNKEUS_NET_PATCHES`) handed to a host it starts, so they answer the app's first requests:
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

/** What `mock --patch` and `--remove` send the app's agent (`netpatch`), which changes the server's answer itself. */
export type NetPatch = { action: 'add'; method: string; path: string; patch: Record<string, unknown>; remove?: string[]; times?: number };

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

/** `mock --remove`: the dotted paths to delete from the answer, from a comma list or a JSON list, or why it is refused. */
export const removeProblem = (given: string): { paths: string[] } | { text: string; code: number } => {
  let paths: unknown;
  try {
    paths = given.trim().startsWith('[') ? JSON.parse(given) : given.split(',').map((p) => p.trim());
  } catch (error) {
    return { text: `--remove takes dotted paths, like user,data.items.0 or ["user"]: ${(error as Error).message}`, code: 2 };
  }
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || p === '' || p.split('.').includes('')))
    return { text: `--remove takes dotted paths into the answer's JSON, like user,data.items.0, not ${given}`, code: 2 };
  return { paths: paths as string[] };
};

/**
 * `mock --patch`: the JSON object to merge, or why it is refused. A patch keeps the server's answer, so nothing that
 * answers in its place (a status, a body, a delay, a lost answer) or holds the request goes with it.
 */
export const patchProblem = (given: string, flags: FlagValues): { json: Record<string, unknown> } | { text: string; code: number } => {
  const others = (['status', 'body', 'delay', 'lost', 'hold', 'release'] as const).filter(
    (f) => flags[f] !== undefined && flags[f] !== false && !(f === 'status' && flags[f] === 200),
  );
  if (others.length) {
    return {
      text: `--${flags.patch === undefined ? 'remove' : 'patch'} keeps the server's answer and changes its JSON: --${others.join(', --')} cannot go with it (a rule answers instead of the server, a hold is a mock of its own)`,
      code: 2,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(given);
  } catch (error) {
    return { text: `--patch takes a JSON object, like '{"key":"value"}': ${(error as Error).message}`, code: 2 };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { text: `--patch takes a JSON object, merged into the JSON body of the answer, not ${JSON.stringify(parsed)}`, code: 2 };
  }
  return { json: parsed as Record<string, unknown> };
};

/** The patch for a route, as the agent takes it. */
export const netPatchOf = (route: string, patch: Record<string, unknown>, remove: string[] | undefined, times: number | undefined): NetPatch => {
  const [method, path] = routeParts(route);
  return { action: 'add', method, path, patch, ...(remove ? { remove } : {}), times };
};

const patchRuleOf = (args: string[], flags: FlagValues): NetPatch | undefined => {
  if (!args[0] || flags.clear || flags.list || (flags.patch === undefined && flags.remove === undefined)) return undefined;
  const removed = flags.remove === undefined ? undefined : removeProblem(String(flags.remove));
  const patch = patchProblem(flags.patch === undefined ? '{}' : String(flags.patch), flags);
  if ((removed && 'text' in removed) || 'text' in patch) return undefined;
  return netPatchOf(args[0], patch.json, removed?.paths, flags.times as number | undefined);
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

const inForce = <T>(lines: string[][], read: (args: string[], flags: FlagValues) => T | undefined): T[] => {
  const mock = find('mock');
  if (!mock) return [];
  const set: T[] = [];
  for (const line of lines) {
    let parsed: ReturnType<typeof parseFor>;
    try {
      parsed = parseFor(mock, line.slice(line.indexOf('mock') + 1));
    } catch {
      // A line the command refuses sets nothing when it runs either.
      continue;
    }
    if (parsed.flags.clear) set.length = 0;
    const rule = read(parsed.args, parsed.flags);
    if (rule) set.push(rule);
  }
  return set;
};

/**
 * The rules and gates in force after these `mock` command lines ran in order (`['mock', 'GET /x', '--status', '500']`),
 * as a host started now should have them; a line that is no rule (a patch, a release) leaves them as they are.
 */
export const rulesOf = (lines: string[][]): NetRule[] => inForce(lines, mockRuleOf);

/** The patches in force after those lines. */
export const patchesOf = (lines: string[][]): NetPatch[] => inForce(lines, patchRuleOf);

/** The environment a host started now takes the rules and patches of these `mock` lines from; empty when there are none. */
export const netMocksEnv = (lines: string[][]): Record<string, string> => {
  const [rules, patches] = [rulesOf(lines), patchesOf(lines)];
  return {
    ...(rules.length ? { LYNKEUS_NET_MOCKS: JSON.stringify(rules) } : {}),
    ...(patches.length ? { LYNKEUS_NET_PATCHES: JSON.stringify(patches) } : {}),
  };
};
