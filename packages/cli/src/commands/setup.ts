/**
 * `setup`: from a fresh app to an app attached on each platform asked for, in one call. It does what connecting took
 * an agent dozens of shell calls: init, the device, Metro, the development build, the launch, the wait for the app
 * to dial in, then status. Each step that is already done is said and skipped, so it is safe to run again. The answer
 * is a few lines; the build and Metro logs, init's and status's whole answers stay in files under .lynkeus/runs/setup.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { HelloEvent } from 'lynkeus-protocol';

import { declaredTargets } from '../cases/onTargets.js';
import { type BuildConfig, DEFAULT_PORT, loadConfig, portFromEnv, runsDir } from '../config.js';
import { appIdsOf, type DevMenuOutcome, finishDevMenuOnboarding, usesDevClient } from '../device/devMenu.js';
import { androidReversePorts, type DeviceInfo, parseAdbDevices, runsInLaunchctl } from '../device/devices.js';
import { iosLaunchArgv } from '../device/launchArgs.js';
import { type Ctx, define } from '../registry.js';
import { execute, onPhone } from '../runtime.js';
import { type BuildChoice, type BuildDevice, runtimeAt } from '../runtimes/index.js';
import { foreignMetro, metroRootOn, proposeStartableTargets } from './headless.js';
import { managerOf } from './init.js';
import { GUIDE_MARK } from './setupGuide.js';
import { appPlatforms, type Platform } from './runTargets.js';

export type Ran = { code: number; stdout: string };

/** What setup does to the machine, behind one seam so a test can answer for it and check what it would have run. */
export type SetupDeps = {
  /** Whether this machine can build iOS; read from the OS when not given. */
  mac?: boolean;
  /** A short command, to its end; code 127 when the program is not there. */
  exec: (command: string, args: string[], o?: { cwd?: string; timeoutMs?: number }) => Promise<Ran>;
  /** A long command (a build), its output appended to `log`, each line told to `line`; its exit code. */
  stream: (
    command: string,
    args: string[],
    o: { cwd: string; log: string; line: (text: string) => void; signal?: AbortSignal; env?: Record<string, string> },
  ) => Promise<number>;
  /** A command that outlives setup (Metro, an emulator), its output to `log`; its pid. */
  detach: (command: string, args: string[], o: { cwd: string; log: string; env?: Record<string, string> }) => number | undefined;
  /** Whether Metro answers on this port. */
  metroUp: (port: number) => Promise<boolean>;
  /** The folder the Metro on this port serves, when it says. */
  metroRoot?: (port: number) => Promise<string | undefined>;
  /** The app of this platform, once it dials the driver, within `timeoutMs`; undefined when none did. */
  attach: (platform: Platform, timeoutMs: number) => Promise<HelloEvent | undefined>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /**
   * Marks Expo's dev-menu onboarding seen for the app on a Simulator or emulator (expo-dev-client apps): `done` when it
   * was just marked, so the sheet may be up over the app this launch. None: nothing to do.
   */
  devMenu?: (device: BuildDevice) => Promise<DevMenuOutcome | undefined>;
};

export type StepLine = { step: string; ok: boolean; text: string; tail?: string[]; log?: string };

// Build tools color their output even into a file.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
// The lines of a build log that say why it failed, in the words Xcode, Gradle, Expo and the React Native CLI use.
const RELEVANT = /error|failed|failure|fatal|exception|what went wrong|commanderror|cannot|could not|not found|✖|❌/i;
const TAIL = 15;

/** The last lines of a log that say why it failed (the last lines at all when none says so), at most 15. */
export const relevantTail = (text: string, max = TAIL): string[] => {
  const lines = text
    .replace(ANSI, '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  const said = lines.filter((l) => RELEVANT.test(l));
  return (said.length ? said : lines).slice(-max).map((l) => (l.length > 200 ? `${l.slice(0, 199)}…` : l));
};

const readTail = (file: string): string[] => {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return relevantTail(text.slice(-200_000));
  } catch {
    return [];
  }
};

/**
 * The platforms setup builds for when none is asked: the device platforms `cases.targets` names, else the app's
 * platforms; iOS only on a Mac. What the app does not build for is left out either way.
 */
export const platformsFor = (o: { asked?: string[]; declared?: readonly string[]; app: readonly Platform[]; mac: boolean }): Platform[] | string => {
  if (o.asked?.length) {
    const wrong = o.asked.filter((p) => p !== 'ios' && p !== 'android');
    if (wrong.length) return `platform is ios or android, not ${wrong.join(', ')}`;
    if (!o.mac && o.asked.includes('ios')) return 'an iOS development build needs a Mac with Xcode';
    return [...new Set(o.asked as Platform[])];
  }
  const fromTargets = (o.declared ?? []).flatMap((t): Platform[] => (t === 'ios' || t === 'android' ? [t] : t === 'simulator' ? [...o.app] : []));
  const wanted = o.declared ? fromTargets : [...o.app];
  return [...new Set(wanted)].filter((p) => o.app.includes(p) && (p === 'android' || o.mac));
};

type Simulator = { id: string; name: string; booted: boolean };

const parseSimulators = (stdout: string): Simulator[] => {
  try {
    const parsed = JSON.parse(stdout) as { devices: Record<string, { udid: string; name: string; state: string; isAvailable?: boolean }[]> };
    return Object.values(parsed.devices)
      .flat()
      .filter((d) => d.isAvailable !== false)
      .map((d) => ({ id: d.udid, name: d.name, booted: d.state === 'Booted' }));
  } catch {
    return [];
  }
};

/** The Android emulator's binary: the SDK's, where ANDROID_HOME or the default SDK folder has it, else the PATH's. */
export const emulatorBinary = (env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = fs.existsSync): string => {
  const sdks = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, path.join(os.homedir(), 'Library', 'Android', 'sdk'), path.join(os.homedir(), 'Android', 'Sdk')];
  for (const sdk of sdks) if (sdk && exists(path.join(sdk, 'emulator', 'emulator'))) return path.join(sdk, 'emulator', 'emulator');
  return 'emulator';
};

type Picked = { device: BuildDevice; booted?: string } | { failed: string };

/**
 * The iOS Simulator to build for: the one asked for (flag or the config's `device`), booted, else the first booted one.
 * One that is asked for and not booted is booted, and said; none is booted that nobody named.
 */
export const pickSimulator = async (deps: SetupDeps, wanted: string | undefined): Promise<Picked> => {
  const listed = await deps.exec('xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
  if (listed.code !== 0) return { failed: 'xcrun simctl answered nothing: an iOS build needs Xcode and its command line tools' };
  const all = parseSimulators(listed.stdout);
  const matches = (s: Simulator) => !!wanted && (s.id === wanted || s.name === wanted);
  const booted = all.filter((s) => s.booted);
  const asked = all.filter(matches);
  const pick = (s: Simulator): BuildDevice => ({ platform: 'ios', id: s.id, name: s.name, type: 'simulator', only: booted.length <= 1 });
  const some = [...new Set(all.map((s) => s.name))].slice(0, 5).join(', ');
  if (wanted && asked.length === 0)
    return {
      failed: `no iOS Simulator named ${wanted} (lynkeus.config.json "device" or the device argument)${some ? `; some here: ${some}` : ''}; \`xcrun simctl list devices available\` lists them`,
    };
  const already = asked.find((s) => s.booted) ?? (wanted ? undefined : booted[0]);
  if (already) return { device: pick(already) };
  if (!wanted)
    return {
      failed: `no iOS Simulator is booted, and none is named to boot: boot one, or name one and setup boots it: the device argument (\`--device "<name>"\`), or "device": "<name or udid>" in lynkeus.config.json (create the file when there is none)${some ? `; some here: ${some}` : ''}`,
    };
  const target = asked[0]!;
  const boot = await deps.exec('xcrun', ['simctl', 'boot', target.id]);
  if (boot.code !== 0) return { failed: `xcrun simctl boot ${target.id} failed: ${boot.stdout.trim().split('\n').at(-1) ?? ''}` };
  await deps.exec('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', target.id]);
  return { device: { ...pick(target), only: true }, booted: `xcrun simctl shutdown ${target.id}` };
};

const avdName = async (deps: SetupDeps, serial: string): Promise<string | undefined> => {
  if (!serial.startsWith('emulator-')) return undefined;
  const said = await deps.exec('adb', ['-s', serial, 'emu', 'avd', 'name'], { timeoutMs: 5000 });
  return said.code === 0 ? said.stdout.split('\n')[0]?.trim() || undefined : undefined;
};

/**
 * The Android device to build for: the one asked for (an adb serial or an emulator's AVD name) among those up, else
 * the first one up. With none up, the AVD the project names (`avd` in lynkeus.config.json, or the device argument) is
 * started, and said; none is started that nobody named, and none is ever wiped.
 */
export const pickAndroid = async (deps: SetupDeps, o: { wanted?: string; avd?: string; logDir: string; timeoutMs?: number }): Promise<Picked> => {
  const { wanted, avd, timeoutMs = 180_000 } = o;
  const listed = await deps.exec('adb', ['devices']);
  if (listed.code === 127) return { failed: 'no adb on the PATH: an Android build needs the Android SDK platform tools' };
  const up = parseAdbDevices(listed.stdout);
  const named = await Promise.all(up.map(async (d) => ({ ...d, avd: await avdName(deps, d.id) })));
  const toDevice = (d: DeviceInfo & { avd?: string }, only: boolean): BuildDevice => ({
    platform: 'android',
    id: d.id,
    name: d.avd ?? d.name,
    type: d.type === 'physical' ? 'physical' : 'emulator',
    ...(d.avd ? { avd: d.avd } : {}),
    only,
  });
  const ask = wanted ?? avd;
  const asked = ask ? named.find((d) => d.id === ask || d.avd === ask) : undefined;
  if (asked) return { device: toDevice(asked, named.length === 1) };
  if (named.length > 0 && !wanted) return { device: toDevice(named[0]!, named.length === 1) };
  const start = wanted ?? avd;
  const avds = await deps.exec(emulatorBinary(), ['-list-avds']);
  const known =
    avds.code === 0
      ? avds.stdout
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('INFO'))
      : [];
  if (!start)
    return {
      failed: `no Android emulator or phone is up, and the project names no AVD to start: start one, or name one and setup starts it: the device argument (\`--device <avd>\`), or "avd": "<name>" in lynkeus.config.json (create the file when there is none)${known.length ? `; AVDs here: ${known.join(', ')}` : ''}`,
    };
  if (!known.includes(start)) return { failed: `no device or AVD named ${start} is up or known here${known.length ? `; AVDs here: ${known.join(', ')}` : ''}` };
  const log = path.join(o.logDir, `emulator-${start}.log`);
  deps.detach(emulatorBinary(), ['-avd', start], { cwd: os.homedir(), log });
  const until = deps.now() + timeoutMs;
  while (deps.now() < until) {
    await deps.sleep(2000);
    const now = parseAdbDevices((await deps.exec('adb', ['devices'])).stdout).filter((d) => d.type === 'emulator' && !up.some((u) => u.id === d.id));
    for (const d of now) {
      if ((await avdName(deps, d.id)) !== start) continue;
      const boot = await deps.exec('adb', ['-s', d.id, 'shell', 'getprop', 'sys.boot_completed'], { timeoutMs: 5000 });
      if (boot.stdout.trim() === '1') return { device: toDevice({ ...d, avd: start }, up.length === 0), booted: `adb -s ${d.id} emu kill` };
    }
  }
  return { failed: `started AVD ${start}, and it did not finish booting within ${Math.round(timeoutMs / 1000)} s (log ${log})` };
};

export const setupDir = (root: string) => path.join(runsDir(root), 'setup');

/** What a development build depends on: a build made from the same is not made again. */
// An installed package with no iOS or Android folder and no podspec builds into nothing; one not there to look at counts.
const hasNativeCode = (root: string, name: string): boolean => {
  try {
    return fs.readdirSync(path.join(root, 'node_modules', name)).some((f) => f === 'ios' || f === 'android' || f.endsWith('.podspec'));
  } catch {
    return true;
  }
};

export const buildKey = (root: string, device: BuildDevice, build = ''): string => {
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      return '';
    }
  };
  const manifest = (() => {
    try {
      const m = JSON.parse(read('package.json')) as { dependencies?: unknown; devDependencies?: unknown };
      // A devDependency with no native code (jest, Testing Library, lynkeus-headless, which `headless init` adds) asks
      // for no new build.
      const dev = Object.entries((m.devDependencies ?? {}) as Record<string, string>).filter(([name]) => hasNativeCode(root, name));
      return JSON.stringify([m.dependencies ?? {}, Object.fromEntries(dev)]);
    } catch {
      return '';
    }
  })();
  return createHash('sha256')
    .update([device.platform, device.id, manifest, read('app.json'), read('.env.local'), build].join('\0'))
    .digest('hex')
    .slice(0, 16);
};

const installed = async (deps: SetupDeps, device: BuildDevice, appId: string | undefined): Promise<boolean> => {
  if (!appId) return false;
  const said =
    device.platform === 'ios'
      ? await deps.exec('xcrun', ['simctl', 'get_app_container', device.id, appId])
      : await deps.exec('adb', ['-s', device.id, 'shell', 'pm', 'path', appId]);
  return said.code === 0 && (device.platform === 'ios' || said.stdout.includes('package:'));
};

// expo-dev-client opens its launcher unless told what to load; on a Simulator it takes that as a launch argument,
// with none of the "Open in …?" prompt a deep link brings.
const launch = async (deps: SetupDeps, device: BuildDevice, appId: string, metroPort: number, devClient: boolean, extra: number[] = []): Promise<Ran> => {
  if (device.platform === 'ios')
    return deps.exec('xcrun', [...iosLaunchArgv(device.id, appId, true), ...(devClient ? ['--initialUrl', `http://localhost:${metroPort}`] : [])]);
  // The app reaches Metro and the driver at its own localhost on a phone; an emulator reaches them either way.
  for (const port of [metroPort, ...extra.filter((p) => p !== metroPort)]) await deps.exec('adb', ['-s', device.id, 'reverse', `tcp:${port}`, `tcp:${port}`]);
  await deps.exec('adb', ['-s', device.id, 'shell', 'am', 'force-stop', appId]);
  // A dev client started from its icon shows its launcher; given its URL, it loads this Metro.
  if (devClient) {
    const resolved = await deps.exec('adb', [
      ...['-s', device.id, 'shell', 'cmd', 'package', 'resolve-activity', '--brief'],
      ...['-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', appId],
    ]);
    const activity = resolved.stdout.trim().split('\n').at(-1)?.trim();
    if (resolved.code === 0 && activity?.startsWith(`${appId}/`)) {
      const url = `'exp+lynkeus://expo-development-client/?url=${encodeURIComponent(`http://localhost:${metroPort}`)}'`;
      return deps.exec('adb', ['-s', device.id, 'shell', 'am', 'start', '-n', activity, '-a', 'android.intent.action.VIEW', '-d', url]);
    }
  }
  return deps.exec('adb', ['-s', device.id, 'shell', 'monkey', '-p', appId, '-c', 'android.intent.category.LAUNCHER', '1']);
};

/**
 * Whether the app's process runs on the device after a launch: a launch command that exits 0 may still start nothing
 * (an app whose data was cleared, a crash at start). Undefined where it cannot be asked (a phone on iOS).
 */
const processRuns = async (deps: SetupDeps, device: BuildDevice, appId: string): Promise<boolean | undefined> => {
  if (device.platform === 'android') {
    const ran = await deps.exec('adb', ['-s', device.id, 'shell', 'pidof', appId]).catch(() => undefined);
    return ran ? ran.code === 0 && ran.stdout.trim().length > 0 : undefined;
  }
  if (device.type === 'physical') return undefined;
  const ran = await deps.exec('xcrun', ['simctl', 'spawn', device.id, 'launchctl', 'list']).catch(() => undefined);
  return ran?.code === 0 ? runsInLaunchctl(ran.stdout, appId) : undefined;
};

/** Said after a launch that brought no app: whether it runs at all, which the next step depends on. */
const notRunning = async (deps: SetupDeps, device: BuildDevice, appId: string): Promise<string> =>
  (await processRuns(deps, device, appId)) === false
    ? `; no process of ${appId} runs on the device, so the launch started nothing or it quit at once (a crash at start: ${device.platform === 'android' ? '`adb logcat`' : "the Simulator's log"} says why)`
    : '';

/** The files git sees changed in the project, as `git status --porcelain` lists them; none outside a repository. */
const dirtyFiles = async (deps: SetupDeps, root: string): Promise<Set<string>> => {
  const ran = await deps.exec('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, timeoutMs: 10_000 }).catch(() => undefined);
  if (ran?.code !== 0) return new Set();
  return new Set(
    ran.stdout
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => l.slice(3).trim()),
  );
};

const seconds = (ms: number) =>
  ms >= 90_000 ? `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s` : `${Math.round(ms / 1000)} s`;
const rel = (root: string, file: string) => path.relative(root, file) || file;

const readConfigTargets = (root: string): string[] | undefined => {
  try {
    const targets = (JSON.parse(fs.readFileSync(path.join(root, 'lynkeus.config.json'), 'utf8')) as { cases?: { targets?: unknown } }).cases?.targets;
    return Array.isArray(targets) ? targets.filter((t): t is string => typeof t === 'string') : undefined;
  } catch {
    return undefined;
  }
};

/** The shared schemes of the app's Xcode project and workspace: what xcodebuild can build. */
export const iosSchemes = (root: string): string[] => {
  const ios = path.join(root, 'ios');
  let containers: string[] = [];
  try {
    containers = fs.readdirSync(ios).filter((f) => f.endsWith('.xcodeproj') || f.endsWith('.xcworkspace'));
  } catch {
    return [];
  }
  const names = containers.flatMap((c) => {
    try {
      return fs
        .readdirSync(path.join(ios, c, 'xcshareddata', 'xcschemes'))
        .filter((f) => f.endsWith('.xcscheme'))
        .map((f) => f.slice(0, -'.xcscheme'.length));
    } catch {
      return [];
    }
  });
  return [...new Set(names)].sort();
};

/** The names declared at the top level of the first `name { … }` block of a Gradle file (Groovy or Kotlin). */
const gradleBlock = (gradle: string, name: string): string[] => {
  const start = new RegExp(`\\b${name}\\s*\\{`).exec(gradle);
  if (!start) return [];
  const found: string[] = [];
  let depth = 1;
  let line = '';
  for (const ch of gradle.slice(start.index + start[0].length)) {
    if (ch === '{') {
      if (depth === 1) {
        const named = /(?:create|register|maybeCreate)\s*\(\s*["']([\w-]+)["']\s*\)\s*$|([A-Za-z_]\w*)\s*$/.exec(line.trim());
        if (named) found.push((named[1] ?? named[2])!);
      }
      depth++;
      line = '';
    } else if (ch === '}') {
      if (--depth === 0) break;
      line = '';
    } else if (ch === '\n') line = '';
    else line += ch;
  }
  return found;
};

/**
 * The Android variants to name: those a failed build lists (Gradle's "Candidates are: 'installDevDebug', …"), else
 * each product flavor the app's Gradle file declares with the debug build type.
 */
export const androidVariants = (root: string, log = ''): string[] => {
  const candidates = /Candidates are:([^\n]*)/.exec(log)?.[1];
  if (candidates) return [...candidates.matchAll(/'install(\w+?)'/g)].map((m) => `${m[1]![0]!.toLowerCase()}${m[1]!.slice(1)}`);
  let gradle = '';
  for (const file of ['build.gradle', 'build.gradle.kts'])
    try {
      gradle = fs.readFileSync(path.join(root, 'android', 'app', file), 'utf8');
      break;
    } catch {}
  return gradleBlock(gradle, 'productFlavors').map((f) => `${f}Debug`);
};

/** The project's scripts that build and run the app on this platform, as its README tells a person to. */
const ownScripts = (root: string, platform: Platform): string[] => {
  try {
    const scripts = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
    const runs = platform === 'ios' ? /\b(run-ios|run:ios)\b/ : /\b(run-android|run:android)\b/;
    return Object.entries(scripts)
      .filter(([, command]) => runs.test(command))
      .map(([name]) => name);
  } catch {
    return [];
  }
};

/**
 * Why a failed build may be the wrong build, for an app with several schemes or flavors, or scripts of its own that
 * set what its build needs: the config keys that choose, with the project's own names. Empty when the project's
 * config already chose, or nothing says so.
 */
export const buildHint = (root: string, platform: Platform, log: string, build: BuildConfig | undefined): string => {
  if (build?.[platform]?.command) return '';
  const scripts = ownScripts(root, platform);
  const manager = managerOf(root);
  const own = `the project's own command${scripts.length ? ` (its scripts ${scripts.join(', ')} build it)` : ''}: "build": { "${platform}": { "command": "${
    scripts.length ? `${manager === 'npm' ? 'npm run' : manager} ${scripts[0]}` : '…'
  }" } }`;
  const ownOnly = scripts.length ? `; or ${own}` : '';
  let choose: string | undefined;
  if (platform === 'ios' && !build?.ios?.scheme) {
    const schemes = iosSchemes(root);
    if (schemes.length > 1 || /does not contain a scheme|shared scheme|Your project configuration includes/i.test(log))
      choose = `${schemes.length ? `the project has the schemes ${schemes.join(', ')}` : 'the build could not pick a scheme'}: name one in lynkeus.config.json, "build": { "ios": { "scheme": "${schemes[0] ?? '<scheme>'}", "configuration": "Debug" } }`;
  }
  if (platform === 'android' && !build?.android?.variant) {
    const variants = androidVariants(root, log);
    if (variants.length || /Task '?install\w*'? (is ambiguous|not found)/i.test(log))
      choose = `${variants.length ? `the app builds the variants ${variants.join(', ')}` : 'the app has product flavors'}: name one in lynkeus.config.json, "build": { "android": { "variant": "${variants[0] ?? '<flavor>Debug'}" } } (and "appId" when it installs another application id)`;
  }
  return choose ? `; ${choose}, or ${own}` : ownOnly;
};

export type SetupOptions = {
  platforms?: string[];
  device?: string;
  rebuild?: boolean;
  /** How long a fresh build's app may take to dial in (its first bundle). */
  attachMs?: number;
  /** cases.targets to write, once the person said: `proposed` or a list; without it they are only proposed. */
  targets?: string;
};

/** The whole job: the lines it answers with, and whether every step went through. */
export const runSetup = async (ctx: Ctx, o: SetupOptions, deps: SetupDeps): Promise<{ lines: StepLine[]; ok: boolean; booted: string[] }> => {
  const dir = setupDir(ctx.root);
  fs.mkdirSync(dir, { recursive: true });
  const lines: StepLine[] = [];
  const booted: string[] = [];
  const say = (text: string) => (ctx.notify ? ctx.notify(text) : ctx.err(text));
  const done = (step: string, text: string) => {
    lines.push({ step, ok: true, text });
    say(`✓ ${step}: ${text}`);
  };
  const fail = (step: string, text: string, log?: string) => {
    const tail = log ? readTail(log) : undefined;
    lines.push({ step, ok: false, text, ...(tail?.length ? { tail } : {}), ...(log ? { log: rel(ctx.root, log) } : {}) });
    say(`✗ ${step}: ${text}`);
    return { lines, ok: false, booted };
  };

  const runtime = await runtimeAt(ctx.root);
  // An optional line (status says it) is no reason to run init again, which would ask for a Metro restart.
  const before = runtime.setupChecks(ctx.root);
  let changed = false;
  if (before.every((c) => c.ok || c.optional)) done('init', 'already set up');
  else {
    say('init: installing lynkeus-agent and mounting it');
    const r = await execute(['init', ...(o.targets ? ['--targets', o.targets] : [])], ctx);
    const said = r.error ?? r.text ?? '';
    const file = path.join(dir, 'init.txt');
    fs.writeFileSync(file, said);
    const still = runtime.setupChecks(ctx.root).filter((c) => !c.ok && !c.optional);
    // A failed install says why and what to do in its own line; the checks alone would only say it is missing.
    const install = said.split('\n').find((l) => l.startsWith('could not install'));
    if (r.error || still.length)
      return fail(
        'init',
        `${install ?? (still.map((c) => `${c.what}${c.fix ? ` (${c.fix})` : ''}`).join('; ') || r.error)} — init said: ${rel(ctx.root, file)}`,
      );
    changed = true;
    done(
      'init',
      `set up ${before
        .filter((c) => !c.ok)
        .map((c) => c.what)
        .join(', ')} (${rel(ctx.root, file)})`,
    );
  }

  // Already set up: the targets the person named are written all the same.
  if (o.targets && !changed) {
    const said = await proposeStartableTargets(ctx.root, ctx.config, o.targets);
    if (said) done('cases.targets', said);
  }
  const written = o.targets ? (readConfigTargets(ctx.root) ?? ctx.config.cases?.targets) : ctx.config.cases?.targets;
  const declared = declaredTargets({}, written);
  const platforms = platformsFor({
    asked: o.platforms,
    declared: Array.isArray(declared) ? declared : undefined,
    app: appPlatforms(ctx.root),
    mac: deps.mac ?? process.platform === 'darwin',
  });
  if (typeof platforms === 'string') return fail('platforms', platforms);
  if (o.device && platforms.length > 1) return fail('platforms', `device names one device: pass one platform with it (${platforms.join(' or ')})`);
  if (platforms.length === 0) {
    done('platforms', 'none to build: cases.targets names no ios or android (pass platform to build one)');
    return { lines, ok: true, booted };
  }
  if (!runtime.devBuild || !runtime.bundler) return fail('build', `setup cannot build a ${runtime.id} app yet: build and open it yourself, then call status`);

  const appIds = appIdsOf(ctx.root, ctx.config.app);
  const metroPort = Number(process.env.RCT_METRO_PORT ?? 8081);
  const driverPort = portFromEnv(ctx.config) ?? DEFAULT_PORT;
  // What the Android app reaches at its own localhost besides Metro: the driver, and the backend ports the config names.
  const forwarded = [driverPort, ...androidReversePorts(ctx.config)];
  const devClient = usesDevClient(ctx.root);
  const buildEnv = ctx.config.build?.env;
  let metroChecked = false;
  const ensureMetro = async (): Promise<boolean> => {
    if (metroChecked) return true;
    metroChecked = true;
    const pidFile = path.join(dir, 'metro.pid');
    if (await deps.metroUp(metroPort)) {
      const foreign = foreignMetro(ctx.root, await deps.metroRoot?.(metroPort), metroPort);
      if (foreign) {
        fail('metro', foreign);
        return false;
      }
      if (!changed) {
        done('metro', `already running on port ${metroPort}`);
        return true;
      }
      // Metro reads .env files and the babel config once, at its start: one started before init never hands the app its token.
      const ours = Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8') : NaN);
      if (!ours) {
        fail(
          'metro',
          `Metro was already running on port ${metroPort} before init changed the app: stop it, then call setup again (it starts Metro with a clean cache)`,
        );
        return false;
      }
      try {
        process.kill(-ours);
      } catch {
        // already gone
      }
      await deps.sleep(1000);
    }
    const log = path.join(dir, 'metro.log');
    const argv = runtime.bundler!(ctx.root, { port: metroPort, resetCache: changed });
    say(`metro: ${argv.join(' ')}`);
    const pid = deps.detach(argv[0]!, argv.slice(1), { cwd: ctx.root, log, ...(buildEnv ? { env: buildEnv } : {}) });
    if (pid) fs.writeFileSync(pidFile, String(pid));
    const until = deps.now() + 90_000;
    while (deps.now() < until) {
      if (await deps.metroUp(metroPort)) {
        done('metro', `started (${argv.join(' ')}; log ${rel(ctx.root, log)})`);
        return true;
      }
      await deps.sleep(1000);
    }
    fail('metro', `\`${argv.join(' ')}\` did not answer on port ${metroPort} within 90 s`, log);
    return false;
  };

  for (const platform of platforms) {
    // The config's `device` may name the emulator a run drives (an adb serial): that one is no Simulator to look for.
    const configured = ctx.config.device && !/^emulator-\d+$/.test(ctx.config.device) ? ctx.config.device : undefined;
    const wanted = o.device ?? (platform === 'ios' ? configured : undefined);
    say(`${platform} device: looking`);
    const picked = platform === 'ios' ? await pickSimulator(deps, wanted) : await pickAndroid(deps, { wanted: o.device, avd: ctx.config.avd, logDir: dir });
    if ('failed' in picked) return fail(`${platform} device`, picked.failed);
    const device = picked.device;
    if (picked.booted) {
      booted.push(picked.booted);
      done(`${platform} device`, `${device.name} (${device.id}), booted by setup: shut it down when done (${picked.booted})`);
    } else done(`${platform} device`, `${device.name} (${device.id}), already up`);

    const chosen = ctx.config.build?.[platform];
    const choice: BuildChoice =
      platform === 'ios'
        ? { scheme: ctx.config.build?.ios?.scheme, configuration: ctx.config.build?.ios?.configuration, appId: chosen?.appId }
        : { variant: ctx.config.build?.android?.variant, appId: chosen?.appId };
    const appId = chosen?.appId ?? appIds[platform];
    const attached = async (ms: number) => {
      say(`${platform}: waiting for the app to attach on port ${driverPort}`);
      return deps.attach(platform, ms);
    };
    const said = (hello: HelloEvent) =>
      `${String(hello.app?.name ?? hello.appId ?? platform)}${hello.agentVersion ? ` (agent ${hello.agentVersion})` : ''} on port ${driverPort}${
        hello.appState === 'inactive' ? '; ! a system alert or prompt is in front of it: answer it on the device before running cases' : ''
      }`;

    // An app of this platform already dialing in has a build with the agent: nothing to build or launch.
    const already = changed || o.rebuild ? undefined : await deps.attach(platform, 3000);
    if (already) {
      // Attached says nothing about Metro: an app that loaded before it stopped still dials in, and its next
      // relaunch would find no JavaScript. Another project's Metro is refused by ensureMetro.
      if ((await deps.metroUp(metroPort)) && !foreignMetro(ctx.root, await deps.metroRoot?.(metroPort), metroPort)) {
        done(`${platform} app`, `already attached: ${said(already)}`);
        continue;
      }
      if (!(await ensureMetro())) return { lines, ok: false, booted };
      if (!appId) {
        done(`${platform} app`, `attached while Metro was not running: reload it so it reads this Metro: ${said(already)}`);
        continue;
      }
      await launch(deps, device, appId, metroPort, devClient, forwarded);
      const hello = await attached(60_000);
      if (!hello)
        return fail(
          `${platform} app`,
          `it was attached while Metro was not running; Metro was started and the app launched again, but it did not attach on port ${driverPort}`,
          path.join(dir, 'metro.log'),
        );
      done(`${platform} app`, `was attached while Metro was not running: launched again on the Metro just started, attached: ${said(hello)}`);
      continue;
    }
    if (!(await ensureMetro())) return { lines, ok: false, booted };

    const key = buildKey(ctx.root, device, JSON.stringify([chosen ?? {}, buildEnv ?? {}]));
    const stampFile = path.join(dir, `build-${platform}.json`);
    const stamp = (() => {
      try {
        return (JSON.parse(fs.readFileSync(stampFile, 'utf8')) as { key?: string }).key;
      } catch {
        return undefined;
      }
    })();
    if (!o.rebuild && !changed && stamp === key && appId && (await installed(deps, device, appId))) {
      say(`${platform}: the build setup made is installed; launching it`);
      if (device.type !== 'physical') await deps.devMenu?.(device).catch(() => undefined);
      await launch(deps, device, appId, metroPort, devClient, forwarded);
      const hello = await attached(60_000);
      if (hello) {
        done(`${platform} app`, `build already installed, launched, attached: ${said(hello)}`);
        continue;
      }
      return fail(
        `${platform} app`,
        `the build setup made is installed and its launch was asked for, but it did not attach on port ${driverPort}${await notRunning(deps, device, appId)}: Metro's log says whether the bundle loaded (rebuild: true builds it again)`,
        path.join(dir, 'metro.log'),
      );
    }

    // A build the project made itself (its own scheme, variant or script) is installed and setup never built here: one
    // that attaches when opened has the agent, and needs no build of setup's. One setup made from other files is built again.
    if (!o.rebuild && !changed && stamp === undefined && appId && (await installed(deps, device, appId))) {
      say(`${platform}: ${appId} is installed from a build setup did not make; opening it to see whether it attaches`);
      await launch(deps, device, appId, metroPort, devClient, forwarded);
      const hello = await attached(20_000);
      if (hello) {
        done(`${platform} app`, `the installed build of ${appId} (not made by setup) launched and attached: ${said(hello)}; \`rebuild\` builds it again`);
        continue;
      }
      say(`${platform}: the installed ${appId} did not attach; building`);
    }

    // What the prepare steps and the build change in the repository (`pod install` rewrites ios/Podfile.lock) is said:
    // the person's tree is theirs.
    const dirtyBefore = await dirtyFiles(deps, ctx.root);
    const changedNote = async () => {
      const now = [...(await dirtyFiles(deps, ctx.root))].filter((f) => !dirtyBefore.has(f));
      return now.length ? `; changed in the repository: ${now.join(', ')} (git diff shows how; keep or revert it)` : '';
    };
    // A bare app's Pods, missing or without the native module init added (the build fails on
    // Pods-…-input-files.xcfilelist): installed before the build, as the person would have to.
    const before = runtime.beforeBuild?.(ctx.root, device) ?? [];
    if (before.length) {
      const prepLog = path.join(dir, `prepare-${platform}.log`);
      fs.writeFileSync(prepLog, '');
      for (const step of before) {
        const where = rel(ctx.root, step.cwd) || '.';
        say(`${platform}: ${step.why}: ${step.argv.join(' ')} in ${where} (log ${rel(ctx.root, prepLog)})`);
        const ran = await deps.stream(step.argv[0]!, step.argv.slice(1), { cwd: step.cwd, log: prepLog, signal: ctx.signal, line: () => undefined });
        if (ran !== 0)
          return fail(
            `${platform} prepare`,
            `${step.why}, and \`${step.argv.join(' ')}\` in ${where} exited ${ran}: run it there yourself, then setup again`,
            prepLog,
          );
      }
      done(`${platform} prepare`, `${before[0]!.why}: ran ${before.map((s) => s.argv.join(' ')).join(', then ')}`);
    }
    // The project's own command builds the way its README says; it is told which device setup picked.
    const argv = chosen?.command ? ['sh', '-c', chosen.command] : runtime.devBuild(ctx.root, device, choice);
    const env = { ...buildEnv, ...(chosen?.command ? { LYNKEUS_DEVICE_ID: device.id } : {}) };
    const log = path.join(dir, `build-${platform}.log`);
    fs.writeFileSync(log, '');
    say(`${platform} build: ${argv.join(' ')} (log ${rel(ctx.root, log)})`);
    const started = deps.now();
    let lastSaid = 0;
    const code = await deps.stream(argv[0]!, argv.slice(1), {
      cwd: ctx.root,
      log,
      signal: ctx.signal,
      ...(Object.keys(env).length ? { env } : {}),
      line: (text) => {
        const clean = text.replace(ANSI, '').trim();
        if (!clean || deps.now() - lastSaid < 5000) return;
        lastSaid = deps.now();
        say(`${platform} build ${seconds(deps.now() - started)}: ${clean.slice(0, 160)}`);
      },
    });
    // Expo opens the app after installing it, and with another Simulator booted that step can fail on a build that
    // is on this one: setup opens it itself.
    const simulator = platform === 'ios' && device.type === 'simulator';
    const unopened = code !== 0 && simulator && fs.readFileSync(log, 'utf8').includes('Build Succeeded') && (await installed(deps, device, appId));
    if (code !== 0 && !unopened) {
      const text = fs.readFileSync(log, 'utf8');
      const pods = /Pods-[^']*\.xcfilelist|The sandbox is not in sync with the Podfile\.lock/.test(text);
      return fail(
        `${platform} build`,
        `\`${argv.join(' ')}\` exited ${code} after ${seconds(deps.now() - started)}${pods ? '; CocoaPods are not installed for this build: `cd ios && bundle exec pod install` (or `pod install`), then setup again' : buildHint(ctx.root, platform, text.slice(-200_000), ctx.config.build)}`,
        log,
      );
    }
    fs.writeFileSync(stampFile, JSON.stringify({ key, at: new Date().toISOString(), device: device.id, command: argv }));
    done(
      `${platform} build`,
      `${argv.join(' ')}, ${seconds(deps.now() - started)}${unopened ? `; built and installed, though Expo's own step to open it failed (exit ${code}), so setup opens it` : ''} (log ${rel(ctx.root, log)})${await changedNote()}`,
    );

    // On a Simulator setup opens a dev client itself, on the device it built for; otherwise the build opened the app.
    // Its first bundle can take a while, and an app that does not dial in is launched once more.
    const opens = simulator && !!appId && (devClient || unopened);
    if (opens) {
      await deps.devMenu?.(device).catch(() => undefined);
      await launch(deps, device, appId!, metroPort, devClient, forwarded);
    }
    let hello = await attached(o.attachMs ?? 120_000);
    if (!hello && appId) {
      say(`${platform}: no app attached after the build; launching it once more`);
      await launch(deps, device, appId, metroPort, devClient, forwarded);
      hello = await attached(60_000);
    }
    if (!hello)
      return fail(
        `${platform} app`,
        `no ${platform} app attached on port ${driverPort} after the build${appId ? ` and a relaunch${await notRunning(deps, device, appId)}` : ''}: Metro's log says whether the bundle loaded`,
        path.join(dir, 'metro.log'),
      );
    // A new development build opens Expo's dev-menu onboarding sheet over the app on its first launch, a native view
    // the agent cannot read or press. Marked seen now, the app is launched once more without it.
    if (!opens && appId && device.type !== 'physical' && deps.devMenu && (await deps.devMenu(device).catch(() => undefined)) === 'done') {
      await launch(deps, device, appId, metroPort, devClient, forwarded);
      hello = (await attached(60_000)) ?? hello;
      done(`${platform} app`, `attached: ${said(hello)}; Expo's dev-menu onboarding sheet marked seen and the app launched again without it`);
      continue;
    }
    done(`${platform} app`, `attached: ${said(hello)}`);
  }
  return { lines, ok: true, booted };
};

/** The answer: a line per step, a failure's last log lines and log path, status's gaps and its advice. */
export const setupText = (o: { lines: StepLine[]; status?: string; statusFile?: string }): string => {
  const out: string[] = [];
  for (const l of o.lines) {
    out.push(`${l.ok ? '✓' : '✗'} ${l.step}: ${l.text}`);
    if (l.tail?.length) out.push(...l.tail.map((t) => `    ${t}`));
    if (l.log && !l.ok) out.push(`    whole log: ${l.log}`);
  }
  if (o.status) {
    const status = o.status.split('\n');
    const gaps = status.filter((l) => l.startsWith('✗'));
    out.push(...gaps.slice(0, 4), ...(gaps.length > 4 ? [`  … ${gaps.length - 4} more`] : []));
    const advice = status.find((l) => l.startsWith('→'));
    if (advice) out.push(advice);
    const guide = status.find((l) => l.startsWith(GUIDE_MARK));
    if (guide) out.push(guide);
    if (o.statusFile) out.push(`status in full: ${o.statusFile}`);
  }
  return out.join('\n');
};

const execDefault: SetupDeps['exec'] = (command, args, o = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd: o.cwd, timeout: o.timeoutMs ?? 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? ((error as NodeJS.ErrnoException).code === 'ENOENT' ? 127 : typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({ code, stdout: `${stdout}${code ? stderr : ''}` });
    });
  });

const streamDefault: SetupDeps['stream'] = (command, args, o) =>
  new Promise((resolve) => {
    const out = fs.openSync(o.log, 'a');
    // Its own process group, so a cancelled call stops the build tool and what it started (xcodebuild, gradle).
    const child = spawn(command, args, { cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, CI: '1', ...o.env } });
    let rest = '';
    const hear = (chunk: Buffer) => {
      fs.writeSync(out, chunk);
      rest += chunk.toString();
      const parts = rest.split('\n');
      rest = parts.pop() ?? '';
      for (const p of parts) o.line(p);
    };
    child.stdout.on('data', hear);
    child.stderr.on('data', hear);
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGTERM');
      } catch {
        // gone
      }
    };
    o.signal?.addEventListener('abort', stop, { once: true });
    child.on('error', () => {
      fs.closeSync(out);
      resolve(127);
    });
    child.on('close', (code) => {
      o.signal?.removeEventListener('abort', stop);
      fs.closeSync(out);
      resolve(code ?? 1);
    });
  });

const detachDefault: SetupDeps['detach'] = (command, args, o) => {
  const out = fs.openSync(o.log, 'a');
  const child = spawn(command, args, { cwd: o.cwd, stdio: ['ignore', out, out], detached: true, env: { ...process.env, ...o.env } });
  child.on('error', () => undefined);
  child.unref();
  fs.closeSync(out);
  return child.pid;
};

const metroUpDefault = async (port: number): Promise<boolean> => {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1500) });
    return (await r.text()).includes('packager-status:running');
  } catch {
    return false;
  }
};

/** The app of `platform` on a connection of its own, as `case run --on ios` takes it, asked until `timeoutMs`. */
const attachOn =
  (ctx: Ctx): SetupDeps['attach'] =>
  async (platform, timeoutMs) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      // Each try waits as long as any attach does (attachTimeout, 15 s unless set), so a short wait still takes one.
      const scoped = ctx.forApp?.((hello) => hello.platform === platform && onPhone({ hello }), platform);
      const base = scoped?.base ?? ctx;
      try {
        const d = await base.device().catch(() => undefined);
        const hello = d ? (d.server.connected ? d.server.hello : await d.server.waitForApp(3000).catch(() => null)) : null;
        if (hello?.platform === platform) return hello;
      } finally {
        await scoped?.stop().catch(() => undefined);
      }
      if (ctx.signal?.aborted) return undefined;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return undefined;
  };

export const setupCommands = [
  define({
    name: 'setup',
    group: 'drive',
    summary: 'From a fresh app to an attached one, in one call: init, the device, Metro, the development build, launch, attach, status',
    details:
      "Does what connecting an app takes: `init` when the agent is not set up; for each platform (`--platform`, else the ios and android in cases.targets, else the app's), the device (a booted Simulator, a running emulator or phone; one the project names, `device` for a Simulator or `avd` for an emulator in lynkeus.config.json, is booted when none is up, and said); Metro, started with its own log when it is not running; the project's own build (`npx expo run:ios --no-bundler`, `npx react-native run-android --no-packager`; `build` in lynkeus.config.json names the iOS `scheme` and `configuration`, the Android `variant` such as devDebug, the `appId` that build installs, the project's own `command` (run with LYNKEUS_DEVICE_ID set), and the `env` the build and Metro get, which FastSim bundles and the headless host get too), unless the build it made last is installed (then it only launches it; `--rebuild` builds again) or the app is installed from a build of the project's own and attaches when opened, with a bare app's CocoaPods installed first when they are missing, out of step or lack a native module of its dependencies (`bundle exec pod install` when there is a Gemfile, else `pod install`); on a Simulator it opens a dev client itself, also when Expo's own open step fails; the launch, and the wait for the app to attach; then `status`. Safe to run again: a step already done is said and skipped. The answer is a line per step; logs, init's and status's whole answers are in .lynkeus/runs/setup. A failed step answers with its last log lines and the log's path; a failed build of an app with several schemes or flavors names them and the `build` key that picks one. The build's line names the files in the repository the prepare steps and the build changed (`pod install` rewrites ios/Podfile.lock), and an app that did not attach is said not to run when no process of it does. It never wipes a device, and boots only one the project or `--device` names.",
    flags: {
      platform: { type: 'list', help: "ios, android or both (default: those in cases.targets, else the app's)", value: 'name' },
      device: { type: 'string', help: 'with one platform: Simulator name or udid, AVD name, or adb serial; one not up is booted', value: 'name' },
      rebuild: { type: 'boolean', help: 'build even when the last build is installed' },
      targets: {
        type: 'string',
        help: 'write cases.targets, once the person said where cases must pass: proposed, or a list (headless,ios); without it they are only proposed',
        value: 'proposed|list',
      },
    },
    needs: 'nothing',
    session: false,
    mcp: 'core',
    mcpDetails:
      "One call to connect the app: init if needed; per platform (default: cases.targets' ios/android) the device (a booted one, or the config's `device`/`avd`, booted and said), Metro, the dev build, launch, attach; then status. Re-runnable. Answers a line per step (the build's names repository files it changed, such as ios/Podfile.lock: tell the person); logs in .lynkeus/runs/setup; a failure gives its last log lines. An app with several schemes/flavors, or a build that needs the project's own script or env: `build` in lynkeus.config.json ({ ios: { scheme, configuration, appId, command }, android: { variant, appId, command }, env }; env also reaches FastSim bundles and the headless host, so put the backend address there); a failed build names the keys and values.",
    run: async (ctx) => {
      const platforms = Array.isArray(ctx.flags.platform)
        ? (ctx.flags.platform as string[])
            .flatMap((p) => p.split(','))
            .map((p) => p.trim())
            .filter(Boolean)
        : undefined;
      const deps: SetupDeps = {
        exec: execDefault,
        stream: streamDefault,
        detach: detachDefault,
        metroUp: metroUpDefault,
        metroRoot: metroRootOn,
        attach: attachOn(ctx),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: Date.now,
        ...(usesDevClient(ctx.root)
          ? { devMenu: (device: BuildDevice) => finishDevMenuOnboarding({ ...device, connected: true }, appIdsOf(ctx.root, ctx.config.app)) }
          : {}),
      };
      const result = await runSetup(
        ctx,
        {
          platforms,
          device: typeof ctx.flags.device === 'string' ? ctx.flags.device : undefined,
          rebuild: !!ctx.flags.rebuild,
          ...(typeof ctx.flags.targets === 'string' ? { targets: ctx.flags.targets } : {}),
        },
        deps,
      );
      const dir = setupDir(ctx.root);
      let status: string | undefined;
      let statusFile: string | undefined;
      if (result.ok) {
        // Read again: setup may just have written cases.targets.
        const r = await execute(['status'], { ...ctx, config: loadConfig(ctx.root) });
        status = r.text ?? r.error ?? '';
        statusFile = path.join(dir, 'status.txt');
        fs.writeFileSync(statusFile, status);
        statusFile = rel(ctx.root, statusFile);
      }
      fs.writeFileSync(path.join(dir, 'summary.json'), `${JSON.stringify({ at: new Date().toISOString(), ...result }, null, 2)}\n`);
      return { text: setupText({ lines: result.lines, status, statusFile }), json: result, code: result.ok ? 0 : 1 };
    },
  }),
];
