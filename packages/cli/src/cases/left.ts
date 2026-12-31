/**
 * What stopped runs did not reach, for `case run --left`: one entry per run, so agents sharing a project do not take
 * each other's cases. A case leaves its entry once a run reaches it.
 */
import fs from 'node:fs';
import path from 'node:path';

import { lynkeusDir } from '../config.js';

export type LeftCase = { id: string; target?: string };
/** `asked`: the files or ids the run was given; none for the whole suite. */
type LeftRun = { at: number; pid: number; asked: string[]; left: LeftCase[] };

const leftFile = (root: string) => path.join(lynkeusDir(root), 'last-run.left.json');

const readRuns = (root: string): LeftRun[] => {
  try {
    const kept = JSON.parse(fs.readFileSync(leftFile(root), 'utf8')) as (LeftRun | LeftCase)[];
    const runs = kept.filter((k): k is LeftRun => 'left' in k);
    // Written by an earlier Lynkeus: the cases of its last stopped run alone.
    const bare = kept.filter((k): k is LeftCase => 'id' in k);
    return bare.length ? [...runs, { at: fs.statSync(leftFile(root)).mtimeMs, pid: 0, asked: [], left: bare }] : runs;
  } catch {
    return [];
  }
};

const keyOf = (c: LeftCase) => `${c.id}\n${c.target ?? ''}`;

/**
 * A run ended: the cases it `ran` are left by no run any more, and what a stopped one did not reach (`left`) is kept as
 * its own entry. A run made with `--left` (`resumed`) adds none: what it did not reach is still in the entry it took.
 */
export const noteRunEnd = (root: string, run: { ran: LeftCase[]; left: LeftCase[]; asked: string[]; resumed: boolean }): void => {
  const reached = (l: LeftCase) => run.ran.some((r) => r.id === l.id && (l.target === undefined || r.target === l.target || (run.resumed && !r.target)));
  const before = readRuns(root);
  const now = new Set(run.left.map(keyOf));
  const kept = before
    .map((r) => ({ ...r, left: r.left.filter((l) => !reached(l)) }))
    // The same suite stopped twice: the later run's entry holds all of the earlier one's.
    .filter((r) => r.left.length && (run.resumed || !r.left.every((l) => now.has(keyOf(l)))));
  if (!run.resumed && run.left.length) kept.push({ at: Date.now(), pid: process.pid, asked: run.asked, left: run.left });
  if (!kept.length && !before.length) return;
  try {
    fs.mkdirSync(path.dirname(leftFile(root)), { recursive: true });
    const partial = `${leftFile(root)}.${process.pid}`;
    fs.writeFileSync(partial, JSON.stringify(kept));
    fs.renameSync(partial, leftFile(root));
  } catch {
    // `--left` is a convenience: a folder that cannot be written never fails a run.
  }
};

const alive = (pid: number): boolean => {
  if (pid <= 0) return false;
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);
const some = (names: string[], most: number) => `${names.slice(0, most).join(', ')}${names.length > most ? ` and ${names.length - most} more` : ''}`;
const describeRun = (r: LeftRun) =>
  `the run stopped at ${clock(r.at)} (${r.asked.length ? `asked for ${some(r.asked, 3)}` : 'every case'}) left ${some([...new Set(r.left.map((l) => l.id))], 5)}`;

export const NOTHING_LEFT = 'nothing left: no run here was stopped before it reached every case';

/**
 * What `--left` runs, out of the cases `ids` the command names (`named`: it was given files or ids): the one stopped run
 * that left some, else a sentence. With several, or one stopped by another process still running (another agent's
 * server), it takes none unless the command names cases: whose they are is the caller's to say.
 */
export const pickLeft = (
  root: string,
  ids: ReadonlySet<string>,
  named: boolean,
): { left: LeftCase[]; note: string } | { none: string } | { refused: string } => {
  const runs = readRuns(root)
    .map((r) => ({ ...r, left: r.left.filter((l) => ids.has(l.id)) }))
    .filter((r) => r.left.length);
  if (!runs.length) return { none: NOTHING_LEFT };
  const note = (taken: LeftRun[]) => `--left: ${taken.map(describeRun).join('; ')}`;
  if (named) return { left: runs.flatMap((r) => r.left), note: note(runs) };
  const theirs = (r: LeftRun) => r.pid !== process.pid && alive(r.pid);
  const free = runs.filter((r) => !theirs(r));
  if (free.length === 1) return { left: free[0]!.left, note: note(free) };
  return {
    refused: [
      `--left: ${runs.length === 1 ? 'the stopped run that left cases belongs to another Lynkeus process still running' : `${runs.length} stopped runs left cases`}, so nothing was run. Name the cases or the folder to finish along with --left (files beside left: true over MCP):`,
      ...runs.map((r) => `  ${describeRun(r)}${theirs(r) ? ' (another process, still running)' : ''}`),
    ].join('\n'),
  };
};
