/**
 * A case marked `knownBug: { reason, fails }` checks what the app should do and does not do yet. It runs like any
 * other: failing where `fails` says is what it is expected to do, failing anywhere else is a new failure, and passing
 * means the mark is out of date.
 */
import type { RunCase } from 'lynkeus-protocol';

import { runFailure } from './flakes.js';
import type { Case } from './format.js';
import type { CaseReport } from './runner.js';

const SHAPE = 'knownBug: { reason: "the total leaves out the fee, #123", fails: "Total $12" }';

const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ');

/** A case's mark: a text alone is a reason that does not say where the case fails. */
const markOf = (meta: Record<string, unknown>): { reason: string; fails?: string } | undefined => {
  const mark = meta.knownBug;
  if (typeof mark === 'string') return mark.trim() ? { reason: oneLine(mark) } : undefined;
  if (typeof mark !== 'object' || mark === null) return undefined;
  const { reason, fails } = mark as { reason?: unknown; fails?: unknown };
  return typeof reason === 'string' && reason.trim() && typeof fails === 'string' && fails.trim()
    ? { reason: oneLine(reason), fails: oneLine(fails) }
    : undefined;
};

/** What is wrong with a case's `knownBug`; undefined when it has none, or one that can be read. */
export const knownBugProblem = (meta: Record<string, unknown>): string | undefined => {
  if (!('knownBug' in meta)) return undefined;
  const other = Object.keys(typeof meta.knownBug === 'object' ? (meta.knownBug ?? {}) : {}).filter((k) => k !== 'reason' && k !== 'fails');
  return markOf(meta) && !other.length
    ? undefined
    : `knownBug is why the case fails, in words, and the step or error it fails with (${SHAPE}), not ${JSON.stringify(meta.knownBug)}`;
};

export type KnownBug = { is: 'known'; reason: string } | { is: 'another'; note: string };

/**
 * What a case's run says of its mark: the bug itself (or a pass in spite of it), or a failure that is not the one the
 * mark names. Undefined without a mark, and when the run says nothing of the bug: the setup failed before the case
 * reached it, or what the run stands on did (a host, the fixtures command). Those are ordinary failures.
 */
export const knownBugOf = ({ meta, setup }: Pick<Case, 'meta' | 'setup'>, report: Pick<CaseReport, 'result' | 'steps' | 'diagnosis'>): KnownBug | undefined => {
  const mark = markOf(meta);
  if (!mark || report.result === 'unsupported') return undefined;
  if (report.result === 'passed') return { is: 'known', reason: mark.reason };
  const at = report.steps.findIndex((s) => s.status === 'failed');
  if (at < setup.length || runFailure(report.steps[at]!.error?.split('\n')[0])) return undefined;
  if (report.diagnosis?.some((d) => d.startsWith('during this case the host'))) return undefined;
  const { step, error } = report.steps[at]!;
  if (mark.fails && [step, error ?? ''].some((said) => oneLine(said).includes(mark.fails!))) return { is: 'known', reason: mark.reason };
  return {
    is: 'another',
    note: mark.fails
      ? `not its known bug (${mark.reason}), which fails at ${JSON.stringify(mark.fails)}: this is another failure`
      : `its knownBug does not say where the case fails, so this may be another failure. If it is the bug, write knownBug: { reason: ${JSON.stringify(mark.reason)}, fails: ${JSON.stringify(oneLine(step).slice(0, 100))} }`,
  };
};

/** The note `knownBugOf` gives of a failure that is not the known bug, among a report's diagnosis. */
export const isAnotherFailure = (note: string): boolean => /^(not its known bug \(|its knownBug does not say)/.test(note);

export type Outcome = CaseReport['result'] | 'knownBug';

/** What a case's result means for its run: a known bug that fails is told apart, and one that passes fails the run. */
export const outcomeOf = (c: Pick<RunCase, 'knownBug'> & { result: RunCase['result'] }): Outcome =>
  !c.knownBug || c.result === 'unsupported' ? c.result : c.result === 'failed' ? 'knownBug' : 'failed';

/** Said of a case marked as a known bug that passes. */
export const markOutOfDate = (reason: string): string => `passes now, but is marked as a known bug (${reason}): remove knownBug from its frontmatter`;

/** `, 2 known bugs`, for a count line; nothing when there are none. */
export const knownBugsNote = (n: number): string => (n ? `, ${n} known bug${n === 1 ? '' : 's'}` : '');
