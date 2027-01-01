/**
 * `evidence`: a suite run with everything a person reviews (a frame per step, a film per case, report.html), answered
 * with only what the caller needs to point at: where the report is, how each case did on each target, and the frames
 * that look wrong. The run's own answer, with its notes and failures in full, stays in a file beside it.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { REPORT_FILE } from './localReport.js';
import { runsDir } from '../config.js';
import { pushes } from '../reportsConfig.js';
import { CONTACT_SHEET, contactSheet } from '../cases/contactSheet.js';
import { caseArtifactId } from '../cases/format.js';
import {
  type CaseReport,
  type StepReport,
  FRAME_MISSING,
  FRAME_MOVING,
  FRAME_NOT_APP,
  FRAME_UNCHANGED,
  movingByItself,
  NO_FILM,
  SHORT_FILM,
} from '../cases/runner.js';
import { outcomeOf } from '../cases/knownBug.js';
import { type SuiteReport, targetSlug, type TargetName } from '../cases/onTargets.js';
import type { RunCase } from 'lynkeus-protocol';
import { define } from '../registry.js';
import { execute, onPhone } from '../runtime.js';

const MARK = { passed: '✅', failed: '❌', unsupported: '🚫' } as const;
// A step that should change what is on screen; one whose frame is the same as the step before's did nothing visible.
const ACTS = /^app\.(press|type|swipe|back|nav|deeplink|notification)\b/;
const MAX_SUSPECTS = 8;

export type TargetRun = { label: string; reports: SuiteReport[]; unavailable?: string; dir: string };

const digest = (file: string): string | undefined => {
  try {
    return createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return undefined;
  }
};

/**
 * The frames that look wrong: an action's frame identical to the step before's (the press landed nowhere, or the
 * frame was taken before the screen changed), an action's frame taken while the app's screen still read as before the
 * step, frames the run said are not of the app (a system view in front), and frames a host took while its screen still moved.
 */
export const suspectFrames = (runs: TargetRun[], hash: (file: string) => string | undefined = digest): string[] => {
  const out: string[] = [];
  for (const run of runs)
    for (const report of run.reports) {
      let before: string | undefined;
      let beforeRoute: string | undefined;
      report.steps.forEach((step, i) => {
        const now = step.screenshot ? hash(step.screenshot) : undefined;
        // A navigation that lands after the frame was taken did change the screen: the step's route moved, or the
        // next step (a wait or a look, no action of its own) shows another frame.
        const next = report.steps[i + 1];
        const landedLater =
          (step.route !== undefined && beforeRoute !== undefined && step.route !== beforeRoute) ||
          (!!next && !ACTS.test(next.step) && next.status === 'passed' && !!next.screenshot && hash(next.screenshot) !== now);
        if (step.route !== undefined) beforeRoute = step.route;
        if (now && before && now === before && ACTS.test(step.step) && !landedLater)
          out.push(
            `${run.label} ${report.id} step ${i + 1} (${step.step.slice(0, 60)}): same frame as the step before, the action changed nothing on screen (${step.screenshot})`,
          );
        if (now) before = now;
      });
      for (const w of report.warnings ?? [])
        if ([FRAME_NOT_APP, FRAME_MOVING, FRAME_MISSING, FRAME_UNCHANGED].some((kind) => w.startsWith(kind))) out.push(`${run.label} ${report.id}: ${w}`);
    }
  return out;
};

/**
 * The frame flags of attempts the report no longer holds (a failed first try of a case that passed when run again),
 * read from the run's cases.jsonl, so the count the answer gives is the one that file gives.
 */
export const earlierAttemptFlags = (run: Pick<TargetRun, 'dir' | 'label'>): string[] => {
  let lines: { id: string; attempt?: number; warnings?: string[] }[] = [];
  try {
    lines = fs
      .readFileSync(path.join(run.dir, 'cases.jsonl'), 'utf8')
      .split('\n')
      .flatMap((l) => {
        try {
          return l.trim() ? [JSON.parse(l) as { id: string; attempt?: number; warnings?: string[] }] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
  const last = new Map<string, number>();
  for (const c of lines) last.set(c.id, Math.max(last.get(c.id) ?? 0, c.attempt ?? 1));
  return lines
    .filter((c) => (c.attempt ?? 1) < last.get(c.id)!)
    .flatMap((c) =>
      (c.warnings ?? [])
        .filter((w) => [FRAME_NOT_APP, FRAME_MOVING, FRAME_MISSING, FRAME_UNCHANGED].some((kind) => w.startsWith(kind)))
        .map((w) => `${run.label} ${c.id} (attempt ${c.attempt ?? 1}): ${w}`),
    );
};

/** Flagged frames without those an element that always moves explains, and a line for each such element. */
export const foldMoving = (flags: string[]): { suspects: string[]; moving: string[] } => {
  const caseOf = (flag: string) => flag.slice(0, flag.indexOf(`: ${FRAME_MOVING}`)).replace(/ \(attempt \d+\)$/, '');
  const moved = flags.filter((f) => f.includes(`: ${FRAME_MOVING}`)).map((f) => ({ case: caseOf(f), warning: f }));
  const { lines, explained } = movingByItself(moved);
  return { suspects: flags.filter((f) => !explained(f)), moving: lines };
};

const ROWS = 160;
// Past the status bar, which only some hosts draw.
const SKIP_TOP = 10;
const MAX_SHIFT = 24;
const MIN_SHIFT = 6;

/** A frame as the brightness of each of ROWS bands from top to bottom; undefined without sharp or a readable frame. */
const rowProfile = async (file: string): Promise<number[] | undefined> => {
  const name = 'sharp';
  type Sharp = (input: string) => {
    resize: (w: number, h: number, o: unknown) => { greyscale: () => { raw: () => { toBuffer: () => Promise<Buffer> } } };
  };
  const sharp = await import(name).then((m: { default: Sharp }) => m.default).catch(() => undefined);
  if (!sharp) return undefined;
  const pixels = await sharp(file)
    .resize(16, ROWS, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer()
    .catch(() => undefined);
  if (!pixels) return undefined;
  return Array.from({ length: ROWS }, (_, row) => pixels.subarray(row * 16, row * 16 + 16).reduce((n, v) => n + v, 0) / 16);
};

/**
 * How many rows `b`'s content sits below `a`'s (negative: above), when moving one over the other matches them much
 * better than leaving them in place: a band, such as a navigation header, that one target draws and the other does not.
 */
export const bandShift = (a: number[], b: number[], least = MIN_SHIFT): number | undefined => {
  const misfit = (shift: number) => {
    let sum = 0;
    let n = 0;
    for (let i = SKIP_TOP; i < a.length; i++) {
      const j = i + shift;
      if (j < SKIP_TOP || j >= b.length) continue;
      sum += Math.abs(a[i]! - b[j]!);
      n += 1;
    }
    return n ? sum / n : Number.POSITIVE_INFINITY;
  };
  const still = misfit(0);
  let best = 0;
  for (let s = -MAX_SHIFT; s <= MAX_SHIFT; s++) if (misfit(s) < misfit(best)) best = s;
  return Math.abs(best) >= least && misfit(best) < still * 0.6 ? best : undefined;
};

const platformOf = (label: string) => (/android|emulator/.test(label) ? 'android' : /ios|simulator/.test(label) ? 'ios' : undefined);
// Between platforms bars differ in height anyway: only a band as tall as a whole header counts.
const CROSS_PLATFORM_SHIFT = 13;

/**
 * The cases whose frames on two targets differ by a band one draws and the other does not (a header one target
 * leaves out, which evidence would otherwise miss). Once a case.
 */
export const bandSuspects = async (runs: TargetRun[], profile: (file: string) => Promise<number[] | undefined> = rowProfile): Promise<string[]> => {
  const out: string[] = [];
  for (const [i, one] of runs.entries())
    for (const other of runs.slice(i + 1)) {
      const least = platformOf(one.label) && platformOf(one.label) === platformOf(other.label) ? MIN_SHIFT : CROSS_PLATFORM_SHIFT;
      for (const a of one.reports) {
        const b = other.reports.find((r) => r.id === a.id);
        if (!b || a.steps.length !== b.steps.length) continue;
        for (const [n, step] of a.steps.entries()) {
          const there = b.steps[n]!;
          if (!step.screenshot || !there.screenshot) continue;
          const [pa, pb] = await Promise.all([profile(step.screenshot), profile(there.screenshot)]);
          const shift = pa && pb ? bandShift(pa, pb, least) : undefined;
          if (shift === undefined) continue;
          const [low, high] = shift > 0 ? [other.label, one.label] : [one.label, other.label];
          out.push(
            `${a.id} step ${n + 1}: the screen sits ${Math.round((Math.abs(shift) * 100) / ROWS)}% lower on ${low} than on ${high}, as if a band (a navigation header, a bar) is drawn on ${low} and not on ${high}; compare ${step.screenshot} and ${there.screenshot}`,
          );
          break;
        }
      }
    }
  return out;
};

/** The targets that ran steps and kept a frame of none: there is nothing there to judge. */
export const noFrames = (runs: TargetRun[]): string[] =>
  runs.filter((run) => run.reports.some((c) => c.steps.length > 0) && !run.reports.some((c) => c.steps.some((s) => s.screenshot))).map((run) => run.label);

/**
 * Whether each case kept a film that plays: one line, naming the cases without one and why the first has none. A film
 * the recorder never finished (0 bytes, no index) is not a film.
 */
export const filmLine = (runs: TargetRun[]): string | undefined => {
  const all = runs.flatMap((run) => run.reports.map((c) => ({ label: run.label, c })));
  if (all.length === 0) return undefined;
  const without = all.filter(({ c }) => !c.video);
  const cut = all.filter(({ c }) => c.videoParts?.length).length;
  const short = all.filter(({ c }) => c.warnings?.some((w) => w.startsWith(SHORT_FILM))).map(({ c }) => c.id);
  if (without.length === 0)
    return `film: every case has one (${all.length})${cut ? `; ${cut} in parts, cut where a relaunch started the host again (report.html shows them; ffmpeg would join them)` : ''}${short.length ? `; ⚠ ${short.length} end before their last step: ${[...new Set(short)].slice(0, 5).join(', ')}` : ''}`;
  const why = without.flatMap(({ c }) => c.warnings ?? []).find((w) => w.startsWith(NO_FILM));
  const names = without.slice(0, 5).map(({ label, c }) => (runs.length > 1 ? `${c.id} (${label})` : c.id));
  return `⚠ film missing for ${without.length} of ${all.length} case(s): ${names.join(', ')}${without.length > 5 ? ', …' : ''}${why ? ` — ${why.slice(NO_FILM.length + 2)}` : ' — the host or device does not film'}`;
};

/**
 * What the run said about cases it never got to: a run its budget or `case stop` cut short, one that could not go on,
 * and each target's count when some of its cases did not run. A case left out is no case passed, so the summary says it.
 */
export const unrunLines = (text: string): string[] =>
  text.split('\n').filter((line) => /^(⏹ stopped|✖ the run could not go on|not run: )/.test(line) || /^\S.* \d+\/\d+ passed\b.*, \d+ not run\b/.test(line));

/** A line per case: its result on each target, and for one that failed, where. */
export const caseResults = (runs: TargetRun[]): string[] => {
  const ids = [...new Set(runs.flatMap((r) => r.reports.map((c) => c.id)))];
  return ids.map((id) => {
    const on = runs.flatMap((r) => {
      const c = r.reports.find((x) => x.id === id);
      return c ? [{ label: r.label, c }] : [];
    });
    // A pass on the second attempt is not a clean pass: the first try failed, and said so.
    const marks = on
      .map(
        ({ label, c }) =>
          `${label} ${outcomeOf(c) === 'knownBug' ? '🐞 known bug' : c.knownBug ? '❌ passes now, remove knownBug' : MARK[c.result]}${c.result === 'passed' && c.retried ? ' (2nd attempt)' : ''}`,
      )
      .join(' · ');
    const retried = on.find(({ c }) => c.result === 'passed' && c.firstTry);
    const failed = on.find(({ c }) => c.result === 'failed');
    const at = failed ? failed.c.steps.findIndex((s) => s.status === 'failed') : -1;
    const where =
      failed && at >= 0
        ? ` — ${failed.label} step ${at + 1}: ${(failed.c.steps[at]!.error ?? '').split('\n')[0]!.slice(0, 120)}`
        : retried
          ? ` — ${retried.label}: ${retried.c.firstTry!.slice(0, 160)}`
          : '';
    return `${id}: ${marks}${where}`;
  });
};

type AttemptFrames = { dir: string; failed: boolean; steps: Pick<StepReport, 'screenshot' | 'status'>[] };

/**
 * Every attempt of every case, each with its own folder (`<case>/`, then `<case>.2/` for a retry) and its frames, as
 * the run's cases.jsonl lists them. The report keeps only a case's last attempt, so a sheet made from it alone put a
 * retry's frames in the first attempt's folder, where whoever opened the failed attempt saw a passing run.
 */
export const attemptFrames = (run: Pick<TargetRun, 'dir' | 'reports'>): AttemptFrames[] => {
  const folder = (id: string, attempt: number) => path.join(run.dir, `${caseArtifactId(id)}${attempt > 1 ? `.${attempt}` : ''}`);
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(path.join(run.dir, 'cases.jsonl'), 'utf8').split('\n');
  } catch {
    // A run without its line file (an older one) has only the reports.
  }
  const out: AttemptFrames[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const c = JSON.parse(line) as Pick<RunCase, 'id' | 'attempt' | 'result' | 'steps'>;
      out.push({
        dir: folder(c.id, c.attempt ?? 1),
        failed: c.result === 'failed',
        steps: c.steps.map((s) => ({ status: s.status, ...(s.screenshot ? { screenshot: path.resolve(run.dir, s.screenshot) } : {}) })),
      });
    } catch {
      // A line cut short by a run that stopped mid-write leaves that attempt without a sheet.
    }
  }
  if (out.length) return out;
  return run.reports.map((report) => {
    const shot = report.steps.find((s) => s.screenshot)?.screenshot;
    return { dir: shot ? path.dirname(shot) : folder(report.id, 1), failed: report.result === 'failed', steps: report.steps };
  });
};

/** A contact sheet per case attempt beside its frames, and the line that points at them. */
const contactSheets = async (runs: TargetRun[]): Promise<{ files: string[]; line?: string }> => {
  const made: { file: string; bytes: number; failed: boolean }[] = [];
  for (const run of runs)
    for (const attempt of attemptFrames(run)) {
      const sheet = await contactSheet(attempt, attempt.dir);
      if (sheet) made.push({ file: sheet.file, bytes: sheet.bytes, failed: attempt.failed });
    }
  if (!made.length) return { files: [] };
  const kb = Math.round(made.reduce((n, s) => n + s.bytes, 0) / made.length / 1024);
  const failed = made.filter((s) => s.failed).slice(0, 3);
  const shown = failed.length ? failed : made.slice(0, 1);
  return {
    files: made.map((s) => s.file),
    line: `contact sheets: ${made.length}, about ${kb} KB each, a case's frames numbered by step: read one instead of opening frames or making your own — ${shown.map((s) => s.file).join(', ')}${made.length > shown.length ? ` (the rest: <run>/<case>/${CONTACT_SHEET})` : ''}`,
  };
};

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');

export const evidenceCommands = [
  define({
    name: 'evidence',
    group: 'runs',
    summary: 'Run cases with a frame per step, a film per case and report.html; answer with the report, each case per target and the frames that look wrong',
    details:
      "The evidence a person reviews, in one call: `case run` with `--out`, `--screenshots` and `--video` (unless `--no-video`), on the targets `--on` names (as `case run --on`), the attached app, or headless with `--host`. The answer is short: the report's path per target, a line per case with its result on each target, and the frames that look wrong: an action whose frame is identical to the step before's (it changed nothing on screen), an action whose frame was taken while the app's screen still read as before the step and whose picture is the step before's too (a second after it; a tap whose effect arrives later than that, or that changed nothing; a keypad's dots drawn without a change the app lists do not count), a frame taken while a system view or another app was in front, and one a host took while its screen still moved; and, for a case run on two targets, the first step whose screen sits lower on one, as if a band (a navigation header) is drawn on one only. The run's whole answer is in answer.txt beside the report. Cases run one at a time unless `--jobs` (with `--on` or `--host`) runs them side by side, as `case run --jobs`. Filming and a frame per step load the host: a case whose waits are tight can fail under evidence and pass under `case run`. Each case also gets a contact sheet (`<case>/contact.jpg`): its frames, downscaled and numbered by step.",
    positionals: [{ name: 'files', help: 'case files (default: every case in cases.dir)', rest: true }],
    flags: {
      on: { type: 'string', help: 'as case run --on (default: the attached app)', value: 'targets' },
      host: { type: 'boolean', help: 'headless, in Node' },
      out: { type: 'string', help: 'the run folder (default .lynkeus/runs/evidence/<time>)', value: 'dir' },
      'no-video': { type: 'boolean', help: 'no film' },
      'video-touches': { type: 'boolean', help: 'as case run --video-touches: the hosted report marks over the film where each step tapped or swiped' },
      push: { type: 'boolean', help: 'upload to the reports service (by itself with report.push.evidence)' },
      'no-push': { type: 'boolean', help: 'do not upload, whatever report.push says' },
      budget: { type: 'number', help: 'as case run --budget: stop the run after this many seconds (over MCP 1500 unless given; 0: none)', value: 's' },
      jobs: {
        type: 'number',
        help: 'as case run --jobs: cases at once, each on a host of its own (with on or host; a Simulator or emulator runs one). Filmed, keep it to one per four cores: each host also encodes its film',
        value: 'n',
      },
      'fresh-hosts': { type: 'boolean', help: 'as case run --fresh-hosts: a new headless host for each case' },
    },
    needs: 'nothing',
    session: false,
    mcp: 'core',
    mcpDefaults: { budget: 1500 },
    mcpDetails:
      'case_run with frames, film and report.html. Answers only the report path, a line per case with its result per target, frames that look wrong (an action whose screen and picture both stayed as before it, a system view in front) and a small contact sheet per case: to look at the screens, read the sheet, not the frames. One case at a time unless `jobs` (with `on` or `host`). Filming loads the host: a tight wait that passes in case_run can fail here.',
    run: async (ctx) => {
      const out = path.resolve(ctx.root, typeof ctx.flags.out === 'string' ? ctx.flags.out : path.join(runsDir(ctx.root), 'evidence', stamp()));
      const on = typeof ctx.flags.on === 'string' ? ctx.flags.on : undefined;
      if (on && ctx.flags.host) return { text: 'evidence: on starts each target itself; leave out host', code: 2 };
      if (ctx.flags.push && ctx.flags['no-push']) return { text: '--push and --no-push together: pick one', code: 2 };
      const jobs = ctx.flags.jobs !== undefined ? Math.floor(Number(ctx.flags.jobs)) : undefined;
      if (jobs !== undefined && !(jobs >= 1)) return { text: 'evidence: jobs is a whole number of 1 or more', code: 2 };
      // The attached app is one app: cases side by side need a host each, which on or host starts.
      if (jobs !== undefined && jobs > 1 && !on && !ctx.flags.host)
        return { text: 'evidence: jobs needs on (a FastSim or headless target) or host: the attached app runs one case at a time', code: 2 };
      const push = !ctx.flags['no-push'] && (!!ctx.flags.push || pushes(ctx.config, 'evidence'));
      const argv = [
        'case',
        'run',
        ...ctx.args,
        '--out',
        out,
        '--screenshots',
        ...(ctx.flags['no-video'] ? [] : ['--video', ...(ctx.flags['video-touches'] ? ['--video-touches'] : [])]),
        ...(on ? ['--on', on] : []),
        ...(ctx.flags.host ? ['--host'] : []),
        // Said either way when case runs push by themselves, so evidence's own setting is the one followed.
        ...(push ? ['--push'] : ctx.flags['no-push'] || pushes(ctx.config, 'caseRun') ? ['--no-push'] : []),
        ...(ctx.flags.budget !== undefined ? ['--budget', String(ctx.flags.budget)] : []),
        ...(jobs !== undefined ? ['--jobs', String(jobs)] : []),
        ...(ctx.flags['fresh-hosts'] ? ['--fresh-hosts'] : []),
      ];
      const r = await execute(argv, ctx);
      fs.mkdirSync(out, { recursive: true });
      const answer = path.join(out, 'answer.txt');
      fs.writeFileSync(answer, r.error ? `${r.error}\n${r.why ?? ''}` : (r.text ?? ''));
      if (r.error) return { text: `✗ evidence: ${r.error.split('\n')[0]} (whole answer: ${answer})`, code: 1 };
      const runs: TargetRun[] = on
        ? ((r.json ?? []) as { target: TargetName; label?: string; reports?: CaseReport[]; unavailable?: string }[]).map((t) => ({
            label: t.label ?? t.target,
            reports: t.reports ?? [],
            ...(t.unavailable ? { unavailable: t.unavailable } : {}),
            dir: path.join(out, targetSlug(t.target)),
          }))
        : [{ label: 'run', reports: (r.json ?? []) as CaseReport[], dir: out }];
      // A run that refused before any case (a case file that does not exist, no cases) has no frames to judge:
      // a verdict on them would read as success.
      if (!runs.some((run) => run.reports.length)) {
        const said = (r.text ?? '').split('\n').find((l) => l.trim()) ?? 'no case ran';
        return {
          text: [
            `✗ evidence: ${said.replace(/^[✗✓○]\s*/, '')}`,
            ...runs.filter((run) => run.unavailable).map((run) => `○ ${run.label} not available: ${run.unavailable}`),
            `no case ran, so there is no report.html, film or frame (whole answer: ${answer})`,
          ].join('\n'),
          json: { out, reports: [], suspects: [], contactSheets: [] },
          code: r.code || 1,
        };
      }
      const reports = runs
        .map((run) => ({ run, file: path.join(run.dir, REPORT_FILE) }))
        .filter(({ file }) => fs.existsSync(file))
        .map(({ run, file }) => `report${on ? ` ${run.label}` : ''}: ${file}`);
      const flagged = [
        ...suspectFrames(runs),
        ...runs.filter((run) => !run.unavailable).flatMap(earlierAttemptFlags),
        ...(await bandSuspects(runs.filter((run) => !run.unavailable))),
      ];
      const { suspects, moving } = foldMoving(flagged);
      const sheets = await contactSheets(runs.filter((run) => !run.unavailable));
      // Only a host can tell its screen still moved: a Simulator's or emulator's native transition goes unseen.
      const unchecked = on
        ? runs.filter((run) => !run.unavailable && /^(ios|android|simulator|emulator|device)\b/.test(run.label)).map((run) => run.label)
        : !ctx.flags.host && onPhone((await ctx.device().catch(() => undefined))?.server)
          ? ['this device']
          : [];
      const motion = unchecked.length
        ? `; a frame taken mid-transition is not detected on ${unchecked.join(', ')}: the contact sheet shows it`
        : `, none was taken while the screen moved${moving.length ? ' but for the above' : ''}`;
      const pushed = (r.text ?? '')
        .split('\n')
        .filter((l) => (/https?:\/\/\S+/.test(l) && /report/i.test(l)) || /report was not uploaded/.test(l))
        .slice(0, 8);
      const ran = runs.filter((run) => !run.unavailable);
      const bare = noFrames(ran);
      const frames = (all: boolean) => [
        ...(bare.length
          ? [
              `⚠ no frames${on ? ` on ${bare.join(', ')}` : ''}: not one step kept a picture. Headless draws none; a FastSim target, a Simulator or an emulator does`,
            ]
          : []),
        ...moving.map((l) => `⚠ ${l}`),
        ...(suspects.length
          ? [
              `frames that look wrong (${suspects.length}):`,
              ...(all ? suspects : suspects.slice(0, MAX_SUSPECTS)).map((s) => `  ${s}`),
              ...(!all && suspects.length > MAX_SUSPECTS ? [`  … ${suspects.length - MAX_SUSPECTS} more (all of them in ${answer})`] : []),
            ]
          : bare.length === ran.length
            ? []
            : [`frames: none looks wrong (no step lacks its frame, no action left the screen unchanged, none shows a system view${motion})`]),
        ...(all && moving.length ? ['frames taken while only those moved:', ...flagged.filter((f) => !suspects.includes(f)).map((f) => `  ${f}`)] : []),
      ];
      const head = [
        ...(reports.length ? reports : [`no report.html was written (whole answer: ${answer})`]),
        ...pushed,
        ...caseResults(runs.filter((run) => !run.unavailable)),
        ...runs.filter((run) => run.unavailable).map((run) => `○ ${run.label} not available: ${run.unavailable}`),
        ...unrunLines(r.text ?? ''),
        // Filming loads each host: more of them at once than the machine sustains fails cases that pass in case run.
        ...(r.text ?? '').split('\n').filter((l) => /^⚠ \d+ (filmed )?hosts at once on \d+ cores/.test(l)),
        ...(ctx.flags['no-video'] ? [] : [filmLine(runs.filter((run) => !run.unavailable))].filter((line): line is string => !!line)),
        ...(sheets.line ? [sheets.line] : []),
      ];
      const lines = [...head, ...frames(false), `whole answer: ${answer}`];
      // The file holds the whole answer: this one with every flagged frame, then the run's own.
      fs.writeFileSync(answer, [...head, ...frames(true), '', 'the run:', r.text ?? ''].join('\n'));
      // A recorder that ran and left nothing that plays makes the evidence incomplete, however the cases did.
      const filmFailed = runs.some((run) => run.reports.some((c) => !c.video && c.warnings?.some((w) => w.startsWith(NO_FILM))));
      return {
        text: lines.join('\n'),
        json: { out, reports, suspects, ...(moving.length ? { moving } : {}), contactSheets: sheets.files },
        code: r.code || (filmFailed ? 1 : 0),
      };
    },
  }),
];
