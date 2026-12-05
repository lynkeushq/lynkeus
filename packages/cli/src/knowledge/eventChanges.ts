/**
 * "An event stopped being sent": a case that passed, compared with its last pass on the same target, by the analytics
 * events it sent (who to, and their name) and the errors it met. Passing both times, the screens and checks agree;
 * what differs here is what nothing else in the run looks at. The service compares pushed runs the same way.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { RunCase, RunEventChange } from 'lynkeus-protocol';

export type EventKeys = { events: string[]; errors: string[] };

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

export const keysOf = (c: Pick<RunCase, 'steps'>): EventKeys => {
  const events = new Set<string>();
  const errors = new Set<string>();
  for (const step of c.steps) {
    for (const e of step.events ?? []) {
      const key = `${e.provider ?? (e.origin === 'server' ? 'backend' : 'app')}: ${steady(e.name)}`;
      (SDK_ERROR.test(e.name) ? errors : events).add(key);
    }
    for (const l of step.logs ?? []) if (l.level === 'error') errors.add(`log: ${steady(l.text)}`);
    for (const r of step.requests ?? []) {
      // The status says which failure it is: kept as it is, unlike the numbers of a path or a message.
      const failed = r.error ? steady(r.error) : (r.status ?? 0) >= 400 ? String(r.status) : undefined;
      if (failed) errors.add(`${r.method} ${steady(pathOf(r.url))} failed: ${failed}`);
    }
    for (const b of step.backend ?? []) if (b.error) errors.add(`backend: ${steady(b.name)}`);
  }
  const sorted = (set: Set<string>) => [...set].sort().slice(0, MAX_KEYS);
  return { events: sorted(events), errors: sorted(errors) };
};

export type Baseline = EventKeys & { at: string; commit?: string };

/** What changed from a case's last pass to this one; undefined when nothing did. */
export const changesFrom = (id: string, before: Baseline, now: EventKeys): RunEventChange | undefined => {
  const lost = before.events.filter((e) => !now.events.includes(e));
  const added = now.events.filter((e) => !before.events.includes(e));
  const errors = now.errors.filter((e) => !before.errors.includes(e));
  if (!lost.length && !added.length && !errors.length) return undefined;
  return { id, lost, added, errors, against: { at: before.at, ...(before.commit ? { commit: before.commit } : {}) } };
};

type Ledger = Record<string, Record<string, Baseline>>;

const ledgerFile = (root: string) => path.join(root, '.lynkeus', 'events-baseline.json');

/**
 * Compares each case that passed with what its last pass on this target sent, then keeps this pass as the one to compare
 * with next: kept in `.lynkeus/events-baseline.json`, whatever folder each run went to.
 */
export const compareWithLastPass = (root: string, target: string, cases: RunCase[], ran: { at: string; commit?: string }): RunEventChange[] => {
  let ledger: Ledger = {};
  try {
    ledger = JSON.parse(fs.readFileSync(ledgerFile(root), 'utf8')) as Ledger;
  } catch {}
  ledger[target] ??= {};
  const kept = ledger[target];
  const out: RunEventChange[] = [];
  for (const c of cases) {
    if (c.result !== 'passed') continue;
    const now = keysOf(c);
    const before = kept[c.id];
    const change = before && changesFrom(c.id, before, now);
    if (change) out.push(change);
    kept[c.id] = { ...now, at: ran.at, ...(ran.commit ? { commit: ran.commit } : {}) };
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
    const said = [
      c.lost.length ? `no longer sends ${named(c.lost)}` : '',
      c.errors.length ? `new errors: ${named(c.errors, 3)}` : '',
      c.added.length ? `now also sends ${named(c.added)}` : '',
    ].filter(Boolean);
    const against = `${c.against.at.slice(0, 16).replace('T', ' ')} UTC${c.against.commit ? ` at ${c.against.commit}` : ''}`;
    return `${c.lost.length || c.errors.length ? '⚠' : '·'} ${c.id} ${said.join('; ')} (compared with its pass of ${against})`;
  }),
  ...(changes.length > max ? [`… ${changes.length - max} more cases with changed events`] : []),
];
