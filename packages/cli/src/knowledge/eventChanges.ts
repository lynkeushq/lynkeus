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

/** Whose requests a failure is: the app's backend (local, or `apiUrl`'s host), a host to leave out, or anyone else's. */
export type ErrorHosts = { own?: string[]; ignore?: string[] };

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
      // The status says which failure it is: kept as it is, unlike the numbers of a path or a message.
      const failed = r.error ? steady(r.error) : (r.status ?? 0) >= 400 ? String(r.status) : undefined;
      if (!failed) continue;
      const host = hostOf(r.url);
      if (host && listed(host, hosts.ignore)) continue;
      if (!host || LOCAL.test(host) || listed(host, hosts.own)) errors.add(`${r.method} ${steady(pathOf(r.url))} failed: ${failed}`);
      else thirdParty.add(`${r.method} ${host}${steady(pathOf(r.url))} failed: ${failed}`);
    }
    for (const b of step.backend ?? []) if (b.error) errors.add(`backend: ${steady(b.name)}`);
  }
  const sorted = (set: Set<string>) => [...set].sort().slice(0, MAX_KEYS);
  return { events: sorted(events), errors: sorted(errors), ...(thirdParty.size ? { thirdParty: sorted(thirdParty) } : {}) };
};

/** `knownThirdParty`: third-party failures already said, met in each pass since: not new again while they last. */
export type Baseline = EventKeys & { at: string; commit?: string; knownThirdParty?: string[] };

export const THIRD_PARTY = 'third-party: ';

/**
 * What changed from a case's last pass to this one; undefined when nothing did. A third-party failure is new when the
 * last pass met it too and it was not already known; its key starts with `third-party: `.
 */
export const changesFrom = (id: string, before: Baseline, now: EventKeys): RunEventChange | undefined => {
  const lost = before.events.filter((e) => !now.events.includes(e));
  const added = now.events.filter((e) => !before.events.includes(e));
  const twice = (now.thirdParty ?? []).filter((e) => before.thirdParty?.includes(e) && !before.knownThirdParty?.includes(e));
  const errors = [...now.errors.filter((e) => !before.errors.includes(e)), ...twice.map((e) => `${THIRD_PARTY}${e}`)];
  if (!lost.length && !added.length && !errors.length) return undefined;
  return { id, lost, added, errors, against: { at: before.at, ...(before.commit ? { commit: before.commit } : {}) } };
};

type Ledger = Record<string, Record<string, Baseline>>;

const ledgerFile = (root: string) => path.join(root, '.lynkeus', 'events-baseline.json');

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
): RunEventChange[] => {
  let ledger: Ledger = {};
  try {
    ledger = JSON.parse(fs.readFileSync(ledgerFile(root), 'utf8')) as Ledger;
  } catch {}
  ledger[target] ??= {};
  const kept = ledger[target];
  const out: RunEventChange[] = [];
  for (const c of cases) {
    if (c.result !== 'passed') continue;
    const now = keysOf(c, hosts);
    const before = kept[c.id];
    const change = before && changesFrom(c.id, before, now);
    if (change) out.push(change);
    const known = (now.thirdParty ?? []).filter((e) => before?.thirdParty?.includes(e));
    kept[c.id] = { ...now, at: ran.at, ...(ran.commit ? { commit: ran.commit } : {}), ...(known.length ? { knownThirdParty: known } : {}) };
  }
  if (cases.some((c) => c.result === 'passed')) {
    fs.mkdirSync(path.dirname(ledgerFile(root)), { recursive: true });
    fs.writeFileSync(ledgerFile(root), `${JSON.stringify(ledger)}\n`);
  }
  return out;
};

const named = (names: string[], max = 6) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));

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
