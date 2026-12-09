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

/** The rule or gate a `mock` command line sets; undefined for one that sets neither (a patch, release, clear, list). */
export const mockRuleOf = (args: string[], flags: FlagValues): NetRule | undefined => {
  if (!args[0] || flags.clear || flags.list || flags.release || flags.patch !== undefined || flags.remove !== undefined) return undefined;
  const [method, path] = args[0].includes(' ') ? args[0].split(/\s+/, 2) : ['*', args[0]];
  const sticky = flags.sticky ? ({ sticky: true } as const) : {};
  if (flags.hold) return { action: 'hold', method: method!, path: path!, times: flags.times as number | undefined, ...sticky };
  return {
    action: 'add',
    method: method!,
    path: path!,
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
