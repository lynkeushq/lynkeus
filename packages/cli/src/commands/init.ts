import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { parseDocument } from 'yaml';

import { ensureLynkeusIgnore, ensureToken, packageName, readToken } from '../config.js';
import { CLI_VERSION } from '../device/agentVersion.js';
import { exactCase, exportOf, findAppComponent } from './appEntry.js';
import { openJest } from './doctor.js';

const APP_CANDIDATES = ['App.tsx', 'App.jsx', 'App.js', 'app/App.tsx', 'src/App.tsx', 'src/App.jsx', 'src/App.js'];
const INDEX_CANDIDATES = ['index.js', 'index.tsx', 'index.ts'];

export type InitOptions = {
  entry: string;
  app?: string;
  /** The env var the app reads its API address from, when it reads one. */
  apiEnv?: string;
  auto: boolean;
  force: boolean;
  locale?: { languageTag?: string; country?: string; language?: string };
};

const findFirst = (root: string, candidates: string[]): string | undefined => candidates.find((c) => fs.existsSync(path.join(root, c)));

/** The file that already mounts the agent: the entry, or the App component of an app that renders `<Lynkeus>` itself. */
const mountedIn = (root: string): string | undefined =>
  [...INDEX_CANDIDATES, ...APP_CANDIDATES].find((file) => {
    try {
      return /from ['"]lynkeus-agent(\/auto)?['"]/.test(fs.readFileSync(path.join(root, file), 'utf8'));
    } catch {
      return false;
    }
  });

const relImport = (fromFile: string, toFile: string): string => {
  const rel = path
    .relative(path.dirname(fromFile), toFile)
    .replace(/\\/g, '/')
    .replace(/\.(tsx|ts|jsx|js)$/, '');
  return rel.startsWith('.') ? rel : `./${rel}`;
};

/** The folder of an Expo Router app's routes, which is the app when there is no root component to import. */
const routesOf = (root: string): string | undefined => {
  try {
    createRequire(path.join(root, 'package.json')).resolve('expo-router/package.json');
  } catch {
    return undefined;
  }
  return ['src/app', 'app'].find(
    (dir) =>
      fs.existsSync(path.join(root, dir, '_layout.tsx')) ||
      fs.existsSync(path.join(root, dir, '_layout.js')) ||
      fs.existsSync(path.join(root, dir, 'index.tsx')),
  );
};

/** How the entry gets the App: the root component, or, for Expo Router, the router over the app's route files. */
type AppSource = { component: string; exportName: string; entry?: string } | { routes: string; dir: string };

const appBlock = (source: AppSource): string =>
  'component' in source
    ? source.entry
      ? `// The app's own entry runs as on a device (polyfills, services, the agent and its
// commands); the component it registers is the App. To skip the entry, require the
// component itself instead:
//   const { ${source.exportName === 'App' ? 'App' : `${source.exportName}: App`} } = require('${source.component}')
const App = registeredApp(() => require('${source.entry}'))`
      : `// Whatever the app's entry runs before rendering (polyfills, i18n, services):
// require it here too, then the App.
const { ${source.exportName === 'App' ? 'App' : `${source.exportName}: App`} } = require('${source.component}')`
    : `// An Expo Router app has no root component: the router is the app, over the route
// files in ${source.dir}, read here as the bundler would read them. Whatever the
// app's root layout does not run before rendering (polyfills, i18n), require it first.
process.env.EXPO_ROUTER_IMPORT_MODE = 'sync'
// Its testing library first: it stands in for what has no native side here (expo-linking's
// scheme, Reanimated), and the router must load after it.
const { getMockContext } = require('expo-router/testing-library')
const React = require('react')
const { ExpoRoot } = require('expo-router')
const routes = getMockContext(require('path').resolve(__dirname, '${source.routes}'))
// Mounted as a device build mounts it, so the agent finds the router's navigation by itself.
require('lynkeus-agent/auto').auto({ token: process.env.LYNKEUS_TOKEN })
const App = () => React.createElement(ExpoRoot, { context: routes })`;

const entryTemplate = (source: AppSource, appName: string, locale?: InitOptions['locale']): string => {
  const LOCALE =
    locale?.languageTag || locale?.country || locale?.language
      ? `\n  // The locale this app is built for, from lynkeus.config.json.\n  locale: ${JSON.stringify({ country: locale.country, languageTag: locale.languageTag, languageCode: locale.language })},`
      : "\n  // locale: { country: 'DE', languageTag: 'de-DE', languageCode: 'de' },";
  return `// Entry for \`lynkeus headless start\`: the whole app, hosted under jest so an agent can
// drive it in Node, with no simulator. Nothing here runs in the app itself. A native module gets the library's own jest mock when it ships one, else
// an empty answer the run reports; only ${appName}-specific pieces go here.
import { installDefaultMocks${'entry' in source && source.entry ? ', registeredApp' : ''} } from 'lynkeus-headless/mocks'

installDefaultMocks({
  // Real requests, to local hosts only (add others with networkHosts): a hosted app
  // never reaches production, whatever its API address says.
  network: 'real',${LOCALE}
})

// The app's own mocks go here, before the app is required: where a module answered
// empty by default needs a better answer (\`lynkeus headless doctor\` and each run list them):
//   jest.mock('some-native-package', () => ({ method: async () => 'what a device answers' }))

${appBlock(source)}

export { App }
`;
};

type Manifest = { main?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

const readManifest = (root: string): Manifest => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Manifest;
  } catch {
    return {};
  }
};

/** Expo inlines only the variables that start with EXPO_PUBLIC_; anything else is undefined in the app. */
const tokenIn = (expo: boolean): string => (expo ? 'process.env.EXPO_PUBLIC_LYNKEUS_TOKEN' : 'process.env.LYNKEUS_TOKEN');

// Up to the module's name: an import written over several lines (`import {\n  a,\n} from 'x'`) ends there, not at its first line.
const IMPORT = /^import\b[^'"]*?(['"])[^'"\n]*\1(;?)[^\n]*$/gm;

/** How a file writes its imports: the quote most of them use, and whether they end with a semicolon. */
type Style = { quote: "'" | '"'; semi: boolean; tight?: boolean };

export const importStyle = (text: string): Style => {
  const imports = [...text.matchAll(IMPORT)];
  // `import {auto}` or `import { auto }`: what the file's own braces do (a lint that wants them tight).
  const braces = [...text.matchAll(/\{(\s?)[A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*(\s?)\}/g)];
  const tight = braces.length > 0 && braces.filter((m) => m[1] === '' && m[2] === '').length > braces.length / 2;
  if (!imports.length) return { quote: "'", semi: /;\s*$/m.test(text), tight };
  const double = imports.filter((m) => m[1] === '"').length;
  const semis = imports.filter((m) => m[2] === ';').length;
  return { quote: double > imports.length / 2 ? '"' : "'", semi: semis > imports.length / 2, tight };
};

const mountLines = (expo: boolean, style: Style = { quote: "'", semi: false }): string => {
  const q = style.quote;
  const end = style.semi ? ';' : '';
  const [open, close] = style.tight ? ['{', '}'] : ['{ ', ' }'];
  return `import ${open}auto${close} from ${q}lynkeus-agent/auto${q}${end}\n// Dev-only QA agent; a release build never evaluates the client.\nauto(${open}token: ${tokenIn(expo)}${close})${end}\n`;
};

/**
 * The files init changed, put through the project's own formatter, so what it added passes the project's lint:
 * ESLint's --fix when the project has ESLint, else
 * Prettier. The note, or nothing when the project has neither or it failed.
 */
export const formatTouched = (root: string, files: string[]): string | undefined => {
  const present = files.filter((f) => fs.existsSync(path.join(root, f)));
  if (!present.length) return undefined;
  const manifest = readManifest(root);
  const deps = { ...manifest.dependencies, ...manifest.devDependencies };
  const has = (bin: string) => fs.existsSync(path.join(root, 'node_modules', '.bin', bin));
  const tool = 'eslint' in deps && has('eslint') ? ['eslint', '--fix'] : 'prettier' in deps && has('prettier') ? ['prettier', '--write'] : undefined;
  if (!tool) return undefined;
  const ran = spawnSync(path.join(root, 'node_modules', '.bin', tool[0]!), [...tool.slice(1), ...present], { cwd: root, stdio: 'ignore', timeout: 120_000 });
  // ESLint exits 1 when problems it cannot fix remain: what it could fix is fixed all the same.
  return ran.error || (ran.status !== 0 && ran.status !== 1)
    ? `${tool[0]} could not format ${present.join(', ')}: format them with the project's own tool`
    : `formatted ${present.join(', ')} with the project's ${tool.join(' ')}`;
};

const BABEL_CANDIDATES = ['babel.config.js', 'babel.config.cjs'];
const TOKEN_PLUGIN = 'lynkeus-agent/babel';

/** React Native gives the app no environment: the plugin writes LYNKEUS_TOKEN where the entry reads it. */
const addTokenPlugin = (root: string): string => {
  const byHand = `add '${TOKEN_PLUGIN}' to the plugins in babel.config.js, so the app can read LYNKEUS_TOKEN`;
  const file = findFirst(root, BABEL_CANDIDATES);
  if (!file) return byHand;
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  if (text.includes(TOKEN_PLUGIN)) return `${file} already has ${TOKEN_PLUGIN}`;
  const plugins = /\bplugins\s*:\s*\[/.exec(text);
  const presets = /^([ \t]*)presets\s*:/m.exec(text);
  // A config written on one line has its presets after the brace, not at the start of a line.
  const inline = plugins || presets ? null : /\bpresets\s*:/.exec(text);
  if (!plugins && !presets && !inline) return byHand;
  const after = plugins ? plugins.index + plugins[0].length : 0;
  // A list written one entry per line gets the plugin on a line of its own, indented as the entry after it.
  const ownLine = plugins ? /^[ \t]*\r?\n([ \t]*)/.exec(text.slice(after)) : null;
  const next = plugins
    ? ownLine
      ? `${text.slice(0, after)}\n${ownLine[1]}'${TOKEN_PLUGIN}',${text.slice(after).replace(/^[ \t]*/, '')}`
      : `${text.slice(0, after)}'${TOKEN_PLUGIN}', ${text.slice(after)}`
    : presets
      ? `${text.slice(0, presets.index)}${presets[1]}plugins: ['${TOKEN_PLUGIN}'],\n${text.slice(presets.index)}`
      : `${text.slice(0, inline!.index)}plugins: ['${TOKEN_PLUGIN}'], ${text.slice(inline!.index)}`;
  fs.writeFileSync(path.join(root, file), next);
  return `added ${TOKEN_PLUGIN} to ${file}`;
};

const EXPO_ENV = '.env.local';
const EXPO_TOKEN = 'EXPO_PUBLIC_LYNKEUS_TOKEN';

/** Whether a .gitignore line keeps `.env.local` out: the exact name, or a glob over it (`.env*.local`, `.env*`, `*.local`). */
const ignoresEnvLocal = (text: string): boolean =>
  text
    .split('\n')
    .map((line) => line.trim().replace(/^\//, ''))
    .some((line) => {
      if (!line || line.startsWith('#') || line.startsWith('!')) return false;
      const pattern = new RegExp(
        `^${line
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '[^/]*')
          .replace(/\?/g, '[^/]')}$`,
      );
      return pattern.test(EXPO_ENV);
    });

/**
 * The token in `.env.local` must stay out of git. Expo's own template ignores `.env*.local`, but templates built
 * on it (Ignite) and older apps do not: the line is added when the app's .gitignore lacks it.
 */
const keepEnvOutOfGit = (root: string): string => {
  const file = path.join(root, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (ignoresEnvLocal(text)) return `.gitignore already keeps ${EXPO_ENV} out of git`;
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}\n# local env files (the Lynkeus token)\n.env*.local\n`);
  return `added .env*.local to .gitignore, so the token in ${EXPO_ENV} stays out of git`;
};

/** Expo passes the app only variables that start with EXPO_PUBLIC_, and reads them from `.env.local`. */
const giveExpoTheToken = (root: string, token: string): string[] => {
  const file = path.join(root, EXPO_ENV);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const ignored = keepEnvOutOfGit(root);
  if (new RegExp(`^${EXPO_TOKEN}=`, 'm').test(text)) return [`${EXPO_ENV} already sets ${EXPO_TOKEN}`, ignored];
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${EXPO_TOKEN}=${token}\n`);
  return [`wrote ${EXPO_TOKEN} to ${EXPO_ENV}`, ignored];
};

const METRO_CONFIGS = ['metro.config.js', 'metro.config.cjs'];
// Runs, records and caches, which Lynkeus writes as the app runs. Not the FastSim folders: a bundle's entry is
// written there, and Metro has to read it.
const METRO_BLOCK = String.raw`/[\\/]\.lynkeus[\\/](?!fastsim)/`;
const METRO_LINES = [
  '// Lynkeus writes in .lynkeus as the app runs: Metro watching it shows "Refreshing..." over the app.',
  `module.exports.resolver = { ...module.exports.resolver, blockList: [].concat(module.exports.resolver?.blockList ?? [], ${METRO_BLOCK}) };`,
].join('\n');

/** Whether Metro watches .lynkeus: false when its config already leaves it out, or the folder has no Metro app. */
const metroWatches = (root: string, expo: boolean): boolean => {
  const file = findFirst(root, METRO_CONFIGS);
  return file ? !fs.readFileSync(path.join(root, file), 'utf8').includes('.lynkeus') : expo;
};

/** Tells Metro to leave .lynkeus alone, in the app's config or one made for an Expo app that has none. */
export const keepMetroOff = (root: string, expo: boolean): string | undefined => {
  if (!metroWatches(root, expo)) return undefined;
  const file = findFirst(root, METRO_CONFIGS);
  const manual = `add to your Metro config, or its writes show "Refreshing..." over the app: resolver.blockList with ${METRO_BLOCK}`;
  if (!file) {
    fs.writeFileSync(
      path.join(root, 'metro.config.js'),
      `const { getDefaultConfig } = require('expo/metro-config');\n\nmodule.exports = getDefaultConfig(__dirname);\n\n${METRO_LINES}\n`,
    );
    return 'wrote metro.config.js so Metro leaves .lynkeus alone';
  }
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  // An async or function config has no object to add to here.
  if (!/^module\.exports\s*=/m.test(text) || /^module\.exports\s*=\s*(async\b|function\b|\(|.*=>)/m.test(text)) return manual;
  fs.writeFileSync(path.join(root, file), `${text}${text.endsWith('\n') ? '' : '\n'}\n${METRO_LINES}\n`);
  return `told Metro to leave .lynkeus alone (${file}); restart Metro`;
};

/**
 * Mounts the agent from the app's entry, before anything registers the root component. An Expo Router app
 * has no entry of its own (`"main": "expo-router/entry"`), so it gets one that mounts the agent and then
 * loads the router.
 */
export const mountAgent = (root: string): string[] => {
  const notes: string[] = [];
  const touched: string[] = [];
  const manifest = readManifest(root);
  const expo = !!(manifest.dependencies?.expo ?? manifest.devDependencies?.expo);
  const index = findFirst(root, INDEX_CANDIDATES);
  const routed = manifest.main === 'expo-router/entry';
  const already = mountedIn(root);
  if (already) {
    notes.push(`${already} already mounts the agent`);
  } else if (routed && !index) {
    fs.writeFileSync(path.join(root, 'index.js'), `${mountLines(true)}\nimport 'expo-router/entry'\n`);
    fs.writeFileSync(
      path.join(root, 'package.json'),
      `${JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')), main: 'index.js' }, null, 2)}\n`,
    );
    notes.push("wrote index.js (mounts the agent, then loads expo-router) and pointed package.json's main at it");
  } else if (!index) {
    notes.push(`no index.js to add the auto mount to; add it yourself: import { auto } from 'lynkeus-agent/auto'; auto({ token: ${tokenIn(expo)} })`);
    return notes;
  } else {
    const indexPath = path.join(root, index);
    const text = fs.readFileSync(indexPath, 'utf8');
    // After the last import, so the app's own polyfills still run first.
    const imports = [...text.matchAll(IMPORT)];
    const at = imports.length ? imports[imports.length - 1]!.index! + imports[imports.length - 1]![0].length + 1 : 0;
    fs.writeFileSync(indexPath, text.slice(0, at) + mountLines(expo, importStyle(text)) + text.slice(at));
    touched.push(index);
    notes.push(`added auto() to ${index}`);
  }
  const { token, made } = ensureToken(root);
  if (made) notes.push('made a token for this project in .lynkeus/token; the CLI, the MCP server and the app all read it', ...WHAT_TO_COMMIT);
  // A project set up before .lynkeus/.gitignore covered runs and bundles gets the fuller one.
  else ensureLynkeusIgnore(root);
  const metro = keepMetroOff(root, expo);
  if (metro) notes.push(metro);
  if (metro?.startsWith('told Metro')) touched.push(findFirst(root, METRO_CONFIGS)!);
  if (!expo) {
    const plugin = addTokenPlugin(root);
    notes.push(plugin);
    if (plugin.startsWith('added')) touched.push(findFirst(root, BABEL_CANDIDATES)!);
    notes.push('restart Metro with --reset-cache so the bundle picks the token up; LYNKEUS_TOKEN in the environment still wins over the file');
  }
  if (expo) {
    notes.push(...giveExpoTheToken(root, token));
    notes.push('Expo: the agent has native code, so it runs in a development build (npx expo run:ios, npx expo run:android), not in Expo Go');
    notes.push('Expo: restart the dev server so it reads .env.local; EXPO_PUBLIC_LYNKEUS_TOKEN in the environment still wins over the file');
  }
  const formatted = formatTouched(root, touched);
  if (formatted) notes.push(formatted);
  return notes;
};

// `git status` lists `.lynkeus/` as new even though nothing secret in it would be committed: its own .gitignore is the
// one file there meant for git. Said, so nobody adds `.lynkeus` to the root .gitignore and loses the shared baselines.
const WHAT_TO_COMMIT = [
  'git: .lynkeus/.gitignore keeps the token out, with runs, caches and the route map, so `git status` showing .lynkeus/ as new is expected; nothing to add to the root .gitignore',
  '     commit: .lynkeus/.gitignore now, and lynkeus.config.json, the cases folder and .lynkeus/snapshots, funnels and lint as they appear',
];

export const init = (root: string, opts: InitOptions): string[] => {
  const notes: string[] = [];
  const entryPath = path.join(root, opts.entry);
  const given = opts.app ? exactCase(root, opts.app) : undefined;
  if (opts.app && !given) throw new Error(`no ${opts.app} in ${root} (the path must match the file's case: jest's resolver is case-sensitive)`);
  const found = given ? { file: given, exportName: exportOf(root, given) } : findAppComponent(root, readManifest(root).main);
  const app = found?.file;
  const routes = app ? undefined : routesOf(root);
  if (!app && !routes) throw new Error(`no App component found (${APP_CANDIDATES.join(', ')}) and no Expo Router routes; pass --component <path>`);
  if (fs.existsSync(entryPath) && !opts.force) {
    notes.push(`${opts.entry} exists; left as is (--force overwrites)`);
  } else {
    fs.mkdirSync(path.dirname(entryPath), { recursive: true });
    const source: AppSource = app
      ? {
          component: relImport(entryPath, path.join(root, app)),
          exportName: found!.exportName,
          ...(found!.entry ? { entry: relImport(entryPath, path.join(root, found!.entry)) } : {}),
        }
      : { routes: path.relative(path.dirname(entryPath), path.join(root, routes!)).replace(/\\/g, '/'), dir: routes! };
    fs.writeFileSync(entryPath, entryTemplate(source, packageName(root), opts.locale));
    const component = app ? `${found!.exportName === 'default' ? 'the default export' : found!.exportName} of ${app}` : '';
    notes.push(
      `wrote ${opts.entry} (${app ? (found!.entry ? `runs ${found!.entry}, which registers ${component}` : `app: ${component}`) : `Expo Router, routes in ${routes}`})`,
    );
  }
  if (opts.auto) notes.push(...mountAgent(root));
  // `headless start` refuses to run without one, and an app tested only headless never runs `lynkeus init`.
  else if (ensureToken(root).made) notes.push('made a token for this project in .lynkeus/token; the CLI and the MCP server read it', ...WHAT_TO_COMMIT);
  const opened = openJest(root);
  if (opened) notes.push(`jest: added 'lynkeus-[^/]+/' to the allow-list of transformIgnorePatterns in ${opened}, or its packages reach jest untransformed`);
  notes.push(
    "jest: when the app has no jest configuration, `headless start` passes the preset it needs (jest-expo for Expo, React Native's otherwise) and the packages to transpile; an app that sets its own lets 'lynkeus-[^/]+' through, next to react-native",
  );
  notes.push(
    `next: lynkeus headless start${opts.apiEnv ? `  (the app reads its API address from ${opts.apiEnv}: set it, or "apiUrl" in lynkeus.config.json, to your local backend)` : ''}; the token is the project's, in .lynkeus/token`,
  );
  notes.push(
    '      or, in one go: lynkeus case here first-screen --host --write, then lynkeus case run --host  (lynkeus headless doctor lists what still needs a mock, and the own native constants of the app with a nativeMocks entry to fill)',
  );
  return notes;
};

const AGENT = 'lynkeus-agent';

type Manager = 'bun' | 'pnpm' | 'yarn' | 'npm';

/** The package manager whose lockfile is in the app's folder or above it (an app in a monorepo has it at the top), and that folder. */
export const lockfileOf = (root: string): { manager: Manager; dir: string } => {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) return { manager: 'bun', dir };
    if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return { manager: 'pnpm', dir };
    if (fs.existsSync(path.join(dir, 'yarn.lock'))) return { manager: 'yarn', dir };
    if (fs.existsSync(path.join(dir, 'package-lock.json')) || fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir)
      return { manager: 'npm', dir };
  }
};

export const managerOf = (root: string): Manager => lockfileOf(root).manager;

/** The pnpm that laid out node_modules, as it wrote itself into node_modules/.modules.yaml (`packageManager: pnpm@9.15.9`). */
export const pnpmThatInstalled = (root: string): string | undefined => {
  const top = lockfileOf(root).dir;
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    try {
      const found = /^packageManager:\s*['"]?pnpm@([^\s'"]+)/m.exec(fs.readFileSync(path.join(dir, 'node_modules', '.modules.yaml'), 'utf8'));
      if (found) return found[1];
    } catch {}
    if (dir === top || path.dirname(dir) === dir) return undefined;
  }
};

export const declaresManager = (root: string): boolean =>
  [root, lockfileOf(root).dir].some((dir) => {
    try {
      return !!(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { packageManager?: string }).packageManager;
    } catch {
      return false;
    }
  });

/** Every executable with this name on PATH, in order. */
const onPath = (name: string): string[] =>
  (process.env.PATH ?? '').split(path.delimiter).flatMap((dir) => {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return [file];
    } catch {
      return [];
    }
  });

export type PathProbe = { pnpms: () => { file: string; corepack: boolean; version?: string }[]; corepack: () => boolean };

const pathProbe: PathProbe = {
  pnpms: () =>
    onPath('pnpm').map((file) => {
      let real = file;
      try {
        real = fs.realpathSync(file);
      } catch {}
      // Corepack's shim is not asked its version: with no packageManager in package.json that alone fetches the latest pnpm.
      if (/corepack/.test(real)) return { file, corepack: true };
      const ran = spawnSync(file, ['--version'], { encoding: 'utf8', timeout: 10_000 });
      return { file, corepack: false, version: ran.status === 0 ? ran.stdout.trim() : undefined };
    }),
  corepack: () => onPath('corepack').length > 0,
};

const major = (version: string | undefined): string | undefined => version?.split('.')[0];

/**
 * How to run the project's package manager. A pnpm project whose package.json names no packageManager is run with
 * the pnpm that made its node_modules: corepack's shim would fetch the latest pnpm, and a pnpm of another major
 * refuses node_modules laid out by the old one (ERR_PNPM_PUBLIC_HOIST_PATTERN_DIFF).
 */
export const managerCommand = (root: string, probe: PathProbe = pathProbe): string[] => {
  const manager = managerOf(root);
  if (manager !== 'pnpm' || declaresManager(root)) return [manager];
  const wanted = pnpmThatInstalled(root);
  if (!wanted) return ['pnpm'];
  const own = probe.pnpms().find((p) => !p.corepack && major(p.version) === major(wanted));
  if (own) return [own.file];
  return probe.corepack() ? ['corepack', `pnpm@${wanted}`] : ['npx', '--yes', `pnpm@${wanted}`];
};

/** Corepack asks before it downloads, and may write packageManager into package.json: neither is ours to do. */
const managerEnv = (): NodeJS.ProcessEnv => ({ ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', COREPACK_ENABLE_AUTO_PIN: '0' });

const addCommand = (root: string, names: string[], dev: boolean, probe?: PathProbe): string[] => {
  const run = managerCommand(root, probe);
  const manager = managerOf(root);
  const verb = manager === 'npm' ? ['install', ...(dev ? ['--save-dev'] : [])] : ['add', ...(dev ? [manager === 'bun' ? '-d' : '-D'] : [])];
  return [...run, ...verb, ...names];
};

/**
 * The command that adds lynkeus-agent: the project's own package manager, at this CLI's version (the two are
 * released together and misread each other across releases). Not Expo's installer: lynkeus-agent is not in its
 * SDK's list, so it only passes the package on to the package manager, at its latest.
 */
export const agentInstallCommand = (root: string, probe?: PathProbe): string[] => addCommand(root, [`${AGENT}@${CLI_VERSION}`], false, probe);

// Yarn colors its report even into a pipe when FORCE_COLOR is set.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/**
 * What a failed install said, short enough for one line. npm ends its errors with where its logs are, so
 * the last lines alone told nothing; the reason (a peer range that does not match, say) comes before them. Yarn 2+
 * and pnpm report on stdout, between progress lines: only their error lines are taken from it.
 */
export const installFailure = (ran: { stderr?: string | null; stdout?: string | null; error?: Error }): string => {
  const fromStdout = (ran.stdout ?? '')
    .replace(ANSI, '')
    .split('\n')
    .filter((line) => /YN(?!0000)\d{4}:|ERR_PNPM_|^\s*(npm )?(error|ERR!)\b/i.test(line));
  return [...`${ran.stderr ?? ''}\n${ran.error?.message ?? ''}`.replace(ANSI, '').split('\n'), ...fromStdout]
    .map((line) =>
      line
        .replace(/^\s*➤\s*/, '')
        .replace(/^(npm (error|ERR!)|error|ERR_PNPM_\w+|YN\d{4}:)\s*[│·┌└]?\s*/, '')
        .trim(),
    )
    .filter(
      (line) => line && !/^code \w+$|^node_modules\/|_logs|complete log|full report|^Fix the upstream|^this command with|^to accept an incorrect/i.test(line),
    )
    .slice(0, 8)
    .join('; ');
};

/**
 * What to do when the project's package manager held a Lynkeus release back for being too new (Yarn's
 * npmMinimalAgeGate, which recent Yarn 4 sets by default, pnpm's minimumReleaseAge, npm's min-release-age, Bun's
 * minimumReleaseAge): the project's setting, so the person picks between an exception for these packages and an
 * older Lynkeus. Undefined for any other failure.
 */
export const ageGateHint = (manager: Manager, output: string, names: string[], command: string[]): string | undefined => {
  if (!AGE_GATED.test(output)) return undefined;
  // The exception names both packages Lynkeus installs: `headless init` after `init` would stop on the same gate.
  const bare = [...new Set([...names.map((n) => n.replace(/(.)@[^@/]*$/, '$1')), AGENT, 'lynkeus-headless'])];
  const list = bare.map((n) => `"${n}"`).join(', ');
  const exception = {
    yarn: `${command.length ? `run it once as \`YARN_NPM_MINIMAL_AGE_GATE=0 ${command.join(' ')}\` (that variable lifts Yarn's npmMinimalAgeGate for the one command), or ` : ''}let every Lynkeus release through: add \`npmPreapprovedPackages: [${list}]\` to .yarnrc.yml`,
    pnpm: `add \`minimumReleaseAgeExclude: [${list}]\` to pnpm-workspace.yaml`,
    npm: `add ${bare.map((n) => `\`min-release-age-exclude[]=${n}\``).join(' and ')} to .npmrc`,
    bun: `add \`minimumReleaseAgeExcludes = [${list}]\` under [install] in bunfig.toml`,
  }[manager];
  return `the project's package manager holds back releases newer than its minimum age, and this Lynkeus release is newer: ${exception}, then run it again; or use a Lynkeus release older than that age (the CLI and the agent at the same version)`;
};

const LYNKEUS_PACKAGES = [AGENT, 'lynkeus-headless'];
const AGE_GATED = /quarantined|NO_MATURE_MATCHING_VERSION|minimumReleaseAge|min-release-age|with a date before/i;

/**
 * Lets Lynkeus's own packages through Yarn's npmMinimalAgeGate in the project's .yarnrc.yml (`npmPreapprovedPackages`),
 * keeping what the file had. Only the packages named are let through, whatever their age; nothing else changes. The
 * line to say, or undefined when they were already there or the file cannot be read as YAML.
 */
export const preapproveLynkeus = (root: string, names: string[] = LYNKEUS_PACKAGES): string | undefined => {
  const file = path.join(root, '.yarnrc.yml');
  const doc = parseDocument(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  if (doc.errors.length) return undefined;
  const had = doc.get('npmPreapprovedPackages');
  const listed = had && typeof had === 'object' && 'toJSON' in had ? ((had as { toJSON: () => unknown }).toJSON() as unknown[]) : [];
  const added = names.filter((n) => !listed.includes(n));
  if (!added.length) return undefined;
  doc.set('npmPreapprovedPackages', [...listed, ...added]);
  fs.writeFileSync(file, doc.toString());
  return `added ${added.join(', ')} to npmPreapprovedPackages in .yarnrc.yml, so Yarn's minimum release age lets this Lynkeus pre-release through (only these packages; commit it so CI installs them too)`;
};

/**
 * An install of this CLI's own pre-release that Yarn's age gate held back is run again once its packages are
 * preapproved: a pre-release is always newer than the gate, and the person asked for it by running this CLI.
 */
const throughAgeGate = (
  root: string,
  command: string[],
  ran: { status: number | null; stdout?: string | null; stderr?: string | null },
): { ran: SpawnSyncReturns<string>; said: string } | undefined => {
  if (ran.status === 0 || !CLI_VERSION.includes('-') || managerOf(root) !== 'yarn' || !AGE_GATED.test(`${ran.stdout ?? ''}\n${ran.stderr ?? ''}`))
    return undefined;
  const said = preapproveLynkeus(root);
  if (!said) return undefined;
  return { ran: spawnSync(command[0]!, command.slice(1), { cwd: root, encoding: 'utf8', timeout: 300_000, env: managerEnv() }), said };
};

const hasAgent = (manifest: Manifest): boolean => !!(manifest.dependencies?.[AGENT] ?? manifest.devDependencies?.[AGENT]);

/** Adds lynkeus-agent to the app when it is not a dependency yet. It has native code, so the app is built again after. */
export const installAgent = (root: string): { text: string; ok: boolean } => {
  if (hasAgent(readManifest(root))) return { text: `${AGENT} is already a dependency`, ok: true };
  const command = agentInstallCommand(root);
  const first = spawnSync(command[0]!, command.slice(1), { cwd: root, encoding: 'utf8', timeout: 300_000, env: managerEnv() });
  const again = throughAgeGate(root, command, first);
  const ran = again?.ran ?? first;
  const note = again ? `${again.said}; ` : '';
  if (ran.status === 0) return { text: `${note}installed ${AGENT} (${command.join(' ')}); it has native code, so build the app again`, ok: true };
  const said = installFailure(ran);
  const gate = ageGateHint(managerOf(root), `${ran.stdout ?? ''}\n${ran.stderr ?? ''}`, [`${AGENT}@${CLI_VERSION}`], command);
  return {
    text: `could not install ${AGENT} with \`${command.join(' ')}\`${said ? `: ${said}` : ''}; ${gate ?? 'run it yourself'}, then \`lynkeus init\` again (the agent is not mounted until it is installed: the app would not build)`,
    ok: false,
  };
};

/** `optional`: a line that is not a fault when it fails (shown ○, not ✗). `group`: where status puts it. */
export type SetupCheck = { what: string; ok: boolean; fix?: string; optional?: boolean; group?: 'runs-on' | 'targets' | 'advice' };

/** What a project has of lynkeus and what it still lacks, each with the one thing that fixes it. Reads files only. */
export const setupChecks = (root: string): SetupCheck[] => {
  const manifest = readManifest(root);
  if (!manifest.dependencies && !manifest.devDependencies)
    return [{ what: 'a package.json here', ok: false, fix: 'run this from the app\u2019s folder (or pass --root)' }];
  const expo = !!(manifest.dependencies?.expo ?? manifest.devDependencies?.expo);
  const checks: SetupCheck[] = [];
  const depends = hasAgent(manifest);
  checks.push({ what: `${AGENT} is a dependency`, ok: depends, fix: '`lynkeus init` installs it' });
  if (depends)
    checks.push({
      what: `${AGENT} is installed`,
      ok: fs.existsSync(path.join(root, 'node_modules', AGENT, 'package.json')),
      fix: 'install the project\u2019s dependencies',
    });
  const mounted = mountedIn(root);
  checks.push({ what: mounted ? `${mounted} mounts the agent` : 'the app mounts the agent', ok: !!mounted, fix: '`lynkeus init` adds it to the entry' });
  if (!expo) {
    const babel = findFirst(root, BABEL_CANDIDATES);
    checks.push({
      what: 'babel.config.js has lynkeus-agent/babel',
      ok: !!babel && fs.readFileSync(path.join(root, babel), 'utf8').includes(TOKEN_PLUGIN),
      fix: '`lynkeus init` adds it',
    });
  }
  const token = readToken(root);
  checks.push({ what: 'the project has a token', ok: !!token, fix: '`lynkeus init` makes one in .lynkeus/token' });
  if (expo && token) {
    const env = path.join(root, EXPO_ENV);
    const given = !!process.env[EXPO_TOKEN] || (fs.existsSync(env) && new RegExp(`^${EXPO_TOKEN}=`, 'm').test(fs.readFileSync(env, 'utf8')));
    checks.push({ what: `Expo is given the token (${EXPO_TOKEN})`, ok: given, fix: '`lynkeus init` writes it to .env.local' });
  }
  if (mounted && metroWatches(root, expo))
    checks.push({
      what: 'Metro watches .lynkeus: what Lynkeus writes there shows "Refreshing..." over the app and its frames',
      ok: false,
      optional: true,
      fix: '`lynkeus init` tells Metro to leave it alone; restart Metro after',
    });
  return checks;
};

/** What `lynkeus headless start` runs on: jest hosts the app, Testing Library renders it, lynkeus-headless serves the agent. */
const HEADLESS_PACKAGES = ['jest', '@testing-library/react-native', 'lynkeus-headless'];

const resolvable = (root: string, name: string): boolean => {
  try {
    createRequire(path.join(root, 'package.json')).resolve(`${name}/package.json`);
    return true;
  } catch (error) {
    // A package whose exports leave package.json out is still there.
    return (error as { code?: string }).code === 'ERR_PACKAGE_PATH_NOT_EXPORTED';
  }
};

const JEST_PRESET = '@react-native/jest-preset';

/** The app's React Native version, when it is installed. */
const reactNativeVersion = (root: string): string | undefined => {
  try {
    const file = createRequire(path.join(root, 'package.json')).resolve('react-native/package.json');
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: string }).version;
  } catch {
    return undefined;
  }
};

// React Native 0.86 moved its jest preset out of `react-native`, which now throws when jest asks it for one.
const presetMoved = (version: string | undefined): boolean => {
  const [major, minor] = (version ?? '').split('.').map(Number);
  return major === 0 ? (minor ?? 0) >= 86 : (major ?? 0) > 0;
};

const JEST_EXPO = 'jest-expo';

const isExpo = (root: string): boolean => {
  const manifest = readManifest(root);
  return !!(manifest.dependencies?.expo ?? manifest.devDependencies?.expo);
};

/**
 * The jest preset the app needs and lacks: an Expo app's is jest-expo, which gives Expo's modules the native
 * side they look for (\`globalThis.expo\`); React Native 0.86 and later keep theirs out of \`react-native\`.
 */
const presetNeeded = (root: string): string | undefined => (isExpo(root) ? JEST_EXPO : presetMoved(reactNativeVersion(root)) ? JEST_PRESET : undefined);

/** The packages the headless host needs that this project cannot load yet. */
export const headlessMissing = (root: string): string[] =>
  [...HEADLESS_PACKAGES, ...[presetNeeded(root)].filter((p): p is string => !!p)].filter((name) => !resolvable(root, name));

/** The preset \`headless start\` gives jest when the app's own configuration names none. */
export const jestPreset = (root: string): string => (resolvable(root, JEST_EXPO) ? JEST_EXPO : resolvable(root, JEST_PRESET) ? JEST_PRESET : 'react-native');

const devInstallCommand = (root: string, names: string[]): string[] => addCommand(root, names, true);

const install = (root: string, command: string[], names: string[]): string => {
  const first = spawnSync(command[0]!, command.slice(1), { cwd: root, encoding: 'utf8', timeout: 300_000, env: managerEnv() });
  const again = throughAgeGate(root, command, first);
  const ran = again?.ran ?? first;
  if (ran.status === 0) return `${again ? `${again.said}; ` : ''}installed ${names.join(', ')} (${command.join(' ')})`;
  const said = installFailure(ran);
  // Lynkeus's own packages are the ones released days ago; the rest of what headless needs is older.
  const ours = command.filter((a) => a.startsWith('lynkeus-'));
  const gate = ageGateHint(managerOf(root), `${ran.stdout ?? ''}\n${ran.stderr ?? ''}`, ours.length ? ours : names, command);
  return `could not install ${names.join(', ')} with \`${command.join(' ')}\`${said ? `: ${said}` : ''}; ${gate ?? 'run it yourself'}`;
};

/** Adds what the headless host needs as development dependencies; a line saying what happened. */
/** The jest-expo range the app's Expo SDK names in its list of the versions it was tested with. */
const jestExpoRange = (root: string): string | undefined => {
  try {
    const file = createRequire(path.join(root, 'package.json')).resolve('expo/bundledNativeModules.json');
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>)[JEST_EXPO];
  } catch {
    return undefined;
  }
};

/** The version each missing package is added at: Lynkeus's own at this CLI's, React Native's preset at React Native's, jest-expo at the SDK's. */
export const headlessSpecs = (root: string, names: string[]): string[] =>
  names.map((name) => {
    if (name === 'lynkeus-headless') return `${name}@${CLI_VERSION}`;
    // The React Native preset is released with React Native, version for version.
    if (name === JEST_PRESET) return `${name}@${reactNativeVersion(root)}`;
    const range = name === JEST_EXPO ? jestExpoRange(root) : undefined;
    return range ? `${name}@${range}` : name;
  });

/** Adds what the headless host needs as development dependencies; a line saying what happened. */
export const installHeadless = (root: string): string => {
  const missing = headlessMissing(root);
  if (!missing.length) return `jest, Testing Library, lynkeus-headless and the ${jestPreset(root)} preset are installed`;
  const lines: string[] = [];
  // Expo's installer is only for a jest-expo whose range the SDK's list does not give: it runs the package manager
  // on its own terms, which is the corepack trap the project's manager avoids.
  const byExpo = missing.includes(JEST_EXPO) && !jestExpoRange(root);
  const plain = missing.filter((name) => !(byExpo && name === JEST_EXPO));
  if (plain.length) lines.push(install(root, devInstallCommand(root, headlessSpecs(root, plain)), plain));
  if (byExpo) lines.push(install(root, ['npx', 'expo', 'install', JEST_EXPO, '--', '--save-dev'], [JEST_EXPO]));
  return lines.join('\n');
};

/**
 * How a CI job installs the app. A pnpm project that declares no packageManager gets the pnpm that installed it here (else
 * the one its lockfile was written by): corepack's default is the latest major, which refuses a lockfile whose settings
 * an older one kept in package.json (pnpm 12 ignores `pnpm.overrides` and stops a frozen install).
 */
export const ciInstall = (root: string): string => {
  const { manager, dir } = lockfileOf(root);
  if (manager === 'npm') return 'npm ci';
  if (manager === 'yarn') return 'corepack enable && yarn install';
  if (manager === 'bun') return 'npx --yes bun install --frozen-lockfile';
  if (declaresManager(root)) return 'corepack enable && pnpm install --frozen-lockfile';
  let lock = '';
  try {
    lock = /^lockfileVersion:\s*'?(\d+)/m.exec(fs.readFileSync(path.join(dir, 'pnpm-lock.yaml'), 'utf8'))?.[1] ?? '';
  } catch {}
  const version = pnpmThatInstalled(root) ?? ({ '5': '7', '6': '8', '9': '9' } as Record<string, string>)[lock] ?? '9';
  return `npx --yes pnpm@${version} install --frozen-lockfile`;
};
