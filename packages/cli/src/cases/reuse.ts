/**
 * What the project's cases already know, offered back to whoever writes the next one: the way an existing case takes
 * to a screen, and the opening steps several cases repeat. Lynkeus only finds and says; the author decides.
 */
import { stringify } from 'yaml';

import type { PlanStep } from '../knowledge/plan.js';
import { routeOf, type Seen } from './coverage.js';
import { type Case, type Step, stepOf } from './format.js';
import { label } from './runner.js';

export type Way = {
  /** The case the way comes from. */
  source: string;
  /** `ran`: its last passing run was on the screen after these steps; `named`: its last step goes to, waits for or checks the screen. */
  how: 'ran' | 'named';
  /** From the start of the case: its setup up to the screen, then its steps up to it. From another screen, only steps. */
  setup: Step[];
  steps: Step[];
  /** The project's macros the way calls. */
  macros: string[];
};

type Reach = { at: number; how: Way['how'] };

// A run kept for a case that has changed since says nothing about its steps now.
const walkedBy = (all: Step[], seen: Seen | undefined): Seen['steps'] => {
  const walked = seen?.steps;
  return walked && walked.length === all.length && walked.every((w, i) => w.step === label(all[i]!)) ? walked : undefined;
};

/** The screen a case's last passing run was on at its step `at` (over setup and steps); undefined when no run of these steps is kept. */
export const walkedRoute = (c: Case, at: number, seen: Seen | undefined): string | undefined => walkedBy([...c.setup, ...c.steps], seen)?.[at]?.route;

const reachIn = (all: Step[], seen: Seen | undefined, route: string): Reach | undefined => {
  const walked = walkedBy(all, seen);
  if (walked) {
    const at = walked.findIndex((w) => w.route === route);
    if (at !== -1) return { at, how: 'ran' };
  }
  const at = all.findIndex((s) => routeOf(s) === route);
  return at === -1 ? undefined : { at, how: 'named' };
};

/**
 * The shortest way a case already takes to `to`: from the start of the case, or from `from` when one is given (a case
 * that is on `from` first). A way a passing run walked beats one a case only names, at the same length.
 */
export const wayTo = (cases: Case[], seen: Record<string, Seen>, to: string, o: { from?: string; skip?: string; macros?: string[] } = {}): Way | undefined => {
  const ways: Way[] = [];
  for (const c of cases) {
    if (c.id === o.skip) continue;
    const all = [...c.setup, ...c.steps];
    const reach = reachIn(all, seen[c.id], to);
    if (!reach) continue;
    let way: Step[] | undefined;
    let setup: Step[] = [];
    if (o.from) {
      const start = reachIn(all, seen[c.id], o.from);
      if (start && start.at < reach.at) way = all.slice(start.at + 1, reach.at + 1);
    } else {
      setup = all.slice(0, Math.min(reach.at + 1, c.setup.length));
      way = all.slice(c.setup.length, reach.at + 1);
    }
    if (!way || way.length + setup.length === 0) continue;
    const macros = [...new Set([...setup, ...way].filter((s) => o.macros?.includes(s.verb)).map((s) => s.verb))];
    ways.push({ source: c.id, how: reach.how, setup, steps: way, macros });
  }
  const length = (w: Way) => w.setup.length + w.steps.length;
  return ways.sort((a, b) => length(a) - length(b) || (a.how === b.how ? 0 : a.how === 'ran' ? -1 : 1) || a.source.localeCompare(b.source))[0];
};

// A macro that can start from anywhere: its first step puts the app somewhere itself.
const SELF_STARTING = /^app\.(call|relaunch|launch|nav|deeplink|notification)$|^(?!app\.)/;

// A step that can take the app elsewhere without naming where: the route named before it is not where the macro ends.
const MOVES = /^app\.(press|type|swipe|back|call|relaunch|deeplink|notification|longPress)$/;

/**
 * The route a macro leaves the app on, and whether it can start from anywhere; nothing for one that takes parameters,
 * and no landing when a step after the last route it names can move on (a macro that waits for Welcome and then
 * presses #open-settings does not get to Welcome).
 */
export const macroLanding = (
  name: string,
  macros: Record<string, unknown[]>,
  seen: Set<string> = new Set(),
): { lands?: string; starts?: string; begins?: string; moved?: boolean } => {
  if (seen.has(name) || JSON.stringify(macros[name] ?? []).includes('{{param.')) return {};
  seen.add(name);
  let lands: string | undefined;
  let starts: string | undefined;
  let begins: string | undefined;
  let moved = false;
  for (const raw of macros[name] ?? []) {
    let step: Step;
    try {
      step = stepOf(raw);
    } catch {
      continue;
    }
    if (macros[step.verb]) {
      const inner = macroLanding(step.verb, macros, seen);
      if (starts === undefined) begins = inner.begins;
      starts ??= inner.starts;
      if (inner.lands) [lands, moved] = [inner.lands, false];
      else if (inner.moved) moved = true;
      continue;
    }
    const route = routeOf(step);
    // A macro that opens by waiting for a route (a sign-in waiting for its screen) begins there.
    if (starts === undefined && route && (step.verb === 'app.wait' || step.verb === 'app.see')) begins = route;
    starts ??= step.verb;
    if (route) [lands, moved] = [route, false];
    else if (MOVES.test(step.verb)) moved = true;
  }
  return {
    ...(lands && !moved ? { lands } : {}),
    ...(starts ? { starts } : {}),
    ...(begins ? { begins } : {}),
    ...(moved ? { moved } : {}),
  };
};

/**
 * The macro that gets closest to `to` when it can start from anywhere: the one whose landing route needs the fewest
 * presses from there, if that is no longer than the way without it. One that lands where the way begins (`from`) is
 * how a case gets there, so it is taken: a draft from a screen behind sign-in signs in.
 */
export const macroWay = (
  macros: Record<string, unknown[]>,
  to: string,
  planFrom: (route: string) => PlanStep[] | null | undefined,
  without: PlanStep[] | undefined,
  from?: string,
): { macro: string; lands: string; path: PlanStep[] } | undefined => {
  const ways = Object.keys(macros).flatMap((macro) => {
    const { lands, starts, begins } = macroLanding(macro, macros);
    // One that begins on the screen the way starts from (a sign-in on the start screen) is how a case gets past it.
    if (!lands || !starts || !(SELF_STARTING.test(starts) || (from !== undefined && begins === from && lands !== from))) return [];
    const path = lands === to ? [] : planFrom(lands);
    return path ? [{ macro, lands, path }] : [];
  });
  const best = ways.sort((a, b) => a.path.length - b.path.length || a.macro.localeCompare(b.macro))[0];
  return best && (!without || best.lands === from || best.path.length + 1 <= without.length) ? best : undefined;
};

const flow = (value: unknown) => stringify(value, { collectionStyle: 'flow', lineWidth: 0 }).trimEnd();

/** A step as a line of a case's YAML list, without its indent. */
export const stepLine = (step: Step): string => {
  const one = step.value === null ? step.verb : `${step.verb}: ${flow(step.value)}`;
  if (!step.on) return `- ${one}`;
  return `- ${flow({ on: step.on, do: step.value === null ? step.verb : { [step.verb]: step.value } })}`;
};

const MIN_CASES = 3;
const MIN_STEPS = 2;

/**
 * Steps several cases open with, the same in each, and the macro that would say them once. `params` are the aliases
 * the cases make themselves (`as: p`) that the steps read: the macro takes each as a parameter of the same name, and
 * `body` is the steps reading `{{param.p.…}}` instead. `declared` is the macro that already says them, `call` the step
 * that calls it.
 */
export type Repeated = { cases: string[]; steps: Step[]; macro: string; declared?: string; call?: string; params?: string[]; body?: Step[] };

// Template names a case does not make itself.
const BUILT_IN = new Set(['param', 'random', 'env', 'todo']);

// The aliases a case makes (`create_user: { as: u }`), which a step after reads as `{{u.email}}`.
const aliasesOf = (steps: Step[]): Set<string> =>
  new Set(
    steps.flatMap((s) => {
      const as = s.value && typeof s.value === 'object' && !Array.isArray(s.value) ? (s.value as Record<string, unknown>).as : undefined;
      return typeof as === 'string' && !BUILT_IN.has(as) ? [as] : [];
    }),
  );

// A step with each alias it reads turned into the macro parameter of the same name: `{{u.email}}` into
// `{{param.u.email}}`, and an alias passed whole to another macro (`as: u`) into `{{param.u}}`.
const asParams = (value: unknown, aliases: ReadonlySet<string>, used: Set<string>, keepAs = true): unknown => {
  if (typeof value === 'string') {
    if (aliases.has(value)) {
      used.add(value);
      return `{{param.${value}}}`;
    }
    return value.replace(/\{\{\s*([\w-]+)((?:\.[\w.*-]+)?)\s*\}\}/g, (ref, name: string, rest: string) => {
      if (!aliases.has(name)) return ref;
      used.add(name);
      return `{{param.${name}${rest}}}`;
    });
  }
  if (Array.isArray(value)) return value.map((v) => asParams(v, aliases, used));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'as' && keepAs ? v : asParams(v, aliases, used)]));
  return value;
};

// Words of an id or a route, without the ones that say what kind of control it is or where it sits.
const FILLER = new Set(['button', 'btn', 'input', 'field', 'cta', 'intro', 'intent', 'screen', 'item', 'row', 'main', 'custom', 'link', 'option']);
const wordsOf = (name: string): string[] =>
  name
    .replace(/^#/, '')
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
    .map((w) => w.toLowerCase())
    .filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w));
const camel = (words: string[]): string => words.map((w, i) => (i === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join('');
// A press that creates an account, signs in or places an order says what the steps do better than where they end.
const ACTION = /^(create|signup|signin|login|logon|register|join|enroll|checkout)$/;
const actionWords = (words: string[]): string[] | undefined => {
  const at = words.findIndex((w, i) => ACTION.test(w) || ((w === 'sign' || w === 'log') && (words[i + 1] === 'in' || words[i + 1] === 'up')));
  return at === -1 ? undefined : words.slice(at);
};
const pressedId = (s: Step): string | undefined => {
  if (s.verb !== 'app.press') return undefined;
  const v = s.value && typeof s.value === 'object' && !Array.isArray(s.value) ? (s.value as Record<string, unknown>).target : s.value;
  return typeof v === 'string' && v.startsWith('#') ? v : undefined;
};

/**
 * The name of the macro for steps, from what they do: the last press that creates, signs in or registers something
 * (`#intro-create-google` → app.createGoogle); else the screen they end on, when nothing moves on from it
 * (app.goToHomeMain); else that screen and the press after it (app.payMainSend).
 */
const macroNameOf = (steps: Step[]): string => {
  const action = steps
    .map(pressedId)
    .filter((id): id is string => !!id)
    .map((id) => actionWords(wordsOf(id)))
    .filter((w): w is string[] => !!w)
    .at(-1);
  if (action) return `app.${camel(action)}`;
  const at = steps.findLastIndex((s) => routeOf(s) !== undefined);
  const route = at === -1 ? undefined : routeOf(steps[at]!)!;
  const lastPress = steps
    .map(pressedId)
    .filter((id): id is string => !!id)
    .at(-1);
  if (route && !steps.slice(at + 1).some((s) => MOVES.test(s.verb))) return `app.goTo${route.replace(/[^A-Za-z0-9]/g, '')}`;
  const words = [...(route ? wordsOf(route.replace(/\./g, '-')) : []), ...(lastPress ? wordsOf(lastPress) : [])];
  return words.length ? `app.${camel(words)}` : 'app.openCase';
};

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sorted((value as Record<string, unknown>)[k])]),
    );
  return typeof value === 'string' ? value.trim() : value;
};

// Two steps are the same when only their key order, spacing or own timeout differ.
const keyOf = (step: Step): string => {
  const value = step.value && typeof step.value === 'object' && !Array.isArray(step.value) ? { ...step.value, timeoutMs: undefined } : step.value;
  return `${step.verb}\u0000${JSON.stringify(sorted(value))}`;
};

/**
 * What a case would pass a declared macro for its body to be these steps: `{{param.as.user_id}}` against
 * `{{p.user.user_id}}` is `{ as: 'p.user' }`. Undefined when they are not the same steps.
 */
const asCallOf = (items: unknown[], steps: Step[]): Record<string, string> | undefined => {
  if (items.length !== steps.length) return undefined;
  const passed: Record<string, string> = {};
  try {
    for (const [n, item] of items.entries()) {
      const names: string[] = [];
      const pattern = keyOf(stepOf(item))
        .split(/(\{\{\s*param\.[\w-]+(?:\.[\w.*-]+)?\s*\}\})/)
        .map((part, i) => {
          if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const [, name = '', rest = ''] = /param\.([\w-]+)((?:\.[\w.*-]+)?)/.exec(part) ?? [];
          names.push(name);
          return `\\{\\{\\s*([\\w-]+(?:\\.[\\w-]+)*)${rest.replace(/[.*]/g, '\\$&')}\\s*\\}\\}`;
        })
        .join('');
      const match = new RegExp(`^${pattern}$`).exec(keyOf(steps[n]!));
      if (!match) return undefined;
      for (const [i, name] of names.entries()) {
        const alias = match[i + 1]!;
        if ((passed[name] ?? alias) !== alias || BUILT_IN.has(alias.split('.')[0]!)) return undefined;
        passed[name] = alias;
      }
    }
  } catch {
    return undefined;
  }
  return passed;
};

// The app steps a section opens with: from its first app step to the first one that is not (a fixture, an assert).
const openingOf = (section: Step[], drives: (s: Step) => boolean): Step[] => {
  const start = section.findIndex(drives);
  if (start === -1) return [];
  const end = section.findIndex((s, i) => i > start && !drives(s));
  return section.slice(start, end === -1 ? undefined : end);
};

type Node = { files: Map<string, string>; step?: Step; next: Map<string, Node> };

/**
 * The longest run of app steps that at least three case files open their setup or their steps with, chosen by the
 * steps a macro would save. Matrix variants of one file count once.
 */
export const repeatedOpening = (cases: Case[], macros: Record<string, unknown[]> = {}): Repeated | undefined => {
  const drives = (s: Step) => !s.on && (s.verb.startsWith('app.') || s.verb in macros);
  let best: { node: Node; depth: number; steps: Step[]; score: number } | undefined;
  for (const section of ['setup', 'steps'] as const) {
    const root: Node = { files: new Map(), next: new Map() };
    for (const c of cases) {
      let node = root;
      for (const step of openingOf(c[section], drives)) {
        const key = keyOf(step);
        const child = node.next.get(key) ?? { files: new Map(), step, next: new Map() };
        node.next.set(key, child);
        if (!child.files.has(c.file)) child.files.set(c.file, c.id);
        node = child;
      }
    }
    const walk = (node: Node, steps: Step[]) => {
      for (const child of node.next.values()) {
        if (child.files.size < MIN_CASES) continue;
        const path = [...steps, child.step!];
        const score = child.files.size * (path.length - 1);
        if (path.length >= MIN_STEPS && (!best || score > best.score || (score === best.score && path.length > best.depth)))
          best = { node: child, depth: path.length, steps: path, score };
        walk(child, path);
      }
    };
    walk(root, []);
  }
  if (!best) return undefined;
  const found = best;
  const macro = macroNameOf(found.steps);
  // An alias the steps make themselves (`app.call: { …, as: x }`) is the macro's own, not a parameter.
  const made = aliasesOf(found.steps.filter((s) => !(s.verb in macros)));
  const aliases = new Set(
    cases.filter((c) => found.node.files.has(c.file)).flatMap((c) => [...aliasesOf([...c.setup, ...c.steps])].filter((a) => !made.has(a))),
  );
  const used = new Set<string>();
  // `as` given to a macro passes an alias on; given to an app step it makes one.
  const body = found.steps.map((s) => ({ ...s, value: asParams(s.value, aliases, used, !(s.verb in macros)) as Step['value'] }));
  let call: string | undefined;
  const declared = Object.entries(macros).find(([, items]) => {
    const passed = asCallOf(items, found.steps);
    if (passed && Object.keys(passed).length)
      call = `{ ${Object.entries(passed)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ')} }`;
    return passed !== undefined;
  })?.[0];
  return {
    cases: [...best.node.files.values()],
    steps: best.steps,
    macro,
    ...(declared ? { declared, call: `- ${declared}${call ? `: ${call}` : ''}` } : {}),
    ...(used.size ? { params: [...used].sort(), body } : {}),
  };
};

/** The steps as a macro's entry in lynkeus.config.json, on one line. */
export const macroSnippet = (r: Repeated): string =>
  `${JSON.stringify(r.macro)}: ${JSON.stringify((r.body ?? r.steps).map((s) => (s.value === null ? s.verb : { [s.verb]: s.value })))}`;

/** How a case calls the macro: with each alias it reads passed by name (`- app.signIn: { u: u }`). */
export const macroCall = (r: Repeated): string => (r.params?.length ? `- ${r.macro}: { ${r.params.map((p) => `${p}: ${p}`).join(', ')} }` : `- ${r.macro}`);
