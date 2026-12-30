/**
 * Notices a run repeats while nothing about them changes (a native HTTP client the app depends on, an event a case
 * stopped sending at its last pass) are said in full the first time, and in one line after: said every run, they bury
 * what is new. Kept in `.lynkeus/notices.json`, by the notice's words with the numbers and dates in them left out.
 */
import fs from 'node:fs';
import path from 'node:path';

import { steady } from '../knowledge/eventChanges.js';

type Kept = Record<string, { first: string; last: string }>;

const KEPT_MAX = 500;

const fileOf = (root: string) => path.join(root, '.lynkeus', 'notices.json');

const read = (root: string): Kept => {
  try {
    return JSON.parse(fs.readFileSync(fileOf(root), 'utf8')) as Kept;
  } catch {
    return {};
  }
};

const keyOf = (notice: string) => steady(notice.replace(/\s+/g, ' '));

/** Whether an earlier run already said this notice. */
export const saidBefore = (root: string, notice: string): boolean => read(root)[keyOf(notice)] !== undefined;

/** Keeps these notices as said, so the next run says them in one line. */
export const noteSaid = (root: string, notices: string[], at = new Date()): void => {
  if (!notices.length) return;
  const kept = read(root);
  const now = at.toISOString();
  for (const n of notices) {
    const key = keyOf(n);
    kept[key] = { first: kept[key]?.first ?? now, last: now };
  }
  const entries = Object.entries(kept).sort(([, a], [, b]) => b.last.localeCompare(a.last));
  try {
    fs.mkdirSync(path.dirname(fileOf(root)), { recursive: true });
    fs.writeFileSync(fileOf(root), `${JSON.stringify(Object.fromEntries(entries.slice(0, KEPT_MAX)))}\n`);
  } catch {
    // A notice said twice is the worst of it.
  }
};

/** A notice an earlier run said in full, in one line: its first clause, and how to read it whole. */
export const knownLine = (notice: string): string => {
  const clause = notice.indexOf(': ');
  const head = clause > 0 && clause < 140 ? notice.slice(0, clause) : `${notice.slice(0, 140).replace(/\s+\S*$/, '')}…`;
  return `${head} (said in full in an earlier run; verbose repeats it)`;
};
