/**
 * "An event stopped being sent": a case that passed, compared with its last pass on the same target, by the analytics
 * events it sent (who to, and their name) and the errors it met. Passing both times, the screens and checks agree;
 * what differs here is what nothing else in the run looks at. The service compares pushed runs the same way.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { RunCase, RunEventChange } from 'lynkeus-protocol';

/**
 * `thirdParty`: failed requests to hosts other than the app's backend (a geo-IP lookup, an analytics SDK). They come and
 * go with services nobody here runs, so one is new only once two passes in a row met it.
 */
export type EventKeys = { events: string[]; errors: string[]; thirdParty?: string[] };

/**
 * Whose requests a failure is: the app's backend (local, or `apiUrl`'s host), a host to leave out, or anyone else's.
 * `offline`: the target reaches only this machine (FastSim), so another host's request that got no answer is how it
 * works there, not an error.
 */
export type ErrorHosts = { own?: string[]; ignore?: string[]; offline?: boolean };

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|10\.0\.2\.2|10\.0\.3\.2)$/;

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
};

// A listed host matches itself and its subdomains.
const listed = (host: string, hosts: string[] | undefined) =>
  !!hosts?.some((h) => {
    const want = h.toLowerCase().replace(/^\*?\./, '');
    return host === want || host.endsWith(`.${want}`);
  });

/** Event names that report a failure rather than something the person did. */
const SDK_ERROR = /^(error:|recordError|crash$)/;

const MAX_KEYS = 200;

/**
 * A name as it reads from one run to the next: ids, dates, hashes and long numbers become `*`, so a name that carries
 * one is the same event each time.
 */
export const steady = (text: string): string =>
  text
    .split('\n', 1)[0]!
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '*')
    .replace(/\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d\d:?\d\d)?)?/g, '*')
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi, '*')
    .replace(/\d{3,}/g, '*')
    .replace(/\*(?:[\s_:./-]*\*)+/g, '*')
    .trim()
    .slice(0, 120);

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0]!;
  }
};

const unanswered = (r: { status?: number }) => !r.status;

/**
 * On a target with no network, the hosts other than the app's backend whose requests got no answer, and in how many
 * of the cases: said once for the run, where each case would otherwise name them.
 */
export const offlineHosts = (cases: Pick<RunCase, 'steps'>[], hosts: ErrorHosts = {}): { hosts: string[]; cases: number } => {
  const met = new Set<string>();
  let count = 0;
  for (const c of cases) {
    const here = c.steps
      .flatMap((step) => step.requests ?? [])
      .filter(unanswered)
      .map((r) => hostOf(r.url))
      .filter((host): host is string => !!host && !LOCAL.test(host) && !listed(host, hosts.own) && !listed(host, hosts.ignore));
    if (here.length) count += 1;
    for (const host of here) met.add(host);
  }
  return { hosts: [...met].sort(), cases: count };
};

/** A failed request as the ledger keeps it; undefined for one that did not fail. The status says which failure it is: kept as it is, unlike the numbers of a path or a message. */
export const failureKey = (r: { method: string; url: string; status?: number; error?: string }): string | undefined => {
  const failed = r.error ? steady(r.error) : (r.status ?? 0) >= 400 ? String(r.status) : undefined;
  return failed && `${r.method} ${steady(pathOf(r.url))} failed: ${failed}`;
};

export const keysOf = (c: Pick<RunCase, 'steps'>, hosts: ErrorHosts = {}): EventKeys => {
  const events = new Set<string>();
  const errors = new Set<string>();
  const thirdParty = new Set<string>();
  for (const step of c.steps) {
    for (const e of step.events ?? []) {
      const key = `${e.provider ?? (e.origin === 'server' ? 'backend' : 'app')}: ${steady(e.name)}`;
      (SDK_ERROR.test(e.name) ? errors : events).add(key);
    }
    for (const l of step.logs ?? []) if (l.level === 'error') errors.add(`log: ${steady(l.text)}`);
    for (const r of step.requests ?? []) {
      const failed = failureKey(r);
      if (!failed) continue;
      const host = hostOf(r.url);
      if (host && listed(host, hosts.ignore)) continue;
      if (!host || LOCAL.test(host) || listed(host, hosts.own)) errors.add(failed);
      else if (!(hosts.offline && unanswered(r))) thirdParty.add(failed.replace(' ', ` ${host}`));
    }
    for (const b of step.backend ?? []) if (b.error) errors.add(`backend: ${steady(b.name)}`);
  }
  const sorted = (set: Set<string>) => [...set].sort().slice(0, MAX_KEYS);
  return { events: sorted(events), errors: sorted(errors), ...(thirdParty.size ? { thirdParty: sorted(thirdParty) } : {}) };
};

/**
 * `knownThirdParty`: third-party failures already said, met in each pass since: not new again while they last.
 * `ever`: events seen in any pass of the case. `flapping`: events that went missing and came back, or changed twice
 * within a few passes; an SDK call that only happens on some passes would otherwise be reported as lost and as added
 * again and again. `changedAgo`: the events lost or added lately, with how many comparisons ago (`changed`, in entries
 * kept before it: those of the last one). All are absent in entries kept before they existed.
 */
export type Baseline = EventKeys & {
  at: string;
  commit?: string;
  knownThirdParty?: string[];
  ever?: string[];
  flapping?: string[];
  changed?: string[];
  changedAgo?: Record<string, number>;
};

// How many comparisons an event's change is remembered: a second one within them is an event that comes and goes.
const REMEMBERED = 5;
// An event that comes and goes in this many cases does so by itself: its first flip in one more case is no news.
const ELSEWHERE = 3;

const changedLately = (b: Baseline): Record<string, number> => b.changedAgo ?? Object.fromEntries((b.changed ?? []).map((e) => [e, 1]));

/** The events that come and go in several cases of a target. */
const flappingElsewhere = (cases: Record<string, Baseline>): Set<string> => {
  const count = new Map<string, number>();
  for (const b of Object.values(cases)) for (const e of b.flapping ?? []) count.set(e, (count.get(e) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n >= ELSEWHERE).map(([e]) => e));
};

const differing = (before: EventKeys, now: EventKeys): string[] => [
  ...before.events.filter((e) => !now.events.includes(e)),
  ...now.events.filter((e) => !before.events.includes(e)),
];

/**
 * The first change of an event (lost, or new) is a change; once it has flipped twice (come back after a loss, or gone
 * again soon after it was new) it is flapping, and neither its loss nor its return is one again. One that already does
 * so in several other cases (`elsewhere`) is flapping here from its first flip. `quiet`: the flapping events that
 * differ between the two passes, left out of the change.
 */
export const flappingOf = (before: Baseline, now: EventKeys, elsewhere?: ReadonlySet<string>): { flapping: string[]; quiet: string[]; differs: string[] } => {
  const differs = differing(before, now);
  const back = now.events.filter((e) => !before.events.includes(e) && before.ever?.includes(e));
  const lately = changedLately(before);
  const again = differs.filter((e) => e in lately || elsewhere?.has(e));
  const flapping = [...new Set([...(before.flapping ?? []), ...back, ...again])].sort().slice(0, MAX_KEYS);
  return { flapping, quiet: differs.filter((e) => flapping.includes(e)), differs };
};

export const THIRD_PARTY = 'third-party: ';

/**
 * What changed from a case's last pass to this one; undefined when nothing did. A third-party failure is new when the
 * last pass met it too and it was not already known; its key starts with `third-party: `.
 */
export const changesFrom = (id: string, before: Baseline, now: EventKeys, elsewhere?: ReadonlySet<string>): RunEventChange | undefined => {
  const { flapping } = flappingOf(before, now, elsewhere);
  const lost = before.events.filter((e) => !now.events.includes(e) && !flapping.includes(e));
  const added = now.events.filter((e) => !before.events.includes(e) && !flapping.includes(e));
  const twice = (now.thirdParty ?? []).filter((e) => before.thirdParty?.includes(e) && !before.knownThirdParty?.includes(e));
  const errors = [...now.errors.filter((e) => !before.errors.includes(e)), ...twice.map((e) => `${THIRD_PARTY}${e}`)];
  if (!lost.length && !added.length && !errors.length) return undefined;
  return { id, lost, added, errors, against: { at: before.at, ...(before.commit ? { commit: before.commit } : {}) } };
};

type Ledger = Record<string, Record<string, Baseline>>;

const ledgerFile = (root: string) => path.join(root, '.lynkeus', 'events-baseline.json');

// Fewer passing cases than this say nothing about what usually fails.
const USUAL_CASES = 5;

/** The commit a case last passed on, on a target; undefined when it never did, or outside a git checkout. */
export const passedCommit = (root: string, target: string | undefined, id: string): string | undefined => {
  try {
    const commit = target && (JSON.parse(fs.readFileSync(ledgerFile(root), 'utf8')) as Ledger)[target]?.[id]?.commit;
    return commit && /^[0-9a-f]{7,40}$/.test(commit) ? commit : undefined;
  } catch {
    return undefined;
  }
};

/** The failed requests that at least half of the cases passing on a target met in their last pass: no screen is missing for them. */
export const usualFailures = (root: string, target: string): Set<string> => {
  let passes: Baseline[] = [];
  try {
    passes = Object.values((JSON.parse(fs.readFileSync(ledgerFile(root), 'utf8')) as Ledger)[target] ?? {});
  } catch {}
  if (passes.length < USUAL_CASES) return new Set();
  const met = new Map<string, number>();
  for (const b of passes) for (const e of new Set(b.errors)) met.set(e, (met.get(e) ?? 0) + 1);
  return new Set([...met].filter(([, n]) => n * 2 >= passes.length).map(([e]) => e));
};

/**
 * Compares each case that passed with what its last pass on this target sent, then keeps this pass as the one to compare
 * with next: kept in `.lynkeus/events-baseline.json`, whatever folder each run went to.
 */
export const compareWithLastPass = (
  root: string,
  target: string,
  cases: RunCase[],
  ran: { at: string; commit?: string },
  hosts: ErrorHosts = {},
  flapped?: Map<string, number>,
): RunEventChange[] => {
  let ledger: Ledger = {};
  try {
    ledger = JSON.parse(fs.readFileSync(ledgerFile(root), 'utf8')) as Ledger;
  } catch {}
  ledger[target] ??= {};
  const kept = ledger[target];
  const elsewhere = flappingElsewhere(kept);
  const out: RunEventChange[] = [];
  for (const c of cases) {
    if (c.result !== 'passed') continue;
    const now = keysOf(c, hosts);
    const before = kept[c.id];
    const change = before && changesFrom(c.id, before, now, elsewhere);
    if (change) out.push(change);
    const { flapping, quiet, differs } = before ? flappingOf(before, now, elsewhere) : { flapping: [], quiet: [], differs: [] };
    for (const e of quiet) flapped?.set(e, (flapped.get(e) ?? 0) + 1);
    const ever = [...new Set([...(before?.ever ?? before?.events ?? []), ...now.events])].sort().slice(0, MAX_KEYS);
    const changedAgo = Object.fromEntries([
      ...Object.entries(before ? changedLately(before) : {}).flatMap(([e, ago]): [string, number][] => (ago < REMEMBERED ? [[e, ago + 1]] : [])),
      ...differs.slice(0, MAX_KEYS).map((e): [string, number] => [e, 1]),
    ]);
    const known = (now.thirdParty ?? []).filter((e) => before?.thirdParty?.includes(e));
    kept[c.id] = {
      ...now,
      at: ran.at,
      ...(ran.commit ? { commit: ran.commit } : {}),
      ...(known.length ? { knownThirdParty: known } : {}),
      ever,
      ...(flapping.length ? { flapping } : {}),
      ...(Object.keys(changedAgo).length ? { changedAgo } : {}),
    };
  }
  if (cases.some((c) => c.result === 'passed')) {
    fs.mkdirSync(path.dirname(ledgerFile(root)), { recursive: true });
    fs.writeFileSync(ledgerFile(root), `${JSON.stringify(ledger)}\n`);
  }
  return out;
};

const named = (names: string[], max = 6) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));

/** One line for the events that come and go between passes of a case, with how many cases each one did it in. */
export const describeFlapping = (flapped: Map<string, number>, max = 4): string[] => {
  if (!flapped.size) return [];
  const all = [...flapped].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([e, n]) => `${e} (${n} case${n === 1 ? '' : 's'})`);
  return [`· events that come and go between passes of the same case, not counted as changes: ${named(all, max)}`];
};

/** A line per case: what it no longer sends first, then new errors, then new events; and what it was compared with. */
export const describeEventChanges = (changes: RunEventChange[], max = 8): string[] => [
  ...changes.slice(0, max).map((c) => {
    const own = c.errors.filter((e) => !e.startsWith(THIRD_PARTY));
    const others = c.errors.filter((e) => e.startsWith(THIRD_PARTY)).map((e) => e.slice(THIRD_PARTY.length));
    const said = [
      c.lost.length ? `no longer sends ${named(c.lost)}` : '',
      own.length ? `new errors: ${named(own, 3)}` : '',
      others.length ? `new third-party errors (two passes in a row): ${named(others, 3)}` : '',
      c.added.length ? `now also sends ${named(c.added)}` : '',
    ].filter(Boolean);
    const against = `${c.against.at.slice(0, 16).replace('T', ' ')} UTC${c.against.commit ? ` at ${c.against.commit}` : ''}`;
    return `${c.lost.length || c.errors.length ? '⚠' : '·'} ${c.id} ${said.join('; ')} (compared with its pass of ${against})`;
  }),
  ...(changes.length > max ? [`… ${changes.length - max} more cases with changed events`] : []),
];
