import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bundleInputs, changedInput, keepInputs, snapshotInputs } from './bundleInputs.js';

const SOURCE = /\.(?:[cm]?[jt]sx?|json)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const NOT_APP_CODE = new Set(['node_modules', 'ios', 'android', 'build', 'dist', 'coverage', 'web-build', '__tests__', '__mocks__']);
// A walk that big is not an app's own code any more; a bundle is better left unchecked than a run held up.
const MAX_ENTRIES = 20_000;

const RUN = /("[^"]*fastsim-run"|'[^']*fastsim-run'|[^\s"']*fastsim-run)\s+("[^"]+"|'[^']+'|[^\s"']+)/;

const unquote = (word: string): string => word.replace(/^["']|["']$/g, '').replace(/^~(?=\/)/, os.homedir());

/** Whether a host command starts a Lynkeus FastSim host (`fastsim-run <bundle dir> {port}`). */
export const startsFastsim = (command: string | undefined): boolean => command !== undefined && RUN.test(command);

/** The bundle folder a `fastsim-run <bundle dir> {port}` host command names, resolved; undefined for any other command. */
export const fastsimBundleDir = (command: string, cwd: string): string | undefined => {
  const given = RUN.exec(command)?.[2];
  if (!given) return undefined;
  const dir = unquote(given);
  if (dir.includes('{') || dir.includes('$')) return undefined;
  return path.resolve(cwd, dir);
};

/** The `fastsim-bundle` beside the `fastsim-run` a host command starts (or on the PATH, for a bare `fastsim-run`), if it is there. */
export const fastsimBundler = (command: string, cwd: string, envPath: string | undefined = process.env.PATH): string | undefined => {
  const given = RUN.exec(command)?.[1];
  if (!given) return undefined;
  const run = unquote(given);
  if (run.includes('$') || run.includes('{')) return undefined;
  const dirs = run.includes('/') ? [path.dirname(path.resolve(cwd, run))] : (envPath ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const bundler = path.join(dir, 'fastsim-bundle');
    try {
      fs.accessSync(bundler, fs.constants.X_OK);
      return bundler;
    } catch {
      // not in this folder
    }
  }
  return undefined;
};

/**
 * The app's newest source file and when it changed, leaving out dependencies, native projects, tests, `skip` and the
 * files `ignore` names (by their full path).
 */
export const newestSource = (appDir: string, skip: string[] = [], ignore?: (file: string) => boolean): { file: string; mtimeMs: number } | undefined => {
  const skipped = new Set(skip.map((dir) => path.resolve(appDir, dir)));
  let newest: { file: string; mtimeMs: number } | undefined;
  let seen = 0;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++seen > MAX_ENTRIES) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // A run's folder (`--out`, `ci`'s lynkeus-run) is output, however recently written.
        if (!NOT_APP_CODE.has(entry.name) && !skipped.has(full) && !fs.existsSync(path.join(full, 'run.json'))) walk(full);
      } else if (entry.isFile() && SOURCE.test(entry.name) && !TEST.test(entry.name) && !ignore?.(full)) {
        const { mtimeMs } = fs.statSync(full);
        if (!newest || mtimeMs > newest.mtimeMs) newest = { file: full, mtimeMs };
      }
    }
  };
  walk(appDir);
  return newest;
};

export type StaleBundle = {
  bundle: string;
  /** The app fastsim-bundle recorded in the bundle's bundle.json, else the project's folder. */
  app: string;
  platform: string;
  /** The newest source, relative to `app`. */
  newest: string;
};

/** The app and platform a bundle was made for, as fastsim-bundle recorded them (bundle.json, else host.args), else `platform`. */
const bundleFacts = (bundle: string, appDir: string, platform?: string): Omit<StaleBundle, 'newest'> => {
  let app = appDir;
  let recorded: string | undefined;
  try {
    const kept = JSON.parse(fs.readFileSync(path.join(bundle, 'bundle.json'), 'utf8')) as { app?: unknown; platform?: unknown };
    if (typeof kept.app === 'string' && fs.existsSync(kept.app)) app = kept.app;
    if (kept.platform === 'ios' || kept.platform === 'android') recorded = kept.platform;
  } catch {
    // A bundle made before fastsim-bundle recorded its app (the project's folder is the app), or none made yet.
  }
  if (!recorded) {
    try {
      recorded = /--platform (\w+)/.exec(fs.readFileSync(path.join(bundle, 'host.args'), 'utf8'))?.[1];
    } catch {
      // no host.args either: fastsim-bundle's own default
    }
  }
  return { bundle, app, platform: recorded ?? platform ?? 'ios' };
};

/**
 * The FastSim bundle a host command runs, when it is older than the app's code: a run on it would test the app as it
 * was. Undefined when it is current, or when the command runs no bundle that can be checked (or none is made yet).
 */
export const staleBundle = (command: string, appDir: string, skip: string[] = []): StaleBundle | undefined => {
  const bundle = fastsimBundleDir(command, appDir);
  if (!bundle) return undefined;
  let built: number;
  try {
    built = fs.statSync(path.join(bundle, 'app.hbc')).mtimeMs;
  } catch {
    return undefined;
  }
  const found = bundleFacts(bundle, appDir);
  // What the bundle was made from decides, by content; dates only when that cannot be told.
  const changed = changedInput(bundle, found.app, built);
  if (changed !== undefined) return changed === null ? undefined : { ...found, newest: changed };
  const newest = newestSource(found.app, skip, (file) => notBundled(found.app, file));
  if (!newest || newest.mtimeMs <= built) return undefined;
  return { ...found, newest: path.relative(found.app, newest.file) };
};

// Files at the app's root that configure tools around it and that no bundle reads (a test runner, a linter, a danger
// file, React Native's CLI): when the inputs cannot be told and dates decide, a change to one makes no bundle old. The
// bundler's own (babel, metro, app.config, package.json) still count.
const TOOL_ONLY =
  /^(?:lynkeus\.config\.json|(?:jest|vitest|playwright|detox|eslint|prettier|stylelint|commitlint|lint-staged|husky|lefthook|knip|react-native)\.config\.[cm]?[jt]s|(?:jest\.setup|dangerfile)\.[cm]?[jt]s)$/;

const notBundled = (app: string, file: string): boolean => path.dirname(file) === path.resolve(app) && TOOL_ONLY.test(path.basename(file));

const shellWord = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`);

/** The command that bundles the app again, as a person would type it, with what lynkeus.config.json adds to the environment in front. */
export const rebundleCommand = (stale: Omit<StaleBundle, 'newest'>, bundler: string | undefined, env: Record<string, string> = {}): string =>
  [
    ...Object.entries(env).map(([name, value]) => `${name}=${shellWord(value)}`),
    bundler ? shellWord(bundler) : '<FastSim folder>/bin/fastsim-bundle',
    shellWord(stale.app),
    shellWord(stale.bundle),
    stale.platform,
  ].join(' ');

export type Bundling = { code: number | null; output: string };
export type Bundle = (bundler: string, args: string[], o: { cwd: string; signal?: AbortSignal; env?: NodeJS.ProcessEnv }) => Promise<Bundling>;

const bundleCarries = (bundle: string, value: string): boolean | undefined => {
  const needle = Buffer.from(value);
  let found: boolean | undefined;
  for (const name of ['app.hbc', 'app.js']) {
    try {
      if (fs.readFileSync(path.join(bundle, name)).includes(needle)) return true;
      found = false;
    } catch {
      // not in this bundle
    }
  }
  return found;
};

/**
 * Whether a FastSim bundle carries the project's token, read from its bytes (Hermes keeps string literals as they
 * are): `missing` when its agent will stay off and never dial in (a bundle made without
 * EXPO_PUBLIC_LYNKEUS_TOKEN would wait out 60 s, saying nothing). Undefined when there is no bundle or no token to look for.
 */
export const bundleToken = (bundle: string, token: string | undefined): 'present' | 'missing' | undefined => {
  if (!token) return undefined;
  const carries = bundleCarries(bundle, token);
  return carries === undefined ? undefined : carries ? 'present' : 'missing';
};

/** A file in the share folder of the FastSim whose fastsim-run a host command starts; undefined when it has none. */
const kitShare = (command: string | undefined, cwd: string, name: string): string | undefined => {
  const run = command ? RUN.exec(command)?.[1] : undefined;
  if (!run) return undefined;
  try {
    return fs.readFileSync(path.join(path.dirname(path.dirname(path.resolve(cwd, unquote(run)))), 'share', name), 'utf8');
  } catch {
    return undefined;
  }
};

/** What the FastSim a host command runs says it supports (one word each); none for an older one. */
export const kitCapabilities = (command: string | undefined, cwd: string): string[] =>
  (kitShare(command, cwd, 'capabilities') ?? '').split(/\s+/).filter(Boolean);

/** The platform the FastSim a host command runs draws, as its share/platform says. */
export const kitPlatform = (command: string | undefined, cwd: string): 'ios' | 'android' | undefined => {
  const said = kitShare(command, cwd, 'platform')?.trim();
  return said === 'ios' || said === 'android' ? said : undefined;
};

/**
 * Whether the FastSim a host command runs hands the app's agent the token it is started with (LYNKEUS_TOKEN), so a
 * bundle need not carry it.
 */
export const kitGivesToken = (command: string, cwd: string): boolean => kitCapabilities(command, cwd).includes('host-token');

/**
 * The environment a bundle is made in: this process's, then what lynkeus.config.json adds (`build.env`, `apiUrl`),
 * then the project's token where the app's bundler inlines it (Expo, and the babel plugin).
 */
export const bundleEnv = (token: string | undefined, project: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env = { ...process.env, ...project };
  return token ? { ...env, EXPO_PUBLIC_LYNKEUS_TOKEN: env.EXPO_PUBLIC_LYNKEUS_TOKEN || token, LYNKEUS_TOKEN: env.LYNKEUS_TOKEN || token } : env;
};

// Written beside a bundle Lynkeus made: which of the config's environment it was made with.
const ENV_RECORD = 'build-env.json';

const envDigest = (project: Record<string, string>): string =>
  createHash('sha256')
    .update(
      Object.keys(project)
        .sort()
        .map((name) => `${name}=${project[name]}`)
        .join('\n'),
    )
    .digest('hex');

const recordedEnv = (bundle: string): string | undefined => {
  try {
    const kept = JSON.parse(fs.readFileSync(path.join(bundle, ENV_RECORD), 'utf8')) as { digest?: unknown };
    return typeof kept.digest === 'string' ? kept.digest : undefined;
  } catch {
    return undefined;
  }
};

// The part of a FastSim's own JavaScript that goes into every bundle it makes: Hermes bytecode in a packaged kit,
// its source in a checkout (and in kits older than bytecode).
const KIT_SCRIPT = 'lynkeus-controls.js';
const KIT_SCRIPT_BYTECODE = 'lynkeus-controls.hbc';

const kitDigest = (command: string, cwd: string): string | undefined => {
  const run = command ? RUN.exec(command)?.[1] : undefined;
  if (!run) return undefined;
  const share = path.join(path.dirname(path.dirname(path.resolve(cwd, unquote(run)))), 'share');
  for (const name of [KIT_SCRIPT_BYTECODE, KIT_SCRIPT]) {
    try {
      return createHash('sha256').update(fs.readFileSync(path.join(share, name))).digest('hex');
    } catch {
      // Try the next name.
    }
  }
  return undefined;
};

/**
 * Whether another FastSim made the bundle than the one the host command runs: a bundle carries its maker's native
 * module stand-ins, and an app on another's can crash as it starts, on a value only one of them provides. What Lynkeus
 * recorded when it bundled decides, then the digest fastsim-bundle wrote in bundle.json; else whether the bundle's
 * shims hold this FastSim's script. Undefined when none tells.
 */
const madeByAnotherKit = (bundle: string, command: string, cwd: string): boolean | undefined => {
  const script = kitShare(command, cwd, KIT_SCRIPT);
  const digest = kitDigest(command, cwd);
  if (digest === undefined) return undefined;
  try {
    const { kit } = JSON.parse(fs.readFileSync(path.join(bundle, ENV_RECORD), 'utf8')) as { kit?: unknown };
    if (typeof kit === 'string') return kit !== digest;
  } catch {
    // Not bundled by Lynkeus: bundle.json or its shims tell.
  }
  try {
    const { kit } = JSON.parse(fs.readFileSync(path.join(bundle, 'bundle.json'), 'utf8')) as { kit?: unknown };
    if (typeof kit === 'string') return kit !== digest;
  } catch {
    // An older fastsim-bundle wrote no kit digest.
  }
  if (script === undefined) return undefined;
  try {
    return !fs.readFileSync(path.join(bundle, 'shims.js'), 'utf8').includes(script.trim());
  } catch {
    return undefined;
  }
};

const recordEnv = (bundle: string, project: Record<string, string>, kit: string | undefined): void => {
  try {
    fs.writeFileSync(path.join(bundle, ENV_RECORD), `${JSON.stringify({ names: Object.keys(project).sort(), digest: envDigest(project), kit })}\n`);
  } catch {
    // A bundle folder that cannot be written is checked by its bytes next time.
  }
};

/**
 * Why a bundle was made with another environment than lynkeus.config.json gives, so its app calls another backend
 * than the cases' fixtures: the config's environment changed since Lynkeus bundled it, or, for a bundle Lynkeus did
 * not record, its bytes lack the API address the config gives (Hermes keeps string literals as they are).
 */
export const bundleEnvMismatch = (bundle: string, project: Record<string, string>, apiEnv?: string): string | undefined => {
  const recorded = recordedEnv(bundle);
  if (recorded !== undefined)
    return recorded === envDigest(project) ? undefined : `was made with another environment than lynkeus.config.json gives now (build.env, apiUrl)`;
  const address = apiEnv ? project[apiEnv] : undefined;
  if (!apiEnv || !address || bundleCarries(bundle, address) !== false) return undefined;
  return `does not carry ${apiEnv}=${address}, the address lynkeus.config.json gives, so its app calls another backend than the cases' fixtures`;
};

/** Why a bundle that still carries no token after bundling: the app's entry does not read it where the bundler sets it. */
export const NO_TOKEN_FIX =
  "the app's entry must pass it to the agent: auto({ token: process.env.EXPO_PUBLIC_LYNKEUS_TOKEN }) in Expo, or 'lynkeus-agent/babel' in babel.config.js with LYNKEUS_TOKEN set in React Native (`lynkeus init` writes both)";

const MAX_OUTPUT = 64 * 1024;

const spawnBundle: Bundle = (bundler, args, o) =>
  new Promise((resolve) => {
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-MAX_OUTPUT);
    };
    // The bundler inlines this process's environment (EXPO_PUBLIC_*, the backend's address) as a release build does.
    const child = spawn(bundler, args, { cwd: o.cwd, env: o.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'], signal: o.signal });
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (error) => resolve({ code: null, output: `${output}${error.message}` }));
    child.on('close', (code) => resolve({ code, output }));
  });

export type FreshBundle = { ok: true; note?: string } | { ok: false; text: string };

// Held beside a bundle folder (`<folder>.bundling`, outside it, which a bundler may empty) while one run checks it and
// bundles it again. Two fastsim-bundle runs in one folder share Metro's cache there and clash (ENOTEMPTY on .metro-tmp),
// and each takes minutes for the same bundle.
const LOCK = '.bundling';
// A run that held the lock this long and still holds it is stuck: its lock is taken over.
const LOCK_STALE_MS = 20 * 60_000;
const LOCK_POLL_MS = 500;

type LockOwner = { pid: number; at: number };

const lockOwner = (lock: string): LockOwner | undefined => {
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')) as Partial<LockOwner>;
    return typeof owner.pid === 'number' && typeof owner.at === 'number' ? { pid: owner.pid, at: owner.at } : undefined;
  } catch {
    return undefined;
  }
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Runs `work` holding the bundle folder's lock, across processes: a run that finds another run checking or bundling
 * the same folder waits for it, says so, and then finds the bundle current. A lock whose process is gone, or held past
 * {@link LOCK_STALE_MS}, is taken over.
 */
export const withBundleLock = async <T>(
  dir: string,
  work: () => Promise<T>,
  o: { log?: (line: string) => void; signal?: AbortSignal; pollMs?: number } = {},
): Promise<{ value: T; waitedMs: number }> => {
  const lock = `${dir}${LOCK}`;
  const t0 = Date.now();
  let said = false;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (;;) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: Date.now() }));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const owner = lockOwner(lock);
    // Just made, its owner not written yet: looked at again on the next turn.
    const made = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const gone = owner ? !alive(owner.pid) || Date.now() - owner.at > LOCK_STALE_MS : Date.now() - made > 5000;
    if (gone) {
      fs.rmSync(lock, { recursive: true, force: true });
      continue;
    }
    if (!said && owner) {
      said = true;
      o.log?.(
        `another run (pid ${owner.pid}) is checking or bundling ${dir} since ${Math.round((Date.now() - owner.at) / 1000)} s ago: waiting for it and using its bundle, as two bundlers in one folder clash in Metro's cache there`,
      );
    }
    if (o.signal?.aborted) throw new Error(`stopped while waiting for another run to bundle ${dir}`);
    await new Promise((r) => setTimeout(r, o.pollMs ?? LOCK_POLL_MS));
  }
  const waitedMs = Date.now() - t0;
  try {
    return { value: await work(), waitedMs };
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
};

/**
 * Makes sure a FastSim host command runs the app's current code: a bundle folder with no bundle in it yet is made, and
 * a stale bundle is bundled again, both with the fastsim-bundle beside the command's fastsim-run; when that is not
 * there or fails, the run is refused with the command to run. A run never goes on to report on code older than the
 * app's. `platform` is what a bundle not made yet draws (default: the platform of the command's FastSim).
 */
export const freshBundle = async (command: string, appDir: string, o: FreshBundleOptions = {}): Promise<FreshBundle> => {
  const dir = fastsimBundleDir(command, appDir);
  if (!dir) return bundleIfStale(command, appDir, o);
  const { value, waitedMs } = await withBundleLock(dir, () => bundleIfStale(command, appDir, o), { log: o.log, signal: o.signal });
  // Waited for another run's bundle: said beside what this run found, which is that bundle, current.
  if (waitedMs < 2000 || !value.ok) return value;
  const waited = `waited ${(waitedMs / 1000).toFixed(1)} s for another run to bundle ${dir}, and runs on its bundle`;
  return { ok: true, note: value.note ? `${value.note}; ${waited}` : waited };
};

type FreshBundleOptions = {
  skip?: string[];
  log?: (line: string) => void;
  signal?: AbortSignal;
  bundle?: Bundle;
  envPath?: string;
  token?: string;
  /** What lynkeus.config.json adds to the bundler's environment (`projectBuildEnv`). */
  env?: Record<string, string>;
  /** The variable the app reads its API address from. */
  apiEnv?: string;
  /** The platform to make a bundle for when there is none yet. */
  platform?: string;
};

const bundleIfStale = async (command: string, appDir: string, o: FreshBundleOptions): Promise<FreshBundle> => {
  const project = o.env ?? {};
  // A bundle with no token keeps its agent off, unless the host hands it the token: as stale as one on old code.
  const tokenless = (b: string) => !kitGivesToken(command, appDir) && bundleToken(b, o.token) === 'missing';
  const dir = fastsimBundleDir(command, appDir);
  const bundler = fastsimBundler(command, appDir, o.envPath ?? process.env.PATH);
  // With no fastsim-bundle at hand the command is not a FastSim kit's own (a wrapper of the project's): its host says
  // what it lacks.
  const missing = !!dir && !!bundler && !fs.existsSync(path.join(dir, 'app.hbc'));
  const old = missing ? undefined : staleBundle(command, appDir, o.skip);
  const facts = missing ? bundleFacts(dir, appDir, o.platform ?? kitPlatform(command, appDir)) : (old ?? (dir ? bundleFacts(dir, appDir) : undefined));
  const noToken = !missing && !old && facts !== undefined && tokenless(facts.bundle);
  const mismatch = !missing && !old && facts && !noToken ? bundleEnvMismatch(facts.bundle, project, o.apiEnv) : undefined;
  const otherKit = !missing && !old && !!bundler && facts !== undefined && madeByAnotherKit(facts.bundle, command, appDir) === true;
  // What is wrong with it now, and what was once it is bundled again.
  const [why, was] = missing
    ? ['is not there yet', 'there was none']
    : old
      ? [`is older than ${old.newest}`, `it was older than ${old.newest}`]
      : noToken
        ? [
            "carries no Lynkeus token, so its app's agent stays off and never attaches (it was bundled without EXPO_PUBLIC_LYNKEUS_TOKEN)",
            'it carried no Lynkeus token',
          ]
        : mismatch
          ? [mismatch, "its environment was not lynkeus.config.json's"]
          : otherKit
            ? ['was made by another FastSim than the one that runs it, whose native modules differ', 'another FastSim had made it']
            : [undefined, undefined];
  if (!facts || !why) return { ok: true };
  const again = `${o.token ? 'EXPO_PUBLIC_LYNKEUS_TOKEN="$(cat .lynkeus/token)" ' : ''}${rebundleCommand(facts, bundler, project)}`;
  const older = missing ? `there is no FastSim bundle at ${facts.bundle} yet` : `the FastSim bundle at ${facts.bundle} ${why}`;
  const doing = missing ? `making it for ${facts.platform}` : 'bundling it again';
  if (!bundler)
    return {
      ok: false,
      text: `${older}, and no fastsim-bundle is beside the host command's fastsim-run; bundle it again, then run again:\n  ${again}`,
    };
  o.log?.(`${older}; ${doing}: ${again}`);
  const t0 = Date.now();
  // Read before the bundler starts: a file edited while it runs is then still a change next time.
  const inputs = bundleInputs(facts.bundle, facts.app);
  const before = inputs && snapshotInputs(facts.app, inputs);
  const hbc = path.join(facts.bundle, 'app.hbc');
  const builtBefore = fs.statSync(hbc, { throwIfNoEntry: false })?.mtimeMs;
  // fastsim-bundle keeps Metro's cache in the bundle folder, and Metro keys it without the environment: a module
  // transformed with the old environment would keep the old address inlined.
  const recorded = recordedEnv(facts.bundle);
  if (recorded !== envDigest(project) && (recorded !== undefined || Object.keys(project).length > 0))
    fs.rmSync(path.join(facts.bundle, '.metro-tmp'), { recursive: true, force: true });
  const done = await (o.bundle ?? spawnBundle)(bundler, [facts.app, facts.bundle, facts.platform], {
    cwd: facts.app,
    signal: o.signal,
    env: bundleEnv(o.token, project),
  });
  const builtNow = fs.statSync(hbc, { throwIfNoEntry: false })?.mtimeMs;
  if (done.code === 0 && before && builtNow !== undefined && builtNow !== builtBefore) keepInputs(facts.bundle, builtNow, before);
  if (done.code !== 0) {
    const tail = done.output.trim().split('\n').slice(-15).join('\n');
    return {
      ok: false,
      text: `${older}, and ${doing} failed (${done.code === null ? 'it did not finish' : `exit ${done.code}`}); fix that and run:\n  ${again}${tail ? `\n${tail}` : ''}`,
    };
  }
  if (builtNow === undefined)
    return { ok: false, text: `${older}, and fastsim-bundle ended without an error yet left no app.hbc there; run it yourself to see why:\n  ${again}` };
  recordEnv(facts.bundle, project, kitDigest(command, appDir));
  const still = staleBundle(command, appDir, o.skip);
  if (!still && tokenless(facts.bundle))
    return {
      ok: false,
      text: `the FastSim bundle at ${facts.bundle} still carries no Lynkeus token after bundling it again with EXPO_PUBLIC_LYNKEUS_TOKEN and LYNKEUS_TOKEN set: ${NO_TOKEN_FIX}`,
    };
  if (still)
    return {
      ok: false,
      text: `the FastSim bundle at ${still.bundle} is still older than ${still.newest} after bundling it again (did it change while bundling, or is it dated in the future?); run again: this run would test old code`,
    };
  const address = o.apiEnv ? project[o.apiEnv] : undefined;
  const unread =
    o.apiEnv && address && bundleCarries(facts.bundle, address) === false
      ? `; ⚠ it still does not carry ${o.apiEnv}=${address}: the app does not inline process.env.${o.apiEnv} when it is bundled, so FastSim calls the address the app falls back to`
      : '';
  const took = ((Date.now() - t0) / 1000).toFixed(1);
  return {
    ok: true,
    note: missing
      ? `made the ${facts.platform} FastSim bundle at ${facts.bundle} in ${took} s: there was none${unread}`
      : `bundled ${facts.bundle} again in ${took} s: ${was}${unread}`,
  };
};

// Files at the app's root that configure the tools and are not in the bundle the app runs: a change to one does not
// make the JavaScript on a device old.
const ROOT_CONFIG = /^(?:package|tsconfig(?:\.[\w-]+)?|app|eas|lynkeus\.config|jsconfig)\.json$|\.config\.[cm]?[jt]s$|^\.eslintrc/;
// Metro takes a moment to rebuild and push an edit; a file saved this recently may still be on its way.
const IN_FLIGHT_MS = 1500;

export type JsAgeNow = { loadedMs: number; refreshedMs?: number };
export type StaleJs = { newest: string; changedAgoS: number; codeAgoS: number; refreshed: boolean };

/**
 * Whether the JavaScript an app on a device runs is older than the app's source: its newest source file changed after
 * the bundle loaded and after the last Fast Refresh. `js` was measured `atMs` (this computer's clock); undefined when
 * the code is current or nothing tells.
 */
export const staleDeviceJs = (appDir: string, js: JsAgeNow, atMs: number, skip: string[] = []): StaleJs | undefined => {
  const newest = newestSource(appDir, skip, (file) => path.dirname(file) === path.resolve(appDir) && ROOT_CONFIG.test(path.basename(file)));
  if (!newest) return undefined;
  const codeAt = atMs - Math.min(js.loadedMs, js.refreshedMs ?? Number.POSITIVE_INFINITY);
  if (newest.mtimeMs <= codeAt + IN_FLIGHT_MS) return undefined;
  return {
    newest: path.relative(appDir, newest.file),
    changedAgoS: Math.max(0, Math.round((atMs - newest.mtimeMs) / 1000)),
    codeAgoS: Math.max(0, Math.round((atMs - codeAt) / 1000)),
    refreshed: js.refreshedMs !== undefined,
  };
};

/** The warning a run gives about an app on a device running older JavaScript than its source. */
export const staleJsWarning = (stale: StaleJs, where: string): string =>
  `⚠ the app on ${where} runs JavaScript older than ${stale.newest} (changed ${stale.changedAgoS} s ago; the app's code is from ${stale.codeAgoS} s ago, its ${stale.refreshed ? 'last Fast Refresh' : 'load, with no Fast Refresh since'}): the cases test the code as it was. Reload the app (r in Metro, or relaunch it), check that Fast Refresh is on and Metro reaches the app, then run again`;

// Where generated files are build outputs or native copies, not what the app's JavaScript reads.
const NOT_READ = /^(node_modules|ios|android|\.lynkeus|\.expo|\.git|build|coverage|DerivedData|vendor)(\/|$)|\/node_modules\//;
const READ_BY_JS = /\.(json|[cm]?[jt]sx?)$/;
const MOST_GENERATED = 5000;

export type StaleCopy = { copy: string; source: string };

/**
 * Generated files the app's JavaScript reads that are older than the tracked file they come from: gitignored copies a
 * script makes at install (translations copied from assets/base/i18n/en.json to dist/assets/i18n/en.json at postinstall),
 * so a text changed in the source is not what the app shows until the script runs again. A copy is
 * matched to the one tracked file whose path ends as its own does, folder and name; a copy with its source's content is
 * current, whatever its date.
 */
export const staleGeneratedCopies = (root: string): StaleCopy[] => {
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024 });
    } catch {
      return '';
    }
  };
  const ignored = git('ls-files', '-o', '-i', '--exclude-standard', '--directory')
    .split('\n')
    .filter((p) => p && !NOT_READ.test(p));
  if (!ignored.length) return [];
  const files: string[] = [];
  const walk = (rel: string) => {
    if (files.length >= MOST_GENERATED) return;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(path.join(root, rel));
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(path.join(root, rel))) walk(path.join(rel, name));
    } else if (READ_BY_JS.test(rel)) files.push(rel.split(path.sep).join('/'));
  };
  for (const p of ignored) walk(p.replace(/\/$/, ''));
  if (!files.length) return [];
  const byTail = new Map<string, string[]>();
  for (const tracked of git('ls-files').split('\n').filter(Boolean)) {
    const tail = tracked.split('/').slice(-2).join('/');
    byTail.set(tail, [...(byTail.get(tail) ?? []), tracked]);
  }
  const out: StaleCopy[] = [];
  for (const copy of files) {
    const tail = copy.split('/').slice(-2).join('/');
    if (!tail.includes('/')) continue;
    const sources = byTail.get(tail);
    if (sources?.length !== 1) continue;
    const source = sources[0]!;
    try {
      const [c, s] = [fs.statSync(path.join(root, copy)), fs.statSync(path.join(root, source))];
      if (s.mtimeMs <= c.mtimeMs + IN_FLIGHT_MS) continue;
      if (fs.readFileSync(path.join(root, copy)).equals(fs.readFileSync(path.join(root, source)))) continue;
      out.push({ copy, source });
    } catch {
      // Gone meanwhile.
    }
  }
  return out;
};

/** The warning a run gives about generated copies older than their sources. */
export const staleCopiesWarning = (stale: StaleCopy[]): string =>
  `⚠ ${stale[0]!.copy} is older than ${stale[0]!.source}, and differs from it${stale.length > 1 ? ` (and ${stale.length - 1} more generated file(s))` : ''}: the app reads a copy a script made (often at postinstall), so a change to the source is not what it shows until that script runs again; run it, then reload the app`;
