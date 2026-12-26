/**
 * The pull request comment of a `lynkeus ci` job, written beside the run as `comment.md`: what broke and which change
 * caused it first, then what each failed case expected and what was on screen, its steps, its picture, and what to do.
 * It is read without opening anything. The workflow posts it and keeps updating the same comment, found by its first line.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { RunCase, RunEventChange, RunManifest, RunStep } from 'lynkeus-protocol';

import { outcomeOf } from '../cases/knownBug.js';
import { PROGRESS_FILE } from '../cases/progress.js';
import { describeEventChanges } from '../knowledge/eventChanges.js';
import { PICTURES_FILE, REFUSED_FILE } from './report.js';

export const COMMENT_MARKER = '<!-- lynkeus results -->';
export const COMMENT_FILE = 'comment.md';

const ROWS = 20;
const STEPS_SHOWN = 6;

export type CommentLane = { dir: string; target?: string; report?: string };

/** What the branch changed and which cases it reaches, as `ci --affected` found it. */
export type CommentChange = {
  files: string[];
  strings: { file: string; key: string; before?: string; after?: string }[];
  ids: { id: string; file: string }[];
  /** testIDs a file lost and gained one for one. */
  renamed?: { from: string; to: string; file: string }[];
  /** The project's macros: a group stopped on one is fixed there. */
  macros?: string[];
  /** The events of a last pass were there to compare with. */
  eventsCompared?: boolean;
  screens: string[];
  ran: number;
  total: number;
  /** Why every case ran. */
  everything?: string;
  /** The cases the change does not reach. */
  notRun: string[];
};

type Failure = {
  c: RunCase;
  target: string;
  index: number;
  step?: RunStep;
  expected?: string;
  testId?: string;
  onScreen?: string;
  report?: string;
  picture?: string;
  gif?: string;
  /** The same step's frame from a run of the base branch. */
  base?: string;
  /** The GIF was made but the plan does not keep it. */
  gifRefused?: boolean;
};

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

const manifestOf = (lane: CommentLane): Partial<RunManifest> => {
  try {
    return JSON.parse(fs.readFileSync(path.join(lane.dir, 'run.json'), 'utf8')) as RunManifest;
  } catch {
    return {};
  }
};

// Why a lane's run ended early (a host that would not start, a budget), from the last line of its progress.
const stoppedOf = (lane: CommentLane): string | undefined => {
  try {
    const lines = fs.readFileSync(path.join(lane.dir, PROGRESS_FILE), 'utf8').trim().split('\n');
    const last = JSON.parse(lines.at(-1)!) as { type?: string; stopped?: string };
    return last.type === 'run-end' ? last.stopped : undefined;
  } catch {
    return undefined;
  }
};

const targetOf = (lane: CommentLane): string => manifestOf(lane).target ?? lane.target ?? '';

const TARGET_NAMES: Record<string, string> = {
  'fastsim-ios': 'FastSim iOS',
  'fastsim-android': 'FastSim Android',
  ios: 'iOS Simulator',
  android: 'Android',
  headless: 'headless',
};
const named = (target: string) => TARGET_NAMES[target] ?? target;
/** The `--on` name of a run file's target. */
const onName = (target: string) => target.replace(/^fastsim-/, 'fastsim:');

/** Each case once, as its last attempt ended. */
const lastOf = (cases: RunCase[]) => [...new Map(cases.map((c) => [c.id, c])).values()];

// Outside a code span: no tag opens and no @name notifies anyone. Inside a table cell, no pipe ends it either.
const plain = (text: string) => text.replace(/\s+/g, ' ').replace(/</g, '&lt;').replace(/@/g, '@\u200b').trim();
const cell = (text: string) => plain(text).replace(/\|/g, '\\|');
const clip = (text: string, max: number) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const code = (text: string, max = 100) => `\`${clip(text, max).replace(/`/g, "'").replace(/\|/g, '\\|')}\``;

/** The text or testID a failed step was looking for, read off its error and its label. */
const soughtBy = (step: RunStep): { expected?: string; testId?: string } => {
  const said = step.error ?? '';
  const quoted = (key: string) => new RegExp(`\\{"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(said)?.[1]?.replace(/\\"/g, '"');
  const testId = quoted('testId') ?? /(?:^|\s)#([\w.:-]+)/.exec(step.step)?.[1];
  const expected = quoted('text') ?? /not on screen: "((?:[^"\\]|\\.)*)"/.exec(said)?.[1] ?? /\btext: (.+?)(?:, \w+: .*)?$/.exec(step.step)?.[1];
  return { ...(expected ? { expected } : {}), ...(testId ? { testId } : {}) };
};

// The text the changed string became, when the screen shows it, before the nearest text the run guessed: a guess by
// likeness can take a header for the message that changed.
const onScreenFor = (c: RunCase, expected: string | undefined, change?: CommentChange): string | undefined => {
  const after = change?.strings.find((s) => s.before === expected)?.after;
  if (after && c.evidence?.screen?.includes(after)) return after;
  return (c.diagnosis ?? []).map((d) => /^"(?:[^"\\]|\\.)*" is not on screen; "((?:[^"\\]|\\.)*)" is\b/.exec(d)?.[1]).find(Boolean);
};

// The links the service gave the failure frames (`pictures.json`): a private report's own file addresses show broken in
// a comment, since GitHub fetches its images with no sign-in. Without them a comment shows no picture.
const picturesOf = (dir: string): Record<string, string> => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, PICTURES_FILE), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
};

const notKept = (dir: string): Set<string> => {
  try {
    return new Set(JSON.parse(fs.readFileSync(path.join(dir, REFUSED_FILE), 'utf8')) as string[]);
  } catch {
    return new Set();
  }
};

const failureOf = (c: RunCase, lane: CommentLane, change?: CommentChange): Failure => {
  const refused = notKept(lane.dir);
  const shown = lane.report ? picturesOf(lane.dir) : {};
  const index = c.steps.findIndex((s) => s.status === 'failed');
  const step = c.steps[index];
  const sought = step ? soughtBy(step) : {};
  const onScreen = onScreenFor(c, sought.expected, change);
  const report = lane.report ? `${lane.report.replace(/\/+$/, '')}/#${encodeURIComponent(c.id)}` : undefined;
  return {
    c,
    target: targetOf(lane),
    index,
    ...(step ? { step } : {}),
    ...sought,
    ...(onScreen ? { onScreen } : {}),
    ...(report ? { report } : {}),
    ...(step?.screenshot && shown[step.screenshot] ? { picture: shown[step.screenshot] } : {}),
    ...(c.gif && shown[c.gif] ? { gif: shown[c.gif] } : {}),
    ...(step?.baseScreenshot && shown[step.baseScreenshot] ? { base: shown[step.baseScreenshot] } : {}),
    ...(c.gif && refused.has(c.gif) ? { gifRefused: true } : {}),
  };
};

type Cause = { kind: 'text'; key: string; file: string } | { kind: 'testId'; id: string; to?: string; file: string } | { kind: 'other' };

const causeOf = (f: Failure, change?: CommentChange): Cause => {
  const string = f.expected !== undefined ? change?.strings.find((s) => s.before === f.expected) : undefined;
  if (string) return { kind: 'text', key: string.key, file: string.file };
  const id = f.testId !== undefined && f.expected === undefined ? change?.ids.find((i) => i.id === f.testId) : undefined;
  if (id) {
    const to = change?.renamed?.find((r) => r.from === id.id)?.to;
    return { kind: 'testId', id: id.id, file: id.file, ...(to ? { to } : {}) };
  }
  return { kind: 'other' };
};

const causeKey = (f: Failure, cause: Cause) =>
  cause.kind === 'text' ? `text ${cause.file} ${cause.key}` : cause.kind === 'testId' ? `id ${cause.id}` : `step ${f.step?.step ?? f.c.id}`;

const stepLabel = (step: RunStep) => step.step.replace(/^app\./, '').replace(/^(\w+) (?:text|target|testId): /, '$1 ');

const stepLines = (f: Failure): string[] => {
  if (f.index < 0) return [];
  const from = Math.max(0, f.index - STEPS_SHOWN + 1);
  return [
    '```',
    ...(from > 0 ? [`  … ${from} earlier step(s) passed`] : []),
    ...f.c.steps.slice(from, f.index + 1).map((s, i) => {
      const failed = s.status === 'failed';
      const mark = failed ? '✗' : s.status === 'passed' ? '✓' : '·';
      return `${mark} ${from + i + 1}  ${clip(stepLabel(s), 90)}${failed && s.ms >= 1000 ? `   (waited ${(s.ms / 1000).toFixed(1)} s)` : ''}`;
    }),
    '```',
  ];
};

const diffLines = (f: Failure): string[] => {
  if (f.expected === undefined || f.onScreen === undefined) return f.step?.error ? [code(f.step.error.split('\n')[0]!, 200)] : [];
  return ['```diff', `- expected   "${clip(f.expected, 90)}"`, `+ on screen  "${clip(f.onScreen, 90)}"`, '```'];
};

// What a host that draws nothing can show instead of a picture: the screen it read at the failure.
const screenLines = (f: Failure): string[] => {
  const lines = (f.c.evidence?.screen ?? '').split('\n').filter((l) => /^\s{2,}\S/.test(l));
  if (!lines.length) return [];
  const route = (f.c.evidence?.screen ?? '').split('\n')[0]?.split(/\s/)[0];
  return [`On screen at the failure${route ? ` (${plain(route)})` : ''}:`, '```', ...lines.slice(0, 6).map((l) => clip(l.trim(), 100)), '```'];
};

const caseFile = (root: string | undefined, c: RunCase): string => (root && path.isAbsolute(c.file) ? path.relative(root, c.file) : c.file);

const lineOf = (root: string | undefined, c: RunCase, text: string): number | undefined => {
  try {
    const lines = fs.readFileSync(path.resolve(root ?? '.', c.file), 'utf8').split('\n');
    const at = lines.findIndex((l) => l.includes(text));
    return at >= 0 ? at + 1 : undefined;
  } catch {
    return undefined;
  }
};

const reproduce = (root: string | undefined, f: Failure): string => `npx lynkeus case run ${caseFile(root, f.c)}${f.target ? ` --on ${onName(f.target)}` : ''}`;

const intended = (root: string | undefined, f: Failure, cause: Cause): string[] => {
  const command = ['```sh', reproduce(root, f), '```'];
  if (cause.kind === 'other') return ['Reproduce it:', ...command];
  const file = caseFile(root, f.c);
  const old = cause.kind === 'text' ? f.expected! : `#${cause.id}`;
  const line = lineOf(root, f.c, cause.kind === 'text' ? f.expected! : cause.id);
  const where = line ? `line ${line} of ${code(file)}` : code(file);
  const what = cause.kind === 'text' ? 'text' : 'testID';
  return [
    `**Is the new ${what} intended?**`,
    `- Yes → update ${line ? where : `${where} (it names ${code(old, 60)}, perhaps through a macro)`}, or ask your agent: “update ${plain(f.c.id)} for the new ${what === 'text' ? 'copy' : 'testID'}”.`,
    `- No → restore it in ${code(cause.file)}.`,
    ...command,
  ];
};

const whyChanged = (cause: Cause): string | undefined =>
  cause.kind === 'text'
    ? `This PR changed ${code(cause.key)} in ${code(cause.file)}, and the case still checks the old text.`
    : cause.kind === 'testId'
      ? `This PR ${cause.to ? `renamed ${code(`#${cause.id}`)} to ${code(`#${cause.to}`)}` : `changed the testID ${code(`#${cause.id}`)}`} in ${code(cause.file)}, and the case still looks for it.`
      : undefined;

const changedSentence = (change: CommentChange): string => {
  const files =
    change.files
      .slice(0, 3)
      .map((f) => code(f))
      .join(', ') + (change.files.length > 3 ? ` and ${change.files.length - 3} more` : '');
  const strings = change.strings.length ? ` (${change.strings.length} string${change.strings.length === 1 ? '' : 's'})` : '';
  const screens =
    change.screens
      .slice(0, 4)
      .map((s) => code(s))
      .join(', ') + (change.screens.length > 4 ? ` and ${change.screens.length - 4} more` : '');
  if (change.everything) return `Changed: ${files || 'nothing in the app'}${strings} → every case ran: ${plain(change.everything)}.`;
  return `Changed: ${files || 'no app source'}${strings}${screens ? ` → screen ${screens}` : ''} → ${change.ran} of ${change.total} cases.`;
};

const title = (f: Failure) => plain(f.c.title ?? f.c.id);

// What an all-pass says: what was reached and, where the last pass's events were there to compare, that none was lost.
const passedSentence = (change: CommentChange, eventsChanged: boolean): string => {
  const screens = change.screens
    .slice(0, 4)
    .map((s) => code(s))
    .join(', ');
  const reached = screens ? `Your change reaches ${screens}; the cases that check it ran and passed.` : changedSentence(change);
  return change.eventsCompared && !eventsChanged ? `${reached} No analytics events stopped being sent, no new errors.` : reached;
};

/** One failure, told whole: the change, expected against on screen, the picture or the screen read, the steps, what to do. */
const detailed = (o: { root?: string; f: Failure; cause: Cause; drawn: boolean }): string[] => {
  const { f, cause, root } = o;
  const picture =
    f.picture && f.base
      ? [
          '',
          `| Base branch (passed) | This PR (failed at step ${f.index + 1}) |`,
          '|---|---|',
          `| <img src="${f.base}" width="220" alt="base branch"> | <img src="${f.picture}" width="220" alt="this PR"> |`,
        ]
      : f.picture
        ? ['', `<img src="${f.picture}" width="220" alt="screen at step ${f.index + 1}">`, '', `This PR, at step ${f.index + 1}.`]
        : !o.drawn
          ? ['', ...screenLines(f)]
          : [];
  const before = f.gif
    ? [
        '',
        '<details><summary>Watch the failure (4 s before it)</summary>',
        '',
        `<img src="${f.gif}" width="270" alt="the seconds before step ${f.index + 1}">`,
        '',
        '</details>',
      ]
    : f.gifRefused
      ? ['', 'A GIF of the seconds before it is not kept on this plan (see the plans at https://lynkeus.io/pricing).']
      : [];
  const links = f.report ? ['', `[Full report](${f.report})`] : [];
  return [
    ...(whyChanged(cause) ? ['', whyChanged(cause)!] : []),
    '',
    ...diffLines(f),
    ...picture,
    ...before,
    ...links,
    '',
    ...stepLines(f),
    '',
    ...intended(root, f, cause),
  ];
};

const grouped = (o: { root?: string; macros?: string[]; groups: { cause: Cause; failures: Failure[] }[] }): string[] =>
  o.groups.flatMap(({ cause, failures }, i) => {
    const heading =
      cause.kind === 'text'
        ? `${i + 1}. Copy changed: ${code(cause.key)} in ${code(cause.file)}`
        : cause.kind === 'testId'
          ? `${i + 1}. ${cause.to ? `testID renamed: ${code(`#${cause.id} → #${cause.to}`)}` : `testID changed: ${code(`#${cause.id}`)}`} in ${code(cause.file)}`
          : `${i + 1}. ${failures.length === 1 ? title(failures[0]!) : `Stopped at ${code(failures[0]!.step?.step ?? '?', 80)}`}`;
    const several = new Set(failures.map((f) => f.target)).size > 1;
    const name = (f: Failure) => `${f.report ? `[${code(f.c.id)}](${f.report})` : code(f.c.id)}${several ? ` (${named(f.target)})` : ''}`;
    const shot = (f: Failure) => (f.picture ? `[screenshot](${f.picture})` : '—');
    const table =
      cause.kind === 'text'
        ? [
            '| Case | Expected | On screen |',
            '|---|---|---|',
            ...failures.map(
              (f) => `| ${name(f)} | “${cell(clip(f.expected ?? '', 60))}” | ${f.onScreen !== undefined ? `“${cell(clip(f.onScreen, 60))}”` : shot(f)} |`,
            ),
          ]
        : [
            '| Case | Stopped at | Screen |',
            '|---|---|---|',
            ...failures.map((f) => `| ${name(f)} | ${f.step ? `step ${f.index + 1}, ${code(stepLabel(f.step), 60)}` : '—'} | ${shot(f)} |`),
          ];
    // Each failure's screen beside the others, so a glance shows what changed on every target.
    const pictured = failures.filter((f) => f.picture).slice(0, 4);
    const pictures = pictured.length
      ? [
          '',
          `| ${pictured.map((f) => `${code(f.c.id)}${several ? ` · ${named(f.target)}` : ''}, step ${f.index + 1}`).join(' | ')} |`,
          `|${pictured.map(() => '---|').join('')}`,
          `| ${pictured.map((f) => `<img src="${f.picture}" width="200" alt="${cell(f.c.id)} at step ${f.index + 1}">`).join(' | ')} |`,
        ]
      : [];
    const macro = failures.length > 1 ? o.macros?.find((m) => failures.every((f) => f.step?.step === m || f.step?.step.startsWith(`${m} `))) : undefined;
    return [
      '',
      `**${heading}**`,
      '',
      ...table,
      ...pictures,
      ...(macro ? ['', `One fix covers ${failures.length === 2 ? 'both' : 'them all'}: the ${code(macro)} macro in lynkeus.config.json.`] : []),
      ...(failures[0] ? ['', '```sh', reproduce(o.root, failures[0]), '```'] : []),
    ];
  });

export const commentOf = (o: {
  lanes: CommentLane[];
  change?: CommentChange;
  /** Why these cases ran, when there is no `change` to say it from. */
  picked?: string;
  notes?: string[];
  headline?: string;
  /** Nothing could be tested, and why: the check fails, so a pull request does not go green untested. */
  untested?: string;
  /** The workflow run whose artifact holds each run folder. */
  artifactUrl?: string;
  /** The app's folder, to read case files from. */
  root?: string;
}): string => {
  let passed = 0;
  let total = 0;
  let ms = 0;
  const failures: Failure[] = [];
  const known: string[] = [];
  const fixed: string[] = [];
  const marked = (c: RunCase, lane: CommentLane) => `- ${code(c.id)}${o.lanes.length > 1 ? ` (${named(targetOf(lane))})` : ''}: ${plain(c.knownBug!)}`;
  for (const lane of o.lanes) {
    for (const c of lastOf(readLines(lane.dir))) {
      total += 1;
      ms += c.ms ?? 0;
      const outcome = outcomeOf(c);
      if (outcome === 'passed') passed += 1;
      else if (outcome === 'knownBug') known.push(marked(c, lane));
      else if (outcome === 'failed' && c.knownBug) fixed.push(marked(c, lane));
      else if (outcome === 'failed') failures.push(failureOf(c, lane, o.change));
    }
  }
  const events = o.lanes.flatMap((lane) => manifestOf(lane).eventChanges ?? []) as RunEventChange[];
  const stopped = [...new Set(o.lanes.flatMap((lane) => stoppedOf(lane) ?? []))];
  const targets = [...new Set(o.lanes.map(targetOf).filter(Boolean))];
  const drawn = (target: string) => target !== '' && target !== 'headless';

  const groups = new Map<string, { cause: Cause; failures: Failure[] }>();
  for (const f of failures.slice(0, ROWS)) {
    const cause = causeOf(f, o.change);
    const key = causeKey(f, cause);
    const group = groups.get(key) ?? { cause, failures: [] };
    group.failures.push(f);
    groups.set(key, group);
  }
  const causes = [...groups.values()];
  const one = failures.length === 1 ? failures[0] : undefined;
  const changes = causes.every((g) => g.cause.kind !== 'other') ? 'change' : 'cause';
  const headline =
    o.headline ??
    (one
      ? `1 case broke: “${title(one)}”`
      : failures.length
        ? `${failures.length} of ${total} cases broke${causes.length < failures.length ? `, from ${causes.length} ${changes}${causes.length === 1 ? '' : 's'}` : ''}`
        : fixed.length
          ? `${fixed.length} case${fixed.length === 1 ? '' : 's'} marked as a known bug pass${fixed.length === 1 ? 'es' : ''} now`
          : total === 0
            ? 'No case ran'
            : stopped.length
              ? `The run stopped after ${total} case${total === 1 ? '' : 's'}`
              : passed + known.length === total && passed > 0
                ? passed === 1
                  ? `1 ${o.change && !o.change.everything ? 'affected ' : ''}case passes`
                  : `All ${passed} ${o.change && !o.change.everything ? 'affected ' : ''}cases pass`
                : known.length === total
                  ? `${total === 1 ? 'The only case that ran is' : `All ${total} cases that ran are`} marked as a known bug`
                  : `${passed} of ${total} cases passed, the rest could not run here`);
  const allPassed = passed > 0 && passed + known.length === total && !stopped.length;
  const mark = failures.length || fixed.length || o.untested ? '❌' : allPassed ? '✅' : '⚪';

  const body = one
    ? detailed({ root: o.root, f: one, cause: causeOf(one, o.change), drawn: drawn(one.target) })
    : failures.length
      ? grouped({ root: o.root, macros: o.change?.macros, groups: causes })
      : [];

  const lost = events.length
    ? ['', '**Also changed while passing**', '', ...describeEventChanges(events, 10).map((l) => `- ${plain(l.replace(/^[⚠·] /, ''))}`)]
    : [];

  const noPicture = failures.filter((f) => !f.picture);
  const pictureNote = !noPicture.length
    ? undefined
    : noPicture.every((f) => !drawn(f.target))
      ? 'No screenshot: headless draws no screen. Run on FastSim or a device to see it.'
      : noPicture.some((f) => drawn(f.target) && !f.report)
        ? 'No screenshot here: the runs are not pushed (`report.push.ci` with a reports key adds pictures and report links).'
        : undefined;
  const why =
    o.change && !o.change.everything && o.change.ran < o.change.total && (o.change.strings.length || o.change.ids.length)
      ? ': only what checks the change'
      : '';
  const footer = [
    o.change
      ? o.change.everything
        ? `Ran every case (${total})`
        : `Ran ${o.change.ran} of ${o.change.total} cases${why}`
      : o.picked
        ? plain(o.picked)
        : undefined,
    targets.length ? targets.map(named).join(' + ') : undefined,
    total ? `${(ms / 1000).toFixed(1)} s` : undefined,
    ...o.lanes.flatMap((lane) => (lane.report ? [`[${o.lanes.length > 1 ? `${named(targetOf(lane))} report` : 'Report'}](${lane.report})`] : [])),
    o.artifactUrl && total
      ? `[Download this run (zip)](${o.artifactUrl}) (report.html${targets.some(drawn) ? ', with the screen at each failure' : ': steps and screens as text'})`
      : undefined,
  ].filter(Boolean);
  const notRun = o.change?.notRun ?? [];

  return [
    COMMENT_MARKER,
    `### ${mark} ${headline}`,
    ...(o.untested ? ['', `Nothing in this pull request was tested, so this check fails: ${plain(o.untested)}.`] : []),
    // Said only of cases that ran and passed: a run that stopped checked nothing it did not reach.
    ...(allPassed && o.change && !o.change.everything ? ['', passedSentence(o.change, events.length > 0)] : []),
    ...(stopped.length ? ['', `The run could not finish: ${plain(stopped.join('; '))}. The job log says why.`] : []),
    ...(failures.length && o.change && !(one && whyChanged(causeOf(one, o.change))) ? ['', changedSentence(o.change)] : []),
    ...body,
    ...(failures.length > ROWS ? ['', `and ${failures.length - ROWS} more: see the report.`] : []),
    ...(fixed.length ? ['', '**No longer broken: remove `knownBug` from their frontmatter** (the check fails until then)', '', ...fixed.slice(0, ROWS)] : []),
    ...(known.length ? ['', '**Known bugs, still there** (they do not fail this check)', '', ...known.slice(0, ROWS)] : []),
    ...lost,
    '',
    '---',
    [...(pictureNote ? [pictureNote] : []), [...footer, 'lynkeus'].join(' · ')].filter(Boolean).join(' '),
    ...(o.notes?.length ? ['', ...o.notes.map((n) => `<sub>${plain(n)}</sub>`)] : []),
    ...(notRun.length
      ? [
          '',
          `<details><summary>${notRun.length} not affected</summary>`,
          '',
          notRun
            .slice(0, 50)
            .map((id) => code(id))
            .join(', '),
          '</details>',
        ]
      : []),
    '',
  ].join('\n');
};
