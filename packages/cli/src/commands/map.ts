import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { sameAsBase } from '../cases/changedCases.js';
import { readSeenRuns, SEEN_DIR } from '../cases/coverage.js';
import { CI_TARGETS, declaredTargets, type TargetName } from '../cases/onTargets.js';
import { edgesFile, graphFile, type LynkeusConfig, lynkeusDir, saveGraph } from '../config.js';
import { CLI_VERSION } from '../device/agentVersion.js';
import { readJson, writeJson } from '../files.js';
import { currentEdges } from '../knowledge/currentIds.js';
import * as edges from '../knowledge/edges.js';
import { describePlan, plan } from '../knowledge/plan.js';
import { type Affected, callersOf, IMPACT_DEPTH, pathsTo, screensAffectedBy, vocabularyOf } from '../knowledge/query.js';
import * as screens from '../knowledge/screens.js';
import { type IdentifierNarrowing, narrowIdentifierChanges } from '../knowledge/identifiers.js';
import { jsonStringTable, mayBeStringTableJson, narrowStringTables, type StringNarrowing } from '../knowledge/stringTables.js';
import type { ScreenGraph } from '../knowledge/types.js';
import { define } from '../registry.js';
import type { RuntimeAdapter } from '../runtimes/index.js';
import { runtimeAt } from '../runtimes/index.js';
import { ciBackend } from './backend.js';
import { changedAppEntry } from './appEntry.js';
import { projectBuildEnv } from './appEnv.js';
import { pushes } from '../reportsConfig.js';
import { describeGraphDiff, diffGraphs } from './check.js';
import { ciInstall } from './init.js';

/** The cases whose last passing run went through each route, as `case run` keeps them in .lynkeus/seen. */
const casesThrough = (root: string): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (const [id, run] of Object.entries(readSeenRuns(path.join(root, SEEN_DIR))))
    for (const route of new Set(run.routes)) out.set(route, [...(out.get(route) ?? []), id]);
  return out;
};

const baseGraphFile = (root: string) => path.join(lynkeusDir(root), 'graph.base.json');

/** Nearest first, under a heading per distance; `chain` names every file in between instead of the last. */
const describeAffected = (affected: Affected[], chain: boolean): string[] => {
  const lines: string[] = [];
  let last = -1;
  for (const a of affected) {
    if (a.distance !== last) {
      last = a.distance;
      lines.push(a.distance === 0 ? '  changed screens' : a.distance === 1 ? '  screens importing a changed file' : `  ${a.distance} imports away`);
    }
    const how = a.distance === 0 ? '' : a.through.length ? `via ${chain ? a.through.join(' > ') : a.through.at(-1)}` : `imports ${a.via}`;
    lines.push(`    ${a.route.padEnd(32)} ${how}`.trimEnd());
  }
  return lines;
};

/** A diff against a base that git could not make: an error, never "nothing changed" (that would pass a branch untested). */
export class DiffError extends Error {}

const gitError = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown })?.stderr;
  const said = (typeof stderr === 'string' ? stderr : Buffer.isBuffer(stderr) ? stderr.toString() : '').trim();
  const fatal = said.split('\n').find((l) => /^(fatal|error):/.test(l)) ?? said.split('\n')[0];
  return fatal || (error instanceof Error ? error.message.split('\n')[0]! : String(error));
};

/** Why a diff against `base` failed, with what to do about it: a ref that is not here, a shallow checkout, no repository. */
const diffFailure = (root: string, base: string, error: unknown): DiffError => {
  const quiet = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return undefined;
    }
  };
  const said = gitError(error);
  if (quiet('rev-parse', '--git-dir') === undefined) return new DiffError(`could not diff against ${base}: ${said} (${root} is not in a git checkout)`);
  const shallow = quiet('rev-parse', '--is-shallow-repository') === 'true';
  const isRef = (ref: string) => quiet('rev-parse', '--verify', '--quiet', `${ref}^{commit}`) !== undefined;
  const known = isRef(base);
  const branch = base.replace(/^origin\//, '');
  const fix = !known
    ? isRef(`origin/${base}`)
      ? `${base} is not a ref in this checkout, and origin/${base} is: pass --base origin/${base}`
      : `${base} is not a ref in this checkout: pass --base with one that is (\`git branch -a\` lists them), or fetch it first (\`git fetch origin ${branch}\`)${shallow ? '; the checkout is also shallow: `git fetch --unshallow` (actions/checkout: fetch-depth: 0)' : ''}`
    : shallow
      ? `the checkout is shallow and does not hold where this branch left ${base}: \`git fetch --unshallow\` (actions/checkout: fetch-depth: 0), or \`git fetch --deepen=200 origin ${branch}\``
      : `check that ${base} and this branch share history (\`git merge-base ${base} HEAD\`)`;
  return new DiffError(`could not diff against ${base}: ${said}\n${fix}`);
};

// A line `init` writes into the app's own files: the agent's mount and its comment, Metro's blockList for .lynkeus.
const SETUP_LINE = /lynkeus|Dev-only QA agent; a release build never evaluates the client/i;
// The token plugin `init` puts at the head of an existing plugins list, on a line the app already had.
const SETUP_FRAGMENT = /(['"])lynkeus-agent\/babel\1,\s*/g;

/**
 * Whether a file's diff (`git diff`, any context) changes nothing but the lines `lynkeus init` writes: the agent's
 * mount in the entry, Metro's blockList, the Babel token plugin. Such a file changes no screen, and an entry changed
 * this way would make every case "affected".
 */
export const onlyLynkeusSetup = (diff: string): boolean => {
  const added: string[] = [];
  const removed: string[] = [];
  let setup = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---') || (line[0] !== '+' && line[0] !== '-')) continue;
    const body = line.slice(1);
    const kept = line[0] === '+' ? body.replace(SETUP_FRAGMENT, '') : body;
    if (kept !== body) setup = true;
    if (SETUP_LINE.test(kept)) {
      setup = true;
      continue;
    }
    if (kept.trim()) (line[0] === '+' ? added : removed).push(kept.trim());
  }
  if (!setup || added.length !== removed.length) return false;
  const left = [...removed].sort();
  return [...added].sort().every((l, i) => l === left[i]);
};

/** The line that says which changed files were left out as Lynkeus's own setup. */
export const setupOnlyNote = (files: string[]): string =>
  `not counted, changed only by Lynkeus's own setup (the agent's mount, Metro's blockList for .lynkeus, the Babel token plugin): ${files.join(', ')}`;

/**
 * Source files a branch changed against `base`, committed or not. Throws a DiffError when git cannot make the diff
 * (an unknown ref, a shallow checkout without the base): no list is not an empty list. A file whose change is only
 * Lynkeus's own setup (`onlyLynkeusSetup`) is left out and named in `setupOnly` when given.
 */
export const changedSources = (root: string, base: string, sources: RuntimeAdapter['sources'], setupOnly?: string[]): string[] => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const diff = sources.relative ? ['diff', '--name-only', '--relative'] : ['diff', '--name-only'];
  const source = sources.pattern;
  let names: string;
  try {
    names = `${git(...diff, `${base}...HEAD`)}\n${git(...diff, 'HEAD')}`;
  } catch (error) {
    throw diffFailure(root, base, error);
  }
  const top = (() => {
    try {
      return sources.relative ? root : git('rev-parse', '--show-toplevel').trim();
    } catch {
      return root;
    }
  })();
  // A translation file is JSON (assets/i18n/en.json): read as a string table, its changed texts reach the cases that
  // check them.
  const table = (file: string) => {
    if (!mayBeStringTableJson(file)) return false;
    try {
      return jsonStringTable(fs.readFileSync(path.join(top, file), 'utf8')) !== undefined;
    } catch {
      return false;
    }
  };
  const named = [
    ...new Set(
      names
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => source.test(l) || table(l)),
    ),
  ];
  // A file the working tree holds as `base` itself does is no change against it, wherever the branch left it.
  const repoTop = (() => {
    try {
      return git('rev-parse', '--show-toplevel').trim();
    } catch {
      return top;
    }
  })();
  const realRoot = (() => {
    try {
      return fs.realpathSync(root);
    } catch {
      return root;
    }
  })();
  const repoPath = (f: string) => (sources.relative ? path.relative(repoTop, path.join(realRoot, f)).split(path.sep).join('/') : f);
  const same = sameAsBase(repoTop, base, named.map(repoPath));
  const listed = named.filter((f) => !same.has(repoPath(f)));
  // Where the branch left `base`, to the working tree: what the branch and its uncommitted edits did to each file.
  const from = (() => {
    try {
      return git('merge-base', base, 'HEAD').trim();
    } catch {
      return undefined;
    }
  })();
  if (!from) return listed;
  const cwd = sources.relative ? root : top;
  return listed.filter((file) => {
    let diff: string;
    try {
      diff = execFileSync('git', ['diff', '--no-ext-diff', '--unified=0', from, '--', file], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return true;
    }
    if (!onlyLynkeusSetup(diff)) return true;
    setupOnly?.push(file);
    return false;
  });
};

/**
 * The screens `changed` reaches through imports. A file whose change is only testIDs or labels (`narrowIdentifierChanges`)
 * reaches only the cases naming them, and each changed string table only the files naming its changed keys
 * (`narrowStringTables`). `base` is what the diff is against (`changedSources`); `relative` says the names are from
 * the app's folder rather than the repository's root.
 */
export const reachOfChanges = async (
  root: string,
  graph: ScreenGraph,
  changed: string[],
  options: { base: string; depth?: number; runtime: Pick<RuntimeAdapter, 'stringTable' | 'identifierChange'>; relative: boolean },
): Promise<{
  /** Every screen the change reaches. */
  affected: Affected[];
  /** Those reached by more than a changed string: every case on them counts. */
  code: Affected[];
  texts: StringNarrowing['texts'];
  ids: IdentifierNarrowing['ids'];
  strings: StringNarrowing['changes'];
  notes: string[];
}> => {
  const { stringTable: table, identifierChange } = options.runtime;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const sources = (() => {
    if (!table && !identifierChange) return undefined;
    try {
      const top = options.relative ? root : git('rev-parse', '--show-toplevel').trim();
      const at = git('merge-base', options.base, 'HEAD').trim();
      return {
        now: (f: string) => (fs.existsSync(path.join(top, f)) ? fs.readFileSync(path.join(top, f), 'utf8') : undefined),
        before: (f: string) => {
          try {
            return git('show', `${at}:${options.relative ? `./${f}` : f}`);
          } catch {
            return undefined;
          }
        },
      };
    } catch {
      return undefined;
    }
  })();
  const identifiers =
    sources && identifierChange ? await narrowIdentifierChanges(changed, { ...sources, change: identifierChange }).catch(() => undefined) : undefined;
  const rest = identifiers?.files ?? changed;
  const narrowed = sources && table ? await narrowStringTables(rest, graph, { ...sources, table }).catch(() => undefined) : undefined;
  const traced = narrowed?.files ?? rest;
  const showing = new Set(narrowed?.showing ?? []);
  return {
    affected: screensAffectedBy(graph, traced, options.depth),
    code: screensAffectedBy(
      graph,
      traced.filter((f) => !showing.has(f)),
      options.depth,
    ),
    texts: [...(narrowed?.texts ?? []), ...(identifiers?.labels ?? [])],
    ids: [...(identifiers?.ids ?? []), ...(narrowed?.ids ?? [])],
    strings: narrowed?.changes ?? [],
    notes: [...(identifiers?.notes ?? []), ...(narrowed?.notes ?? [])],
  };
};

type Observed = NonNullable<ReturnType<ReturnType<typeof screens.observed>['get']>>;

/** How many callers and gated controls `map show` lists: a shared screen has dozens. */
const CALLERS_SHOWN = 6;
const GATES_SHOWN = 12;

const more = (all: unknown[], shown: number, what: string) => (all.length > shown ? [`  … ${all.length - shown} more ${what} (--json)`] : []);

/** `(a || b) and c`: joined, a condition with an `||` or a ternary of its own needs its parentheses. */
const allOf = (conditions: string[]): string =>
  conditions.length === 1 ? conditions[0]! : conditions.map((c) => (/\|\||\?\?| \? /.test(c) && !/^!?\([^()]*\)$/.test(c) ? `(${c})` : c)).join(' and ');

/** What the source says a screen's controls and the calls that open it wait for, a line each; what a name in them is, said once at the end. */
const gateLines = (v: ReturnType<typeof vocabularyOf>, callers: ReturnType<typeof callersOf>): string[] => {
  // The shared components a screen imports (a dialog, a header) wait for things of their own on every screen.
  const folder = v?.file ? `${path.posix.dirname(v.file)}/` : undefined;
  const gated = (v?.selectors ?? []).filter((s) => (s.disabledWhen || s.shownWhen) && folder && s.from.startsWith(folder));
  const controls = gated.slice(0, GATES_SHOWN);
  const calls = callers.slice(0, CALLERS_SHOWN);
  const names = new Map([...controls, ...calls].flatMap((x) => Object.entries(x.names ?? {})));
  return [
    ...(controls.length
      ? [
          'its controls wait for:',
          ...controls.map(
            (s) =>
              `  #${s.id}${s.disabledWhen ? `  disabled while ${s.disabledWhen}` : ''}${s.shownWhen ? `  shown when ${allOf(s.shownWhen)}` : ''}${s.from === v?.file ? '' : `  (${s.from})`}`,
          ),
          ...more(gated, GATES_SHOWN, 'controls'),
        ]
      : []),
    ...(calls.length
      ? [
          'opened from:',
          ...calls.map((e) => `  ${e.from}:${e.line}${e.via.kind === 'testId' ? ` by #${e.via.testId}` : ''}${e.when ? `  when ${allOf(e.when)}` : ''}`),
          ...more(callers, CALLERS_SHOWN, 'calls'),
        ]
      : []),
    ...(names.size ? ['where:', ...[...names].map(([name, is]) => `  ${name} = ${is}`)] : []),
  ];
};

const showScreen = (
  route: string,
  v: ReturnType<typeof vocabularyOf>,
  seen: Observed | undefined,
  passed: string[],
  callers: ReturnType<typeof callersOf>,
  elsewhere: (id: string) => string[],
) => {
  if (!v && !seen && !passed.length) return { text: `Unknown route ${route}` };
  // Observed first: a testID read off the running app is a fact; one from source is a guess about which screen renders it.
  const observedIds = seen?.testIds ?? [];
  const fromSource = new Set((v?.selectors ?? []).map((s) => s.id));
  const sourceOnly = [...fromSource].filter((id) => !observedIds.includes(id));
  // What a file it imports holds may be another screen's: a shared component, or the other screen itself.
  const own = new Set((v?.selectors ?? []).filter((s) => s.from === v?.file).map((s) => s.id));
  const ownOnly = sourceOnly.filter((id) => own.has(id));
  const imported = sourceOnly.filter((id) => !own.has(id));
  const placed = (id: string) => {
    const on = elsewhere(id);
    return on.length ? `#${id} (seen on ${on.slice(0, 3).join(', ')})` : `#${id}`;
  };
  const leads = new Map<string, Set<string>>();
  for (const e of v?.navigatesTo ?? []) {
    const by = leads.get(e.to) ?? new Set<string>();
    if (e.via.kind === 'testId') by.add(`#${e.via.testId}${e.from === v?.file ? '' : ` (in ${e.from})`}`);
    leads.set(e.to, by);
  }
  const ids = (list: string[]) => list.map((id) => `#${id}`).join(' ');
  const lines = [
    `${route}  (${v?.file ?? 'not in the source graph'})`,
    seen
      ? `seen ${seen.seen}x, last ${seen.date}${seen.path.length ? `  [${seen.path.join(' > ')}]` : ''}`
      : passed.length
        ? `opened by passing case run(s): ${passed.slice(0, 5).join(', ')}${passed.length > 5 ? `, ${passed.length - 5} more` : ''} (its screen was not read: \`screen\` there records its testIDs)`
        : 'never opened by a run',
    ...(observedIds.length ? [`testIDs seen: ${ids(observedIds)}`] : []),
    ...(ownOnly.length ? [`testIDs in its source, not seen: ${ownOnly.map(placed).join(' ')}`] : []),
    ...(imported.length ? [`testIDs in files it imports, not seen here (they may be another screen's): ${imported.map(placed).join(' ')}`] : []),
    ...(observedIds.length + sourceOnly.length ? [] : ['testIDs: none']),
    ...(leads.size
      ? ['navigates to:', ...[...leads].map(([to, by]) => `  ${to}${by.size ? `  via ${[...by].join(', ')}` : ''}`)]
      : ['navigates to: nothing found']),
    ...gateLines(v, callers),
  ];
  return {
    text: lines.join('\n'),
    json: {
      ...(v ?? { route, file: null, selectors: [], navigatesTo: [], filesConsidered: 0 }),
      observed: seen ?? null,
      passedBy: passed,
      openedFrom: callers,
      observedOnly: observedIds.filter((id) => !fromSource.has(id)),
    },
  };
};

export const mapCommands = [
  define({
    name: 'map build',
    group: 'map',
    summary: 'Read the source once: routes, testIDs, navigations → .lynkeus/graph.json',
    details:
      'Rarely needed by hand: every command that reads the graph (case coverage, case new, map plan, map show, smoke…) builds it first when it is missing or when a source file it was read from changed since, or a folder of them gained or lost a file. Run it to see what was read and what could not be, or with --as-base to keep a graph for `map check`.',
    flags: { 'as-base': { type: 'boolean', help: 'also keep it as graph.base.json, for `map check` to diff against' } },
    needs: 'nothing',
    run: async (ctx) => {
      const runtime = await runtimeAt(ctx.root);
      const missing = runtime.graphMissing(ctx.root);
      if (missing) return { text: missing, code: 1 };
      const started = Date.now();
      const graph = await runtime.buildGraph(ctx.root, ctx.err);
      const dropped = saveGraph(ctx.root, graph);
      if (ctx.flags['as-base']) writeJson(baseGraphFile(ctx.root), graph);
      const routes = new Set(Object.keys(graph.screens));
      const facts = Object.values(graph.files);
      const summary = {
        screens: routes.size,
        files: facts.length,
        selectors: facts.reduce((n, f) => n + f.selectors.length, 0),
        edges: facts.reduce((n, f) => n + f.navigates.length, 0),
        seconds: (Date.now() - started) / 1000,
        wrote: graphFile(ctx.root),
      };
      const text = [
        `  screens    ${summary.screens}`,
        `  files      ${summary.files}`,
        `  selectors  ${summary.selectors}`,
        `  edges      ${summary.edges}`,
        `  took       ${summary.seconds.toFixed(1)}s`,
        `  wrote      ${summary.wrote}`,
        ...(dropped ? [`  collected  ${dropped} rows for screens that are gone`] : []),
        ...graph.warnings.slice(0, 5).map((w) => `  warning    ${w}`),
        ...(graph.warnings.length > 5 ? [`  …          ${graph.warnings.length - 5} more warnings (--json)`] : []),
      ];
      return { text: text.join('\n'), json: { ...summary, dropped, warnings: graph.warnings }, ...(routes.size ? {} : { code: 1 }) };
    },
  }),
  define({
    name: 'map screens',
    group: 'map',
    summary: 'Every route in the graph, and every route a run has actually opened',
    needs: 'graph',
    run: async (ctx) => {
      const fromSource = new Set(Object.keys(ctx.graph().screens));
      const seen = screens.observed(lynkeusDir(ctx.root));
      const runs = casesThrough(ctx.root);
      const rows = [...new Set([...fromSource, ...seen.keys(), ...runs.keys()])]
        .sort()
        .map((route) => ({ route, source: fromSource.has(route), seen: seen.get(route)?.seen ?? 0, cases: runs.get(route) ?? [] }));
      const text = rows
        .map((r) => {
          const opened = r.seen ? `  seen ${r.seen}x` : r.cases.length ? `  opened by ${r.cases.length} passing case(s)` : '';
          return `${r.route}${r.source ? '' : '  (observed only)'}${opened}`;
        })
        .join('\n');
      return { text, json: rows };
    },
  }),
  define({
    name: 'map show',
    mcp: 'core',
    group: 'map',
    summary: 'testIDs and navigations a screen is likely to have, from source',
    details:
      'With what each control waits for (its `disabled` and the conditions it is rendered under) and the calls that open the screen, quoted from source. Also how often a running app showed the screen (read by `screen`, or stood on by `crawl`) with the testIDs seen there, or, when it never was, which cases went through it on their last passing run.',
    mcpDetails:
      'Ask it before reading the app’s source for a control: the testIDs of one or several screens (those seen in the running app first), the screen each control leads to, what a control waits for (its `disabled`, the state it is shown in) and where the app opens the screen, with the conditions. Ask for every screen of a flow in one call. A testID from source may be shown only in some states, and one in a file the screen imports may be another screen’s: those are listed apart, with the screen a run saw them on.',
    positionals: [{ name: 'route', help: 'one or several, e.g. Settings.Main', required: true, rest: true }],
    needs: 'graph',
    run: async (ctx) => {
      const observed = screens.observed(lynkeusDir(ctx.root));
      const through = casesThrough(ctx.root);
      const shown = ctx.args.map((route) =>
        showScreen(route, vocabularyOf(ctx.graph(), route), observed.get(route), through.get(route) ?? [], callersOf(ctx.graph(), route), (id) =>
          [...observed.values()].filter((o) => o.route !== route && o.testIds.includes(id)).map((o) => o.route),
        ),
      );
      return {
        text: shown.map((s) => s.text).join('\n\n'),
        json: shown.length === 1 ? shown[0]!.json : shown.map((s) => s.json),
        ...(shown.every((s) => s.json) ? {} : { code: 1 }),
      };
    },
  }),
  define({
    name: 'map paths',
    group: 'map',
    summary: 'What leads to a route: observed edges first, then static',
    positionals: [{ name: 'route', help: 'e.g. Checkout.Confirm', required: true }],
    needs: 'graph',
    run: async (ctx) => {
      const list = pathsTo(ctx.graph(), ctx.args[0]!, currentEdges(ctx.root, ctx.graph(), edges.load(edgesFile(ctx.root))));
      const text = list.map((a) => `  ${a.source.padEnd(8)} ${a.via.padEnd(40)} from ${a.from}${a.seen ? `  (seen ${a.seen}×)` : ''}`).join('\n');
      return { text: text || '(nothing known)', json: list };
    },
  }),
  define({
    name: 'map plan',
    mcp: 'core',
    group: 'map',
    summary: 'Directions from one route to another: which buttons to press, screen by screen',
    flags: {
      from: { type: 'string', help: 'starting route', value: 'Route' },
      to: { type: 'string', help: 'destination route', value: 'Route' },
    },
    aliases: ['plan'],
    needs: 'graph',
    run: async (ctx) => {
      const from = ctx.flags.from as string | undefined;
      const to = ctx.flags.to as string | undefined;
      if (!from || !to) throw new Error('map plan needs --from <Route> --to <Route>');
      const steps = plan(ctx.graph(), from, to, currentEdges(ctx.root, ctx.graph(), edges.load(edgesFile(ctx.root))));
      if (!steps) return { text: `No known path from ${from} to ${to}. Crawl to learn more edges.`, code: 1 };
      return { text: steps.length ? describePlan(steps) : 'Already there.', json: steps };
    },
  }),
  define({
    name: 'map impact',
    group: 'map',
    summary: 'Screens a change can reach, nearest first',
    positionals: [{ name: 'file', help: 'changed source files', required: true, rest: true }],
    flags: {
      depth: { type: 'number', help: 'how many imports away to look', default: IMPACT_DEPTH, value: 'n' },
      direct: { type: 'boolean', help: 'only the screen and its importers' },
    },
    needs: 'graph',
    run: async (ctx) => {
      const depth = ctx.flags.depth as number;
      const graph = ctx.graph();
      const entry = changedAppEntry(ctx.root, ctx.args);
      // A file given with uncommitted edits to a string table reaches only what names the changed keys.
      const reach = entry
        ? undefined
        : await reachOfChanges(ctx.root, graph, ctx.args, { base: 'HEAD', depth, runtime: await runtimeAt(ctx.root), relative: true });
      const all: Affected[] = entry ? Object.keys(graph.screens).map((route) => ({ route, distance: 0, via: entry, through: [] })) : reach!.affected;
      const notes = reach?.notes.map((n) => `  ${n}`) ?? [];
      const affected = ctx.flags.direct ? all.filter((a) => a.distance <= 1) : all;
      if (affected.length === 0) {
        const text =
          all.length === 0
            ? `  (no screen imports these files, directly or through ${depth} levels)`
            : `  (nothing within one import; ${all.length} screens further away, a shared module. Drop --direct to list them.)`;
        return { text: [...notes, text].join('\n'), json: affected };
      }
      const lines = [...notes, ...describeAffected(affected, false)];
      const far = affected.filter((a) => a.distance > 1).length;
      if (far > 20) lines.push(`  (${far} screens more than one import away, a shared module; --direct narrows to what to test first)`);
      return { text: lines.join('\n'), json: affected };
    },
  }),
  define({
    name: 'map ci',
    group: 'map',
    summary: 'Write a GitHub workflow that comments on each pull request which screens its diff reaches',
    details:
      "Writes `.github/workflows/lynkeus-map-check.yml` in the app. On every pull request it builds the map from the sources (no app, no device, well under a second of analysis), runs `map check` against the base branch and keeps one comment on the PR up to date. `--cases` adds a job that runs the cases the pull request reaches with `lynkeus ci --affected`, on the project's CI targets (headless and FastSim in cases.targets; for FastSim it installs FastSim and bundles the app first); that job needs LYNKEUS_TOKEN, LYNKEUS_CLOUD_KEY for FastSim and LYNKEUS_REPORTS_KEY with ci.push or report.push.ci in the repository's secrets, and a backend (ci.backend). Without `--cases`, when cases.targets has such targets, it says what `--cases` would add. `--force` overwrites an existing file.",
    flags: {
      force: { type: 'boolean', help: 'overwrite the workflow if it exists' },
      depth: { type: 'number', help: 'how many imports away the check looks (as `case impact`)', default: IMPACT_DEPTH, value: 'n' },
      cases: {
        type: 'boolean',
        help: "also run the cases the pull request reaches with `lynkeus ci --affected`, on the project's CI targets (cases.targets: headless, fastsim:ios, fastsim:android)",
      },
    },
    needs: 'nothing',
    run: async (ctx) => {
      const file = path.join(ctx.root, '.github', 'workflows', 'lynkeus-map-check.yml');
      if (fs.existsSync(file) && !ctx.flags.force) return { text: `${path.relative(ctx.root, file)} exists; --force overwrites it`, code: 1 };
      const version = ciVersion(ctx.root);
      const job = casesJobPlan(ctx.config);
      if (typeof job === 'string') return { text: job, code: 2 };
      if (ctx.flags.cases && job.declared && job.targets.length === 0)
        return { text: 'cases.targets has no target a CI job can start (headless, fastsim:ios, fastsim:android): --cases would run nothing', code: 2 };
      const blocked = ctx.flags.cases ? uninstallable(ctx.root) : undefined;
      if (blocked && !ctx.flags.force)
        return {
          text: `not written: the cases job would fail at install. ${blocked}: ${installAdvice(blocked)} (--force writes it anyway)`,
          code: 1,
        };
      const cases = ctx.flags.cases ? { install: ciInstall(ctx.root), ...job } : undefined;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, mapCheckWorkflow(ctx.flags.depth as number, version.range, cases));
      const secrets = (o: CasesJobPlan) => o.secrets.join(', ');
      const where = job.declared ? job.targets.join(', ') : 'ci.hosts.command, else headless (no cases.targets declared)';
      const lines = [
        `wrote ${path.relative(ctx.root, file)} (lynkeus@${version.range}, --depth ${ctx.flags.depth}${cases ? ', with a cases job' : ''})`,
        ...(version.note ? [version.note] : []),
        ...(cases
          ? [
              `the cases job runs \`lynkeus ci --affected\` on ${where}; it needs ${secrets(job)} in the repository's secrets${job.backend ? '' : ', and a backend the app reaches (`backend` in lynkeus.config.json brings one up; none is declared)'}`,
            ]
          : job.targets.length > 0
            ? [
                `--cases would also run the cases each pull request reaches on ${where} (\`lynkeus ci --affected\`); that job needs ${secrets(job)} in the repository's secrets${job.backend ? '' : ' and a backend (`backend`)'}`,
              ]
            : []),
      ];
      return { text: lines.join('\n'), json: { file, version: version.range, depth: ctx.flags.depth, ...(cases ? { cases: job } : {}) } };
    },
  }),
  define({
    name: 'map check',
    group: 'map',
    summary: "A branch from the app's side: screens its diff reaches, routes/navigations/testIDs that changed",
    flags: {
      base: { type: 'string', help: 'git ref to diff against', default: 'main', value: 'ref' },
      'graph-base': { type: 'string', help: 'graph to diff against (default .lynkeus/graph.base.json)', value: 'file' },
      depth: { type: 'number', help: 'how many imports away to look', default: IMPACT_DEPTH, value: 'n' },
    },
    needs: 'graph',
    run: async (ctx) => {
      const graph = ctx.graph();
      const base = ctx.flags.base as string;
      const runtime = await runtimeAt(ctx.root);
      const setupOnly: string[] = [];
      const changed = changedSources(ctx.root, base, runtime.sources, setupOnly);
      const { affected, notes } = await reachOfChanges(ctx.root, graph, changed, {
        base,
        depth: ctx.flags.depth as number,
        runtime,
        relative: runtime.sources.relative,
      });
      const lines = [
        `changed against ${base}: ${changed.length} source file(s)`,
        ...(setupOnly.length ? [`  ${setupOnlyNote(setupOnly)}`] : []),
        ...notes.map((n) => `  ${n}`),
        ...describeAffected(affected, true),
      ];
      if (!affected.length && changed.length) lines.push('  (no screen imports these files within the depth)');
      const baseFile = (ctx.flags['graph-base'] as string | undefined) ?? baseGraphFile(ctx.root);
      const graphDiff = fs.existsSync(baseFile) ? diffGraphs(readJson<ScreenGraph>(baseFile), graph) : undefined;
      if (graphDiff) lines.push(`graph against ${path.relative(ctx.root, baseFile)}:`, describeGraphDiff(graphDiff));
      else lines.push(`graph: no baseline (run \`lynkeus map build --as-base\` on ${base} to diff routes, navigations and testIDs)`);
      if (affected.length) {
        const first = affected.slice(0, 5).map((a) => a.route);
        lines.push(
          `next: run the cases that cover ${first.join(', ')}${affected.length > 5 ? ', …' : ''} on the project's targets (\`case run --on targets $(lynkeus case impact --files)\`, or \`lynkeus ci --affected\` in CI); \`lynkeus lint --baseline <file>\` on those screens prints what is new`,
        );
      }
      return { text: lines.join('\n'), json: { base, changed, affected, notes, graphDiff } };
    },
  }),
  define({
    name: 'map changes',
    group: 'map',
    summary: 'testIDs that appeared, disappeared or moved on a recorded screen since it was last read',
    flags: { last: { type: 'number', help: 'how many changes', default: 30, value: 'n' } },
    needs: 'nothing',
    run: async (ctx) => {
      const list = screens.changes(lynkeusDir(ctx.root), ctx.flags.last as number);
      if (list.length === 0) return { text: '(no recorded screen changes; record with `lynkeus screen --record` or LYNKEUS_RECORD_SCREENS=1)', json: [] };
      return { text: list.map(screens.describeChange).join('\n'), json: list };
    },
  }),
];

const DEPENDENCIES = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/** `0.7.7-dev.2026…` → `^0.7.7`: what npm will have once that release is out, never a build only this machine has. */
const released = (version: string): string => `^${version.replace(/^[\^~=v]+/, '').split(/[-+]/)[0]}`;

/**
 * The lynkeus a generated workflow runs: the range the app depends on (lynkeus, else lynkeus-agent or
 * lynkeus-headless, which are released together with it), else the CLI's own release. A dev build or a local
 * path (`file:`, `link:`, `workspace:`) is never written: CI cannot fetch it, so the release it leads to is.
 */
export const ciVersion = (root: string, cli = CLI_VERSION, published: Published = registry.published): { range: string; note?: string } => {
  const { pinned, ...wanted } = wantedVersion(root, cli);
  // A range nothing published satisfies yet (a release still in development) would fail every CI run: the last
  // release is run instead, and the note says to move it on once that release is out.
  const answer = published(wanted.range, { registry: ciRegistry(root) });
  if (answer === undefined)
    return {
      ...wanted,
      note: [wanted.note, `npm could not be asked whether lynkeus@${wanted.range} is published: check it before the workflow runs`].filter(Boolean).join('; '),
    };
  if (answer.matches) return wanted;
  if (pinned) return { ...wanted, note: `${wanted.note}; ${ciRegistry(root)} does not have it, ${PRERELEASE_EXPECTED}` };
  if (!answer.latest) return wanted;
  const range = `^${answer.latest}`;
  return {
    range,
    note: `no published lynkeus matches ${wanted.range} yet${wanted.note ? ` (${wanted.note.split(':')[0]})` : ''}: the workflow runs lynkeus@${range}, the last release; move it on once ${wanted.range.replace(/^\^/, '')} is out`,
  };
};

const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';

const PRERELEASE_EXPECTED =
  "as expected for a pre-release: CI installs it once that build is published there, or once the project's .npmrc names a registry that has it";

/** What to do about a job whose install would fail: a pre-release of Lynkeus not on the registry is expected, not a mistake. */
export const installAdvice = (blocked: string, cli = CLI_VERSION): string =>
  /@\d+\.\d+\.\d+-/.test(blocked)
    ? `that is a pre-release of Lynkeus${/\d+\.\d+\.\d+-/.test(cli) ? `, as this lynkeus (${cli}) is` : ''}, ${PRERELEASE_EXPECTED}; to run CI before then, depend on a published release`
    : 'publish it first, or depend on a published release';

/** The registry an install in CI asks: the project's own .npmrc (or the checkout's), never this machine's settings. */
export const ciRegistry = (root: string): string => {
  for (let dir = root; ; dir = path.dirname(dir)) {
    try {
      const set = /^\s*registry\s*=\s*"?([^\s"]+)/m.exec(fs.readFileSync(path.join(dir, '.npmrc'), 'utf8'))?.[1];
      if (set) return set;
    } catch {
      // No .npmrc here.
    }
    if (fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) return PUBLIC_REGISTRY;
  }
};

/** Why the job's install would fail on Lynkeus's packages: a version package.json asks for that CI's registry does not have. */
export const uninstallable = (root: string, published: Published = registry.published): string | undefined => {
  const from = ciRegistry(root);
  let pkg: Partial<Record<(typeof DEPENDENCIES)[number], Record<string, string>>> = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return undefined;
  }
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(from)) return `the project's .npmrc installs from ${from}, which CI cannot reach`;
  const missing = ['lynkeus', 'lynkeus-agent', 'lynkeus-headless'].flatMap((name) => {
    const spec = DEPENDENCIES.map((d) => pkg[d]?.[name]).find((v) => typeof v === 'string');
    // A path, a tarball or a git address is not the registry's to have.
    if (!spec || /[:/]/.test(spec)) return [];
    return published(spec, { name, registry: from })?.matches === false ? [`${name}@${spec}`] : [];
  });
  return missing.length ? `${from} has no ${missing.join(', ')}, which package.json asks for` : undefined;
};

/** Whether the registry has `name` in `range`, and its latest release; undefined when it cannot be asked. */
export type Published = (range: string, o?: { name?: string; registry?: string }) => { matches: boolean; latest?: string } | undefined;

const npmPublished: Published = (range, { name = 'lynkeus', registry: from = PUBLIC_REGISTRY } = {}) => {
  const ask = (spec: string): string | undefined => {
    try {
      return execFileSync('npm', ['view', spec, 'version', '--json', `--registry=${from}`], {
        encoding: 'utf8',
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch (error) {
      // npm exits non-zero with E404 when nothing matches: an answer, not an outage.
      const out = String((error as { stdout?: unknown }).stdout ?? '');
      return /E404|"code":\s*"E404"/.test(out) ? '' : undefined;
    }
  };
  const matching = ask(`${name}@${range}`);
  if (matching === undefined) return undefined;
  if (matching !== '' && matching !== '[]') return { matches: true };
  const latest = ask(name);
  const version = latest ? (JSON.parse(latest) as string) : undefined;
  return { matches: false, ...(typeof version === 'string' ? { latest: version } : {}) };
};

/** Where `map ci` asks what is published; a test answers in npm's place. */
export const registry: { published: Published } = { published: npmPublished };

/** The range the app asks for (see ciVersion), before npm is asked whether it is out. */
const wantedVersion = (root: string, cli: string): { range: string; note?: string; pinned?: boolean } => {
  let pkg: Partial<Record<(typeof DEPENDENCIES)[number], Record<string, string>>> = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    // No package.json: the CLI's own release.
  }
  for (const name of ['lynkeus', 'lynkeus-agent', 'lynkeus-headless']) {
    const spec = DEPENDENCIES.map((d) => pkg[d]?.[name]).find((v) => typeof v === 'string');
    if (!spec) continue;
    // A pre-release the app pins is run as it is: lynkeus is released with the agent and headless, and the CLI must be
    // the same build as the agent it drives.
    if (!/[:/]/.test(spec) && /\d+\.\d+\.\d+-/.test(spec)) {
      const exact = spec.replace(/^[\^~=v]+/, '');
      return { range: exact, pinned: true, note: `${name} is the pre-release ${exact} in package.json: the workflow runs lynkeus@${exact}, the same build` };
    }
    if (/^(file|link|workspace|portal|git\+?|https?):/.test(spec)) {
      const base = /\d+\.\d+\.\d+/.exec(spec)?.[0] ?? cli;
      const range = released(base);
      return {
        range,
        note: `${name} is ${spec} in package.json, which CI cannot install: the workflow runs lynkeus@${range}, published once that release is out`,
      };
    }
    return { range: spec };
  }
  if (/\d+\.\d+\.\d+-/.test(cli))
    return {
      range: released(cli),
      note: `this lynkeus is a dev build (${cli}): the workflow runs lynkeus@${released(cli)}, published once that release is out`,
    };
  return { range: `^${cli}` };
};

// A range the project depends on, never "latest": an unpinned npx takes whatever is out the day CI runs, which can read the map differently.
export type CasesJobPlan = {
  /** Whether the project declares cases.targets; without, `lynkeus ci` runs on ci.hosts.command or headless. */
  declared: boolean;
  /** The declared targets a CI job can start. */
  targets: TargetName[];
  /** The secrets the job reads, by name. */
  secrets: string[];
  /** Whether the config brings a backend up (`ci.backend`, else `backend`). */
  backend: boolean;
  /** What lynkeus.config.json adds to the environment the app is bundled in (`build.env`, `apiUrl`). */
  bundleEnv?: Record<string, string>;
};

/** What a cases job of the workflow would run and need, from the configuration; a sentence when cases.targets is wrong. */
export const casesJobPlan = (config: LynkeusConfig): CasesJobPlan | string => {
  const declared = declaredTargets({}, config.cases?.targets);
  if (typeof declared === 'string') return declared;
  const targets = (declared ?? []).filter((t) => CI_TARGETS.includes(t));
  const fastsim = targets.some((t) => t.startsWith('fastsim')) || (!declared && /fastsim-run/.test(config.ci?.hosts?.command ?? ''));
  const bundleEnv = fastsim ? projectBuildEnv(config, config.apiEnv, {}) : {};
  return {
    declared: declared !== undefined,
    targets,
    // The token is per machine and kept out of git: the job's hosts and driver need the same one.
    secrets: ['LYNKEUS_TOKEN', ...(fastsim ? ['LYNKEUS_CLOUD_KEY'] : []), ...(pushes(config, 'ci') ? ['LYNKEUS_REPORTS_KEY'] : [])],
    backend: ciBackend(config) !== undefined,
    ...(Object.keys(bundleEnv).length ? { bundleEnv } : {}),
  };
};

/**
 * The steps that put FastSim and the app's bundle in place, per declared FastSim platform: the bundles live in the
 * git-ignored .lynkeus, so a job makes them before `lynkeus ci` looks for them.
 */
export const bundleSteps = (npx: string, targets: TargetName[], env: Record<string, string> = {}): string => {
  // build.env as the device build gets it: the bundle inlines the backend's address it is made with.
  const project = Object.entries(env)
    .filter(([name]) => name !== 'EXPO_PUBLIC_LYNKEUS_TOKEN' && name !== 'LYNKEUS_CLOUD_KEY')
    .map(([name, value]) => `          ${name}: ${JSON.stringify(value)}\n`)
    .join('');
  return (['ios', 'android'] as const)
    .filter((p) => targets.includes(`fastsim:${p}`))
    .map(
      (p) => `      - name: Install Lynkeus FastSim for ${p} and bundle the app
        # The bundle carries the token its agent proves to the run: .env.local is not in the checkout.
        env:
${project}          EXPO_PUBLIC_LYNKEUS_TOKEN: \${{ secrets.LYNKEUS_TOKEN }}
          LYNKEUS_CLOUD_KEY: \${{ secrets.LYNKEUS_CLOUD_KEY }}
        run: |
          kit=$(${npx} fastsim install --platform ${p} --json | node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(0, 'utf8')).dir)")
          "$kit/bin/fastsim-bundle" . .lynkeus/fastsim-${p} ${p}
`,
    )
    .join('');
};

/** The secrets of the one step that uses them: in the job's environment, every dependency's install script reads them. */
export const secretEnv = (secrets: string[]): string => `        env:\n${secrets.map((s) => `          ${s}: \${{ secrets.${s} }}\n`).join('')}`;

/** Keeps `.lynkeus/seen` between jobs: without a record of a case's screens, `ci --affected` runs it. */
export const seenCache = (
  at = '',
  more: string[] = [],
): string => `      - name: Keep which screens each case passes${more.length ? ', and what the base branch showed' : ''}
        uses: actions/cache@v4
        with:
          path: ${more.length ? `|\n${['seen', ...more].map((f) => `            ${at}.lynkeus/${f}`).join('\n')}` : `${at}.lynkeus/seen`}
          key: lynkeus-seen-\${{ github.run_id }}
          restore-keys: lynkeus-seen-
`;

/** The job that runs the cases a pull request reaches. */
const casesJob = (version: string, o: CasesJobPlan & { install: string }): string => {
  const npx = `npx --yes 'lynkeus@${version}'`;
  const bundles = bundleSteps(npx, o.targets, o.bundleEnv);
  // FastSim iOS runs on a Mac runner (Apple Silicon); Android and headless run anywhere.
  const runner = o.targets.includes('fastsim:ios') ? 'macos-latest' : 'ubuntu-latest';
  return `
  cases:
    runs-on: ${runner}
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: ${o.install}
${bundles}${seenCache()}      - name: Run the cases this diff reaches
${secretEnv(o.secrets)}        run: ${npx} ci --affected --base origin/\${{ github.base_ref }}
`;
};

export const mapCheckWorkflow = (depth: number, version: string, cases?: CasesJobPlan & { install: string }): string => `name: lynkeus map check
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  map-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - name: Build the map and check the diff
        run: |
          npx --yes 'lynkeus@${version}' map build > /dev/null
          npx --yes 'lynkeus@${version}' map check --base origin/\${{ github.base_ref }} --depth ${depth} > map-check.txt
      - name: Comment on the pull request
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          {
            echo '<!-- lynkeus map check -->'
            echo '**Screens this diff reaches** (lynkeus map check)'
            echo
            echo '\`\`\`'
            cat map-check.txt
            echo '\`\`\`'
          } > body.md
          gh pr comment \${{ github.event.pull_request.number }} --edit-last --body-file body.md || gh pr comment \${{ github.event.pull_request.number }} --body-file body.md
${cases ? casesJob(version, cases) : ''}`;
