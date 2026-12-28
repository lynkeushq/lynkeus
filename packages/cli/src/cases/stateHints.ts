/**
 * What backend state a screen no case reaches seems to need, read from the requests the last runs made: a request of
 * the screen (as smoke opened it) or of a screen that leads to it, which answered an error or nothing to show (an empty
 * list). And the fixture commands whose words match the screen's and the request's: a hint, the author decides.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { FixtureCommand, RequestRecord } from 'lynkeus-protocol';

import type { ScreenGraph } from '../knowledge/types.js';

export type RequestOutcome = {
  method: string;
  /** The URL's path, ids made `:id`. */
  path: string;
  status?: number;
  error?: string;
  /** What the answer held when it was nothing to show: `an empty list`, `an empty "items"`. */
  empty?: string;
  /** Where the record came from: `smoke`, or `case <id>`. */
  source: string;
};

export type StateNeed = { route: string; on: string; request: RequestOutcome; fixtures: FixtureCommand[] };

const ID = /^(\d+|[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{24,}|[A-Za-z0-9_-]{20,})$/i;

export const pathOf = (url: string): string => {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url.split('?')[0] ?? url;
  }
  return pathname
    .split('/')
    .map((part) => (ID.test(part) ? ':id' : part))
    .join('/');
};

/** What an answer held when it is nothing to show, read from its body: `[]`, `{}`, `null`, or objects whose every list is empty. */
export const emptyAnswer = (body: string | undefined): string | undefined => {
  if (body === undefined || body.trim() === '') return undefined;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length === 0 ? 'an empty list' : undefined;
  if (typeof value !== 'object') return undefined;
  if (Object.keys(value as object).length === 0) return 'an empty object';
  const lists: [string, unknown[]][] = [];
  const walk = (at: unknown, key: string, depth: number) => {
    if (Array.isArray(at)) lists.push([key, at]);
    else if (at && typeof at === 'object' && depth < 2) for (const [k, v] of Object.entries(at)) walk(v, k, depth + 1);
  };
  walk(value, '', 0);
  if (!lists.length || lists.some(([, l]) => l.length > 0)) return undefined;
  return `an empty ${lists.map(([k]) => `"${k}"`).join(', ')}`;
};

/** A request record as the state hints keep it; undefined for one that says nothing about state (an image, a 2xx with content). */
export const outcomeOf = (r: Pick<RequestRecord, 'method' | 'url' | 'status' | 'error' | 'response'> & { empty?: string }, source: string): RequestOutcome => {
  const empty = r.empty ?? (r.status !== undefined && r.status < 300 ? emptyAnswer(r.response?.body) : undefined);
  return {
    method: r.method,
    path: pathOf(r.url),
    ...(r.status !== undefined ? { status: r.status } : {}),
    ...(r.error ? { error: r.error } : {}),
    ...(empty ? { empty } : {}),
    source,
  };
};

const ASSET = /\.(png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|mp4|json\.br)$/i;
const blocks = (o: RequestOutcome): boolean =>
  !ASSET.test(o.path) && (!!o.empty || (o.status !== undefined && o.status >= 400) || (!!o.error && o.status === undefined));

const newest = (dirs: string[]): string[] =>
  dirs
    .map((d) => ({ d, at: fs.statSync(d).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map((x) => x.d);

const RUN_FILES = 4;

/**
 * The requests each screen made in the last runs kept under .lynkeus/runs: the newest smoke run (each screen it opened),
 * and the newest case runs' steps (a step's requests belong to the screen it ended on). Newer records first.
 */
export const lastRequests = (root: string): Map<string, RequestOutcome[]> => {
  const out = new Map<string, RequestOutcome[]>();
  const add = (route: string | undefined, o: RequestOutcome) => {
    if (!route) return;
    const list = out.get(route) ?? [];
    if (!list.some((x) => x.method === o.method && x.path === o.path)) list.push(o);
    out.set(route, list);
  };
  const runs = path.join(root, '.lynkeus', 'runs');
  if (!fs.existsSync(runs)) return out;
  const smokeDir = path.join(runs, 'smoke');
  const smoke = fs.existsSync(smokeDir)
    ? newest(
        fs
          .readdirSync(smokeDir)
          .filter((d) => /^\d{4}-\d\d-\d\dT/.test(d))
          .map((d) => path.join(smokeDir, d)),
      )[0]
    : undefined;
  const files: string[] = [];
  for (const run of fs.readdirSync(runs)) {
    if (run === 'smoke') continue;
    const dir = path.join(runs, run);
    try {
      for (const target of fs.readdirSync(dir)) {
        const file = path.join(dir, target, 'cases.jsonl');
        if (fs.existsSync(file)) files.push(file);
      }
    } catch {}
  }
  for (const file of newest(files).slice(0, RUN_FILES)) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const c = JSON.parse(line) as { id?: string; steps?: { route?: string; requests?: RequestRecord[] }[] };
        let route: string | undefined;
        for (const step of c.steps ?? []) {
          route = step.route ?? route;
          for (const r of step.requests ?? []) add(route, outcomeOf(r, `case ${c.id ?? '?'}`));
        }
      } catch {}
    }
  }
  if (smoke)
    for (const f of fs.readdirSync(smoke).filter((x) => x.endsWith('.json') && x !== 'summary.json')) {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(smoke, f), 'utf8')) as {
          screen?: { route?: string };
          requests?: (RequestRecord & { empty?: string })[];
        };
        // A write that read-only smoke answered itself says nothing of the backend.
        for (const r of (d.requests ?? []).filter((x) => !(x.mocked && !['GET', 'HEAD'].includes(x.method.toUpperCase()))))
          add(d.screen?.route ?? f.replace(/\.json$/, ''), outcomeOf(r, 'smoke'));
      } catch {}
    }
  return out;
};

/** The screens whose own file opens `route`, as the route map read it: where the state it needs would show first. */
const leadingTo = (graph: ScreenGraph, route: string): string[] => {
  const files = Object.entries(graph.files)
    .filter(([, f]) => f.navigates.some((e) => e.to === route) || (f.mentions ?? []).some((m) => m.to === route && m.how === 'navigation'))
    .map(([file]) => file);
  return Object.values(graph.screens)
    .filter((s) => s.file && files.includes(s.file) && s.route !== route)
    .map((s) => s.route);
};

const STOP = new Set(
  'api app apps mobile web v1 v2 v3 v4 v5 main index screen screens view views page pages tab tabs the a an and or of to for in on with by is it get post put patch delete id use hook hooks component components util utils lib src modules module style styles text button list item new set create make user users data json http https www com local localhost'.split(
    ' ',
  ),
);

/** The words of a route, a path or a sentence, lower case and singular: `Loans.Archive` → loan, archive. `all` keeps common ones (api, user, list). */
export const wordsOf = (text: string, all = false): string[] =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((w) => (w.length > 3 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .filter((w) => w.length > 1 && (all || (!STOP.has(w) && !/^\d+$/.test(w))));

/**
 * The fixture commands whose name, summary or `produces` share words with what the screen needs: `strong` words (the
 * route, the blocked request) count twice, `weak` ones (the files the screen imports) once, each divided by how many
 * commands share it (a word every command has tells none apart). Best first, at most `n`.
 */
export const fixturesFor = (commands: FixtureCommand[], strong: string[], weak: string[] = [], n = 3): FixtureCommand[] => {
  const s = new Set(strong);
  const w = new Set(weak.filter((x) => !s.has(x)));
  const wordsByCommand = commands.map((c) => ({ c, words: new Set(wordsOf([c.name, c.summary ?? '', ...(c.produces ?? [])].join(' '))) }));
  const shared = new Map<string, number>();
  for (const { words } of wordsByCommand) for (const x of words) shared.set(x, (shared.get(x) ?? 0) + 1);
  return wordsByCommand
    .map(({ c, words }) => {
      let score = 0;
      for (const x of words) score += (s.has(x) ? 2 : w.has(x) ? 1 : 0) / (shared.get(x) ?? 1);
      return { c, score };
    })
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name))
    .slice(0, n)
    .map((x) => x.c);
};

/** The words of the files a screen is made of: its own file and the first-party files it imports. */
export const screenWords = (graph: ScreenGraph, route: string): string[] => {
  const file = graph.screens[route]?.file;
  if (!file) return [];
  const files = [file, ...(graph.files[file]?.imports ?? [])];
  return [...new Set(files.flatMap((f) => wordsOf(path.basename(f).replace(/\.[jt]sx?$/, ''))))];
};

/**
 * What a screen no case reaches seems to need: a request it made when smoke opened it, or one of a screen that leads to
 * it, that answered an error or nothing to show, newest record first; with the fixtures that may build that state.
 */
export const stateNeed = (
  graph: ScreenGraph,
  route: string,
  requests: Map<string, RequestOutcome[]>,
  commands: FixtureCommand[] = [],
): StateNeed | undefined => {
  // A screen that leads there makes requests of its own: only one about this screen's words is taken as its state.
  const own = new Set([...wordsOf(route), ...screenWords(graph, route)]);
  const about = (o: RequestOutcome) => wordsOf(o.path).some((w) => own.has(w));
  const found = [route, ...leadingTo(graph, route)]
    .map((on) => ({ on, request: (requests.get(on) ?? []).find((o) => blocks(o) && (on === route || about(o))) }))
    .find((x) => x.request);
  if (!found?.request) return undefined;
  const strong = [...wordsOf(route), ...wordsOf(found.request.path)];
  return { route, on: found.on, request: found.request, fixtures: fixturesFor(commands, strong, screenWords(graph, route)) };
};

/** A request's outcome as a phrase: `GET /api/loans answered an empty list`, `… answered 500`, `… failed (timeout)`. */
export const describeOutcome = (o: RequestOutcome): string =>
  `${o.method} ${o.path} ${o.empty ? `answered ${o.empty}` : o.status !== undefined ? `answered ${o.status}` : `failed (${o.error})`}`;

export const describeNeed = (n: StateNeed): string =>
  `needs a state: ${describeOutcome(n.request)}${n.on === n.route ? '' : ` on ${n.on}`} (${n.request.source})${
    n.fixtures.length ? `; fixtures that may build it: ${n.fixtures.map((f) => f.name).join(', ')}` : ''
  }`;
