/**
 * What a native module's members are, as its TurboModule spec declares them: a method, or a constant of
 * `getConstants()`. Lynkeus FastSim answers a member it does not know with a function, so a read the app never called
 * is either a method the app only took a reference to (`setFocusTo: Native.setFocusTo`), which is fine, or a constant
 * that read as true. The spec tells the two apart; without one nothing can.
 *
 * The specs are found where codegen finds them: the folder `codegenConfig.jsSrcsDir` names in the package.json of the
 * app and of each package in its node_modules.
 */
import fs from 'node:fs';
import path from 'node:path';

export type NativeMemberKind = 'method' | 'constant';

/** Module name, then member name. */
export type NativeSpecs = Map<string, Map<string, NativeMemberKind>>;

const MAX_SPEC_BYTES = 256 * 1024;

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/** The text between the brace at `open` and the one that closes it. */
const braced = (text: string, open: number): string | undefined => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return undefined;
};

/** The members of an object type's body, split where a member ends at the top level. */
const members = (body: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if ('{([<'.includes(c)) depth++;
    else if ('})]'.includes(c) || (c === '>' && body[i - 1] !== '=')) depth--;
    else if (depth === 0 && (c === ';' || c === ',' || c === '\n')) {
      out.push(body.slice(start, i));
      start = i + 1;
    }
  }
  out.push(body.slice(start));
  return out.map((m) => m.trim()).filter(Boolean);
};

const MEMBER = /^(?:readonly\s+)?\+?([A-Za-z_$][\w$]*)\??\s*(\(|:)/;

/** The constants `getConstants` returns, written inline or as a named type of the spec (Mattermost's `() => Constants`). */
const constantsOf = (member: string, text: string): string[] => {
  const arrow = member.search(/=>|\)\s*:/);
  const open = arrow < 0 ? -1 : member.indexOf('{', arrow);
  let body = open < 0 ? undefined : braced(member, open);
  const named = body === undefined && arrow >= 0 ? /^(?:=>|\)\s*:)\s*([A-Za-z_$][\w$]*)\s*;?\s*$/.exec(member.slice(arrow))?.[1] : undefined;
  const declared = named ? new RegExp(`(?:interface|type)\\s+${named}\\b[^{]*\\{`).exec(text) : null;
  if (declared) body = braced(text, declared.index + declared[0].length - 1);
  if (body === undefined) return [];
  return members(body.replace(/^\|/, '').replace(/\|$/, ''))
    .map((m) => MEMBER.exec(m)?.[1])
    .filter((name): name is string => name !== undefined);
};

/** The text after the parenthesis that opens at `open` closes, or undefined when it never does. */
const afterParens = (text: string, open: number): string | undefined => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(i + 1);
  }
  return undefined;
};

/**
 * Whether a method member answers with a Promise: `load(): Promise<X>` and `load: () => Promise<X>` do, `isTablet():
 * boolean` and `getWindowDimensions: () => Dimensions` return their value at once. Undefined when it cannot tell.
 */
const returnsPromise = (member: string, name: string): boolean | undefined => {
  const rest = member
    .slice(member.indexOf(name) + name.length)
    .replace(/^\?/, '')
    .trimStart();
  const open = rest.startsWith('(') ? 0 : rest.startsWith(':') ? rest.indexOf('(') : -1;
  if (open < 0) return undefined;
  const after = afterParens(rest, open)?.trimStart();
  const type = after?.startsWith('=>') ? after.slice(2) : after?.startsWith(':') ? after.slice(1) : undefined;
  return type === undefined ? undefined : /^\s*Promise\s*</.test(type);
};

/** The module a spec file registers and the kind of each member, from its source; undefined when it registers none. */
export const parseSpec = (source: string): { module: string; members: Map<string, NativeMemberKind>; sync: Set<string> } | undefined => {
  const text = withoutComments(source);
  const registered = /TurboModuleRegistry\.(?:get|getEnforcing)\s*<\s*([\w$]+)\s*>\s*\(\s*['"]([^'"]+)['"]/.exec(text);
  if (!registered) return undefined;
  const [, specName, module] = registered;
  const declared = new RegExp(`(?:interface|type)\\s+${specName}\\b[^{]*\\{`).exec(text);
  const body = declared ? braced(text, declared.index + declared[0].length - 1) : undefined;
  if (body === undefined) return undefined;
  const kinds = new Map<string, NativeMemberKind>();
  const sync = new Set<string>();
  for (const member of members(body.replace(/^\|/, '').replace(/\|$/, ''))) {
    const found = MEMBER.exec(member);
    if (!found) continue;
    const name = found[1]!;
    if (name === 'getConstants') {
      for (const constant of constantsOf(member, text)) kinds.set(constant, 'constant');
      continue;
    }
    const type = found[2] === '(' ? '(' : member.slice(found[0].length).trimStart();
    kinds.set(name, type.startsWith('(') ? 'method' : 'constant');
    if (type.startsWith('(') && returnsPromise(member, name) === false) sync.add(name);
  }
  return { module: module!, members: kinds, sync };
};

const specDir = (pkgDir: string): string | undefined => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as { codegenConfig?: { jsSrcsDir?: unknown } };
    const dir = manifest.codegenConfig?.jsSrcsDir;
    return typeof dir === 'string' ? path.join(pkgDir, dir) : undefined;
  } catch {
    return undefined;
  }
};

const packageDirs = (root: string): string[] => {
  const modules = path.join(root, 'node_modules');
  const out = [root];
  let names: string[] = [];
  try {
    names = fs.readdirSync(modules);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name.startsWith('.')) continue;
    if (!name.startsWith('@')) {
      out.push(path.join(modules, name));
      continue;
    }
    try {
      for (const scoped of fs.readdirSync(path.join(modules, name))) out.push(path.join(modules, name, scoped));
    } catch {
      // A scope folder that cannot be read has no specs to offer.
    }
  }
  return out;
};

const specFiles = (dir: string, depth = 2): string[] => {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return depth > 0 && e.name !== 'node_modules' && e.name !== '__tests__' ? specFiles(file, depth - 1) : [];
    return /\.(ts|tsx|js|jsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [file] : [];
  });
};

/** The members of `modules` as the specs under `root` declare them; a module with no spec found is left out. */
const specsOf = (root: string, modules: Iterable<string>): Map<string, NonNullable<ReturnType<typeof parseSpec>>> => {
  const wanted = new Set(modules);
  const specs = new Map<string, NonNullable<ReturnType<typeof parseSpec>>>();
  if (wanted.size === 0) return specs;
  for (const pkg of [...new Set([...packageDirs(root), ...workspaceDirs(root)])]) {
    const dir = specDir(pkg);
    if (!dir) continue;
    for (const file of specFiles(dir)) {
      let source: string;
      try {
        if (fs.statSync(file).size > MAX_SPEC_BYTES) continue;
        source = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      if (!source.includes('TurboModuleRegistry')) continue;
      const spec = parseSpec(source);
      if (spec && wanted.has(spec.module) && !specs.has(spec.module)) specs.set(spec.module, spec);
    }
  }
  return specs;
};

export const readNativeSpecs = (root: string, modules: Iterable<string>): NativeSpecs =>
  new Map([...specsOf(root, modules)].map(([module, spec]) => [module, spec.members]));

/** The methods of `modules` whose spec declares a value returned at once, not a Promise: module, then method names. */
export const readSyncMethods = (root: string, modules: Iterable<string>): Map<string, Set<string>> =>
  new Map([...specsOf(root, modules)].map(([module, spec]) => [module, spec.sync]));

/** The app's own packages its workspaces name (`libraries/*`, `packages/@scope/*`), where a module's spec may live too. */
const workspaceDirs = (root: string): string[] => {
  let globs: string[] = [];
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { workspaces?: string[] | { packages?: string[] } };
    globs = Array.isArray(manifest.workspaces) ? manifest.workspaces : (manifest.workspaces?.packages ?? []);
  } catch {
    return [];
  }
  return globs.flatMap((glob) => {
    if (!glob.endsWith('/*')) return fs.existsSync(path.join(root, glob, 'package.json')) ? [path.join(root, glob)] : [];
    const parent = path.join(root, glob.slice(0, -2));
    try {
      return fs.readdirSync(parent).map((name) => path.join(parent, name));
    } catch {
      return [];
    }
  });
};

export type NativeOwner = { pkg: string; spec: string; constants: string[] };

/**
 * The package whose spec registers native module `module` (as TurboModuleRegistry.get or Expo's
 * requireNativeModule names it), the spec file relative to the app, and the constants its `getConstants` declares:
 * what a host that answered nothing for them needs to be given (trial run 34: FastSim's RNUtils was
 * @mattermost/rnutils's, in libraries/@mattermost/rnutils/src/NativeRNUtils.ts).
 */
export const nativeModuleOwner = (root: string, module: string): NativeOwner | undefined => {
  const named = new RegExp(
    `(?:TurboModuleRegistry\\.(?:get|getEnforcing)\\s*<[^>]*>\\s*|requireNativeModule\\s*(?:<[^>]*>)?\\s*)\\(\\s*['"]${module.replace(/[$]/g, '\\$')}['"]`,
  );
  for (const pkg of [...new Set([...packageDirs(root), ...workspaceDirs(root)])]) {
    const dir = specDir(pkg);
    if (!dir) continue;
    for (const file of specFiles(dir)) {
      let source: string;
      try {
        if (fs.statSync(file).size > MAX_SPEC_BYTES) continue;
        source = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      if (!named.test(withoutComments(source))) continue;
      let name = path.basename(pkg);
      try {
        name = (JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')) as { name?: string }).name ?? name;
      } catch {}
      const spec = parseSpec(source);
      const constants = spec?.module === module ? [...spec.members].filter(([, kind]) => kind === 'constant').map(([member]) => member) : [];
      let real: string;
      try {
        // A workspace package is linked into node_modules; name it where its source lives.
        real = path.relative(fs.realpathSync(root), fs.realpathSync(file));
      } catch {
        real = path.relative(root, file);
      }
      return { pkg: name, spec: real, constants };
    }
  }
  return undefined;
};
