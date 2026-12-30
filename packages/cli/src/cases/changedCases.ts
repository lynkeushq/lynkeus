/**
 * The cases a branch changes without touching the app: case files added or edited, macros a case calls, and what in
 * lynkeus.config.json or beside the cases every run goes through. A diff of the app's source alone reaches none of
 * them, and CI passed such a branch without running anything.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { configFile, type LynkeusConfig } from '../config.js';
import { caseVersion } from './flakes.js';
import type { Case } from './format.js';

export type ChangedCases = {
  /** Each case to run, with why. */
  cases: { id: string; file: string; via: string }[];
  /** Why every case runs. */
  everything?: string;
};

/** Configuration every run goes through: a change there can change what any case does. */
const SHARED = ['launch', 'apiUrl', 'apiEnv', 'entry', 'language', 'locale', 'errorCopy'] as const;
const SHARED_CASES = [
  'nativeMocks',
  'nativeHttp',
  'fixtures',
  'inspect',
  'refs',
  'interruptions',
  'serverEvents',
  'appEvents',
  'targets',
  'flows',
  'dir',
] as const;

const NOT_A_CASE = /^(README|FORMAT|CATALOG)\.md$/i;

/**
 * Repository-relative paths whose working-tree content is what `base` itself holds (both without the file counts too):
 * whatever happened since the branch left `base`, they are no part of the change against it. A base made of the
 * working tree (a snapshot commit) then differs only where the tree does, as `git diff <base>` says.
 */
export const sameAsBase = (top: string, base: string, files: string[]): Set<string> => {
  const same = new Set<string>();
  if (!files.length) return same;
  const git = (args: string[], input: string) =>
    execFileSync('git', args, { cwd: top, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  try {
    const atBase = git(['cat-file', '--batch-check=%(objectname)'], `${files.map((f) => `${base}:${f}`).join('\n')}\n`).split('\n');
    const present = files.filter((f) => fs.existsSync(path.join(top, f)));
    const hashes = present.length ? git(['hash-object', '--stdin-paths'], `${present.join('\n')}\n`).split('\n') : [];
    const now = new Map(present.map((f, i) => [f, hashes[i]]));
    files.forEach((f, i) => {
      const was = atBase[i] ?? '';
      const missing = was.endsWith(' missing');
      if (now.has(f) ? !missing && now.get(f) === was.trim() : missing) same.add(f);
    });
  } catch {
    // Without git's answer every file counts as changed, as before.
  }
  return same;
};

/** Where a diff against `base` starts: where HEAD left it, and whether that is `base` itself; undefined outside git. */
export const diffFrom = (root: string, base: string): { at: string; tip: string } | undefined => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    return { at: git('merge-base', base, 'HEAD'), tip: git('rev-parse', '--verify', `${base}^{commit}`) };
  } catch {
    return undefined;
  }
};

/** Files changed against `base`, the working tree and untracked ones included, as absolute paths; empty outside git. */
const changedPaths = (root: string, base: string): { paths: string[]; untracked: Set<string>; before: (file: string) => string | undefined } => {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  let top: string;
  let at: string;
  try {
    top = git('rev-parse', '--show-toplevel').trim();
    at = git('merge-base', base, 'HEAD').trim();
  } catch {
    return { paths: [], untracked: new Set(), before: () => undefined };
  }
  const others = git('ls-files', '--others', '--exclude-standard', '--full-name', top).split('\n').filter(Boolean);
  const named = [...new Set([...git('diff', '--name-only', at).split('\n').filter(Boolean), ...others])];
  const same = sameAsBase(top, base, named);
  const paths = named.filter((f) => !same.has(f)).map((f) => path.join(top, f));
  return {
    paths,
    untracked: new Set(others.filter((f) => !same.has(f)).map((f) => real(path.join(top, f)))),
    before: (file) => {
      try {
        return git('show', `${at}:${path.relative(top, file).split(path.sep).join('/')}`);
      } catch {
        return undefined;
      }
    },
  };
};

const real = (file: string): string => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

const parse = (text: string | undefined): LynkeusConfig | undefined => {
  if (text === undefined) return {};
  try {
    return JSON.parse(text) as LynkeusConfig;
  } catch {
    return undefined;
  }
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The macro names a list of steps calls, through the macros they call. */
const called = (value: unknown, macros: Record<string, unknown[]>, seen = new Set<string>()): Set<string> => {
  JSON.stringify(value, (key, v) => {
    for (const name of [key, typeof v === 'string' ? v : '']) {
      if (macros[name] && !seen.has(name)) {
        seen.add(name);
        called(macros[name], macros, seen);
      }
    }
    return v;
  });
  return seen;
};

const configChanges = (root: string, config: LynkeusConfig, cases: Case[], before: (file: string) => string | undefined): ChangedCases => {
  const name = path.basename(configFile(root));
  const was = parse(before(configFile(root)));
  const now = parse(fs.existsSync(configFile(root)) ? fs.readFileSync(configFile(root), 'utf8') : undefined);
  if (!was || !now) return { cases: [], everything: `${name} changed and one side is not JSON Lynkeus can compare` };
  const shared = [
    ...SHARED.filter((k) => !same(was[k], now[k])),
    ...SHARED_CASES.filter((k) => !same(was.cases?.[k], now.cases?.[k])).map((k) => `cases.${k}`),
  ];
  if (shared.length) return { cases: [], everything: `${name} changed ${shared.join(', ')}, which every case runs with` };
  const oldMacros = was.cases?.macros ?? {};
  const newMacros = now.cases?.macros ?? {};
  const changed = [...new Set([...Object.keys(oldMacros), ...Object.keys(newMacros)])].filter((m) => !same(oldMacros[m], newMacros[m]));
  if (!changed.length) return { cases: [] };
  const interrupted = called(config.cases?.interruptions ?? [], newMacros);
  const inWay = changed.filter((m) => interrupted.has(m));
  if (inWay.length) return { cases: [], everything: `${name} changed ${inWay.join(', ')}, which an interruption runs before any step` };
  // A case's version is its steps and the macros they call: it differs exactly when one of those changed.
  return {
    cases: cases
      .filter((c) => caseVersion(c, oldMacros) !== caseVersion(c, newMacros))
      .map((c) => {
        const used = called(
          [...c.setup, ...c.steps, ...c.teardown].map((s) => ({ [s.verb]: s.value })),
          { ...oldMacros, ...newMacros },
        );
        return { id: c.id, file: c.file, via: `macro ${changed.filter((m) => used.has(m)).join(', ')} changed in ${name}` };
      }),
  };
};

/**
 * What changed of the Lynkeus side of the project against `base`: the case files themselves, the configuration, and
 * the files beside the cases that every run uses (the headless entry, the fixtures server).
 */
export const changedCases = (root: string, base: string, config: LynkeusConfig, cases: Case[], entry?: string): ChangedCases => {
  const { paths, untracked, before } = changedPaths(root, base);
  if (!paths.length) return { cases: [] };
  const changed = new Set(paths.map(real));
  const home = config.cases?.base ?? root;
  const dir = real(path.resolve(home, config.cases?.dir ?? 'cases'));
  const caseByFile = new Map(cases.map((c) => [real(c.file), c]));
  const own: ChangedCases['cases'] = [...changed].flatMap((file) => {
    const c = caseByFile.get(file);
    return c ? [{ id: c.id, file: c.file, via: `${path.relative(root, c.file)} changed` }] : [];
  });
  const fixtures = (config.cases?.fixtures?.command ?? '').split(/\s+/).filter((word) => /\.[cm]?[jt]sx?$|\.(sh|py|rb)$/.test(word));
  const used = new Set([...(entry ? [path.resolve(root, entry)] : []), ...fixtures.map((f) => path.resolve(home, f))].map(real));
  const support = [...changed].find(
    (file) =>
      !caseByFile.has(file) && (used.has(file) || (file.startsWith(`${dir}${path.sep}`) && !file.endsWith('.md') && !NOT_A_CASE.test(path.basename(file)))),
  );
  if (support)
    return {
      cases: own,
      everything: `${path.relative(real(root), support)} changed, which the cases run with${
        untracked.has(support) ? ` (it is not committed: commit the Lynkeus setup, or pass as base a commit that holds it)` : ''
      }`,
    };
  const fromConfig = changed.has(real(configFile(root))) ? configChanges(root, config, cases, before) : { cases: [] };
  if (fromConfig.everything) return { cases: own, everything: fromConfig.everything };
  const listed = new Set(own.map((c) => c.id));
  return { cases: [...own, ...fromConfig.cases.filter((c) => !listed.has(c.id))] };
};
