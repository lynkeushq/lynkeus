/**
 * A case is a markdown file a person can read: YAML frontmatter that says what
 * it is, and a YAML body that says what to prepare (`setup`), what to do
 * (`steps`) and what that proves (`expected`). Each step is one key: an
 * `app.<verb>` drives the app, `assert` reads the backend, `exec` runs a shell
 * command, and any other name is a fixture the project declared.
 */
import fs from 'node:fs';

import { isMap, isSeq, parse, parseDocument } from 'yaml';

export type StepValue = string | number | boolean | null | Record<string, unknown> | unknown[];
export type Step = {
  verb: string;
  value: StepValue;
  on?: string;
  /** Opened from a macro's `do` block under `when`, `unless` or `on`: a step a case may run, not one it always runs. */
  branch?: true;
};

export type Case = {
  file: string;
  id: string;
  title?: string;
  /** Runs with no other case at the same time (`exclusive: true`): it changes state every case shares. */
  exclusive?: true;
  meta: Record<string, unknown>;
  setup: Step[];
  steps: Step[];
  /** What puts back what the case changed outside the app (a Simulator's enrolled face): runs after the steps, failed or not. */
  teardown: Step[];
  /**
   * The numbered section each of `steps` belongs to, from the comment that opens it (`# 3 A wrong PIN`), as
   * `3 A wrong PIN`; a step before the first one has none. Read for reports and progress, never for what a step does.
   */
  sections?: (string | undefined)[];
  expected?: string;
};

/** A bare verb, or one `verb: value`. */
export const stepOf = (item: unknown, where = 'a step'): Step => {
  if (typeof item === 'string') return { verb: item, value: null };
  const keys = item && typeof item === 'object' ? Object.keys(item) : [];
  if (keys.length !== 1) throw new Error(`${where} must be one step, as \`verb: value\`, not ${JSON.stringify(item)}`);
  return { verb: keys[0]!, value: (item as Record<string, StepValue>)[keys[0]!]! };
};

/**
 * One entry of a step list: a step, or an `on` block of them, blocks inside blocks included. A step inside nested
 * blocks runs where every condition around it holds: their `on` joined with `&`.
 */
const blockSteps = (item: unknown, where: string, outer?: string): Step[] => {
  const entry = item as Record<string, unknown> | null;
  if (entry && typeof entry === 'object' && !Array.isArray(entry) && 'do' in entry) {
    if (typeof entry.on !== 'string') throw new Error(`${where} has \`do\` without \`on\``);
    const on = outer ? `${outer}&${entry.on}` : entry.on;
    const inner = Array.isArray(entry.do) ? entry.do : [entry.do];
    return inner.flatMap((s, j) => blockSteps(s, `${where}.do[${j}]`, on));
  }
  const step = stepOf(item, where);
  const mock = step.verb === 'app.mock' && step.value && typeof step.value === 'object' ? (step.value as { route?: unknown; times?: unknown }) : undefined;
  const route = typeof step.value === 'string' ? step.value : mock?.route;
  const url = step.verb === 'app.mock' ? (fullUrlRoute(route) ?? manyMethodsRoute(route) ?? unanchoredRoute(route)) : undefined;
  if (url) throw new Error(`${where}: ${url}`);
  const times = mockTimesProblem(mock?.times);
  if (times) throw new Error(`${where}: ${times}`);
  return [{ ...step, ...(outer ? { on: outer } : {}) }];
};

/**
 * Why a mock route that is a full URL (`GET https://api.example.com/v1/me`) is refused, with the route to write: a rule
 * matches a request by its path and query, on every host Lynkeus drives (the agent, headless, FastSim), so a URL there
 * never matches anything. Undefined for any other route.
 */
export const fullUrlRoute = (route: unknown): string | undefined => {
  if (typeof route !== 'string') return undefined;
  const parts = route.trim().split(/\s+/);
  const method = parts.length > 1 && /^[A-Za-z]+$/.test(parts[0]!) ? parts[0] : undefined;
  const address = method ? parts.slice(1).join(' ') : route.trim();
  const url = /^[a-z][a-z\d+.-]*:\/\/[^/?#\s]*(\S*)$/i.exec(address);
  if (!url) return undefined;
  const path = url[1]!.startsWith('/') ? url[1]! : `/${url[1]}`;
  return `the mock route ${JSON.stringify(route)} is a full URL, and a rule matches a request by its path and query, never its address, so it would match nothing: write ${JSON.stringify(`${method ? `${method} ` : ''}${path}`)} (it matches that path on any host)`;
};

/**
 * Why a mock route that ends in `$` but does not start with `^` is refused: only a route that starts with `^` is a
 * regular expression, on every host; any other is a part of the path, `$` included, so it would match nothing.
 */
export const unanchoredRoute = (route: unknown): string | undefined => {
  if (typeof route !== 'string') return undefined;
  const parts = route.trim().split(/\s+/);
  const method = parts.length > 1 && /^[A-Za-z*]+$/.test(parts[0]!) ? parts[0] : undefined;
  const path = method ? parts.slice(1).join(' ') : route.trim();
  if (path.startsWith('^') || !path.endsWith('$')) return undefined;
  const lead = method ? `${method} ` : '';
  return `the mock route ${JSON.stringify(route)} ends in $ but does not start with ^: a route is a regular expression only when it starts with ^, otherwise a part of the path ($ included), so it would match nothing. Write ${JSON.stringify(`${lead}^.*${path}`)} for a path that ends there, or ${JSON.stringify(`${lead}${path.slice(0, -1)}`)} for one that contains it`;
};

/**
 * Why a mock route with several methods (`^(GET|PATCH) /user`), or with `^` before its method, is refused: a rule holds
 * one method, or any, on every host, and the `^` starts the path. `app.wait` and `app.see` take that form of a request.
 */
export const manyMethodsRoute = (route: unknown): string | undefined => {
  if (typeof route !== 'string') return undefined;
  const parts = /^(\^?)(\((?:\?:)?[A-Za-z]+(?:\|[A-Za-z]+)*\)|[A-Za-z]+(?:\|[A-Za-z]+)*)\s+(\S.*)$/.exec(route.trim());
  if (!parts) return undefined;
  const methods = parts[2]!.replace(/^\((?:\?:)?|\)$/g, '').split('|');
  if (methods.length === 1 && !parts[1] && !parts[2]!.startsWith('(')) return undefined;
  const path = parts[3]!.replace(/^\.[+*](?=\/)/, '');
  const anchored = parts[1] && !path.startsWith('^') ? `^${path}` : path;
  const each = methods.map((m) => JSON.stringify(`${m.toUpperCase()} ${anchored}`));
  return `the mock route ${JSON.stringify(route)} would match nothing: a rule names one method before its path. Write ${each.length > 1 ? `one mock per method (${each.join(', ')}), or ${JSON.stringify(anchored)} alone for any method` : each[0]}`;
};

/**
 * Why a mock's `times` is refused: it counts the requests the rule answers, so 0 (or less, or a fraction) would let it
 * answer none and the request would go to the server without a word. Undefined when it is absent or a whole number from 1.
 */
export const mockTimesProblem = (times: unknown): string | undefined => {
  if (times === undefined || times === null) return undefined;
  // A value filled in at run time (`{{count}}`) is checked when the step runs.
  if (typeof times === 'string' && times.includes('{{')) return undefined;
  if (typeof times === 'number' && Number.isInteger(times) && times >= 1) return undefined;
  return `the mock's times is ${JSON.stringify(times)}: it counts the requests the rule answers, so it must be a whole number from 1. Leave times out for a rule that answers every matching request`;
};

const stepsOf = (list: unknown, file: string, section: string): Step[] => {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new Error(`${file}: ${section} is not a list`);
  return list.flatMap((item, i) => blockSteps(item, `${file}: ${section}[${i}]`));
};

// `# 3 A wrong PIN`, or `# 3b …`: a comment line that opens a numbered section of the steps.
const SECTION = /^\s*(\d+[a-z]?\s+\S.*?)\s*$/;

/** The section each step falls under, by the numbered comments before the steps, one entry per step as stepsOf lists them. */
export const sectionsOf = (body: string): (string | undefined)[] => {
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(body);
  } catch {
    return [];
  }
  const list = doc.get('steps', true);
  if (!isSeq(list)) return [];
  const sections: (string | undefined)[] = [];
  let current: string | undefined;
  for (const [i, item] of list.items.entries()) {
    // The comment above the first step belongs to the list, the others to the step they precede.
    const comment = [i === 0 ? list.commentBefore : undefined, (item as { commentBefore?: string | null }).commentBefore]
      .filter((c): c is string => typeof c === 'string')
      .join('\n');
    const opened = comment
      .split('\n')
      .map((line) => SECTION.exec(line)?.[1])
      .find((line) => line !== undefined);
    if (opened) current = opened;
    // An `on`/`do` block is one item here and as many steps as it holds.
    const inner = isMap(item) ? item.get('do', true) : undefined;
    const count = isMap(item) && item.has('do') ? (isSeq(inner) ? inner.items.length : 1) : 1;
    for (let n = 0; n < count; n++) sections.push(current);
  }
  return sections;
};

// An id names a folder or file under the run, so it can never be empty, `.`, `..` or start with a dot.
export const caseArtifactId = (id: string) => {
  const safe = id.replace(/[^\w.=-]+/g, '_');
  return safe === '' || safe.startsWith('.') ? `_${safe}` : safe;
};

export const parseCase = (text: string, file: string): Case => {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match)
    throw new Error(
      /^---\n/.test(text)
        ? `${file}: the frontmatter never ends (put a line with only --- after the id and title, before setup and steps)`
        : `${file}: no frontmatter (a case starts with --- and its id)`,
    );
  // YAML's own error names a line and column but no file, and one bad case stops the suite that reads them all.
  // Its line counts from the part it read, so the lines above that part are added; `above` is how many.
  const yaml = (text: string, above: number): Record<string, unknown> => {
    try {
      return (parse(text) ?? {}) as Record<string, unknown>;
    } catch (error) {
      const said = (error instanceof Error ? error.message : String(error)).replace(
        / at line (\d+), column/,
        (_, n) => ` at line ${Number(n) + above}, column`,
      );
      const quote = said.startsWith('Nested mappings are not allowed')
        ? '\na text with ": " in it needs quotes (title: "Deposit: the first one") or a block (description: |)'
        : '';
      throw new Error(`${file}: ${said.trimEnd()}${quote}`);
    }
  };
  const meta = yaml(match[1]!, 1);
  const body = yaml(match[2]!, match[1]!.split('\n').length + 2);
  const id = typeof meta.id === 'string' ? meta.id : file.replace(/^.*\//, '').replace(/\.md$/, '');
  return {
    file,
    id,
    title: typeof meta.title === 'string' ? meta.title : undefined,
    ...(meta.exclusive === true ? { exclusive: true as const } : {}),
    meta,
    setup: stepsOf(body.setup, file, 'setup'),
    steps: stepsOf(body.steps, file, 'steps'),
    teardown: stepsOf(body.teardown, file, 'teardown'),
    sections: sectionsOf(match[2]!),
    expected: typeof body.expected === 'string' ? body.expected.trim() : undefined,
  };
};

const variantsOf = (text: string): Record<string, unknown>[] => {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(text);
  let matrix: unknown;
  try {
    matrix = head ? ((parse(head[1]!) ?? {}) as Record<string, unknown>).matrix : undefined;
  } catch {
    // parseCase says it, with the file and its line.
    return [];
  }
  if (!matrix || typeof matrix !== 'object' || Array.isArray(matrix) || Object.keys(matrix).length === 0) return [];
  return Object.entries(matrix as Record<string, unknown>).reduce<Record<string, unknown>[]>(
    (combos, [key, values]) => combos.flatMap((combo) => (Array.isArray(values) ? values : [values]).map((v) => ({ ...combo, [key]: v }))),
    [{}],
  );
};

export const readCases = (file: string): Case[] => {
  const text = fs.readFileSync(file, 'utf8');
  const variants = variantsOf(text);
  if (variants.length === 0) return [parseCase(text, file)];
  // An input that is an object is named by its first plain value where that tells it apart, else by its place.
  const plain = (v: unknown) => (v && typeof v === 'object' ? Object.values(v).find((x) => typeof x === 'string' || typeof x === 'number') : v);
  const nameOf = (key: string, v: unknown): string => {
    if (!v || typeof v !== 'object') return String(v);
    const all = [...new Set(variants.map((o) => o[key]))];
    const name = plain(v);
    return name !== undefined && all.filter((o) => plain(o) === name).length === 1 ? String(name) : String(all.indexOf(v) + 1);
  };
  return variants.map((variant) => {
    const filled = text.replace(/\{\{\s*matrix\.([\w.-]+)\s*\}\}/g, (ref, key: string) => {
      const value = dig(variant, key);
      if (value === undefined) throw new Error(`${file}: ${ref} is not in its matrix`);
      if (value && typeof value === 'object') throw new Error(`${file}: ${ref} is an object (it holds ${Object.keys(value).join(', ')}): name one of them`);
      return String(value);
    });
    const c = parseCase(filled, file);
    return {
      ...c,
      id: `${c.id}[${Object.entries(variant)
        .map(([k, v]) => `${k}=${nameOf(k, v)}`)
        .join(',')}]`,
    };
  });
};

/**
 * Cases of different files under one id, said with the files; undefined when every id is one file's. A run, its
 * retry, the flake ledger and the frames are all keyed by id: two files under one could not be told apart.
 */
export const duplicateIds = (cases: Pick<Case, 'id' | 'file'>[]): string | undefined => {
  const files = new Map<string, Set<string>>();
  for (const c of cases) files.set(c.id, (files.get(c.id) ?? new Set()).add(c.file));
  const twice = [...files].filter(([, f]) => f.size > 1);
  if (twice.length === 0) return undefined;
  const listed = twice.map(([id, f]) => `${id} (${[...f].join(', ')})`).join('; ');
  return `case files share an id, so their results could not be told apart: ${listed}. Give each its own id (the frontmatter's id, else the file name)`;
};

/** For a path that reads nothing: what the answer holds where the path stops, by name only. */
export const pathHint = (json: unknown, dotted: string): string => {
  if (dotted.includes('*')) return '';
  const keys = dotted.split('.');
  let held = 0;
  while (held < keys.length && dig(json, keys.slice(0, held + 1).join('.')) !== undefined) held += 1;
  if (held === keys.length) return '';
  const at = held ? dig(json, keys.slice(0, held).join('.')) : json;
  const where = held ? keys.slice(0, held).join('.') : 'the answer';
  if (Array.isArray(at)) return ` (${where} is a list of ${at.length}, counted from 0)`;
  if (!at || typeof at !== 'object') return ` (${where} is ${at === null ? 'null' : `a ${typeof at}`})`;
  const names = Object.keys(at);
  return names.length ? ` (${where} has ${names.slice(0, 20).join(', ')}${names.length > 20 ? ', …' : ''})` : ` (${where} is empty)`;
};

/** `a.b.0.c` into a value; `a.*.b` collects b from every element of the list a. */
export const dig = (json: unknown, dotted: string): unknown => {
  const star = dotted.indexOf('.*.');
  if (star !== -1) {
    const list = dig(json, dotted.slice(0, star));
    return Array.isArray(list) ? list.map((item) => dig(item, dotted.slice(star + 3))) : undefined;
  }
  let current: unknown = json;
  for (const key of dotted.split('.')) {
    // `accounts.length`: how many a list (or a text) holds, as in JavaScript.
    if (key === 'length' && (Array.isArray(current) || typeof current === 'string')) current = current.length;
    else if (Array.isArray(current)) current = current[Number(key)];
    else if (current && typeof current === 'object') current = (current as Record<string, unknown>)[key];
    else return undefined;
  }
  return current;
};

/** `{{param.x}}` in a macro's step as the case passed it; anything else stays as written. */
export const fillParams = (value: unknown, given: Record<string, unknown>): unknown => {
  if (typeof value === 'string')
    return value.replace(/\{\{\s*param\.([\w.*-]+)\s*\}\}/g, (ref, at: string) => {
      const found = dig(given, at);
      return found === undefined || found === null ? ref : typeof found === 'object' ? JSON.stringify(found) : String(found);
    });
  if (Array.isArray(value)) return value.map((v) => fillParams(v, given));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillParams(v, given)]));
  return value;
};

/**
 * Steps with every macro opened into the steps it stands for, through macros that call macros, `{{param.*}}` filled with
 * what the caller passed. Every `do` block counts, whatever its `when`/`unless`/`on`: what a case may run, not what one run did;
 * the steps of such a block are marked `branch`.
 */
export const expandMacros = (steps: Step[], macros: Record<string, unknown[]> = {}, within: string[] = []): Step[] =>
  steps.flatMap((step) => {
    const body = macros[step.verb];
    if (!body || within.includes(step.verb)) return [step];
    const given = step.value && typeof step.value === 'object' && !Array.isArray(step.value) ? (step.value as Record<string, unknown>) : { value: step.value };
    // A block's `on` stays on its steps, joined with the macro step's own as blockSteps joins nested blocks.
    const open = (raw: unknown, outer?: string, branch = false): { raw: unknown; on?: string; branch: boolean }[] => {
      const entry = raw as Record<string, unknown> | null;
      if (!entry || typeof entry !== 'object' || !('do' in entry)) return [{ raw, on: outer, branch }];
      const on = typeof entry.on === 'string' ? (outer ? `${outer}&${entry.on}` : entry.on) : outer;
      const conditional = branch || 'when' in entry || 'unless' in entry || 'on' in entry;
      return (Array.isArray(entry.do) ? entry.do : [entry.do]).flatMap((d) => open(d, on, conditional));
    };
    const inner = body.flatMap((raw) => {
      return open(raw, step.on, !!step.branch).flatMap((item) => {
        try {
          const sub = stepOf(item.raw);
          const on = [item.on, sub.on].filter(Boolean).join('&');
          return [{ ...sub, value: fillParams(sub.value, given) as StepValue, ...(on ? { on } : {}), ...(item.branch ? { branch: true as const } : {}) }];
        } catch {
          return [];
        }
      });
    });
    return [step, ...expandMacros(inner, macros, [...within, step.verb])];
  });

export type Scope = Record<string, unknown>;

/** Where a seeded case keeps how far its random values have gone; no alias can be named this. */
const SEED = '~seed';

/**
 * With LYNKEUS_SEED set, a case's `{{random.*}}` values are the same on every run: two runs of it then show
 * the same names, which comparing their screens needs. Each case draws its own, so cases side by side differ.
 */
export const seeded = (scope: Scope, id: string, given?: string): void => {
  const seed = given ?? process.env.LYNKEUS_SEED;
  if (!seed || scope[SEED] !== undefined) return;
  let hash = 2166136261;
  for (const char of `${seed}\n${id}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  scope[SEED] = hash >>> 0;
};

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const random = (kind: string, scope: Scope): string | undefined => {
  const next = (): number => {
    if (typeof scope[SEED] !== 'number') return Math.random();
    // mulberry32
    const state = (scope[SEED] + 0x6d2b79f5) >>> 0;
    scope[SEED] = state;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // A name after the kind (`letters.title`) is one value for the whole case: typed in one step, checked in another.
  const [base, name] = kind.split(/\.(.+)/);
  const kept = name === undefined ? undefined : `~random.${kind}`;
  if (kept && typeof scope[kept] === 'string') return scope[kept] as string;
  let drawn: string | undefined;
  if (base === 'letters') drawn = Array.from({ length: 6 }, () => LETTERS[Math.floor(next() * 26)]).join('');
  else if (base === 'digits') drawn = Array.from({ length: 6 }, () => Math.floor(next() * 10)).join('');
  if (kept && drawn !== undefined) scope[kept] = drawn;
  return drawn;
};

/** Where a missing part is one level down (`p` holds `user.user_id`): what to write instead, or nothing. */
const deeperAt = (scope: Scope, name: string, keys: string[]): string => {
  const held = keys.length > 1 ? dig(scope[name], keys.slice(0, -1).join('.')) : scope[name];
  const last = keys.at(-1)!;
  if (!held || typeof held !== 'object' || Array.isArray(held)) return '';
  const under = Object.entries(held).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, last));
  if (under.length !== 1) return '';
  const inside = under[0]![0];
  return name === 'param' && keys.length === 2
    ? ` (its ${inside} has one: pass the macro that part, \`${keys[0]}: <alias>.${inside}\`)`
    : ` (its ${inside} has one: {{${[name, ...keys.slice(0, -1), inside, last].join('.')}}})`;
};

/**
 * Where a reference that came out empty ran out: the first part of its path that is null or missing, so `{{l.a.b.c}}`
 * says `l.a.b is null` (the step answered no `b` to read) rather than only that the whole is empty. A `false` or a `0`
 * is a value, never empty.
 */
const emptyAt = (scope: Scope, name: string, path: string): string => {
  if (!(name in scope) || path.includes('*')) return '';
  const keys = path.split('.');
  for (let i = 1; i <= keys.length; i++) {
    const at = dig(scope[name], keys.slice(0, i).join('.'));
    if (at === undefined || at === null) {
      return at === null
        ? `: ${[name, ...keys.slice(0, i)].join('.')} is null in what the step answered`
        : `: ${[name, ...keys.slice(0, i - 1)].join('.')} has no ${keys[i - 1]}${i === keys.length ? deeperAt(scope, name, keys) : ''}`;
    }
  }
  return '';
};

/**
 * `{{alias.path}}` from what earlier steps answered, `{{random.letters}}`, `{{env.NAME}}`. `{{alias}}` alone is the
 * whole answer; a name no step kept stays as written, since a command may use braces of its own (`{{end}}`).
 */
export const interpolate = <T>(value: T, scope: Scope): T => {
  if (typeof value === 'string') {
    const wholeAnswer = /^\{\{\s*([\w-]+)\s*\}\}$/.exec(value)?.[1];
    if (wholeAnswer !== undefined && wholeAnswer in scope) {
      const found = scope[wholeAnswer];
      if (found === undefined || found === null) throw new Error(`${value} is empty`);
      return found as T;
    }
    const whole = /^\{\{\s*([\w-]+)\.([\w.*-]+)\s*\}\}$/.exec(value);
    const lookup = (name: string, path: string): unknown => {
      if (name === 'random') return random(path, scope);
      if (name === 'env') return process.env[path];
      if (name === 'todo' && !(name in scope)) throw new Error('a recorded draft left this value to fill: write what the case should type here');
      if (!(name in scope)) throw new Error(`no alias '${name}' (add \`as: ${name}\` to the step that creates it)`);
      return dig(scope[name], path);
    };
    // A value that is one reference keeps its type; inside a sentence it is text.
    if (whole) {
      const found = lookup(whole[1]!, whole[2]!);
      if (found === undefined || found === null) throw new Error(`${value} is empty${emptyAt(scope, whole[1]!, whole[2]!)}`);
      return found as T;
    }
    return value.replace(/\{\{\s*([\w-]+)(?:\.([\w.*-]+))?\s*\}\}/g, (ref, name: string, path?: string) => {
      if (path === undefined && !(name in scope)) return ref;
      const found = path === undefined ? scope[name] : lookup(name, path);
      if (found === undefined || found === null) throw new Error(`${ref} is empty${path === undefined ? '' : emptyAt(scope, name, path)}`);
      return typeof found === 'object' ? JSON.stringify(found) : String(found);
    }) as T;
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, scope)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, scope)])) as T;
  return value;
};

export type Matcher = {
  equals?: unknown;
  near?: unknown;
  gte?: unknown;
  lte?: unknown;
  present?: boolean;
  absent?: boolean;
  includes?: unknown;
  matches?: string;
};

const MATCHERS = ['equals', 'near', 'gte', 'lte', 'present', 'absent', 'includes', 'matches'] as const;

export const matcherOf = (params: Record<string, unknown>): Matcher | undefined => {
  // `contains` is what app.see calls looking inside a text: here it is `includes`, so one word works in both.
  const given = 'contains' in params && !('includes' in params) ? { ...params, includes: params.contains } : params;
  const found = MATCHERS.filter((m) => m in given);
  return found.length ? (Object.fromEntries(found.map((m) => [m, given[m]])) as Matcher) : undefined;
};

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// An object is held by a record whose fields equal it, key by key (nested objects the same way): as text both would
// read "[object Object]", and any object would hold any other.
const holds = (v: unknown, want: unknown): boolean => {
  if (isRecord(want)) return isRecord(v) && Object.entries(want).every(([k, w]) => (isRecord(w) ? holds(v[k], w) : matches(v[k], { equals: w })));
  return (isRecord(v) || Array.isArray(v) ? JSON.stringify(v) : String(v ?? '')).includes(String(want));
};

/** Whether a value read from the backend is what the case said it would be. */
export const matches = (got: unknown, m: Matcher): boolean => {
  if ('equals' in m) {
    const a = num(got);
    const b = num(m.equals);
    return a !== undefined && b !== undefined ? a === b : String(got) === String(m.equals);
  }
  if ('near' in m) return num(got) !== undefined && num(m.near) !== undefined && Math.abs(num(got)! - num(m.near)!) <= 0.01;
  if ('gte' in m) return num(got) !== undefined && num(got)! >= (num(m.gte) ?? Number.NaN);
  if ('lte' in m) return num(got) !== undefined && num(got)! <= (num(m.lte) ?? Number.NaN);
  if ('present' in m) return m.present ? got !== undefined && got !== null : got === undefined || got === null;
  if ('absent' in m) return m.absent ? got === undefined || got === null : got !== undefined && got !== null;
  if ('includes' in m) return Array.isArray(got) ? got.some((v) => holds(v, m.includes)) : holds(got, m.includes);
  // A list or an object is matched as its JSON: as text it read "a,b" or "[object Object]".
  if ('matches' in m) return patternOf(m.matches!).test(got !== null && typeof got === 'object' ? JSON.stringify(got) : String(got ?? ''));
  return false;
};

/** A pattern as written, with the flags other languages write inside it: `(?i)paid` ignores case. */
const patternOf = (written: string): RegExp => {
  const inline = /^\(\?([ims]+)\)/.exec(written);
  return inline ? new RegExp(written.slice(inline[0].length), [...new Set(inline[1])].join('')) : new RegExp(written);
};

export const GALLERY_NEEDS =
  'gallery needs the file the next pick returns, or a cancel: app.gallery: { uri: "./fixtures/id.jpg" } or { cancel: true } (os gallery <file> or --cancel)';

const CONFIG_ONLY = ['nativeMocks', 'nativeViews', 'nativeHttp', 'macros', 'interruptions'];

/** A key of `cases` in lynkeus.config.json written in a case, where nothing reads it. */
export const configKeyProblem = (meta: Record<string, unknown>): string | undefined => {
  const found = CONFIG_ONLY.filter((k) => k in meta);
  return found.length
    ? `${found.join(', ')} in a case's frontmatter does nothing: a host starts with what cases.${found[0]} in lynkeus.config.json says, the same for every case. Write it there`
    : undefined;
};
