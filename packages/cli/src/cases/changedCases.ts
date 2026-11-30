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

/** Files changed against `base`, the working tree and untracked ones included, as absolute paths; empty outside git. */
const changedPaths = (root: string, base: string): { paths: string[]; before: (file: string) => string | undefined } => {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  let top: string;
  let at: string;
  try {
    top = git('rev-parse', '--show-toplevel').trim();
    at = git('merge-base', base, 'HEAD').trim();
  } catch {
    return { paths: [], before: () => undefined };
  }
  const named = [git('diff', '--name-only', at), git('ls-files', '--others', '--exclude-standard', '--full-name', top)].join('\n');
  const paths = [...new Set(named.split('\n').filter(Boolean))].map((f) => path.join(top, f));
  return {
    paths,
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
  const { paths, before } = changedPaths(root, base);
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
  if (support) return { cases: own, everything: `${path.relative(real(root), support)} changed, which the cases run with` };
  const fromConfig = changed.has(real(configFile(root))) ? configChanges(root, config, cases, before) : { cases: [] };
  if (fromConfig.everything) return { cases: own, everything: fromConfig.everything };
  const listed = new Set(own.map((c) => c.id));
  return { cases: [...own, ...fromConfig.cases.filter((c) => !listed.has(c.id))] };
};
