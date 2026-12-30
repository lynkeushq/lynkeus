/**
 * A change to a string table (an app's translations, its copy) reaches every screen that imports the table, which is
 * usually every screen. What it changes is a few strings: the screens that show them are the ones that name their
 * keys, and the cases that check them are the ones that name their text. This narrows such a change to those, and
 * keeps the whole import reach whenever it cannot tell.
 */
import type { ScreenGraph, SourcePath } from './types.js';

/** One string of a table: the table it sits in (its variable, or `default`), its key path and its text. */
export type StringEntry = { table: string; key: string[]; value: string };

/** A string a change added, removed or rewrote. */
export type StringChange = { key: string[]; before?: string; after?: string };

/** The strings added, removed or rewritten between two readings of a table. */
export const diffStringTables = (before: StringEntry[], after: StringEntry[]): StringChange[] => {
  const id = (e: StringEntry) => `${e.table}\u0000${e.key.join('\u0000')}`;
  const old = new Map(before.map((e) => [id(e), e]));
  const now = new Map(after.map((e) => [id(e), e]));
  const changes: StringChange[] = [];
  for (const [k, e] of now) {
    const was = old.get(k);
    if (was?.value !== e.value) changes.push({ key: e.key, ...(was ? { before: was.value } : {}), after: e.value });
  }
  for (const [k, e] of old) if (!now.has(k)) changes.push({ key: e.key, before: e.value });
  return changes;
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const BOUND = /\b(?:useTranslation|withTranslation|getFixedT)\(\s*(?:\[\s*)?(['"])([\w.:/-]+)\1|\bkeyPrefix\s*:\s*(['"])([\w.:/-]+)\3/g;

/** The namespaces and key prefixes a source binds for its `t` calls, each as key parts. */
const boundPrefixes = (source: string): string[][] => {
  if (!/useTranslation|withTranslation|getFixedT|keyPrefix/.test(source)) return [];
  const found = [...source.matchAll(BOUND)].map((m) => (m[2] ?? m[4])!.split(/[.:/]/).filter(Boolean));
  // A namespace and a key prefix in the same file read as one prefix too: `useTranslation('screens', { keyPrefix: 'profile' })`.
  const ns = [...source.matchAll(BOUND)].filter((m) => m[2]).map((m) => m[2]!.split(/[.:/]/));
  const kp = [...source.matchAll(BOUND)].filter((m) => m[4]).map((m) => m[4]!.split(/[.:/]/));
  for (const a of ns) for (const b of kp) found.push([...a, ...b]);
  return found.filter((p) => p.length > 0);
};

/**
 * Whether a source names a key: as a string (`t('a.b')`, `tx="a:b"`, a key path `'a/b'`), as a member chain
 * (`strings.a.b`), or as a key built from a literal prefix of it (`` t(`a.${x}`) ``, `'a.' + x`), which may be any key under it.
 */
export const namesKey = (source: string, key: string[]): boolean => {
  const parts = key.map(escapeRegex);
  const sep = '[.:/]';
  if (new RegExp(`(['"\`])${parts.join(sep)}\\1`).test(source)) return true;
  // A namespace or key prefix bound once for the file (`useTranslation('screens.profile')`, `withTranslation('ns')`,
  // `{ keyPrefix: 'profile' }`) and the rest of the key named alone: `t('changePin')`.
  for (const prefix of boundPrefixes(source)) {
    if (prefix.length >= key.length || prefix.some((p, i) => p !== key[i])) continue;
    if (new RegExp(`(['"\`])${parts.slice(prefix.length).join(sep)}\\1`).test(source)) return true;
  }
  if (new RegExp(`[\\w$\\])]\\??\\.${parts.join('\\??\\.')}(?![\\w$])`).test(source)) return true;
  for (let n = 1; n < parts.length; n++) {
    const prefix = parts.slice(0, n).join(sep);
    if (new RegExp(`\`${prefix}${sep}\\$\\{`).test(source) || new RegExp(`(['"])${prefix}${sep}\\1\\s*\\+`).test(source)) return true;
  }
  return false;
};

/** The files that import `file`, directly or through others, at any distance. */
const importersOf = (graph: Pick<ScreenGraph, 'files'>, file: SourcePath): Set<SourcePath> => {
  const importedBy = new Map<SourcePath, SourcePath[]>();
  for (const [f, facts] of Object.entries(graph.files))
    for (const target of [...facts.imports, ...(facts.barrels ?? [])]) importedBy.set(target, [...(importedBy.get(target) ?? []), f]);
  const seen = new Set<SourcePath>();
  const queue = [file];
  while (queue.length) {
    for (const next of importedBy.get(queue.shift()!) ?? []) {
      if (seen.has(next) || next === file) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
};

export type StringNarrowing = {
  /** The changed files to trace through imports instead: each narrowed table replaced by the files that name its changed keys. */
  files: SourcePath[];
  /**
   * The old and new text of every changed string, for the cases that check one. `otherTexts` are other keys' texts that
   * differ from it only in letter case, or hold it ("Payment sent. We'll update your loan" holds "Payment sent"): a case
   * naming one of them exactly names that key, not this one.
   */
  texts: { text: string; file: SourcePath; alsoShownBy?: string[]; otherTexts?: string[] }[];
  /** The files reached only because they show a changed string: their screens' cases count only if they name it. */
  showing: SourcePath[];
  /** testIDs on the elements that show a changed key, for the cases that find them by id. */
  ids: { id: string; file: SourcePath }[];
  /** Each string that changed, by its key, for a comment to say which one broke a case. */
  changes: { file: SourcePath; key: string; before?: string; after?: string }[];
  /** One line per string table: what it was narrowed to, or why it was not. */
  notes: string[];
};

export type StringSources = {
  /** The file as it is now, or undefined when it is gone. */
  now: (file: SourcePath) => string | undefined;
  /** The file at the base of the diff, or undefined when it is new. */
  before: (file: SourcePath) => string | undefined;
  /** The runtime's string table reader: the entries, why a file of tables cannot be read as one, or nothing for code. */
  table: (source: string, file: SourcePath) => Promise<StringEntry[] | { why: string } | undefined>;
};

const shown = (key: string[]) => key.join('.');

/**
 * A JSON file of strings (`assets/i18n/en.json`, nested or flat, lists of strings included) as a table; undefined for
 * any other JSON (a config with a number or a boolean in it), which is no string table.
 */
export const jsonStringTable = (source: string): StringEntry[] | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: StringEntry[] = [];
  const walk = (v: unknown, key: string[]): boolean => {
    if (typeof v === 'string') return out.push({ table: 'default', key, value: v }) > 0;
    if (Array.isArray(v)) return v.every((item, i) => walk(item, [...key, String(i)]));
    if (v && typeof v === 'object') return Object.entries(v).every(([k, item]) => walk(item, [...key, k]));
    return false;
  };
  return walk(value, []) && out.length > 0 ? out : undefined;
};

/** Where a JSON string table lies among a change's files: a translation, never a manifest or a tool's config. */
export const mayBeStringTableJson = (file: SourcePath): boolean =>
  file.endsWith('.json') &&
  !/(^|\/)(node_modules|\.lynkeus|ios|android|dist|build|coverage)\//.test(file) &&
  !/(^|\/)(package|package-lock|app|eas|tsconfig[\w.-]*|jsconfig|lynkeus\.config|google-services|\.?eslintrc|\.?babelrc|biome|renovate|lerna|nx|turbo|vercel|firebase)\.json$/.test(
    file,
  );

/**
 * The texts an ICU message can show: each arm of a plural, select or selectordinal, `#` as the number, nested ones
 * expanded too (`{count} {count, plural, one {item} other {items}}` shows "{count} item" and "{count} items").
 * The message itself when it has none; at most 32.
 */
export const icuVariants = (message: string): string[] => {
  const open = /\{\s*([\w.]+)\s*,\s*(plural|selectordinal|select)\s*,/.exec(message);
  if (!open) return [message];
  let depth = 0;
  let end = -1;
  for (let i = open.index; i < message.length; i++) {
    if (message[i] === '{') depth++;
    else if (message[i] === '}' && --depth === 0) {
      end = i;
      break;
    }
  }
  if (end < 0) return [message];
  const body = message.slice(open.index + open[0].length, end);
  const arms: string[] = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '{') continue;
    let d = 0;
    let j = i;
    for (; j < body.length; j++) {
      if (body[j] === '{') d++;
      else if (body[j] === '}' && --d === 0) break;
    }
    arms.push(body.slice(i + 1, j));
    i = j;
  }
  const head = message.slice(0, open.index);
  const tail = message.slice(end + 1);
  const number = open[2] === 'select' ? undefined : `{${open[1]}}`;
  const out = new Set<string>();
  for (const arm of arms.length ? arms : ['']) {
    for (const v of icuVariants(`${head}${number ? arm.replace(/#/g, number) : arm}${tail}`)) {
      out.add(v);
      if (out.size >= 32) return [...out];
    }
  }
  return [...out];
};

/** The testIDs written in the elements that name a changed key: from the `<` before the name to the next one. */
const idsBeside = (source: string, changes: StringChange[]): string[] => {
  const out = new Set<string>();
  const prefixes = boundPrefixes(source);
  for (const { key } of changes) {
    const parts = key.map(escapeRegex);
    // Under a namespace the file binds, the rest of the key is named alone: `t('withdraw')`, as `namesKey` reads it.
    const bound = prefixes
      .filter((prefix) => prefix.length < key.length && prefix.every((p, i) => p === key[i]))
      .map((prefix) => `(['"\`])${parts.slice(prefix.length).join('[.:/]')}\\1`);
    const names = [`['"\`.]${parts.join('[.:/]')}(?![\\w$])`, ...bound];
    for (const hit of names.flatMap((name) => [...source.matchAll(new RegExp(name, 'g'))])) {
      const start = source.lastIndexOf('<', hit.index);
      const next = source.indexOf('<', hit.index);
      const element = source.slice(Math.max(start, 0), next < 0 ? source.length : next);
      for (const [, id] of element.matchAll(/testID=["']([\w.:-]+)["']/g)) out.add(id!);
    }
  }
  return [...out];
};

/** Narrows each changed string table to the files that name its changed keys; any other changed file stays as it is. */
export const narrowStringTables = async (
  changed: SourcePath[],
  graph: Pick<ScreenGraph, 'files' | 'screens'>,
  read: StringSources,
): Promise<StringNarrowing> => {
  const screenFiles = new Set(Object.values(graph.screens).map((s) => s.file));
  const files = new Set<SourcePath>();
  const texts: StringNarrowing['texts'] = [];
  const notes: string[] = [];
  const showing = new Set<SourcePath>();
  const ids: StringNarrowing['ids'] = [];
  const strings: StringNarrowing['changes'] = [];
  const contents = new Map<SourcePath, string | undefined>();
  const contentOf = (f: SourcePath) => {
    if (!contents.has(f)) contents.set(f, read.now(f));
    return contents.get(f);
  };
  for (const file of changed) {
    const now = screenFiles.has(file) ? undefined : contentOf(file);
    const was = now === undefined ? undefined : read.before(file);
    const table = (source: string) => (file.endsWith('.json') ? Promise.resolve(jsonStringTable(source)) : read.table(source, file));
    const read_ = now === undefined || was === undefined || was === now ? undefined : await table(now);
    // A file of string tables with one leaf that is not a string counts whole, and says so instead of going quiet.
    if (read_ && 'why' in read_) {
      files.add(file);
      notes.push(`${file}: not read as a string table (${read_.why}), so every importer counts`);
      continue;
    }
    const after = read_;
    if (!after) {
      files.add(file);
      continue;
    }
    const was_ = await table(was!);
    const before = was_ && !('why' in was_) ? was_ : undefined;
    if (!before) {
      files.add(file);
      notes.push(`${file}: a string table now, but not at the base, so every importer counts`);
      continue;
    }
    const changes = diffStringTables(before, after);
    strings.push(...changes.map((c) => ({ file, key: shown(c.key), before: c.before, after: c.after })));
    if (!changes.length) {
      notes.push(`${file}: a string table, and none of its strings changed`);
      continue;
    }
    // A JSON table is read by key at runtime (i18n), so no file imports it: any file of the app may show its strings.
    const json = file.endsWith('.json');
    const importers = json ? Object.keys(graph.files) : [...importersOf(graph, file)];
    const users = new Set<SourcePath>();
    const changedKeys = new Set(changes.map((c) => shown(c.key)));
    const naming_ = (key: string[]) =>
      importers.filter((f) => {
        const source = contentOf(f);
        return !!source?.includes(key[0]!) && namesKey(source, key);
      });
    // Another key of the same table (one locale) holding the same text: a case checking that text still finds it where
    // that key is named in a file that also shows the changed key (the screen), else in any file when no file shows it.
    const alsoShown = (text: string): string[] | undefined => {
      const others = after.filter((e) => e.value === text && !changedKeys.has(shown(e.key)));
      const found = others.flatMap((e) => {
        const files = naming_(e.key);
        return files.length && (!users.size || files.some((f) => users.has(f))) ? [shown(e.key)] : [];
      });
      return found.length ? found : undefined;
    };
    // Another key's text a step may be mistaken over (`otherTexts` above), named in the app.
    const otherTexts = (text: string): string[] | undefined => {
      const others = [
        ...new Set(
          after
            .filter(
              (e) =>
                e.value !== text &&
                (normalize(e.value) === normalize(text) || holdsInOrder(squash(e.value), [{ text: squash(text), afterNumber: false }])) &&
                !changedKeys.has(shown(e.key)) &&
                naming_(e.key).length > 0,
            )
            .map((e) => e.value),
        ),
      ];
      return others.length ? others : undefined;
    };
    const pushTexts = () => {
      for (const c of changes)
        for (const t of [c.before, c.after]) {
          if (!t?.trim()) continue;
          const also = alsoShown(t);
          const others = otherTexts(t);
          texts.push({ text: t, file, ...(also ? { alsoShownBy: also } : {}), ...(others ? { otherTexts: others } : {}) });
        }
    };
    let unnamed: StringChange | undefined;
    for (const change of changes) {
      const naming = importers.filter((f) => {
        const source = contentOf(f);
        // Every form a key is named in holds its first part: a cheap test before the regular expressions, for a JSON
        // table checked against every file of the app.
        return !!source?.includes(change.key[0]!) && namesKey(source, change.key);
      });
      for (const f of naming) users.add(f);
      // A string no file names by its key may still be shown (a key built at runtime, a prefix bound elsewhere); one only added is shown nowhere yet.
      if (!naming.length && change.before !== undefined) unnamed ??= change;
    }
    if (unnamed && json) {
      pushTexts();
      notes.push(
        `${file}: a string table, and no file names \`${shown(unnamed.key)}\` by its whole key, nor by the rest of it under a namespace it binds: only the cases naming an old or new text of it count`,
      );
      continue;
    }
    if (unnamed) {
      files.add(file);
      notes.push(
        `${file}: a string table, but no file names \`${shown(unnamed.key)}\` by its whole key, nor by the rest of it under a namespace it binds, so every importer counts`,
      );
      continue;
    }
    for (const f of users) {
      files.add(f);
      if (!changed.includes(f)) showing.add(f);
      for (const id of idsBeside(contentOf(f) ?? '', changes)) ids.push({ id, file: f });
    }
    pushTexts();
    const keys = changes.map((c) => shown(c.key));
    notes.push(
      `${file}: only strings changed (${keys.slice(0, 3).join(', ')}${keys.length > 3 ? `, ${keys.length - 3} more` : ''}), shown by ${users.size} file(s): it reaches the cases whose steps name an old or new text, or a testID on the element showing it, not every case on those screens`,
    );
  }
  return { files: [...files], texts, showing: [...showing], ids, changes: strings, notes };
};

const squash = (t: string) => t.normalize('NFKC').replace(/\s+/g, ' ').trim();
const normalize = (t: string) => squash(t).toLowerCase();
const PLACEHOLDER = /\{\{[^}]*\}\}|%\{[^}]*\}|\{[\w.]+\}|%[sd@]/;
// A placeholder a number fills, by its format (`{{x, currency}}`, `%d`) or its name.
const NUMBER_PLACEHOLDER = /,\s*(?:currency|number|percent)|%d|amount|price|total|count|balance|percent|quantity/i;

const stringsIn = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(stringsIn)
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(stringsIn)
        : [];

/**
 * Whether a string a step names checks the text: `app.see: Community` checks "Community", and a step's string that
 * holds the text checks it where the screen shows it inside a longer one ("Welcome back, Ana" holds "Welcome back,
 * {{name}}"). Part of a text ("community" in "Meet the community") checks it only where the step asks for part of
 * one (`contains: true`), as the runner compares whole texts otherwise. Placeholders (`{{name}}`, `%{n}`) split a text
 * into the parts a screen shows as written.
 */
export const mentionsText = (stepString: string, text: string, partial = false): boolean =>
  icuVariants(text).some((variant) => mentionsPlain(stepString, variant, partial));

const mentionsPlain = (stepString: string, text: string, partial: boolean): boolean => {
  const s = normalize(stepString.replace(/^["']|["']$/g, ''));
  if (s.length < 2) return false;
  const parts = normalize(text)
    .split(PLACEHOLDER)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  // Inside a longer string a screen shows the text as written, all of it: "You first need to add funds" shows no "Add
  // funds", nor does "Rewards rules" show "Rewards {{apy}}% annual".
  const written = squash(text);
  const between = written.match(new RegExp(PLACEHOLDER, 'g')) ?? [];
  const asWritten: { text: string; afterNumber: boolean }[] = [];
  let afterNumber = false;
  written.split(PLACEHOLDER).forEach((p, i) => {
    if (i > 0 && NUMBER_PLACEHOLDER.test(between[i - 1]!)) afterNumber = true;
    if (p.trim().length < 2) return;
    asWritten.push({ text: p.trim(), afterNumber });
    afterNumber = false;
  });
  return (
    parts.some((p) => p === s || (partial && s.length >= 4 && p.includes(s))) ||
    (asWritten.some((p) => p.text.length >= 4) && holdsInOrder(squash(stepString), asWritten))
  );
};

/**
 * Whether each of `texts` stands in `string` as whole words, one after the other: "Free" is in "Free of charge", not in
 * "Freeze card". Where a number goes between two of them, a number (or a step's own `{{…}}`) has to be there: "Send only
 * coins via" is no "Send {{amount, currency}} via".
 */
const holdsInOrder = (string: string, texts: { text: string; afterNumber: boolean }[]): boolean => {
  const letter = /[\p{L}\p{N}]/u;
  let from = 0;
  for (const { text, afterNumber } of texts) {
    let at = string.indexOf(text, from);
    const inside = (i: number) => {
      const [before, after] = [string[i - 1] ?? '', string[i + text.length] ?? ''];
      return (letter.test(before) && letter.test(text[0]!)) || (letter.test(after) && letter.test(text.at(-1)!));
    };
    while (at >= 0 && inside(at)) at = string.indexOf(text, at + 1);
    if (at < 0 || (afterNumber && from > 0 && !/\d|\{\{/.test(string.slice(from, at)))) return false;
    from = at + text.length;
  }
  return true;
};

// The steps whose strings are texts they look for on screen. Other `app.*` steps carry data the app is handed (a push's
// `title`, a mock's body, what `app.type` types, an event's payload): "Reward" as a push title checks no "Rewards earned".
const LOOKS_FOR_TEXT = new Set(['app.see', 'app.wait', 'app.press', 'app.swipe']);
// What a step that looks for a text also takes and is no text on screen: a request it waits for, a status, a platform.
const NOT_TEXT_KEYS = new Set(['request', 'status', 'on', 'timeoutMs']);

/** The strings a step looks for on screen, and whether it asks for part of a text (`contains: true`). */
const checkedStrings = (verb: string, value: unknown): { strings: string[]; partial: boolean } => {
  const fields = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  const partial = fields?.contains === true;
  if (verb === 'app.type') return { strings: fields ? stringsIn(fields.target) : [], partial };
  if (!LOOKS_FOR_TEXT.has(verb)) return { strings: [], partial };
  const kept = fields ? Object.fromEntries(Object.entries(fields).filter(([k]) => !NOT_TEXT_KEYS.has(k))) : value;
  return { strings: stringsIn(kept), partial };
};

/** The strings the steps of a macro look for on screen, through `do` blocks and macros it calls. */
const macroChecks = (body: unknown[], macros: Record<string, unknown[]>, seen: Set<string>): { string: string; partial: boolean }[] =>
  body.flatMap((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const entry = raw as Record<string, unknown>;
    if ('do' in entry) return macroChecks(Array.isArray(entry.do) ? entry.do : [entry.do], macros, seen);
    return Object.entries(entry).flatMap(([verb, value]) => {
      if (macros[verb]) {
        if (seen.has(verb)) return [];
        // A macro's arguments may be the text it looks for (`app.openTab: Community` into `app.see: "{{param.value}}"`).
        return [...stringsIn(value).map((string) => ({ string, partial: true })), ...macroChecks(macros[verb], macros, new Set([...seen, verb]))];
      }
      const { strings, partial } = checkedStrings(verb, value);
      return strings.map((string) => ({ string, partial }));
    });
  });

/**
 * The cases a step of which names one of `texts`, with the first text it names and the step that names it. Only the
 * steps that drive the app (`app.*`) and the macros a case calls name a text on screen: a fixture's arguments
 * (`create_card: { card_type: virtual }`) are data for the backend, and "virtual" in them is no check of "Virtual account".
 */
export const casesNamingText = <C extends { id: string; file: string; setup: { verb?: string; value: unknown }[]; steps: { verb?: string; value: unknown }[] }>(
  cases: C[],
  texts: StringNarrowing['texts'],
  macros: Record<string, unknown[]> = {},
  routes: ReadonlySet<string> = new Set(),
): { case: C; text: string; file: SourcePath; step: string; named: string; at: number; alsoShownBy?: string[] }[] => {
  const out: { case: C; text: string; file: SourcePath; step: string; named: string; at: number; alsoShownBy?: string[] }[] = [];
  // A route the app has (`app.wait: Orders`) or a testID is not a text on screen: "Orders" is no check of "Orders are
  // unavailable", or a changed title would reach every case that waits for the Orders route.
  const shown = (s: string) => !routes.has(s) && !s.startsWith('route:') && !s.startsWith('#');
  for (const c of cases) {
    // The text a macro names counts for the case that calls it.
    const named = [...c.setup, ...c.steps].flatMap((s, at) => {
      if (s.verb === undefined) return [];
      const body = macros[s.verb];
      const checked = checkedStrings(s.verb, s.value);
      const found = body
        ? [...stringsIn(s.value).map((string) => ({ string, partial: true })), ...macroChecks(body, macros, new Set([s.verb]))]
        : s.verb.startsWith('app.')
          ? checked.strings.map((string) => ({ string, partial: checked.partial }))
          : [];
      return found.filter(({ string }) => shown(string)).map(({ string, partial }) => ({ string, partial, step: s.verb!, at }));
    });
    // A string written exactly as another key's text checks that key.
    const twinOf = (t: (typeof texts)[number], string: string) => !!t.otherTexts?.includes(string.replace(/^["']|["']$/g, '').trim());
    const exact = texts
      .map((t) => ({ t, by: named.find(({ string }) => !twinOf(t, string) && icuVariants(t.text).some((v) => normalize(string) === normalize(v))) }))
      .find((h) => h.by);
    const hit =
      exact ??
      texts.map((t) => ({ t, by: named.find(({ string, partial }) => !twinOf(t, string) && mentionsText(string, t.text, partial)) })).find((h) => h.by);
    if (hit?.by)
      out.push({
        case: c,
        text: hit.t.text,
        file: hit.t.file,
        step: hit.by.step,
        named: hit.by.string,
        at: hit.by.at,
        ...(hit.t.alsoShownBy ? { alsoShownBy: hit.t.alsoShownBy } : {}),
      });
  }
  return out;
};
