import fs from 'node:fs';
import path from 'node:path';

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
// Folders that hold no source the bundle draws from: native projects, builds, tests.
const SKIP = new Set(['node_modules', 'ios', 'android', 'build', 'dist', 'coverage', '__tests__', '__mocks__', 'e2e']);
const MAX_FILES = 20_000;
const DEV = /\b__DEV__\b/;

const sourcesUnder = (root: string): string[] => {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_FILES || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(full);
      } else if (CODE.test(e.name) && !TEST.test(e.name)) out.push(full);
    }
  };
  walk(root);
  return out;
};

const lineOf = (text: string, at: number): number => text.slice(0, at).split('\n').length;

type Region = { name?: string; from: number; to: number; text: string };

// A file's top-level declarations, each with what follows it up to the next: where a check and what it guards meet.
const regionsOf = (text: string): Region[] => {
  const starts = [...text.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)];
  const marks = [{ index: 0, name: undefined as string | undefined }, ...starts.map((m) => ({ index: m.index, name: m[1] }))];
  return marks.map((m, i) => {
    const to = marks[i + 1]?.index ?? text.length;
    return { name: m.name, from: m.index, to, text: text.slice(m.index, to) };
  });
};

type Gate = { line: number; env: string[] };

// The build-time values a gate also accepts (`__DEV__ || process.env.TEST_BUILD === '1'`), as NAME=value, so a release
// bundle can be made with them through build.env.
const buildValues = (gate: string): string[] => [
  ...new Set(
    [...gate.matchAll(/process\.env(?:\.([A-Za-z_]\w*)|\[['"]([A-Za-z_]\w*)['"]\])(?:\s*===?\s*['"]([^'"]*)['"])?/g)]
      .filter((m) => (m[1] ?? m[2]) !== 'NODE_ENV')
      .map((m) => `${m[1] ?? m[2]}=${m[3] ?? '1'}`),
  ),
];

const mentions = (text: string, name: string) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);

/**
 * The line of a `__DEV__` check that guards what `uses` finds: in the same top-level declaration, or in one (a
 * function such as `isSandboxActive`) the declaration that uses it calls.
 */
const guardLine = (text: string, uses: (r: Region) => boolean): Gate | undefined => {
  const regions = regionsOf(text);
  const checks = regions.filter((r) => DEV.test(r.text));
  if (!checks.length) return undefined;
  for (const r of regions.filter(uses)) {
    const gate = checks.find((c) => c === r || (c.name !== undefined && mentions(r.text, c.name)));
    if (gate) return { line: lineOf(text, gate.from + DEV.exec(gate.text)!.index), env: buildValues(gate.text) };
  }
  return undefined;
};

// The names a file imports from `file` (`import a, { b, c as d } from './file'`), when one of its imports is that file.
const importedFrom = (from: string, text: string, file: string): string[] => {
  const target = file.replace(CODE, '');
  const folder = path.basename(target) === 'index' ? path.dirname(target) : undefined;
  const names: string[] = [];
  for (const m of text.matchAll(/\bimport\s+(?!type\b)([^'";]+?)\s+from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const named = path.resolve(path.dirname(from), m[2]!).replace(CODE, '');
    if (named !== target && named !== folder) continue;
    const clause = m[1]!;
    const lone = /^([A-Za-z_$][\w$]*)/.exec(clause)?.[1];
    if (lone) names.push(lone);
    for (const part of /\{([^}]*)\}/.exec(clause)?.[1]?.split(',') ?? []) {
      const alias = part
        .replace(/^\s*type\s+/, '')
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (alias && /^[A-Za-z_$][\w$]*$/.test(alias)) names.push(alias);
    }
  }
  return names;
};

/**
 * Where a control a release bundle never drew is drawn only behind `__DEV__`: the code around its testID checks
 * `__DEV__`, or a file that imports it uses it where it checks `__DEV__` (directly, or through a function of its own
 * that does). FastSim runs a release bundle (`__DEV__` false), headless runs with it true, so such a control passes on
 * one and is never there on the other. Undefined when the source says nothing of it (a testID built at run time, a
 * gate further away).
 */
export const devOnlyNote = (appRoot: string, testId: string): string | undefined => devOnlyGate(appRoot, testId)?.where;

const devOnlyGate = (appRoot: string, testId: string): { where: string; env: string[] } | undefined => {
  const quoted = [`'${testId}'`, `"${testId}"`, `\`${testId}\``];
  const files = sourcesUnder(appRoot);
  const texts = new Map<string, string>();
  const read = (file: string): string => {
    let text = texts.get(file);
    if (text === undefined) {
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        text = '';
      }
      texts.set(file, text);
    }
    return text;
  };
  const holders = files.filter((f) => quoted.some((q) => read(f).includes(q)));
  const rel = (f: string) => path.relative(appRoot, f);
  for (const holder of holders) {
    const gate = guardLine(read(holder), (r) => quoted.some((q) => r.text.includes(q)));
    if (gate) return { where: `#${testId} is drawn in ${rel(holder)} under a __DEV__ check (line ${gate.line})`, env: gate.env };
  }
  for (const holder of holders)
    for (const file of files) {
      if (file === holder || !DEV.test(read(file))) continue;
      const names = importedFrom(file, read(file), holder);
      const gate = names.length ? guardLine(read(file), (r) => names.some((n) => mentions(r.text, n))) : undefined;
      if (gate) return { where: `#${testId} is drawn in ${rel(holder)}, which ${rel(file)} uses under a __DEV__ check (line ${gate.line})`, env: gate.env };
    }
  return undefined;
};

/** The reason a FastSim failure at a control it never saw gives, when the control is drawn only behind `__DEV__`. */
export const devOnlyReason = (appRoot: string, failure: string): string | undefined => {
  if (!/never in the tree|^No element matches/m.test(failure)) return undefined;
  const testId = /\{"testId":"([^"]+)"/.exec(failure)?.[1];
  const gate = testId ? devOnlyGate(appRoot, testId) : undefined;
  if (gate?.env.length) {
    const values = gate.env
      .map((v) => v.split('='))
      .map(([name, value]) => `"${name}": "${value}"`)
      .join(', ');
    return `${gate.where}, which also accepts ${gate.env.join(', ')} from the bundle's environment: Lynkeus FastSim runs a release bundle, where __DEV__ is false, so set it in lynkeus.config.json (build: { env: { ${values} } }) and run again; Lynkeus bundles the app again with it`;
  }
  const where = gate?.where;
  return where
    ? `${where}: Lynkeus FastSim runs a release bundle, where __DEV__ is false, and headless runs the app with it true. If the control is there only in a development build, keep the case to headless (targets: [headless]), or let the app show it outside __DEV__ (a setting, an environment value)`
    : undefined;
};
