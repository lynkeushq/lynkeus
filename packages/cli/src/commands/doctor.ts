/**
 * Which native modules the app's source references that nothing mocks yet:
 * "a crash deep in a React stack" turned into "these modules need a mock",
 * statically, without a simulator or a host.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { ownNativeConstantsNote } from '../cases/nativeValues.js';
import { packageName } from '../config.js';
import { describeShadow, nativeMockShadows } from './appEnv.js';

// What lynkeus-headless mocks, read out of the installed package when there is one (importing it would pull in
// React Native); this copy is only right for the version it shipped with.
const AUTO_MOCKED = [
  'react-native-mmkv',
  'react-native-keychain',
  'react-native-device-info',
  'react-native-safe-area-context',
  'react-native-localize',
  '@react-native-async-storage/async-storage',
  'react-native-worklets',
  'react-native-pager-view',
  'react-native-webview',
];

// Native modules React Native's own jest preset already provides.
const PRESET_PROVIDED = new Set([
  'SettingsManager',
  'DeviceInfo',
  'PlatformConstants',
  'I18nManager',
  'StatusBarManager',
  'Appearance',
  'DevSettings',
  'SourceCode',
  'Timing',
  'UIManager',
  'ImageLoader',
  'KeyboardObserver',
  'LinkingManager',
  'NativeAnimatedModule',
  'NativeUnimoduleProxy',
]);

type NativeRef = { name: string; file: string; line: number; how: string };

const SCAN_DIRS = ['app', 'src', 'modules', 'components', 'screens'];
const SKIP = new Set(['node_modules', '.git', 'ios', 'android', 'lib', 'build', '.lynkeus', '__tests__', '__mocks__']);
const CODE = /\.[cm]?[jt]sx?$/;
// A unit test's native module is its own mock's business, not the app's.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

const walk = (dir: string, out: string[]): void => {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(full, out);
    } else if (CODE.test(e.name) && !TEST_FILE.test(e.name)) {
      out.push(full);
    }
  }
};

const PATTERNS: { re: RegExp; how: string }[] = [
  { re: /NativeModules\.(\w+)/g, how: 'NativeModules' },
  { re: /TurboModuleRegistry\.get(?:Enforcing)?\(\s*['"]([^'"]+)['"]/g, how: 'TurboModuleRegistry' },
  { re: /requireNativeComponent\s*(?:<[^>]*>)?\(\s*['"]([^'"]+)['"]/g, how: 'requireNativeComponent' },
  { re: /codegenNativeComponent\s*<[^>]*>\(\s*['"]([^'"]+)['"]/g, how: 'codegenNativeComponent' },
];

/**
 * The text with its comments blanked, lines kept where they were: a mock or a native module named in a comment
 * (the generated entry shows `jest.mock('some-native-package', …)` as an example) is neither. Only comments that
 * own their line are taken, so a `//` inside a string (a URL) stays.
 */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '');

const scanNativeRefs = (root: string): NativeRef[] => {
  const files: string[] = [];
  for (const d of SCAN_DIRS) walk(path.join(root, d), files);
  const seen = new Map<string, NativeRef>();
  for (const file of files) {
    let text: string;
    try {
      text = withoutComments(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    for (const { re, how } of PATTERNS) {
      for (const m of text.matchAll(re)) {
        const name = m[1]!;
        if (PRESET_PROVIDED.has(name) || seen.has(name)) continue;
        const line = text.slice(0, m.index).split('\n').length;
        seen.set(name, { name, file: path.relative(root, file), line, how });
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
};

const entryMocks = (root: string, entry: string): { specs: Set<string>; files: Set<string>; network?: string } => {
  const specs = new Set<string>();
  const files = new Set<string>();
  const entryPath = path.join(root, entry);
  let text = '';
  try {
    text = withoutComments(fs.readFileSync(entryPath, 'utf8'));
  } catch {
    return { specs, files };
  }
  const dir = path.dirname(entryPath);
  const jestMock = /jest\.(?:do)?mock\(\s*['"]([^'"]+)['"]/g;
  for (const m of text.matchAll(jestMock)) {
    const spec = m[1]!;
    specs.add(spec);
    if (spec.startsWith('.')) files.add(path.relative(root, path.resolve(dir, spec)));
  }
  const overrides = /['"]([^'"]+)['"]\s*:\s*(?:\([^)]*\)|function)/g; // rough: keys in overrides map
  for (const m of text.matchAll(overrides)) specs.add(m[1]!);
  const network = /network\s*:\s*['"](real|banned)['"]/.exec(text)?.[1];
  return { specs, files, network };
};

const autoMockedFrom = (root: string): string[] => {
  for (const rel of ['node_modules/lynkeus-headless/lib/mocks/install.js', 'node_modules/lynkeus-headless/src/mocks/install.ts']) {
    try {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      const defaults = src.match(/defaults[^=]*=\s*\{([\s\S]*?)\n\s*\};/)?.[1];
      const names = [...(defaults ?? '').matchAll(/^\s*'([^']+)':/gm)].flatMap((m) => (m[1] ? [m[1]] : []));
      if (names.length > 0) return names;
    } catch {}
  }
  return AUTO_MOCKED;
};

const resolvesFrom = (root: string, id: string): boolean => {
  try {
    createRequire(path.join(root, 'package.json')).resolve(id);
    return true;
  } catch {
    return false;
  }
};

const packageDir = (root: string, name: string): string | undefined => {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (path.dirname(dir) === dir) return undefined;
  }
};

const nativeIn = (dir: string): boolean => {
  try {
    return fs.readdirSync(dir).some((e) => e === 'ios' || e === 'android' || e === 'expo-module.config.json' || e.endsWith('.podspec'));
  } catch {
    return false;
  }
};

/** How the host answers a native dependency: the same order lynkeus-headless follows. */
type Answer = { name: string; how: string; empty?: boolean; throws?: boolean };

const NITRO = 'react-native-nitro-modules';

/**
 * The app's dependencies built on Nitro: each creates its native object as it is imported, through
 * react-native-nitro-modules, which under jest has no native side and throws "Failed to install Nitro". The empty
 * answer other native modules get does not reach them.
 */
export const nitroPackages = (root: string, deps: string[]): string[] =>
  deps.filter((name) => {
    if (name === NITRO) return false;
    const dir = packageDir(root, name);
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir ?? '', 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      return NITRO in { ...manifest.dependencies, ...manifest.peerDependencies };
    } catch {
      return false;
    }
  });

/**
 * A mock of react-native-nitro-modules for the headless entry: each hybrid object answers every method with undefined,
 * as other native modules are answered, and a Nitro view is a plain View. The packages' own JavaScript still runs.
 */
const NITRO_MOCK = `jest.mock('react-native-nitro-modules', () => {
  const hybrid = (name: string) =>
    new Proxy({ name } as Record<PropertyKey, unknown>, {
      get: (object, key) => (key in object || typeof key === 'symbol' || key === 'then' ? object[key] : () => undefined),
    })
  return {
    NitroModules: {
      createHybridObject: hybrid,
      hasHybridObject: () => true,
      getAllHybridObjectNames: () => [],
      box: <T,>(object: T) => ({ unbox: () => object }),
      updateMemorySize: () => undefined,
    },
    getHostComponent: () => require('react-native').View,
  }
})`;

// The paths lynkeus-headless looks for a library's own jest mock and setup file at (mocks/shipped.ts).
const OWN_MOCK = ['jest/mock', 'mock', 'jest'];
const OWN_SETUP = ['jestSetup', 'jest-setup', 'jest/setup'];
// lynkeus-headless keeps Reanimated real and defers its completions: its own mock lacks newer APIs.
const RUNS_AS_IS = new Set(['react-native-reanimated']);

const nativeAnswers = (root: string, deps: string[], autoMocked: string[], entrySpecs: Set<string>): Answer[] => {
  const jestExpo = resolvesFrom(root, 'jest-expo/package.json');
  const nitro = new Set([NITRO, ...nitroPackages(root, deps)]);
  const answers: Answer[] = [];
  for (const name of deps) {
    const dir = packageDir(root, name);
    // React Native itself (it has a jest preset) and the agent (the host is the agent's native side) are the host.
    if (!dir || !nativeIn(dir) || fs.existsSync(path.join(dir, 'jest-preset.js')) || name === 'lynkeus-agent') continue;
    if (entrySpecs.has(name)) answers.push({ name, how: 'mocked in the entry' });
    else if (nitro.has(name) && entrySpecs.has(NITRO)) answers.push({ name, how: `${NITRO} is mocked in the entry` });
    else if (nitro.has(name))
      answers.push({
        name,
        how:
          name === NITRO
            ? 'no native side under jest: Nitro packages throw "Failed to install Nitro"'
            : 'built on Nitro: throws "Failed to install Nitro" as it is imported',
        throws: true,
      });
    else if (autoMocked.includes(name)) answers.push({ name, how: 'Lynkeus default mock' });
    else if (RUNS_AS_IS.has(name)) answers.push({ name, how: 'runs under jest as it is (its babel plugin)' });
    else if (OWN_MOCK.some((sub) => resolvesFrom(root, `${name}/${sub}`))) answers.push({ name, how: 'its own jest mock' });
    else if (OWN_SETUP.some((sub) => resolvesFrom(root, `${name}/${sub}`))) answers.push({ name, how: 'its own jest setup' });
    else if (jestExpo && fs.existsSync(path.join(dir, 'expo-module.config.json'))) answers.push({ name, how: 'jest-expo' });
    else answers.push({ name, how: 'no mock: what it asks its native side is answered empty by default', empty: true });
  }
  // Nitro itself only throws for a package that reaches it: with each of those mocked, nothing does.
  const own = answers.find((a) => a.name === NITRO && a.throws);
  if (own && !answers.some((a) => a.throws && a.name !== NITRO))
    Object.assign(own, { how: 'reached only through packages mocked in the entry', throws: false });
  return answers;
};

const versionOf = (root: string, name: string): string | undefined => {
  const dir = packageDir(root, name);
  try {
    return dir
      ? (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: string; peerDependencies?: Record<string, string> }).version
      : undefined;
  } catch {
    return undefined;
  }
};

const parts = (v: string) =>
  v
    .replace(/^[^\d]*/, '')
    .split(/[.-]/)
    .slice(0, 3)
    .map((n) => Number.parseInt(n, 10) || 0);
const compare = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
};

/** Enough of semver for a peer range: `*`, `>=a.b.c`, `<a.b.c`, `^a.b.c`, joined by spaces and `||`. */
export const satisfies = (version: string, range: string): boolean =>
  range.split('||').some((alternative) =>
    alternative
      .trim()
      .split(/\s+/)
      .every((cond) => {
        if (!cond || cond === '*' || cond === 'x') return true;
        const m = /^(>=|<=|>|<|\^|~)?(.*)$/.exec(cond)!;
        const c = compare(version, m[2]!);
        if (m[1] === '>=') return c >= 0;
        if (m[1] === '>') return c > 0;
        if (m[1] === '<=') return c <= 0;
        if (m[1] === '<') return c < 0;
        if (m[1] === '^') return c >= 0 && parts(version)[0] === parts(m[2]!)[0];
        if (m[1] === '~') return c >= 0 && parts(version)[0] === parts(m[2]!)[0] && parts(version)[1] === parts(m[2]!)[1];
        return c === 0;
      }),
  );

const RNTL = '@testing-library/react-native';

/** Whether the installed Testing Library is one lynkeus-headless renders with. */
const rntlLine = (root: string): string | undefined => {
  const installed = versionOf(root, RNTL);
  const headless = packageDir(root, 'lynkeus-headless');
  if (!installed || !headless) return undefined;
  let range: string | undefined;
  try {
    range = (JSON.parse(fs.readFileSync(path.join(headless, 'package.json'), 'utf8')) as { peerDependencies?: Record<string, string> }).peerDependencies?.[
      RNTL
    ];
  } catch {}
  if (!range) return undefined;
  return satisfies(installed, range)
    ? `Testing Library: ${RNTL} ${installed} (lynkeus-headless supports ${range}) ✓`
    : `Testing Library: ${RNTL} ${installed} is outside what lynkeus-headless supports (${range}); install a version in that range.`;
};

/**
 * The jest config with Lynkeus's packages first in the allow-list of its first transformIgnorePatterns entry
 * (`node_modules/(?!(react-native|…)/)` becomes `node_modules/(?!lynkeus-[^/]+/|(react-native|…)/)`), or undefined
 * when it has no such list. The alternative carries its own slash, so it holds whatever follows the list.
 */
export const allowLynkeus = (text: string): string | undefined => {
  const at = text.search(/transformIgnorePatterns/);
  if (at < 0) return undefined;
  const list = text.indexOf('(?!', at);
  // Past the array, the lookahead belongs to something else.
  const close = /\]\s*[,;}\n]/.exec(text.slice(at));
  if (list < 0 || (close && list > at + close.index)) return undefined;
  return `${text.slice(0, list + 3)}lynkeus-[^/]+/|${text.slice(list + 3)}`;
};

const jestConfigOf = (root: string): string | undefined =>
  ['jest.config.js', 'jest.config.ts', 'jest.config.cjs', 'jest.config.mjs'].map((f) => path.join(root, f)).find((f) => fs.existsSync(f));

/** The app's jest config when its transformIgnorePatterns leaves Lynkeus's packages untransformed. */
const closedJest = (root: string): { file: string; text: string } | undefined => {
  const file = jestConfigOf(root);
  if (!file) return undefined;
  const text = fs.readFileSync(file, 'utf8');
  return /transformIgnorePatterns/.test(text) && !/lynkeus/.test(text) ? { file, text } : undefined;
};

/** Lets Lynkeus's packages through in the app's jest config: its file name, or undefined when there was nothing to do or no list to add them to. */
export const openJest = (root: string): string | undefined => {
  const closed = closedJest(root);
  const fixed = closed && allowLynkeus(closed.text);
  if (!closed || !fixed) return undefined;
  fs.writeFileSync(closed.file, fixed);
  return path.basename(closed.file);
};

export const doctor = (root: string, entry: string, options: { fix?: boolean; nativeMocks?: Record<string, unknown> } = {}): string[] => {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {}
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };

  const autoMocked = autoMockedFrom(root);
  const present = autoMocked.filter((m) => m in deps);
  const entryHasFile = fs.existsSync(path.join(root, entry));
  const { specs, files, network } = entryHasFile ? entryMocks(root, entry) : { specs: new Set<string>(), files: new Set<string>(), network: undefined };
  const refs = scanNativeRefs(root);

  // Inside a package installDefaultMocks() covers, the app never reaches the raw native binding.
  const insideAutoMocked = (ref: NativeRef) => present.some((m) => ref.file.includes(`node_modules/${m}/`) || ref.file.startsWith(`${m}/`));
  const covered = (ref: NativeRef): boolean =>
    files.has(ref.file) || specs.has(ref.name) || insideAutoMocked(ref) || [...specs].some((s) => ref.file.includes(s.replace(/^\.\.?\//, '')));
  const uncovered = refs.filter((r) => !covered(r));

  const lines: string[] = [];
  const changed: string[] = [];
  lines.push(`lynkeus headless doctor — headless readiness for ${packageName(root)}\n`);

  const rntl = rntlLine(root);
  if (rntl) lines.push(rntl, '');

  // What the bundle can import: the app's dependencies, each answered the way the host will answer it.
  const answers = nativeAnswers(root, Object.keys(pkg.dependencies ?? {}), autoMocked, specs);
  lines.push('Native dependencies, and how the host answers each:');
  if (answers.length === 0) lines.push('  (no dependency with native code)');
  for (const a of answers) lines.push(`  ${a.empty || a.throws ? '⚠' : '✓'} ${a.name.padEnd(40)} ${a.how}`);
  const nitroThrows = answers.filter((a) => a.throws && a.name !== NITRO);
  if (nitroThrows.length)
    lines.push(
      `  ${nitroThrows.map((a) => a.name).join(', ')} ${nitroThrows.length === 1 ? 'is' : 'are'} built on Nitro and stop the app as ${nitroThrows.length === 1 ? 'it is' : 'they are'} imported. \`--fix\` mocks ${NITRO} in ${entry}: every hybrid object answers each method with undefined, and their own JavaScript runs. Mock a package itself where the app needs real answers.`,
    );
  const empty = answers.filter((a) => a.empty);
  if (empty.length) {
    lines.push(
      `  ${empty.length} answered empty by default (each native method resolves undefined), which may not be what the app needs. A better answer goes in ${entry}, where the app keeps its own mocks:`,
      ...empty.map((a) => `    jest.mock('${a.name}', () => ({ /* what the app uses, as a device answers */ }))`),
      '  `case run` lists which of their modules and methods the app reached.',
    );
  }
  lines.push('');

  if (!entryHasFile) {
    lines.push(`No headless entry at ${entry}.`);
    lines.push('  Create one that installs the default mocks and exports App:');
    lines.push("    import { installDefaultMocks } from 'lynkeus-headless/mocks'");
    lines.push("    installDefaultMocks({ network: 'real' })");
    lines.push("    const { App } = require('./path/to/App')  // the component the app registers, default or named");
    lines.push('    export { App }');
    lines.push('');
  } else {
    lines.push(`Mocked in ${entry} (app-specific):`);
    const appMocks = [...specs].filter((s) => !autoMocked.includes(s));
    if (appMocks.length) for (const s of appMocks) lines.push(`  ✓ ${s}`);
    else lines.push('  (none beyond the Lynkeus defaults)');
    lines.push(`  network: ${network ?? "default (jest ban) — pass { network: 'real' } to reach a backend"}`);
    lines.push('');
  }

  // The agent ships ESM; a jest config that only transforms react-native-* never parses it.
  const closed = closedJest(root);
  if (closed) {
    const opened = options.fix ? openJest(root) : undefined;
    if (opened) changed.push(`jest: --fix added 'lynkeus-[^/]+/' to the allow-list of transformIgnorePatterns in ${opened}.`);
    else {
      lines.push(`jest: ${path.basename(closed.file)} has transformIgnorePatterns without lynkeus in its allow-list.`);
      lines.push(
        `  Add 'lynkeus-[^/]+' next to react-native, or the host stops at "Unexpected token 'export'" in lynkeus-agent.${options.fix ? ' --fix found no (?! allow-list to add it to.' : ' `--fix` adds it.'}`,
      );
    }
    lines.push('');
  }
  const jestConfig = jestConfigOf(root);
  const jestText = jestConfig ? fs.readFileSync(jestConfig, 'utf8') : '';
  const shadows = nativeMockShadows(root, jestText, options.nativeMocks);
  if (shadows.length) {
    lines.push("nativeMocks the app's unit-test mocks answer first under jest (FastSim and devices read the values):");
    for (const s of shadows) lines.push(`  ${s.kind === 'mapper' && !s.real ? '⚠' : '✓'} ${describeShadow(s)}`);
    lines.push('');
  }
  lines.push("Native modules your app's source references:");
  if (refs.length === 0) {
    lines.push('  (none found by the static scan)');
  } else {
    for (const r of refs) {
      const mark = covered(r) ? '✓' : '⚠';
      lines.push(`  ${mark} ${r.name.padEnd(28)} ${r.file}:${r.line}  (${r.how})`);
    }
  }
  lines.push('');

  if (uncovered.length) {
    lines.push(`${uncovered.length} native module(s) your code reads have no mock. One your app's own native code defines is`);
    lines.push(`answered empty by default; any other reads as undefined, as an optional module does. Where the app needs a real answer, mock it in ${entry}:`);
    for (const r of uncovered) lines.push(`  jest.mock('...${r.name}...', () => ({ /* the methods your app calls */ }))`);
    lines.push('');
    lines.push('(Heuristic: some may be provided by a mocked wrapper or a library. Review.)');
  } else if (refs.length) {
    lines.push('Every referenced native module appears covered. ✓');
  }

  const constantsNote = ownNativeConstantsNote(root, options.nativeMocks);
  if (constantsNote) lines.push('', ...constantsNote);

  const nitroStub = nitroThrows.length > 0;
  if (options.fix && (uncovered.length || nitroStub)) {
    // `{}` gets past the import; a method the app then calls fails with a name `doctor --explain` understands.
    const packages = [...new Set(uncovered.map((r) => r.file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]).filter((p): p is string => !!p))];
    const local = uncovered.filter((r) => !r.file.includes('node_modules/'));
    const block = [
      '',
      '// Added by `lynkeus headless doctor --fix`: stubs for native modules nothing covered.',
      '// Replace {} with the methods the app calls; `lynkeus headless doctor` re-checks.',
      ...(nitroStub ? [`// ${nitroThrows.map((a) => a.name).join(', ')}: built on Nitro, whose native side jest lacks.`, NITRO_MOCK] : []),
      ...packages.map((p) => `jest.mock('${p}', () => ({}))`),
      ...local.map((r) => `// TODO ${r.name} (${r.file}:${r.line}, ${r.how}): app-local, mock the module that wraps it`),
      '',
    ].join('\n');
    if (entryHasFile) {
      const entryPath = path.join(root, entry);
      const text = fs.readFileSync(entryPath, 'utf8');
      // Before the App is required, whichever form the entry requires it in.
      const at = text.search(/^(\/\/ The app's own entry runs|\/\/ Whatever the app's entry|const \{[^}]*\bApp\b[^}]*\} = require|const App = )/m);
      fs.writeFileSync(entryPath, at >= 0 ? `${text.slice(0, at) + block.trimStart()}\n${text.slice(at)}` : text + block);
      const stubs = packages.length + (nitroStub ? 1 : 0);
      changed.push(
        `--fix: wrote ${stubs} stub(s)${nitroStub ? ` (${NITRO}, for ${nitroThrows.map((a) => a.name).join(', ')})` : ''} and ${local.length} TODO(s) into ${entry}`,
      );
    } else {
      lines.push('--fix: no entry to write into; run `lynkeus headless init` first');
    }
  }

  // What --fix changed, without the report it read before changing it (that report is the one a run without --fix
  // printed, and it no longer holds); what is left is the next run's to say.
  if (changed.length) return [lines[0]!, ...changed, '', '`lynkeus headless doctor` (headless_doctor) says what is left.'];
  return lines;
};
