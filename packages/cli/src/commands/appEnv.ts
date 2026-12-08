/**
 * What `headless` reads off the app instead of assuming it: the environment variable its API address comes from
 * (if any), and which installed packages ship code jest must transpile.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { LynkeusConfig } from '../config.js';

const SKIP = new Set(['node_modules', 'ios', 'android', 'build', 'dist', 'web-build', 'coverage', '__tests__', '__mocks__']);
const CODE = /\.[cm]?[jt]sx?$/;
const MAX_FILES = 3000;

const sourceFiles = (root: string): string[] => {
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
      } else if (CODE.test(e.name) && !/\.(test|spec)\.[jt]sx?$/.test(e.name)) out.push(full);
    }
  };
  walk(root);
  return out;
};

const ADDRESS = /process\.env\.([A-Z][A-Z0-9_]*)/g;
const LOOKS_LIKE_ADDRESS = /(URL|URI|HOST|ENDPOINT|ORIGIN|DOMAIN)/;

/** The env var the app most often reads an address from (`process.env.EXPO_PUBLIC_API_URL`), or undefined when it reads none. */
export const detectApiEnv = (root: string): string | undefined => {
  const counts = new Map<string, number>();
  for (const file of sourceFiles(root)) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const m of text.matchAll(ADDRESS)) {
      const name = m[1]!;
      if (name.startsWith('LYNKEUS_') || !LOOKS_LIKE_ADDRESS.test(name)) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
};

/**
 * What lynkeus.config.json adds to this process's environment wherever the app's JavaScript is bundled (Metro for a
 * device, fastsim-bundle, the headless host's transform): `apiUrl` under `apiEnv` when the environment sets no
 * value there, then `build.env`, which wins over the environment as it does for the device build. The bundler
 * inlines `process.env`, so a value left out here is whatever the shell that started Lynkeus happened to export.
 */
export const projectBuildEnv = (
  config: Pick<LynkeusConfig, 'apiUrl' | 'build'>,
  apiEnv: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> => ({
  ...(config.apiUrl && apiEnv && !env[apiEnv] ? { [apiEnv]: config.apiUrl } : {}),
  ...config.build?.env,
});

/** The env var the app reads its API address from (the config's `apiEnv`, else the one its source reads) and what the config adds to the bundler's environment. */
export const appBuildEnv = (config: LynkeusConfig, root: string): { apiEnv?: string; env: Record<string, string> } => {
  const apiEnv = config.apiEnv ?? detectApiEnv(root);
  return { ...(apiEnv ? { apiEnv } : {}), env: projectBuildEnv(config, apiEnv) };
};

// What every React Native app has untranspiled, by convention of the ecosystem, whatever it depends on.
const ALWAYS = ['(jest-)?react-native[^/]*', '@react-native[^/]*', 'expo(nent)?', '@expo(nent)?/.*', 'expo-.*', '@unimodules', 'unimodules', 'lynkeus-[^/]+'];

type Manifest = {
  type?: string;
  main?: unknown;
  module?: string;
  exports?: unknown;
  'react-native'?: unknown;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const readJson = (file: string): Manifest | undefined => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
  } catch {
    return undefined;
  }
};

const ESM = /^\s*(import\s[^(]|export\s)/m;
const FLOW_OR_JSX = /@flow\b|<[A-Z][\w.]*[\s/>]/;

// The first condition of an export that React Native's jest environment takes, in the package's own order.
const JEST_CONDITIONS = new Set(['react-native', 'require', 'default']);

const exportTarget = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return exportTarget(value[0]);
  if (!value || typeof value !== 'object') return undefined;
  const found = Object.entries(value).find(([key]) => JEST_CONDITIONS.has(key));
  return found && exportTarget(found[1]);
};

const mainExport = (exports: unknown): string | undefined =>
  exports && typeof exports === 'object' && '.' in exports ? exportTarget((exports as Record<string, unknown>)['.']) : exportTarget(exports);

/** Whether the file jest would load from the package is something only a transform makes runnable. */
const needsTransform = (dir: string, manifest: Manifest): boolean => {
  if (manifest.type === 'module') return true;
  const rn = manifest['react-native'];
  // `exports` wins over the fields: @sentry/core's main is CommonJS while its react-native export is ES modules.
  const exported = mainExport(manifest.exports);
  if (exported?.endsWith('.mjs')) return true;
  const entry = exported ?? (typeof rn === 'string' ? rn : typeof manifest.main === 'string' ? manifest.main : 'index.js');
  for (const candidate of [entry, `${entry}.js`, path.join(entry, 'index.js')]) {
    try {
      const text = fs.readFileSync(path.join(dir, candidate), 'utf8').slice(0, 20000);
      return ESM.test(text) || FLOW_OR_JSX.test(text);
    } catch {
      // try the next spelling
    }
  }
  return false;
};

const literal = (name: string) => name.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/**
 * The packages jest must transpile: the ecosystem's own, and every package the app depends on (directly or through
 * another) whose entry is ES modules, Flow or JSX. Read from node_modules, so a dependency added later is covered.
 */
export const transformPackages = (root: string, limit = 1500): string[] => {
  const found = new Set<string>();
  const seen = new Set<string>();
  // The host's own packages too, which an app has as development dependencies.
  const queue = [...Object.keys({ ...readJson(path.join(root, 'package.json'))?.dependencies }), 'lynkeus-headless', '@testing-library/react-native'];
  const dirOf = (name: string): string | undefined => {
    for (let dir = root; ; dir = path.dirname(dir)) {
      const candidate = path.join(dir, 'node_modules', name);
      if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
      if (path.dirname(dir) === dir) return undefined;
    }
  };
  while (queue.length && seen.size < limit) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const dir = dirOf(name);
    const manifest = dir ? readJson(path.join(dir, 'package.json')) : undefined;
    if (!dir || !manifest) continue;
    // Babel transpiling itself (or its plugins) fails; they run in Node as they ship.
    if (!/^(@babel\/|babel-)/.test(name) && needsTransform(dir, manifest)) found.add(name);
    queue.push(...Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }));
  }
  return [...ALWAYS, ...[...found].sort().map(literal)];
};

/** The transformIgnorePatterns that let those through, under a flat node_modules or pnpm's .pnpm store. */
export const transformIgnorePattern = (root: string): string => `node_modules/(?!(?:\\.pnpm/[^/]+/node_modules/)?(${transformPackages(root).join('|')})/)`;

const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

/**
 * What the app's jest setup files mock: stand-ins that isolate a unit test (i18n answering keys, a store, a
 * reshaped React Native `Image`), wrong for a host that runs the whole app. The host takes them back; what the app
 * needs mocked to be hosted goes in the headless entry, and native modules nobody mocks get the host's own answers.
 * A setup file that reads LYNKEUS_HEADLESS already decides for itself and is left alone. Read statically from the
 * config's setupFiles and setupFilesAfterEnv.
 */
export const setupMocks = (root: string, config: string): string[] => {
  const files = [...config.matchAll(/setupFiles(?:AfterEnv)?['"]?\s*:\s*\[([^\]]*)\]/g)].flatMap((m) =>
    [...m[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((f) => f[1]!),
  );
  const mocks = new Set<string>();
  for (const spec of files) {
    if (!spec.startsWith('.') && !spec.startsWith('<rootDir>')) continue;
    const base = path.resolve(root, spec.replace('<rootDir>', '.'));
    const file = [base, ...['.ts', '.tsx', '.js', '.jsx'].map((e) => base + e)].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!file) continue;
    const text = withoutComments(fs.readFileSync(file, 'utf8'));
    if (text.includes('LYNKEUS_HEADLESS')) continue;
    for (const m of text.matchAll(/jest\.(?:do)?[mM]ock\(\s*['"]([^'"]+)['"]/g))
      mocks.add(m[1]!.startsWith('.') ? path.resolve(path.dirname(file), m[1]!) : m[1]!);
  }
  return [...mocks];
};

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether code reads the native module `name`: by its quoted name (the registry, Expo), off NativeModules, or destructured from it. */
const readsNativeModule = (text: string, name: string): boolean => {
  const n = escaped(name);
  return new RegExp(`(['"\`])${n}\\1|NativeModules\\??\\.${n}\\b|\\{[^}]*\\b${n}\\b[^}]*\\}\\s*=\\s*NativeModules\\b`).test(text);
};

const packageReads = (dir: string, modules: string[], limit = 600): string[] => {
  const found = new Set<string>();
  let seen = 0;
  const walk = (at: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen >= limit || found.size === modules.length) return;
      const full = path.join(at, e.name);
      if (e.isDirectory()) {
        if (!['node_modules', 'android', 'ios', 'windows', 'macos', '__tests__'].includes(e.name) && !e.name.startsWith('.')) walk(full);
      } else if (CODE.test(e.name) && !e.name.endsWith('.d.ts')) {
        seen += 1;
        let text: string;
        try {
          text = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        for (const m of modules) if (!found.has(m) && readsNativeModule(text, m)) found.add(m);
      }
    }
  };
  walk(dir);
  return [...found];
};

/** The `moduleNameMapper` entries a jest config written as JavaScript or JSON gives, read statically: pattern → path. */
export const moduleNameMappings = (config: string): [string, string][] => {
  const at = config.search(/moduleNameMapper['"]?\s*:\s*\{/);
  if (at < 0) return [];
  const open = config.indexOf('{', at);
  let depth = 0;
  let end = open;
  for (; end < config.length; end++) {
    if (config[end] === '{') depth++;
    else if (config[end] === '}' && --depth === 0) break;
  }
  const block = withoutComments(config.slice(open + 1, end));
  const unquote = (s: string) => s.replace(/\\(.)/g, '$1');
  return [...block.matchAll(/(['"])((?:\\.|(?!\1).)*)\1\s*:\s*(['"])((?:\\.|(?!\3).)*)\3/g)].map((m) => [unquote(m[2]!), unquote(m[4]!)]);
};

/**
 * A native module the cases config's `nativeMocks` sets that the app's jest setup answers with a unit-test mock first:
 * a file in the `__mocks__` folder beside node_modules, which jest uses for that package with no `jest.mock`, or a
 * `moduleNameMapper` entry that sends the app's own wrapper of the module to a mock file. Neither mock reads the native
 * module, so the values never reached the headless host, while FastSim and a device run the library or the wrapper over
 * them (an "update required" gate then refused headless alone). `real` is the app's wrapper the mapper hides, when one
 * file of the app's source is it.
 */
export type NativeMockShadow =
  | { module: string; kind: 'package'; name: string; mock: string }
  | { module: string; kind: 'mapper'; pattern: string; mock: string; real?: string };

export const nativeMockShadows = (root: string, config: string, nativeMocks: Record<string, unknown> | undefined): NativeMockShadow[] => {
  const modules = [...new Set(Object.keys(nativeMocks ?? {}).map((k) => k.split('.')[0]!))].filter(Boolean);
  if (!modules.length) return [];
  const shadows: NativeMockShadow[] = [];
  const mocksDir = path.join(root, '__mocks__');
  const mockFiles: [string, string][] = [];
  try {
    for (const e of fs.readdirSync(mocksDir, { withFileTypes: true })) {
      if (e.isFile() && CODE.test(e.name)) mockFiles.push([e.name.replace(CODE, ''), path.join('__mocks__', e.name)]);
      else if (e.isDirectory() && e.name.startsWith('@'))
        for (const f of fs.readdirSync(path.join(mocksDir, e.name)))
          if (CODE.test(f)) mockFiles.push([`${e.name}/${f.replace(CODE, '')}`, path.join('__mocks__', e.name, f)]);
    }
  } catch {
    // no __mocks__ folder
  }
  for (const [name, mock] of mockFiles) {
    const dir = path.join(root, 'node_modules', name);
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue;
    for (const module of packageReads(dir, modules)) shadows.push({ module, kind: 'package', name, mock });
  }
  const mappers = moduleNameMappings(config).filter(([, target]) => /(^|\/)__mocks__\/|mock/i.test(target));
  if (mappers.length) {
    const sources = sourceFiles(root).map((file) => ({ file, rel: path.relative(root, file).replace(/\\/g, '/') }));
    for (const [pattern, target] of mappers) {
      let re: RegExp;
      try {
        re = new RegExp(pattern);
      } catch {
        continue;
      }
      const wrappers = sources.filter((s) => re.test(s.rel.replace(CODE, '')));
      for (const module of modules) {
        const real = wrappers.filter((s) => readsNativeModule(fs.readFileSync(s.file, 'utf8'), module));
        if (!real.length && !re.test(module)) continue;
        shadows.push({ module, kind: 'mapper', pattern, mock: target.replace('<rootDir>/', ''), ...(real.length === 1 ? { real: real[0]!.rel } : {}) });
      }
    }
  }
  return shadows;
};

/** What a shadow costs and what the host does about it, for the host's start and `headless doctor`. */
export const describeShadow = (s: NativeMockShadow): string =>
  s.kind === 'package'
    ? `${s.module} (nativeMocks): ${s.mock} stands in for ${s.name} in the app's jest setup and never reads ${s.module}; the host takes it back, so ${s.name} runs over the values as on FastSim`
    : s.real
      ? `${s.module} (nativeMocks): the jest config maps ${s.pattern} to ${s.mock}, which never reads ${s.module}; the host runs ${s.real} instead, so it reads the values as on FastSim`
      : `${s.module} (nativeMocks): the jest config maps ${s.pattern} to ${s.mock}, which never reads ${s.module}, so the values do not reach headless; mock that module with them in the headless entry`;
