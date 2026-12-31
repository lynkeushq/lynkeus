import type { ChangedCases } from './changedCases.js';
import fs from 'node:fs';
import path from 'node:path';

import { casesNamingIds, type IdentifierNarrowing } from '../knowledge/identifiers.js';
import type { Affected } from '../knowledge/query.js';
import { casesNamingText, type StringNarrowing } from '../knowledge/stringTables.js';
import { type Case, caseArtifactId, expandMacros, type Step } from './format.js';

const ROUTE = /^[A-Z][\w.]+$/;

/** Where `case run` keeps what each passing case went through, unless --seen says where. */
export const SEEN_DIR = '.lynkeus/seen';

/**
 * A step names a route when it goes there, waits for it or checks it is on screen. With `known` (the app's routes), a
 * capitalized `target:` that is none of them is a text, as the runner reads it.
 */
export const routeOf = (step: Step, known?: ReadonlySet<string>): string | undefined => {
  const v = step.value;
  // A check that a screen is not there says the case never reached it.
  if (v && typeof v === 'object' && (v as Record<string, unknown>).absent === true) return undefined;
  // `route:Welcome` names a route as much as `Welcome` (a macro that waits for route:Welcome must have
  // a known landing, or case new drafts a press of Sign in with empty fields instead of calling it).
  const named = (x: unknown) => (typeof x === 'string' ? (x.startsWith('route:') && x.length > 6 ? x.slice(6) : ROUTE.test(x) ? x : undefined) : undefined);
  if (step.verb === 'app.nav' || step.verb === 'app.wait') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return named(v);
    const params = v as Record<string, unknown>;
    // A `route` key names a route whatever its case: Expo Router's are lowercase (`order_list`).
    if (typeof params.route === 'string' && params.route) return params.route;
    if (params.what !== undefined) return named(params.what);
    const target = named(params.target);
    return target && (!known || known.has(target)) ? target : undefined;
  }
  if (step.verb === 'app.see') {
    const route = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>).route : undefined;
    return typeof route === 'string' && route ? route : undefined;
  }
  return undefined;
};

/**
 * The routes a case names in its steps, and in the steps of the macros they call (with what the case passes them). A
 * route named only in a macro's conditional block (`when`, `unless`, `on`) counts when `ran` (the screens its last
 * passing run went through) has it: a sign-in macro's branch for switching users names a screen most cases never open.
 * Without `ran`, every route named counts.
 */
export const routesNamed = (c: Case, macros: Record<string, unknown[]> = {}, known?: ReadonlySet<string>, ran?: ReadonlySet<string>): string[] => [
  ...new Set(
    expandMacros([...c.setup, ...c.steps], macros)
      .map((s) => {
        const route = routeOf(s, known);
        return route && (!ran || !s.branch || ran.has(route)) ? route : undefined;
      })
      .filter((r): r is string => !!r),
  ),
];

/** A step of a passing run as `case run` labels it, and the screen the app was on when it ended. */
export type WalkedStep = { step: string; route?: string };

/**
 * What `case run` kept of a case's last run: its screens, and the screen after each step (runs since 0.7.7). A run that
 * failed says at which step (counted over setup and steps): what the steps from there on name was never reached.
 * `offTarget`: a pass on a target the case does not have to pass on (headless, where the project declares devices). It
 * tells which screens the case goes through, for the impact of a change; coverage leaves it out.
 */
export type Seen = { routes: string[]; steps?: WalkedStep[]; failedAt?: number; offTarget?: string };

/**
 * Keeps what a case's run saw. A run off the project's targets never takes the place of one on them, and one that
 * failed there is not kept: it says nothing of the case where it has to pass.
 */
export const keepSeen = (dir: string, id: string, seen: Seen): void => {
  const file = path.join(dir, `${caseArtifactId(id)}.json`);
  if (seen.offTarget) {
    if (seen.failedAt !== undefined) return;
    try {
      if (!(JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Seen>).offTarget) return;
    } catch {
      // No record yet, or one that cannot be read: this one is better than none.
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ id, ...seen }, null, 2)}\n`);
};

/** What `case run` kept in `dir`, by case id. */
export const readSeenRuns = (dir: string | undefined): Record<string, Seen> => {
  if (!dir || !fs.existsSync(dir)) return {};
  const seen: Record<string, Seen> = {};
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as {
        id?: string;
        routes?: unknown;
        steps?: unknown;
        failedAt?: unknown;
        offTarget?: unknown;
      };
      if (typeof s.id !== 'string' || !Array.isArray(s.routes)) continue;
      const steps = Array.isArray(s.steps)
        ? s.steps.flatMap((w: { step?: unknown; route?: unknown }) =>
            typeof w?.step === 'string' ? [{ step: w.step, ...(typeof w.route === 'string' ? { route: w.route } : {}) }] : [],
          )
        : undefined;
      seen[s.id] = {
        routes: s.routes.filter((r): r is string => typeof r === 'string'),
        ...(steps ? { steps } : {}),
        ...(typeof s.failedAt === 'number' && s.failedAt >= 0 ? { failedAt: s.failedAt } : {}),
        ...(typeof s.offTarget === 'string' ? { offTarget: s.offTarget } : {}),
      };
    } catch {}
  }
  return seen;
};

/**
 * Removes from `dir` what `case run` kept for cases no longer in the project (a deleted or renamed case): their screens
 * would still count as covered. Answers the ids removed.
 */
export const pruneSeen = (dir: string | undefined, known: Set<string>): string[] => {
  if (!dir || !fs.existsSync(dir)) return [];
  const removed: string[] = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    try {
      const { id } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { id?: unknown };
      if (typeof id !== 'string' || known.has(id)) continue;
      fs.rmSync(path.join(dir, file), { force: true });
      removed.push(id);
    } catch {}
  }
  return removed.sort();
};

// Steps that only look: the screen after them is reached the way the screen before them was.
const LOOKS = new Set(['app.see', 'app.wait', 'app.requests', 'app.events', 'app.event', 'app.idle', 'app.mock']);

/** Whether the screen the app is on after `steps` was jumped to (`app.nav`, and only looks since), starting from `jumped`. */
const jumpedAfter = (steps: Step[], jumped: boolean): boolean => {
  let now = jumped;
  // A macro's conditional block may not have run: what it does tells nothing of how the screen after it was reached.
  for (const step of steps.filter((s) => !s.branch)) {
    if (step.verb === 'app.nav') now = true;
    else if (step.verb.startsWith('app.') && !LOOKS.has(step.verb)) now = false;
  }
  return now;
};

/**
 * The screens a case reaches through something a person does (a press, a swipe, typing, back, the app starting or a
 * deep link), and those it reaches only as the target of `app.nav` (with only looks since). Read from its steps, and
 * from the screen after each step of its last passing run when that record lines up with them. An `app.nav` to where
 * a flow begins is fine: the screens the presses after it reach are walked; the nav's own target is jumped.
 */
export const walkedAndJumped = (
  c: Case,
  macros: Record<string, unknown[]> = {},
  known?: ReadonlySet<string>,
  seen?: Seen,
): { walked: Set<string>; jumped: Set<string> } => {
  const walked = new Set<string>();
  const jumped = new Set<string>();
  // A case whose last run failed reached nothing its steps name from the failing one on (a wait that timed out).
  const top = [...c.setup, ...c.steps].slice(0, seen?.failedAt ?? Number.POSITIVE_INFINITY);
  const all = expandMacros(top, macros);
  let state = false;
  const ran = seen ? new Set(seen.routes) : undefined;
  for (const step of all) {
    const route = routeOf(step, known);
    state = jumpedAfter([step], state);
    if (route && (!step.branch || ran?.has(route))) (state ? jumped : walked).add(route);
  }
  if (seen) {
    if (seen.steps && seen.steps.length === c.setup.length + c.steps.length) {
      let after = false;
      seen.steps.slice(0, top.length).forEach((w, i) => {
        after = jumpedAfter(expandMacros([top[i]!], macros), after);
        if (w.route) (after ? jumped : walked).add(w.route);
      });
    }
    // A screen the run passed between two steps: walked when the case jumps nowhere, else nothing says how.
    if (!seen.steps || !all.some((step) => step.verb === 'app.nav')) for (const r of seen.routes) walked.add(r);
  }
  for (const r of walked) jumped.delete(r);
  return { walked, jumped };
};

export type Coverage = {
  routes: number;
  covered: string[];
  /** Covered screens some case reaches through what a person does (`walkedAndJumped`): the figure that counts. */
  walked: string[];
  /** Covered screens every case that touches them reaches only as the target of `app.nav`. */
  jumped: string[];
  /**
   * Screens only cases whose last run failed name, at or after the step they failed at: never reached, so counted as
   * neither walked nor jumped (they stay in `uncovered`), by the cases that name them.
   */
  failing: Record<string, string[]>;
  uncovered: string[];
  /** Routes a case names that the graph does not know: renamed, or a typo. */
  unknown: string[];
  /** Routes bound to a navigator: known, but neither covered nor uncovered, since a case tests the screens inside. */
  navigators: string[];
  byRoute: Record<string, string[]>;
  files: Record<string, string>;
};

/** Which cases touch which of the app's routes, by what they name and what they went through last time they passed. */
export const coverageOf = (
  cases: Case[],
  graphRoutes: string[],
  seen: Record<string, string[]> = {},
  o: { macros?: Record<string, unknown[]>; navigators?: string[]; runs?: Record<string, Seen> } = {},
): Coverage => {
  const navigators = graphRoutes.filter((r) => o.navigators?.includes(r));
  const screens = graphRoutes.filter((r) => !navigators.includes(r));
  const byRoute: Record<string, string[]> = {};
  const files: Record<string, string> = {};
  const add = (route: string, id: string) => {
    byRoute[route] ??= [];
    if (!byRoute[route].includes(id)) byRoute[route].push(id);
  };
  // A screen a passing run went through is a route even when the source graph does not name it.
  const walked = new Set(Object.values(seen).flat());
  const routes = new Set([...graphRoutes, ...walked]);
  const named = new Set<string>();
  const walkedTo = new Set<string>();
  const pastFailure = new Map<string, Set<string>>();
  for (const c of cases) {
    files[c.id] = c.file;
    const run = o.runs?.[c.id] ?? (seen[c.id] ? { routes: seen[c.id]! } : undefined);
    if (run?.failedAt !== undefined) {
      const top = [...c.setup, ...c.steps].slice(0, run.failedAt);
      const reached = new Set([
        ...routesNamed({ ...c, setup: top.slice(0, c.setup.length), steps: top.slice(c.setup.length) }, o.macros, routes),
        ...run.routes,
      ]);
      pastFailure.set(c.id, new Set(routesNamed(c, o.macros, routes).filter((r) => !reached.has(r))));
    }
    for (const r of walkedAndJumped(c, o.macros, routes, run).walked) walkedTo.add(r);
    for (const r of routesNamed(c, o.macros, routes, new Set(run?.routes ?? []))) add(r, c.id);
    for (const r of routesNamed(c, o.macros, routes)) named.add(r);
    for (const r of seen[c.id] ?? []) add(r, c.id);
  }
  // Unknown is what a step names that neither the source nor a run has: a route a passing run went through exists,
  // whatever the source says (Expo Router's `__root`, which no case names, must not be listed for every case).
  const known = new Set([...graphRoutes, ...walked]);
  // Named only by failing cases past the step they failed at: impact still runs them (byRoute), coverage does not count it.
  const failing = Object.fromEntries(
    screens.flatMap((r) => {
      const ids = byRoute[r] ?? [];
      return ids.length && !walkedTo.has(r) && ids.every((id) => pastFailure.get(id)?.has(r)) ? [[r, ids]] : [];
    }),
  );
  const covered = screens.filter((r) => byRoute[r]?.length && !failing[r]);
  return {
    routes: screens.length,
    covered,
    walked: covered.filter((r) => walkedTo.has(r)),
    jumped: covered.filter((r) => !walkedTo.has(r)),
    failing,
    uncovered: screens.filter((r) => !byRoute[r]?.length || failing[r]),
    unknown: [...named].filter((r) => !known.has(r)).sort(),
    navigators,
    byRoute,
    files,
  };
};

export type Impact = {
  /** Each case to run, with the reached routes it touches, nearest first. */
  cases: { id: string; file: string; routes: string[]; distance: number; via: string; note?: string }[];
  /** Routes the change reaches that no case touches. */
  untested: string[];
  /** Routes a changed string reaches that cases touch, none of them checking that string: none of them runs. */
  unchecked?: string[];
  /** Why every case is here, when a change reaches the whole app rather than a screen. */
  reason?: string;
};

/** The cases a change reaches: the screens it touches or imports, crossed with what each case covers. */
export const impactOf = (affected: Affected[], coverage: Coverage, everything?: string): Impact => {
  if (everything) {
    const cases = Object.entries(coverage.files).map(([id, file]) => ({
      id,
      file,
      routes: Object.keys(coverage.byRoute).filter((r) => coverage.byRoute[r]!.includes(id)),
      distance: 0,
      via: everything,
    }));
    // Every screen is reached, so every screen no case touches is one the change reaches untested.
    return { cases: cases.sort((a, b) => a.id.localeCompare(b.id)), untested: [...coverage.uncovered].sort(), reason: everything };
  }
  const nearest = new Map<string, Affected>();
  for (const a of affected) if (!nearest.has(a.route) || nearest.get(a.route)!.distance > a.distance) nearest.set(a.route, a);
  const byCase = new Map<string, Impact['cases'][number]>();
  const untested: string[] = [];
  for (const [route, hit] of nearest) {
    const ids = coverage.byRoute[route] ?? [];
    if (!ids.length && !coverage.navigators.includes(route)) untested.push(route);
    for (const id of ids) {
      const c = byCase.get(id) ?? { id, file: coverage.files[id] ?? '', routes: [], distance: hit.distance, via: hit.via };
      c.routes.push(route);
      if (hit.distance < c.distance) Object.assign(c, { distance: hit.distance, via: hit.via });
      byCase.set(id, c);
    }
  }
  return { cases: [...byCase.values()].sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id)), untested: untested.sort() };
};

/** The impact, with the cases the change edits itself (`changedCases`): their files, their macros, what they run with. */
export const withChangedCases = (impact: Impact, changed: ChangedCases, coverage: Coverage): Impact => {
  if (impact.reason) return impact;
  if (changed.everything) return impactOf([], coverage, changed.everything);
  const routes = (id: string) => Object.keys(coverage.byRoute).filter((r) => coverage.byRoute[r]!.includes(id));
  const added = new Map(changed.cases.map((c) => [c.id, { id: c.id, file: c.file, routes: routes(c.id), distance: 0, via: c.via }]));
  return { ...impact, cases: [...added.values(), ...impact.cases.filter((c) => !added.has(c.id))] };
};

/**
 * The impact, with the cases nothing places: none named here and no record of a passing run (a fresh checkout has
 * none), so a reached screen may be on their way by a press alone.
 */
export const withUnrecorded = (impact: Impact, coverage: Coverage, seen: Record<string, string[]>, reached: boolean): Impact & { unrecorded: string[] } => {
  if (impact.reason || !reached) return { ...impact, unrecorded: [] };
  const running = new Set(impact.cases.map((c) => c.id));
  const added = Object.entries(coverage.files)
    // A record with no screen says nothing either: it is as good as none.
    .filter(([id]) => !running.has(id) && !seen[id]?.length)
    .map(([id, file]) => ({ id, file, routes: [], distance: 0, via: UNRECORDED }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { ...impact, cases: [...impact.cases, ...added], unrecorded: added.map((c) => c.id) };
};

export const UNRECORDED = 'no record of the screens it passes';

export const unrecordedNote = (count: number): string =>
  `${count} of them run only because .lynkeus/seen has no record of the screens they pass (\`case run\` writes it when a case passes; cache that folder in CI)`;

/**
 * Screens reached only by a changed string that no case among those to run is on: untested when no case touches them,
 * else unchecked, as cases touch them without checking that string (not "touched by no case", which
 * case coverage would contradict).
 */
export const withTextScreens = (impact: Impact, affected: Affected[], code: Affected[], coverage: Coverage): Impact => {
  if (impact.reason) return impact;
  const byCode = new Set(code.map((a) => a.route));
  const running = new Set(impact.cases.map((c) => c.id));
  const reached = [...new Set(affected.map((a) => a.route))].filter(
    (r) => !byCode.has(r) && !coverage.navigators.includes(r) && !(coverage.byRoute[r] ?? []).some((id) => running.has(id)),
  );
  if (!reached.length) return impact;
  const touched = (r: string) => (coverage.byRoute[r] ?? []).length > 0;
  const untested = reached.filter((r) => !touched(r));
  const unchecked = reached.filter(touched);
  return {
    ...impact,
    untested: [...new Set([...impact.untested, ...untested])].sort(),
    ...(unchecked.length ? { unchecked: [...new Set([...(impact.unchecked ?? []), ...unchecked])].sort() } : {}),
  };
};

/** The impact, with the cases whose steps (or the macros they call) name a testID that went or came (`casesNamingIds`). */
export const withIdCases = (impact: Impact, cases: Case[], ids: IdentifierNarrowing['ids'], macros?: Record<string, unknown[]>): Impact => {
  if (impact.reason || !ids.length) return impact;
  const known = new Set(impact.cases.map((c) => c.id));
  const added = casesNamingIds(cases, ids, macros)
    .filter((hit) => !known.has(hit.case.id))
    .map((hit) => ({ id: hit.case.id, file: hit.case.file, routes: [], distance: 0, via: `#${hit.id} in ${hit.file}` }));
  return { ...impact, cases: [...added, ...impact.cases].sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id)) };
};

/**
 * The screen a case stands on at its step `at` (counted over setup and steps): the one its last passing run was on
 * (`walked`, when it kept that), as a press that leads elsewhere names no route. Else the last route a step up to it goes to,
 * waits for or checks, its macros' steps included. A case that names none there counts every screen it covers, so a
 * changed string that reaches cases by their text still reaches screens.
 */
const screenAtStep = (
  c: Case,
  at: number,
  macros: Record<string, unknown[]> | undefined,
  known: ReadonlySet<string>,
  coverage?: Pick<Coverage, 'byRoute'>,
  walked?: WalkedAt,
): string[] => {
  const stood = walked?.(c, at);
  if (stood) return [stood];
  const before = [...c.setup, ...c.steps].slice(0, at + 1);
  const named = expandMacros(before, macros ?? {})
    .map((s) => routeOf(s, known.size ? known : undefined))
    .filter((r): r is string => !!r);
  if (named.length) return [named.at(-1)!];
  return coverage ? Object.keys(coverage.byRoute).filter((r) => coverage.byRoute[r]!.includes(c.id)) : [];
};

/** The screen a case's last passing run was on at one of its steps, where a run of those steps is kept. */
export type WalkedAt = (c: Case, at: number) => string | undefined;

/** The impact, with the cases that check a changed string's old or new text (`casesNamingText`) among those to run. */
export const withTextCases = (
  impact: Impact,
  cases: Case[],
  texts: StringNarrowing['texts'],
  macros?: Record<string, unknown[]>,
  coverage?: Pick<Coverage, 'covered' | 'uncovered' | 'navigators' | 'unknown' | 'byRoute'>,
  walked?: WalkedAt,
): Impact => {
  if (impact.reason || !texts.length) return impact;
  const ids = new Set(impact.cases.map((c) => c.id));
  const routes = new Set(coverage ? [...coverage.covered, ...coverage.uncovered, ...coverage.navigators, ...coverage.unknown] : []);
  const added = casesNamingText(cases, texts, macros, routes)
    .filter((hit) => !ids.has(hit.case.id))
    .map((hit) => ({
      id: hit.case.id,
      file: hit.case.file,
      routes: screenAtStep(hit.case, hit.at, macros, routes, coverage, walked),
      distance: 0,
      via: `${JSON.stringify(hit.text)} in ${hit.file}, named by its step ${hit.step}: ${JSON.stringify(hit.named)}`,
      ...(hit.alsoShownBy
        ? { note: `another key on this screen shows the same text: ${hit.alsoShownBy.slice(0, 3).join(', ')}${hit.alsoShownBy.length > 3 ? ', …' : ''}` }
        : {}),
    }));
  return { ...impact, cases: [...added, ...impact.cases].sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id)) };
};
