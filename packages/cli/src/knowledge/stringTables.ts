/**
 * A change to a string table (an app's translations, its copy) reaches every screen that imports the table, which is
 * usually every screen. What it changes is a few strings: the screens that show them are the ones that name their
 * keys, and the cases that check them are the ones that name their text. This narrows such a change to those, and
 * keeps the whole import reach whenever it cannot tell.
 */
import { stringsOf } from './identifiers.js';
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

/**
 * Whether a source names a key: as a string (`t('a.b')`, `tx="a:b"`, a key path `'a/b'`), as a member chain
 * (`strings.a.b`), or as a key built from a literal prefix of it (`` t(`a.${x}`) ``, `'a.' + x`), which may be any key under it.
 */
export const namesKey = (source: string, key: string[]): boolean => {
  const parts = key.map(escapeRegex);
  const sep = '[.:/]';
  if (new RegExp(`(['"\`])${parts.join(sep)}\\1`).test(source)) return true;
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
  /** The old and new text of every changed string, for the cases that check one. */
  texts: { text: string; file: SourcePath }[];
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

/** The testIDs written in the elements that name a changed key: from the `<` before the name to the next one. */
const idsBeside = (source: string, changes: StringChange[]): string[] => {
  const out = new Set<string>();
  for (const { key } of changes) {
    const name = new RegExp(`['"\`.]${key.map(escapeRegex).join('[.:/]')}(?![\\w$])`, 'g');
    for (const hit of source.matchAll(name)) {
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
    const read_ = now === undefined || was === undefined || was === now ? undefined : await read.table(now, file);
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
    const was_ = await read.table(was!, file);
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
    const importers = [...importersOf(graph, file)];
    const users = new Set<SourcePath>();
    let unnamed: StringChange | undefined;
    for (const change of changes) {
      const naming = importers.filter((f) => {
        const source = contentOf(f);
        return source !== undefined && namesKey(source, change.key);
      });
      for (const f of naming) users.add(f);
      // A string no file names by its key may still be shown (a key built at runtime, a prefix bound elsewhere); one only added is shown nowhere yet.
      if (!naming.length && change.before !== undefined) unnamed ??= change;
    }
    if (unnamed) {
      files.add(file);
      notes.push(`${file}: a string table, but no file names \`${shown(unnamed.key)}\` by its whole key, so every importer counts`);
      continue;
    }
    for (const f of users) {
      files.add(f);
      if (!changed.includes(f)) showing.add(f);
      for (const id of idsBeside(contentOf(f) ?? '', changes)) ids.push({ id, file: f });
    }
    for (const c of changes) for (const t of [c.before, c.after]) if (t?.trim()) texts.push({ text: t, file });
    const keys = changes.map((c) => shown(c.key));
    notes.push(
      `${file}: only strings changed (${keys.slice(0, 3).join(', ')}${keys.length > 3 ? `, ${keys.length - 3} more` : ''}), shown by ${users.size} file(s): it reaches the cases whose steps name an old or new text, or a testID on the element showing it, not every case on those screens`,
    );
  }
  return { files: [...files], texts, showing: [...showing], ids, changes: strings, notes };
};

const normalize = (t: string) => t.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

const stringsIn = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(stringsIn)
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(stringsIn)
        : [];

/**
 * Whether a string a step names is that text or part of it: `app.see: Community` checks "Community", and so may a
 * step naming "community" when the text is "Meet the community". Placeholders (`{{name}}`, `%{n}`) split a text into the parts a screen shows as written.
 */
export const mentionsText = (stepString: string, text: string): boolean => {
  const s = normalize(stepString.replace(/^["']|["']$/g, ''));
  if (s.length < 2) return false;
  const parts = normalize(text)
    .split(/\{\{[^}]*\}\}|%\{[^}]*\}|\{[\w.]+\}|%[sd@]/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  return parts.some((p) => p === s || (s.length >= 4 && p.includes(s)) || (p.length >= 4 && s.includes(p)));
};

/** The cases a step of which names one of `texts`, with the first text it names. */
export const casesNamingText = <C extends { id: string; file: string; setup: { verb?: string; value: unknown }[]; steps: { verb?: string; value: unknown }[] }>(
  cases: C[],
  texts: StringNarrowing['texts'],
  macros: Record<string, unknown[]> = {},
  routes: ReadonlySet<string> = new Set(),
): { case: C; text: string; file: SourcePath }[] => {
  const out: { case: C; text: string; file: SourcePath }[] = [];
  // A route the app has (`app.wait: Books`) or a testID is not a text on screen: "Books" is no check of "Books are
  // unavailable" (trial run 31: a changed title reached every case that waited for the Books route).
  const shown = (s: string) => !routes.has(s) && !s.startsWith('route:') && !s.startsWith('#');
  for (const c of cases) {
    // The text a macro names counts for the case that calls it.
    const strings = [...c.setup, ...c.steps]
      .flatMap((s) => [...stringsIn(s.value), ...(s.verb && macros[s.verb] ? stringsOf(macros[s.verb], macros, new Set([s.verb])) : [])])
      .filter(shown);
    const hit = texts.find((t) => strings.some((s) => normalize(s) === normalize(t.text))) ?? texts.find((t) => strings.some((s) => mentionsText(s, t.text)));
    if (hit) out.push({ case: c, ...hit });
  }
  return out;
};
