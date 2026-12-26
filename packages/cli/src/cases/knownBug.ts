/**
 * A case marked `knownBug: "<reason>"` checks what the app should do and does not do yet. It runs like any other:
 * failing is what it is expected to do, and passing means the mark is out of date.
 */
import type { RunCase } from 'lynkeus-protocol';

import { runFailure } from './flakes.js';
import type { Case } from './format.js';
import type { CaseReport } from './runner.js';

/** What is wrong with a case's `knownBug`; undefined when it has none, or it gives a reason. */
export const knownBugProblem = (meta: Record<string, unknown>): string | undefined =>
  !('knownBug' in meta) || (typeof meta.knownBug === 'string' && meta.knownBug.trim())
    ? undefined
    : `knownBug is the reason the case fails, in words (knownBug: "the total leaves out the fee, #123"), not ${JSON.stringify(meta.knownBug)}`;

/**
 * The reason a case's run is told apart by its mark, or undefined when the run says nothing of the bug: the setup
 * failed before the case reached it, or what the run stands on did (a host, the fixtures command). Those are ordinary
 * failures.
 */
export const knownBugOf = ({ meta, setup }: Pick<Case, 'meta' | 'setup'>, report: Pick<CaseReport, 'result' | 'steps' | 'diagnosis'>): string | undefined => {
  if (typeof meta.knownBug !== 'string' || !meta.knownBug.trim() || report.result === 'unsupported') return undefined;
  const reason = meta.knownBug.trim().replace(/\s+/g, ' ');
  if (report.result === 'passed') return reason;
  const at = report.steps.findIndex((s) => s.status === 'failed');
  if (at < setup.length || runFailure(report.steps[at]!.error?.split('\n')[0])) return undefined;
  return report.diagnosis?.some((d) => d.startsWith('during this case the host')) ? undefined : reason;
};

export type Outcome = CaseReport['result'] | 'knownBug';

/** What a case's result means for its run: a known bug that fails is told apart, and one that passes fails the run. */
export const outcomeOf = (c: Pick<RunCase, 'knownBug'> & { result: RunCase['result'] }): Outcome =>
  !c.knownBug || c.result === 'unsupported' ? c.result : c.result === 'failed' ? 'knownBug' : 'failed';

/** Said of a case marked as a known bug that passes. */
export const markOutOfDate = (reason: string): string => `passes now, but is marked as a known bug (${reason}): remove knownBug from its frontmatter`;

/** `, 2 known bugs`, for a count line; nothing when there are none. */
export const knownBugsNote = (n: number): string => (n ? `, ${n} known bug${n === 1 ? '' : 's'}` : '');
