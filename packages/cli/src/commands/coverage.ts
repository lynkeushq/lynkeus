import fs from 'node:fs';
import path from 'node:path';

import {
  coverageOf,
  impactOf,
  readSeenRuns,
  pruneSeen,
  SEEN_DIR,
  unrecordedNote,
  withChangedCases,
  withIdCases,
  withTextCases,
  withTextScreens,
  withUnrecorded,
} from '../cases/coverage.js';
import { type DraftInput, draftCase, hereCase, wayLines } from '../cases/draft.js';
import { Fixtures, lastDescription } from '../cases/fixtures.js';
import { describeNeed, fixturesFor, lastRequests, screenWords, type StateNeed, stateNeed, wordsOf } from '../cases/stateHints.js';
import { FIXTURES } from '../cases/templates.js';
import { readCases } from '../cases/format.js';
import { macroCall, macroLanding, macroSnippet, macroWay, repeatedOpening, walkedRoute, wayTo } from '../cases/reuse.js';
import { currentEdges, currentIds } from '../knowledge/currentIds.js';
import { DEFAULT_PORT, edgesFile, type LynkeusConfig, lynkeusDir, portFromEnv } from '../config.js';
import { markHeadlessRendered } from '../cases/flakes.js';
import { freePorts } from '../cases/portClaim.js';
import * as edges from '../knowledge/edges.js';
import { casesNamingIds } from '../knowledge/identifiers.js';
import { navigatorRoutes } from '../knowledge/nesting.js';
import { type PlanStep, plan } from '../knowledge/plan.js';
import { type Reachability, reachability } from '../knowledge/reachability.js';
import { IMPACT_DEPTH, vocabularyOf } from '../knowledge/query.js';
import * as screens from '../knowledge/screens.js';
import type { ScreenGraph } from '../knowledge/types.js';
import { type Base, define } from '../registry.js';
import { changedCases, diffFrom } from '../cases/changedCases.js';
import { changedAppEntry, entryReason, headlessEntryOf } from './appEntry.js';
import { caseFiles, startHost, stopHost } from './cases.js';
import { runtimeAt } from '../runtimes/index.js';
import { changedSources, reachOfChanges, setupOnlyNote } from './map.js';

// The project's cases and what they cover, read the way `case run` reads them.
// `onTargets`: only by the runs on the targets each case must pass on.
const coverageFor = (ctx: Base & { graph: () => ScreenGraph }, seenFlag: unknown, onTargets = false) => {
  const config = ctx.config.cases ?? {};
  const home = config.base ?? ctx.root;
  const files = caseFiles([], home, config.dir);
  if (typeof files === 'string') return files;
  const cases = files.flatMap(readCases);
  const graph = ctx.graph();
  const seenDir = path.resolve(ctx.root, typeof seenFlag === 'string' ? seenFlag : SEEN_DIR);
  pruneSeen(seenDir, new Set(cases.map((c) => c.id)));
  const all = readSeenRuns(seenDir);
  const seen = onTargets ? Object.fromEntries(Object.entries(all).filter(([, s]) => !s.offTarget)) : all;
  const offTarget = [...new Set(Object.values(all).flatMap((s) => s.offTarget ?? []))];
  const routes = Object.fromEntries(Object.entries(seen).map(([id, s]) => [id, s.routes]));
  return {
    cases,
    seen,
    offTarget: { targets: offTarget, cases: Object.values(all).filter((s) => s.offTarget).length },
    routes,
    coverage: coverageOf(cases, Object.keys(graph.screens).sort(), routes, { macros: config.macros, navigators: navigatorRoutes(graph), runs: seen }),
  };
};

/** The changed elements' testIDs still in their file that no case names; none when a case names one of them. */
const unnamedIds = (
  root: string,
  cases: Parameters<typeof casesNamingIds>[0],
  ids: Parameters<typeof casesNamingIds>[1],
  macros?: Record<string, unknown[]>,
): { id: string; file: string }[] => {
  const now = ids.filter(({ id, file }) => {
    try {
      return fs.readFileSync(path.resolve(root, file), 'utf8').includes(id);
    } catch {
      return false;
    }
  });
  return now.length && !casesNamingIds(cases, now, macros).length ? now : [];
};

const unnamedNote = (ids: { id: string; file: string }[]): string =>
  `no case names the testID of a changed element (${ids
    .slice(0, 3)
    .map((i) => `#${i.id} in ${i.file}`)
    .join(
      ', ',
    )}${ids.length > 3 ? ` and ${ids.length - 3} more` : ''}): a case listed for a text may check another element that says the same, so look at whether one checks this one`;

// The fixtures server `case init` writes, still as written: its fixtures are an example, not this app's backend.
export const isTemplateServer = (command: string, home: string): boolean =>
  command.split(/\s+/).some((word) => {
    try {
      const file = path.resolve(home, word);
      return fs.statSync(file).isFile() && fs.readFileSync(file, 'utf8') === FIXTURES;
    } catch {
      return false;
    }
  });

const SCREEN_READ_MS = 1500;

// What a draft can offer to check on a screen no case reaches: the testIDs its own file writes (else those of what it
// imports), what runs saw on it, and the presses its source has lead on.
const knownOn = (graph: ScreenGraph, route: string, seen: screens.Observed | undefined): NonNullable<DraftInput['known']> => {
  const own = vocabularyOf(graph, route, 0);
  const near = own?.selectors.length ? own : vocabularyOf(graph, route, 1);
  const ids: { id: string; from?: string }[] = [...new Map((near?.selectors ?? []).map((s) => [s.id, { id: s.id, from: s.from }])).values()].filter(
    (s) => !s.id.includes('${'),
  );
  for (const id of seen?.testIds ?? []) if (!ids.some((i) => i.id === id)) ids.push({ id });
  const leadsTo = (own?.navigatesTo ?? []).flatMap((e) =>
    e.via.kind === 'testId' && e.confidence === 'static' && graph.screens[e.to] && e.to !== route ? [{ press: e.via.testId, to: e.to }] : [],
  );
  const pressed = new Set(leadsTo.map((l) => l.press));
  return { ids: ids.filter((i) => !pressed.has(i.id)), texts: seen?.texts ?? [], leadsTo };
};

/**
 * Where a draft begins when neither --from nor cases.start says: the screen an attached app shows now (asked only in a
 * session or over MCP, where a connection may already be there, and briefly), else the first screen the navigator declares.
 */
const startOf = async (ctx: Base, routes: string[]): Promise<{ route: string; why: string } | undefined> => {
  if (ctx.attached) {
    const shown = await Promise.race([
      ctx
        .device()
        .then((d) => d.screen())
        .then(
          (sc) => sc.route,
          () => undefined,
        ),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), SCREEN_READ_MS).unref()),
    ]);
    if (shown && routes.includes(shown)) return { route: shown, why: 'the screen the app shows now' };
  }
  return routes[0] ? { route: routes[0], why: 'the first screen the navigator declares' } : undefined;
};

// Under this share of screens touched, case coverage ends with the cheapest screens to cover next.
const LOW_COVERAGE = 0.8;
// How far a screen still counts as near a covered one: further than this, crawl finds the way better than a plan.
const NEAR_PRESSES = 3;
const GROUPS_SHOWN = 10;
const NAMES_SHOWN = 6;

export type NextGroup = { from: string; presses: number; macro?: string; screens: string[] };
/** The presses that walk to a screen from a walked one, as `map plan --to` gives them. */
export type Way = { from: string; steps: PlanStep[] };
// Ways shown in the answer, after the groups: the rest are in --json, and `map plan --to` gives any of them.
const WAYS_SHOWN = 12;

/**
 * The screens no case touches, by how cheaply a case gets there: grouped under the covered screen (or, with no case
 * yet, the start) the fewest presses away, as the route map and crawl's edges know the way, with the macro that
 * lands there. What no known way reaches is left apart.
 */
export const nextScreens = (
  graph: ScreenGraph,
  from: string[],
  uncovered: string[],
  observed: edges.ObservedEdge[] = [],
  macros: Record<string, unknown[]> = {},
): { groups: NextGroup[]; unreached: string[]; ways: Record<string, Way> } => {
  const byFrom = new Map<string, NextGroup>();
  const unreached: string[] = [];
  const ways: Record<string, Way> = {};
  for (const route of uncovered) {
    let best: { from: string; presses: number } | undefined;
    for (const origin of from) {
      const way = plan(graph, origin, route, observed, NEAR_PRESSES);
      if (way && way.length > 0 && (!best || way.length < best.presses)) {
        best = { from: origin, presses: way.length };
        ways[route] = { from: origin, steps: way };
      }
    }
    if (!best) {
      // Too far to group as near, but a longer way the map knows is still a way to walk.
      for (const origin of from) {
        const way = plan(graph, origin, route, observed);
        if (way && way.length > 0 && (!ways[route] || way.length < ways[route].steps.length)) ways[route] = { from: origin, steps: way };
      }
      unreached.push(route);
      continue;
    }
    const key = `${best.presses} ${best.from}`;
    const group = byFrom.get(key) ?? { from: best.from, presses: best.presses, screens: [] };
    group.screens.push(route);
    byFrom.set(key, group);
  }
  const landings = Object.keys(macros).map((m) => [m, macroLanding(m, macros).lands] as const);
  const groups = [...byFrom.values()]
    .map((g) => {
      const macro = landings.find(([, lands]) => lands === g.from)?.[0];
      return macro ? { ...g, macro } : g;
    })
    .sort((a, b) => a.presses - b.presses || b.screens.length - a.screens.length || a.from.localeCompare(b.from));
  return { groups, unreached, ways };
};

/** A way as one line: `from Home press #pay → Pay, press #send → Send`. */
export const describeWay = (way: Way): string =>
  `from ${way.from} ${way.steps.map((step) => `${step.press ? `press #${step.press}` : (step.hint ?? 'look at the screen')} → ${step.to}`).join(', ')}`;

const names = (routes: string[]) => `${routes.slice(0, NAMES_SHOWN).join(', ')}${routes.length > NAMES_SHOWN ? ` +${routes.length - NAMES_SHOWN}` : ''}`;

/**
 * The next step of a low coverage: where cases are cheapest to add, the presses that walk to each (as `map plan --to`
 * gives them, never an `app.nav`), and what opens every screen at once. `jumped` names the screens cases only jump to.
 */
export const describeNext = ({ groups, unreached, ways = {} }: ReturnType<typeof nextScreens>, jumped: string[] = []): string[] => {
  const order = [...groups.flatMap((g) => g.screens), ...unreached];
  const walkable = order.filter((r) => ways[r]);
  const lost = unreached.filter((r) => !ways[r]);
  return [
    'next, cheapest first: walk each one with the presses a person makes, from a screen cases already walk (map_plan / `map plan --to <Route>` gives the way, case_new --to <Route> drafts it; one case can check several screens of a group):',
    ...groups
      .slice(0, GROUPS_SHOWN)
      .map((g) => `  ${g.presses} press${g.presses === 1 ? '' : 'es'} from ${g.from}${g.macro ? ` (macro ${g.macro})` : ''}: ${names(g.screens)}`),
    ...(groups.length > GROUPS_SHOWN ? [`  … ${groups.length - GROUPS_SHOWN} more groups (--json)`] : []),
    ...(walkable.length
      ? [
          'walk it:',
          ...walkable.slice(0, WAYS_SHOWN).map((r) => `  ${r}${jumped.includes(r) ? ' (now only jumped to)' : ''}: ${describeWay(ways[r]!)}`),
          ...(walkable.length > WAYS_SHOWN ? [`  … ${walkable.length - WAYS_SHOWN} more (--json, or map_plan --to <Route>)`] : []),
        ]
      : []),
    ...(lost.length
      ? [
          `  no path known (${lost.length}): ${names(lost)}; crawl it first, from a walked screen (crawl finds the presses, then map_plan has the way). Leave only screens that need data or a backend state you cannot produce, and say which`,
        ]
      : []),
    'smoke opens every route it can reach in one run: use it when the question is only whether each screen opens',
  ];
};

// A press that went somewhere only after typing (a sign-in form) is not a way a draft can take by pressing alone, nor
// one made while handling a lock screen or a sign-in (a passcode keypad): cases.interruptions and crawl.login do that.
const draftableEdges = <E extends { typed?: boolean; via?: string }>(observed: E[], config: LynkeusConfig): E[] => {
  const login = config.crawl?.login;
  const loginSteps = typeof login === 'string' ? (config.cases?.macros?.[login] ?? []) : (login ?? []);
  const handling = new Set(stepIds([...(config.cases?.interruptions ?? []).flatMap((i) => i.do), ...loginSteps].map((value) => ({ value }))));
  return observed.filter((e) => !e.typed && !(e.via !== undefined && handling.has(e.via)));
};

/** `cases.coverage` as the figure applies it: the routes counted back, those left out with their reason, and what it names wrong. */
export const figureOf = (
  config: { include?: unknown; exclude?: unknown } | undefined,
  routes: ReadonlySet<string>,
): { include: string[]; excluded: { route: string; reason: string }[]; problems: string[] } => {
  const problems: string[] = [];
  const include = Array.isArray(config?.include) ? config.include.filter((r): r is string => typeof r === 'string') : [];
  const exclude = config?.exclude && typeof config.exclude === 'object' && !Array.isArray(config.exclude) ? Object.entries(config.exclude) : [];
  const excluded: { route: string; reason: string }[] = [];
  for (const [route, reason] of exclude) {
    // A route left out says why, or it is counted: nothing leaves the figure without a word.
    if (typeof reason !== 'string' || !reason.trim()) problems.push(`cases.coverage.exclude: ${route} gives no reason, so it is still counted`);
    else excluded.push({ route, reason: reason.trim() });
  }
  for (const route of [...include, ...excluded.map((e) => e.route)])
    if (!routes.has(route)) problems.push(`cases.coverage names ${route}, which is not one of the app's screens (lynkeus map screens lists them)`);
  return { include, excluded: excluded.filter((e) => routes.has(e.route)), problems };
};

const LEFT_SHOWN = 40;

/** The screens left out of the figure, each with why, and what cases.coverage does about them. */
export const describeLeftOut = (reach: Reachability, told: ReturnType<typeof figureOf>): string[] => {
  const lines: string[] = [];
  if (reach.unreachable.length) {
    lines.push(
      `${reach.unreachable.length} left out of the figure, no way in: dead or dev-only (cases.coverage.include in lynkeus.config.json counts one back):`,
      ...reach.unreachable.slice(0, LEFT_SHOWN).map((u) => `  ${u.route}: ${u.why}, ${u.evidence}`),
      ...(reach.unreachable.length > LEFT_SHOWN ? [`  … ${reach.unreachable.length - LEFT_SHOWN} more (--json)`] : []),
    );
    if (reach.runtime.length && reach.unreachable.some((u) => u.why === 'dead'))
      lines.push(
        `  the app also opens routes it computes at runtime (${reach.runtime.length} place${reach.runtime.length === 1 ? '' : 's'}, such as ${reach.runtime
          .slice(0, 2)
          .map((r) => `${r.file}:${r.line}`)
          .join(', ')}): if one of them can open a screen above (a push's payload, a server's answer), count it back with cases.coverage.include`,
      );
  }
  if (reach.included.length) lines.push(`counted although nothing seems to open them (cases.coverage.include): ${reach.included.join(', ')}`);
  if (told.excluded.length) lines.push(`${told.excluded.length} left out by cases.coverage.exclude:`, ...told.excluded.map((e) => `  ${e.route}: ${e.reason}`));
  lines.push(...told.problems);
  if (!reach.read)
    lines.push(
      'the route map predates reading where screens are opened: `lynkeus map build` rebuilds it, and dead or dev-only screens are then left out of the figure',
    );
  return lines;
};

const NEEDS_SHOWN = 12;

/** The state each screen no case reaches seems to need, from the last runs' requests, with matching fixtures (a hint). */
const stateNeeds = (ctx: Base, graph: ScreenGraph, routes: string[]): StateNeed[] => {
  const requests = lastRequests(ctx.root);
  if (!requests.size) return [];
  const config = ctx.config.cases ?? {};
  const commands = config.fixtures ? (lastDescription(config.base ?? ctx.root, config.fixtures.command)?.description.details ?? []) : [];
  return routes.flatMap((r) => stateNeed(graph, r, requests, commands) ?? []);
};

export const describeNeeds = (needs: StateNeed[]): string[] => [
  'screens behind a backend state, from the requests of the last runs (build that state with a fixture, then walk there; a fixture named is a guess from shared words, check what it does with `lynkeus fixtures describe`):',
  ...needs.slice(0, NEEDS_SHOWN).map((n) => `  ${n.route}: ${describeNeed(n)}`),
  ...(needs.length > NEEDS_SHOWN ? [`  … ${needs.length - NEEDS_SHOWN} more (--json, under needs)`] : []),
];

export const coverageCommands = [
  define({
    name: 'case coverage',
    group: 'runs',
    summary: 'Which of the app’s screens the cases walk to, which they only jump to, which none touches, and which a case names that the app no longer has',
    details:
      'A screen counts as touched when a case, or a macro it calls, goes to it (`app.nav`), waits for it (`app.wait`), checks it (`app.see: { route }`), or went through it on its last passing run (`case run` keeps that in .lynkeus/seen, or where its --seen says; so does this --seen). A run on a target the case need not pass on (`cases.targets`, or its own `targets:`) does not count. A case whose last run failed counts only what it reached before the step it failed at: a screen named only from there on is listed apart as never reached. The figure is the screens walked to: reached after something a person does (a press, a swipe, typing, back, the app starting, a sign-in macro), read from the steps and from the screen after each step of the last passing run. A screen every case reaches only as the target of `app.nav` (with only looks after it) is jumped to and counted apart (`jumped` in --json): it proves the screen renders, not that a person gets there. An `app.nav` to where a flow begins is fine: the screens the presses after it reach are walked. The screens come from the route graph (`lynkeus map build`). When three or more case files open with the same app steps, a hint names them and the macro (`cases.macros`) that would say them once. The figure is out of the screens a person can reach: one nothing opens is left out and listed with why (dead: no navigation, deep link, tab or run opens it; dev-only: registered only in a development build such as under `__DEV__` or an environment check, or opened only from React Native’s dev menu or a development-only branch); `cases.coverage.include` counts such a route back, and `cases.coverage.exclude` leaves others out, each with its reason (`unreachable`, `excluded` and `figure` in --json). Under 80 % walked it ends with what to walk next, cheapest first: the uncovered and jumped screens grouped under the walked screen (or, with no case, the start) the fewest presses away, as the route map and crawl know the way, with the macro that lands there; the presses that walk to each (`map plan --to <Route>` gives the same), or that no path is known yet and crawl finds it; and that `smoke` opens every screen in one run; then, for the screens behind a backend state, the request of the last runs (smoke or a case’s steps) that answered an error or nothing to show, on the screen or one that leads to it, with the fixture commands whose words match (a hint: `fixtures describe` says what each does).',
    flags: {
      route: { type: 'string', help: 'only this screen: the cases that touch it', value: 'Route' },
      seen: { type: 'string', help: 'where `case run` kept the screens of passing cases (default .lynkeus/seen)', value: 'dir' },
    },
    needs: 'graph',
    session: false,
    mcp: 'core',
    mcpJson: true,
    run: async (ctx) => {
      const read = coverageFor(ctx, ctx.flags.seen, true);
      if (typeof read === 'string') return { text: read, code: 1 };
      const { cases, coverage } = read;
      const macros = ctx.config.cases?.macros ?? {};
      if (typeof ctx.flags.route === 'string') {
        const ids = coverage.byRoute[ctx.flags.route] ?? [];
        return { text: `${ctx.flags.route}: ${ids.length ? ids.join(', ') : 'no case'}`, json: { route: ctx.flags.route, cases: ids } };
      }
      // The figure is the screens a case walks to, out of those a person can reach: one an `app.nav` opens proves it
      // renders, not that a person gets there, and one nothing opens (dead, or only in a development build) no user sees.
      const graph = ctx.graph();
      const observedAll = currentEdges(ctx.root, graph, edges.load(edgesFile(ctx.root)));
      const counted = new Set([...coverage.covered, ...coverage.uncovered]);
      const told = figureOf(ctx.config.cases?.coverage, counted);
      const left = new Set(told.excluded.map((e) => e.route));
      const reach = reachability(
        graph,
        [...coverage.uncovered, ...coverage.jumped].filter((r) => !left.has(r)),
        { observed: observedAll, seen: Object.values(read.routes).flat(), start: ctx.config.cases?.start, include: told.include },
      );
      for (const u of reach.unreachable) left.add(u.route);
      const walked = coverage.walked.filter((r) => !left.has(r));
      const jumped = coverage.jumped.filter((r) => !left.has(r));
      const uncovered = coverage.uncovered.filter((r) => !left.has(r));
      const reachable = coverage.routes - [...left].filter((r) => counted.has(r)).length;
      const pct = reachable ? Math.round((100 * walked.length) / reachable) : 0;
      // The app's screens: a navigator a run went through (Expo Router's `__root`) is on every case's path.
      const top = Object.entries(coverage.byRoute)
        .filter(([r]) => coverage.covered.includes(r))
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 8);
      const low = uncovered.length + jumped.length > 0 && walked.length < LOW_COVERAGE * reachable;
      const start = ctx.config.cases?.start ?? Object.keys(graph.screens)[0];
      const next = low
        ? nextScreens(
            graph,
            walked.length ? walked : start ? [start] : [],
            [...uncovered, ...jumped],
            draftableEdges(observedAll, ctx.config),
            macros as Record<string, unknown[]>,
          )
        : undefined;
      const needs = next ? stateNeeds(ctx, graph, [...uncovered, ...jumped]) : [];
      const lines = [
        reachable === coverage.routes
          ? `${walked.length} of ${coverage.routes} screens walked to by a case (${pct}%): reached through presses, swipes, typing or back, from ${cases.length} case${cases.length === 1 ? '' : 's'}`
          : `${walked.length} of ${reachable} reachable screens walked to by a case (${pct}%): reached through presses, swipes, typing or back, from ${cases.length} case${cases.length === 1 ? '' : 's'}; ${coverage.routes - reachable} of the app's ${coverage.routes} left out, listed below`,
        // A team's own count rarely matches: said once, so nobody reconciles the two by hand.
        `why it can differ from a count of your own: only screens walked to count (not those a case only opens or names), out of the screens a person can reach, in this branch's route graph (${coverage.routes} routes)`,
        ...(jumped.length
          ? [
              `${jumped.length} more only jumped to (the target of an app.nav, which skips the way a person gets there), not counted as walked${next ? '' : ':'}`,
              ...(next ? [] : jumped.slice(0, 30).map((r) => `  ${r}`)),
              ...(!next && jumped.length > 30 ? [`  … ${jumped.length - 30} more (--json)`] : []),
            ]
          : []),
        ...(top.length ? ['most covered:', ...top.map(([r, ids]) => `  ${r.padEnd(34)} ${ids.length}`)] : []),
        ...(coverage.unknown.length
          ? ['named by a case, unknown to the app (renamed? a typo?):', ...coverage.unknown.map((r) => `  ${r} ← ${coverage.byRoute[r]!.join(', ')}`)]
          : []),
        ...(Object.keys(coverage.failing).some((r) => !left.has(r))
          ? [
              'named only past the step a failing case fails at, so never reached and not counted (they are among the screens no case touches):',
              ...Object.entries(coverage.failing)
                .filter(([r]) => !left.has(r))
                .slice(0, 30)
                .map(([r, ids]) => `  ${r} ← ${ids.join(', ')}`),
            ]
          : []),
        // The ranked list below names them, by where they are reached from: not listed twice.
        `${uncovered.length} screen${uncovered.length === 1 ? '' : 's'} no case touches${uncovered.length && !next ? ':' : ''}`,
        ...(next ? [] : uncovered.slice(0, 30).map((r) => `  ${r}`)),
        ...(!next && uncovered.length > 30 ? [`  … ${uncovered.length - 30} more (all of them: --json, or json: true over MCP)`] : []),
        ...(coverage.navigators.length ? [`not counted, navigators whose screens are counted instead: ${coverage.navigators.join(', ')}`] : []),
        ...(read.offTarget.cases
          ? [
              `${read.offTarget.cases} case${read.offTarget.cases === 1 ? ' has' : 's have'} passed only on ${read.offTarget.targets.join(', ')}, not among ${read.offTarget.cases === 1 ? 'its' : 'their'} targets (cases.targets): the screens those runs went through are not counted until one passes on a target`,
            ]
          : []),
        ...describeLeftOut(reach, told),
      ];
      const repeated = repeatedOpening(cases, macros);
      if (repeated)
        lines.push(
          repeated.declared
            ? `hint: ${repeated.cases.length} cases (${repeated.cases.join(', ')}) open with the ${repeated.steps.length} steps of the macro ${repeated.declared}: call \`${repeated.call}\` instead`
            : `hint: ${repeated.cases.length} cases (${repeated.cases.join(', ')}) open with the same ${repeated.steps.length} steps; declare them once under cases.macros in lynkeus.config.json and call \`${macroCall(repeated)}\` instead${repeated.params ? ` (each case passes the alias${repeated.params.length === 1 ? '' : 'es'} it makes, ${repeated.params.join(', ')}, which the steps read)` : ''}:\n  ${macroSnippet(repeated)}`,
        );
      if (next) lines.push(...describeNext(next, jumped));
      if (needs.length) lines.push(...describeNeeds(needs));
      return {
        text: lines.join('\n'),
        json: {
          ...coverage,
          figure: { walked: walked.length, reachable, pct },
          unreachable: reach.unreachable,
          ...(reach.included.length ? { included: reach.included } : {}),
          ...(told.excluded.length ? { excluded: told.excluded } : {}),
          ...(needs.length ? { needs } : {}),
          ...(repeated ? { repeated } : {}),
          ...(next ? { next } : {}),
        },
      };
    },
  }),
  define({
    name: 'case impact',
    group: 'runs',
    summary: 'The cases a branch’s changes reach, to run only those, and the reached screens no case covers',
    details:
      "The screens the diff against --base touches or imports (as `map check` finds them), crossed with what each case covers (as `case coverage` finds it), plus, when a screen is reached, each case with no record in .lynkeus/seen, and the cases the diff edits itself: case files changed or new, cases calling a changed macro, and every case when lynkeus.config.json changes how they run (or a fixtures server or headless entry does). A change to a string table (a file of object literals of strings, lists of strings included, such as the app’s translations) counts only for the cases whose steps (or macros) name a changed string’s old or new text, or a testID on the element showing a changed key (`t('a.b')`, `tx=\"a:b\"`, `strings.a.b`, or `t('b')` under `useTranslation('a')` or a `keyPrefix`), not every case on those screens; when a changed key is named nowhere by its whole key, or the file holds a value that is not a string, every importer counts and a line says why. A file whose change is only testIDs or accessibility labels (or comments and formatting) reaches no screen, only the cases whose steps or macros name a changed testID (old or new) or a changed label’s text. --files prints one case file per line: `lynkeus case run $(lynkeus case impact --files)`.",
    flags: {
      base: { type: 'string', help: 'git ref to diff against', default: 'main', value: 'ref' },
      depth: { type: 'number', help: 'how many imports away a change still reaches a screen', default: IMPACT_DEPTH, value: 'n' },
      seen: { type: 'string', help: 'where `case run` kept the screens of passing cases (default .lynkeus/seen)', value: 'dir' },
      files: { type: 'boolean', help: 'print only the case files, one per line' },
    },
    needs: 'nothing',
    readsGraph: true,
    session: false,
    mcp: 'core',
    run: async (ctx) => {
      // A map with no screen still narrows by what cases name: a changed text or testID, a case the diff edits
      // (impact must not refuse every call on an empty map).
      const graph = (() => {
        try {
          return ctx.graph();
        } catch {
          return { app: '', root: ctx.root, extractedAt: '', screens: {}, files: {}, warnings: ['there is no route map'] } as ScreenGraph;
        }
      })();
      const blind = Object.keys(graph.screens).length === 0;
      const read = coverageFor({ ...ctx, graph: () => graph }, ctx.flags.seen);
      if (typeof read === 'string') return { text: read, code: 1 };
      const base = ctx.flags.base as string;
      const runtime = await runtimeAt(ctx.root);
      const setupOnly: string[] = [];
      const changed = changedSources(ctx.root, base, runtime.sources, setupOnly);
      const { affected, code, texts, ids, notes } = await reachOfChanges(ctx.root, graph, changed, {
        base,
        depth: ctx.flags.depth as number,
        runtime,
        relative: runtime.sources.relative,
      });
      const byCode = impactOf(code, read.coverage, entryReason(changedAppEntry(ctx.root, changed)));
      const byText = withTextCases(byCode, read.cases, texts, ctx.config.cases?.macros, read.coverage, (c, at) => walkedRoute(c, at, read.seen[c.id]));
      const impact = withIdCases(byText, read.cases, ids, ctx.config.cases?.macros);
      // A changed string no screen imports (a translations file the app loads at start) still reaches the screens
      // where the cases that name its text check it.
      const codeCases = new Set(byCode.cases.map((c) => c.id));
      const textRoutes = byText.cases.filter((c) => !codeCases.has(c.id)).flatMap((c) => c.routes);
      const own = changedCases(ctx.root, base, ctx.config, read.cases, headlessEntryOf(ctx.root, ctx.config));
      const placed = withTextScreens(withChangedCases(impact, own, read.coverage), affected, code, read.coverage);
      const told = withUnrecorded(placed, read.coverage, read.routes, code.length > 0);
      if (ctx.flags.files) return { text: [...new Set(told.cases.map((c) => c.file))].join('\n'), json: { ...told, notes, setupOnly } };
      // A case picked for an old text may check another element that says the same: whether one names the changed one is said.
      const unnamedNow = told.reason ? [] : unnamedIds(ctx.root, read.cases, ids, ctx.config.cases?.macros);
      const from = diffFrom(ctx.root, base);
      // Said when the diff does not start at base itself: a reader comparing with `git diff <base>` sees why they differ.
      const fromNote =
        from && from.at !== from.tip
          ? ` (diffed from ${from.at.slice(0, 9)}, where this branch left ${base}; a file the working tree holds as ${base} has it is not counted)`
          : '';
      const lines = [
        `${changed.length} source file${changed.length === 1 ? '' : 's'} changed against ${base}${fromNote}; they reach ${new Set([...affected.map((a) => a.route), ...textRoutes].filter((r) => !read.coverage.navigators.includes(r))).size} screen(s)`,
        ...(setupOnly.length ? [setupOnlyNote(setupOnly)] : []),
        ...(told.reason ? [`every case is affected: ${told.reason}`] : notes),
        ...(blind
          ? [
              `the route map has no screen (${graph.warnings[0] ?? 'no navigator was found'}): a change to code is traced to no case, so only the cases that name a changed text or testID, and those the diff edits, are listed; after a code change, run them all`,
            ]
          : []),
        ...(told.cases.length
          ? [
              `cases to run (${told.cases.length}):`,
              ...told.cases.flatMap((c) => [`  ${c.id.padEnd(46)} ${c.routes.join(', ')} (via ${c.via})`, ...(c.note ? [`    ${c.note}`] : [])]),
              ...(told.unrecorded.length ? [unrecordedNote(told.unrecorded.length)] : []),
            ]
          : ['no case touches them, and no case, macro or setting of theirs changed']),
        ...(unnamedNow.length ? [unnamedNote(unnamedNow)] : []),
        ...(told.untested.length ? [`reached, and touched by no case (${told.untested.length}):`, ...told.untested.map((r) => `  ${r}`)] : []),
        ...(told.unchecked?.length
          ? [
              `reached by a changed string, and touched by cases that do not check it, so none of them runs (${told.unchecked.length}):`,
              ...told.unchecked.map((r) => `  ${r} (${read.coverage.byRoute[r]!.join(', ')})`),
            ]
          : []),
      ];
      return { text: lines.join('\n'), json: { base, ...(from ? { from: from.at } : {}), changed, setupOnly, ...told, notes } };
    },
  }),
  define({
    name: 'case new',
    group: 'runs',
    summary: 'Draft a case for a screen: the way there, the backend setup to pick from, and the checks left to write',
    details:
      'Prints a case to finish: the frontmatter with the questions a reader needs answered, the names of the fixtures the project’s server offers (from `lynkeus.describe`, as a comment: what state the case needs is the author’s call; none while it is the example `case init` wrote), the way to the screen, and the checks to write. The way is the one an existing case takes, when one reaches the screen (its last passing run was there, as `case run` keeps in .lynkeus/seen, or a step of it goes to, waits for or checks the screen), with a line naming that case; otherwise the presses from --from (default `cases.start`, else the screen the app shows, else the first screen the navigator declares) as `map plan` knows them; without --from, a start with no known way gives way to `cases.start`, then the first declared screen. A project macro that can start from anywhere and gets there is preferred to presses (not with --from), and a testID the source no longer writes is never drafted. With no case through the screen, it lists (commented out) the testIDs its source writes, texts runs saw there and the presses that lead on. --write saves it as <cases dir>/<id>.md, never over a file that is there.',
    positionals: [{ name: 'id', help: 'the case id, which is also its file name', required: true }],
    flags: {
      to: { type: 'string', help: 'the screen the case is about', value: 'Route' },
      from: {
        type: 'string',
        help: 'where it begins (default: cases.start in lynkeus.config.json, else the screen the app shows, else the first screen declared)',
        value: 'Route',
      },
      title: { type: 'string', help: 'what a person can do there, as the report will title it', value: 'text' },
      write: { type: 'boolean', help: 'save it in the cases folder instead of printing it' },
    },
    needs: 'graph',
    session: false,
    mcp: 'core',
    run: async (ctx) => {
      const config = ctx.config.cases ?? {};
      const id = ctx.args[0]!;
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) return { text: `${id}: an id is lower case letters, digits, dots, dashes and underscores`, code: 2 };
      const to = ctx.flags.to as string | undefined;
      if (!to) return { text: 'case new needs --to <Route>, the screen the case is about; `case here` drafts one from the screen the app shows now', code: 2 };
      const graph = ctx.graph();
      if (!graph.screens[to]) return { text: `${to}: the app has no such screen (lynkeus map screens lists them)`, code: 1 };
      const begin = (ctx.flags.from as string | undefined) ?? config.start;
      const first = begin ? { route: begin } : await startOf(ctx, Object.keys(graph.screens));
      if (!first) return { text: 'case new needs --from <Route>, or cases.start in lynkeus.config.json: the route graph has no screens to begin on', code: 2 };
      // Only testIDs still in the source: an edge kept from before a rename would press a control that is gone.
      const observedEdges = draftableEdges(currentEdges(ctx.root, graph, edges.load(edgesFile(ctx.root))), ctx.config);
      const current = currentIds(ctx.root, graph);
      const read = coverageFor(ctx, undefined);
      // A project with no cases yet has no way to offer; the route map's plan still is one.
      const way =
        typeof read === 'string'
          ? undefined
          : wayTo(
              read.cases.filter((cs) => stepIds([...cs.setup, ...cs.steps]).every(current)),
              read.seen,
              to,
              { from: ctx.flags.from as string | undefined, skip: id, macros: Object.keys(config.macros ?? {}) },
            );
      // A screen the app happens to show may lead nowhere the map knows: the configured start, then the first declared
      // screen, may. Only when the author did not name where to begin.
      const fallbacks = [
        ...(config.start ? [{ route: config.start, why: 'cases.start' }] : []),
        ...(Object.keys(graph.screens)[0] ? [{ route: Object.keys(graph.screens)[0]!, why: 'the first screen the navigator declares' }] : []),
      ];
      let start: { route: string; why?: string } = first;
      let path = way ? undefined : (plan(graph, first.route, to, observedEdges) ?? undefined);
      if (!way && !path && !ctx.flags.from)
        for (const other of fallbacks.filter((f) => f.route !== first.route)) {
          const found = plan(graph, other.route, to, observedEdges);
          if (!found) continue;
          const was = 'why' in first && first.why ? ` (${first.why})` : '';
          start = { route: other.route, why: `${other.why}; no known way from ${first.route}${was}` };
          path = found;
          break;
        }
      // A project macro that gets there is the way the project says it: preferred to presses, unless --from names a start.
      const macro =
        way || ctx.flags.from
          ? undefined
          : macroWay((config.macros ?? {}) as Record<string, unknown[]>, to, (r) => plan(graph, r, to, observedEdges), path, start.route);
      const from = macro ? macro.lands : start.route;
      if (macro) path = macro.path;
      const template = config.fixtures ? isTemplateServer(config.fixtures.command, config.base ?? ctx.root) : false;
      const server = config.fixtures && !template ? new Fixtures(config.fixtures, config.base ?? ctx.root) : undefined;
      const described = server ? await server.describe().finally(() => server.close()) : undefined;
      const need = stateNeed(graph, to, lastRequests(ctx.root), described?.details ?? []);
      const likely = need?.fixtures.length ? need.fixtures : fixturesFor(described?.details ?? [], wordsOf(to), screenWords(graph, to));
      const text = draftCase({
        id,
        title: ctx.flags.title as string | undefined,
        ...(need ? { stateNote: describeNeed({ ...need, fixtures: [] }) } : {}),
        ...(likely.length ? { fixturesLikely: likely } : {}),
        from,
        to,
        way,
        path,
        ...(macro ? { macroStart: { macro: macro.macro, lands: macro.lands } } : {}),
        fixtures: described?.details,
        fixturesSilent: !!server && !described,
        macros: Object.keys(config.macros ?? {}),
        ...(start.why && !macro ? { fromNote: start.why } : {}),
        ...(way ? {} : { known: knownOn(graph, to, screens.observed(lynkeusDir(ctx.root)).get(to)) }),
      });
      const reused = way ? { case: way.source, how: way.how, steps: way.setup.length + way.steps.length } : undefined;
      return ctx.flags.write ? writeCase(ctx, id, text) : { text, json: { id, text, ...(reused ? { reused } : {}) } };
    },
  }),
  define({
    name: 'case here',
    group: 'runs',
    summary: 'Draft a case from the screen the app shows now, with checks that pass as it is',
    details:
      'Reads the attached app’s screen and writes a case that goes there the way `case new` drafts it (the steps of a case that reaches it, sign-in included, else the route map’s presses from cases.start, else `app.nav` to its route, which works only where the route is mounted) and sees up to three of what is on it, testIDs first, then texts: a project’s first case that runs green at once, or the start of one for a screen. --write saves it as <cases dir>/<id>.md, never over a file that is there.',
    positionals: [{ name: 'id', help: 'the case id, which is also its file name', required: true }],
    flags: {
      title: { type: 'string', help: 'what the case shows, as the report will title it', value: 'text' },
      write: { type: 'boolean', help: 'save it in the cases folder instead of printing it' },
      host: { type: 'boolean', help: 'start `headless start` for the read, on a free driver port of its own, and stop it after' },
    },
    needs: 'app',
    mcp: 'core',
    run: async (ctx) => {
      const id = ctx.args[0]!;
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) return { text: `${id}: an id is lower case letters, digits, dots, dashes and underscores`, code: 2 };
      // Over MCP no shell keeps a host running: --host brings one up for the read, as `case run --host` does for a run,
      // on a free port of its own so an app attached on the configured port is not the one read.
      const port = ctx.flags.host && ctx.forPort ? (await freePorts(1, portFromEnv(ctx.config) ?? DEFAULT_PORT))[0] : undefined;
      const scoped = port !== undefined ? ctx.forPort!(port) : undefined;
      const host = port !== undefined ? await startHost(ctx.root, ctx.err, port) : undefined;
      let locale: string | undefined;
      let headless = !!host;
      const screen = await (async () => {
        try {
          const device = await (scoped?.base ?? ctx).device();
          locale = device.server.hello?.locale;
          headless ||= device.server.hello?.app?.runtime === 'headless';
          return await device.screen();
        } finally {
          if (host) await stopHost(host);
          await scoped?.stop();
        }
      })();
      if (headless && screen.elements.length) markHeadlessRendered(ctx.root, screen.route);
      const text = hereCase(id, screen, ctx.flags.title as string | undefined, { locale, language: ctx.config.language }, wayHere(ctx, screen.route));
      return ctx.flags.write ? writeCase(ctx, id, text) : { text, json: { id, text } };
    },
  }),
];

/**
 * The way to the screen `case here` read, as `case new` drafts it: an existing case's way there, else the route map's
 * presses from cases.start (or the first declared screen). A jump (`app.nav`) only works where the route is mounted
 * (`app.nav: Welcome` fails from a signed-out app). Undefined without a route or a route map.
 */
export const wayHere = (ctx: Base, route: string | undefined): string[] | undefined => {
  if (!route) return undefined;
  let graph: ScreenGraph;
  try {
    graph = ctx.graph();
  } catch {
    return undefined;
  }
  const config = ctx.config.cases ?? {};
  const read = coverageFor({ ...ctx, graph: () => graph }, undefined);
  const current = currentIds(ctx.root, graph);
  const usable = typeof read === 'string' ? [] : read.cases.filter((cs) => stepIds([...cs.setup, ...cs.steps]).every(current));
  const way = typeof read === 'string' ? undefined : wayTo(usable, read.seen, route, { macros: Object.keys(config.macros ?? {}) });
  const from = config.start ?? Object.keys(graph.screens)[0];
  if (way) return wayLines({ from: from ?? route, to: route, way, path: undefined }, { setupToo: true });
  const observed = draftableEdges(currentEdges(ctx.root, graph, edges.load(edgesFile(ctx.root))), ctx.config);
  // A drafted setup only takes steps with a control to press: a navigation with no visible trigger, through a screen
  // that has nothing to do with this one, is not a way a case can follow.
  const triggered = { triggered: true };
  const path = from && from !== route ? (plan(graph, from, route, observed, 6, triggered) ?? undefined) : undefined;
  const macro = macroWay((config.macros ?? {}) as Record<string, unknown[]>, route, (r) => plan(graph, r, route, observed, 6, triggered), path, from);
  if (macro) return wayLines({ from: macro.lands, to: route, path: macro.path, macroStart: macro });
  if (!from || from === route) return undefined;
  return wayLines({ from, to: route, path });
};

/** The testIDs the steps name (`#id`), macros left to their own definition. */
const stepIds = (steps: { value: unknown }[]): string[] =>
  [...JSON.stringify(steps.map((s) => s.value)).matchAll(/"#([\w.:-]+)"|"testId":"([\w.:-]+)"/g)].map((m) => (m[1] ?? m[2])!);

/** Saves a drafted case in the cases folder, never over a file that is there. */
export const writeCase = (ctx: Base, id: string, text: string) => {
  const config = ctx.config.cases ?? {};
  const dir = path.resolve(config.base ?? ctx.root, config.dir ?? 'cases');
  const file = path.join(dir, `${id}.md`);
  if (fs.existsSync(file)) return { text: `${path.relative(ctx.root, file)} is there already; pick another id or edit it`, code: 1 };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, text);
  return { text: `wrote ${path.relative(ctx.root, file)}`, json: { id, file } };
};
