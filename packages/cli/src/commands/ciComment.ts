/**
 * The pull request comment of a `lynkeus ci` job, written beside the run as `comment.md`: what passed, what failed with
 * the step it broke on and its picture, and the report to open per case. The workflow posts it and keeps updating the
 * same comment, found by its first line.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { RunCase, RunEventChange, RunManifest } from 'lynkeus-protocol';

import { describeEventChanges } from '../knowledge/eventChanges.js';

export const COMMENT_MARKER = '<!-- lynkeus results -->';
export const COMMENT_FILE = 'comment.md';

const ROWS = 20;

export type CommentLane = { dir: string; target?: string; report?: string };

type Failure = { id: string; title?: string; target: string; step?: string; error?: string; report?: string; picture?: string };

const readLines = (dir: string): RunCase[] => {
  try {
    return fs
      .readFileSync(path.join(dir, 'cases.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as RunCase);
  } catch {
    return [];
  }
};

const targetOf = (lane: CommentLane): string => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(lane.dir, 'run.json'), 'utf8')) as RunManifest).target ?? lane.target ?? '';
  } catch {
    return lane.target ?? '';
  }
};

const eventsOf = (lane: CommentLane): RunEventChange[] => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(lane.dir, 'run.json'), 'utf8')) as RunManifest).eventChanges ?? [];
  } catch {
    return [];
  }
};

const fileUrl = (report: string, file: string) => `${report.replace(/\/+$/, '')}/files/${file.split('/').map(encodeURIComponent).join('/')}`;

/** Each case once, as its last attempt ended. */
const lastOf = (cases: RunCase[]) => [...new Map(cases.map((c) => [c.id, c])).values()];

// Inside a table cell: no pipe ends it, no tag opens, and no @name notifies anyone.
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/@/g, '@\u200b').trim();
const code = (text: string, max = 140) => {
  const one = text.replace(/\s+/g, ' ').replace(/`/g, "'").replace(/\|/g, '\\|').trim();
  return `\`${one.length > max ? `${one.slice(0, max - 1)}…` : one}\``;
};

export const commentOf = (o: { lanes: CommentLane[]; picked: string; notes?: string[]; headline?: string; artifact?: boolean }): string => {
  let passed = 0;
  let total = 0;
  const failures: Failure[] = [];
  for (const lane of o.lanes) {
    const target = targetOf(lane);
    for (const c of lastOf(readLines(lane.dir))) {
      total += 1;
      if (c.result === 'passed') passed += 1;
      if (c.result !== 'failed') continue;
      const broke = c.steps.find((s) => s.status === 'failed');
      failures.push({
        id: c.id,
        ...(c.title ? { title: c.title } : {}),
        target,
        ...(broke ? { step: broke.step, error: broke.error?.split('\n')[0] } : {}),
        ...(lane.report ? { report: `${lane.report.replace(/\/+$/, '')}/#${encodeURIComponent(c.id)}` } : {}),
        ...(lane.report && broke?.screenshot ? { picture: fileUrl(lane.report, broke.screenshot) } : {}),
      });
    }
  }
  const events = o.lanes.flatMap(eventsOf);
  const reports = o.lanes.flatMap((lane) => (lane.report ? [`[${o.lanes.length > 1 ? `${targetOf(lane)} report` : 'Open the report'}](${lane.report})`] : []));
  const rows = failures.slice(0, ROWS).map((f) => {
    const name = f.report ? `[\`${f.id}\`](${f.report})` : `\`${f.id}\``;
    const at = f.step ? `${code(f.step, 80)}${f.error ? `<br>${code(f.error)}` : ''}` : '—';
    const picture = f.picture ? `<a href="${f.picture}"><img src="${f.picture}" width="120" alt="screen at the failure"></a>` : '—';
    return `| ${name}${f.title ? `<br>${cell(f.title)}` : ''} | ${cell(f.target) || '—'} | ${at} | ${picture} |`;
  });
  return [
    COMMENT_MARKER,
    `### ${o.headline ?? `lynkeus: ${passed}/${total} cases passed${failures.length ? `, ${failures.length} failed` : ''}`}`,
    '',
    o.picked,
    ...(reports.length ? ['', reports.join(' · ')] : []),
    ...(rows.length
      ? [
          '',
          '| Failed | Target | At | Screen |',
          '|---|---|---|---|',
          ...rows,
          ...(failures.length > ROWS ? [`\nand ${failures.length - ROWS} more: see the report.`] : []),
        ]
      : []),
    ...(events.length
      ? [
          '',
          '**Events and errors** of cases that passed, against their last pass:',
          '',
          ...describeEventChanges(events, 10).map((l) => `- ${cell(l.replace(/^[⚠·] /, ''))}`),
        ]
      : []),
    ...(o.notes?.length ? ['', ...o.notes.map(cell)] : []),
    ...(failures.length && !reports.length && o.artifact
      ? ['', "The workflow's artifact holds each run's `report.html`, with the screen at each failure."]
      : []),
    '',
  ].join('\n');
};
