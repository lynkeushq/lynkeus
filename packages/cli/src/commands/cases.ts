import { nativeViewHints, nativeViewsEnv, nativeViewsProblem } from '../cases/nativeViews.js';
import { lifecycleFor } from '../device/platform.js';
import { appIdsOf } from '../device/devMenu.js';
import { fatalJsError, hintedCall, unansweredCall } from '../cases/hostCrash.js';
import { nativeModuleOwner } from '../cases/nativeSpecs.js';
import { execFileSync, type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { Fixtures, FixturesHealth } from '../cases/fixtures.js';
import { type LeftCase, noteRunEnd, pickLeft } from '../cases/left.js';
import {
  askedByFlag,
  caseClock,
  caseLaunch,
  caseLocale,
  clockInstant,
  clockSaid,
  fillLaunch,
  ignoredByHost,
  launchEnv,
  recordLaunch,
  resolveLaunch,
} from '../cases/launch.js';
import type { RunCase, RunEventChange, RunLaunch, RunManifest } from 'lynkeus-protocol';
import { attachBaseFrame, keepFrames } from '../cases/baseFrames.js';
import { COMPACT, screenGist } from '../cases/screenGist.js';
import { caseArtifactId, configKeyProblem, duplicateIds, readCases } from '../cases/format.js';
import type { Case } from '../cases/format.js';
import {
  type CasesConfig,
  type CaseReport,
  expandSteps,
  firstMocks,
  FRAME_MOVING,
  movingByItself,
  shapeProblems,
  interruptionsProblem,
  missingFixtures,
  NO_FILM,
  type Prepared,
  preparable,
  runCase,
  setupBeforeApp,
} from '../cases/runner.js';
import { netMocksEnv } from '../cases/netPresets.js';
import { nativeHttpClients, nativeHttpNote } from '../knowledge/nativeHttp.js';
import { CONFIG, EXAMPLE_CASE, FIXTURES, formatFor } from '../cases/templates.js';
import { claimPorts, freePorts, listenedPorts, lockDir } from '../cases/portClaim.js';
import { closeLeftOpen, HostPids, hostsFileOf, keepLeftOpen, leftOpen } from '../cases/hostPids.js';
import { configFile, DEFAULT_PORT, portFromEnv, readToken, runsDir } from '../config.js';
import { type Device, nextHello } from '../device/driver.js';
import { readJson, writeJson } from '../files.js';
import { Ahead, InMemory, type Store } from '../cases/ahead.js';
import { appStamp, caseVersion, Flakes, infrastructureNote, isEditedNote, runTargetOf, whereOf } from '../cases/flakes.js';
import { appBuildEnv } from './appEnv.js';
import { ensureBackend } from './backend.js';
import { headlessEntryOf } from './appEntry.js';
import { isAnotherFailure, knownBugOf, knownBugProblem, knownBugsNote, markOutOfDate, type Outcome, outcomeOf } from '../cases/knownBug.js';
import { keepSeen, pruneSeen, SEEN_DIR } from '../cases/coverage.js';
import { readNativeSpecs } from '../cases/nativeSpecs.js';
import { appFacts, describeGuessed, describeNativeValues, mergeNativeValues, nativeValuesEnv, shortNotice } from '../cases/nativeValues.js';
import { RunFile } from '../cases/runfile.js';
import { compareWithLastPass, describeEventChanges, describeFlapping, type ErrorHosts, offlineHosts } from '../knowledge/eventChanges.js';
import { knownLine, noteSaid, saidBefore } from '../cases/notices.js';
import { takeHostPlace } from '../cases/hostSlots.js';
import { Turns } from '../cases/turns.js';
import { eventsFile } from '../knowledge/events.js';
import { foldWhy, knownNoiseProblem, noisy, saidInSession, saidThisSession } from '../knowledge/whyNoise.js';
import { type Base, type Ctx, define, type Result } from '../registry.js';
import { androidAllowed, androidDevices, bootedSimulators, type DeviceInfo, noSimulatorBooted, runsApp, simulatorsLastSeen } from '../device/devices.js';
import { moduleFix, noteEdited, noteRunStart, onPhone, targetOf, withoutModule } from '../runtime.js';
import { runtimeAt } from '../runtimes/index.js';
import type { FlagValues } from '../args.js';
import {
  budgetAdvice,
  DEVICE_TARGETS,
  declaredTargets,
  isDeclared,
  dumpHint,
  dumpLines,
  dumpsKeptNote,
  keepDumps,
  skippedEverywhere,
  skippedOn,
  onRetry,
  parseTargets,
  retryNote,
  runOnTargets,
  wants,
  type SuiteReport,
  type SuiteResult,
  TARGETS,
  type TargetName,
  type TargetPlan,
  targetSlug,
} from '../cases/onTargets.js';
import {
  bundleToken,
  fastsimBundleDir,
  freshBundle,
  kitCapabilities,
  kitGivesToken,
  staleDeviceJs,
  staleJsWarning,
  startsFastsim,
  staleCopiesWarning,
  staleGeneratedCopies,
} from '../cases/staleBundle.js';
import { ensureHostLine, fastsimCacheNote, fastsimKitOf, fastsimRefusal, hostGrantEnv, installedFastsim, installedKit, runGrants } from './fastsim.js';
import { writeRunReport } from './localReport.js';
import { pushes, redact, reportProject, service, type Service } from '../reportsConfig.js';
import { describeChanges, type LiveRun, pushRun, startLiveRun, describeLeftOut } from './report.js';
import { TraceSink } from '../cases/traces.js';
import { megabytes, sizeOf } from '../cases/runDirs.js';
import { type NativeLogs, startNativeLogs } from '../cases/nativeLogs.js';
import {
  describeStatus,
  freeProgressFile,
  lastRunFile,
  PROGRESS_FILE,
  type ProgressEvent,
  RunState,
  runsGoingOn,
  statusLine,
  statusOf,
  writeLastRun,
} from '../cases/progress.js';
import { LiveLine } from '../cases/liveLine.js';

/** Why a host that came up is gone: how it exited, what it printed last, where its log is. */
const lastWords = new WeakMap<ChildProcess, () => string>();
let started = 0;

const QUICK_ATTACH_MS = 3000;

/** What the device targets ask the OS for; tests stand in for the Simulators and emulators of the machine. */
export const deviceProbes = {
  ios: bootedSimulators,
  android: androidDevices,
  runs: runsApp,
  relaunch: (device: DeviceInfo, appId: string) => lifecycleFor(device.platform).launchApp(device.id, appId, true),
};

/**
 * The devices a relaunch may touch. With one asked for (`--device`, LYNKEUS_DEVICE, the config's `device`) only that one:
 * another booted Simulator with the same app is someone else's work. An exact id or name wins over a name containing it.
 */
export const relaunchCandidates = (devices: DeviceInfo[], platform: 'ios' | 'android', wanted?: string): DeviceInfo[] => {
  if (platform === 'android') return androidAllowed(devices, wanted);
  if (!wanted) return devices;
  const exact = devices.filter((d) => d.id === wanted || d.name === wanted);
  return exact.length ? exact : devices.filter((d) => d.name.includes(wanted));
};

/** Relaunches the app on the first device of `platform` it may touch where it has a process; false when none does. */
const relaunchStuck = async (ctx: Ctx, platform: 'ios' | 'android'): Promise<boolean> => {
  const appId = appIdsOf(ctx.root, ctx.config.app)[platform];
  if (!appId || ctx.flags.launch) return false;
  const wanted = (ctx.flags.device as string | undefined) ?? process.env.LYNKEUS_DEVICE ?? ctx.config.device;
  for (const device of relaunchCandidates(await deviceProbes[platform]().catch(() => []), platform, wanted)) {
    if (!(await deviceProbes.runs(device, appId))) continue;
    ctx.err(`${platform}: ${appId} is running on ${device.name} but has not attached: launching it again`);
    await deviceProbes.relaunch(device, appId);
    return true;
  }
  return false;
};

/** Why a device target cannot be there, decided without waiting for an app: no Simulator or emulator (of the platform asked for) is up. */
const phoneProbe = async (ctx: Ctx, platform?: 'ios' | 'android'): Promise<string | undefined> => {
  if (ctx.flags.launch) return undefined;
  const [ios, android] = await Promise.all([
    platform === 'android' ? [] : deviceProbes.ios().catch(() => null),
    platform === 'ios' ? [] : deviceProbes.android().catch(() => null),
  ]);
  // A probe that failed is not proof of nothing running.
  if (!ios || !android) return undefined;
  if (ios.length + android.length > 0) return undefined;
  return platform === 'ios'
    ? noSimulatorBooted(simulatorsLastSeen())
    : platform === 'android'
      ? 'no Android emulator or phone is up (adb devices lists none)'
      : 'no Simulator or emulator is running';
};

export const startHost = async (root: string, err: (line: string) => void, port: number, launch?: RunLaunch): Promise<ChildProcess> => {
  // Its own process group: the host starts a test runner of its own, and stopping one without the other leaves an app dialing in.
  const host = spawn(process.execPath, [process.argv[1]!, 'headless', 'start'], {
    cwd: root,
    env: { ...process.env, ...launchEnv(launch), LYNKEUS_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  // Everything the host prints, for the render errors and warnings a failed case points at; the console keeps the run's own lines.
  // A host started again after one died gets a log of its own: the dead one's says why it died.
  started += 1;
  const logFile = path.join(os.tmpdir(), `lynkeus-headless-${process.pid}${started > 1 ? `-${started}` : ''}.log`);
  const logStream = fs.createWriteStream(logFile);
  logStream.on('error', () => {});
  host.once('exit', () => logStream.end());
  let output = '';
  const tail = (n: number) => output.trim().split('\n').slice(-n).join(' · ');
  // `headless start` ends a crash with what it usually means; without that, the error line jest printed.
  const why = () => {
    const plain = stripVTControlCharacters(output);
    return whyHostFailed(plain) ?? plain.match(/^\s*(\w*Error\b.*|Cannot find module.*)$/m)?.[1]?.trim() ?? tail(3);
  };
  await new Promise<void>((resolve, reject) => {
    const settle = (error?: Error) => {
      clearTimeout(timer);
      if (!error) return resolve();
      // A host that never came up is still running, and nobody holds it to stop it later.
      if (host.pid && !exited(host)) stopGroup(host.pid);
      reject(error);
    };
    const timer = setTimeout(() => settle(new Error(`the host did not come up within 180 s: ${tail(3)}`)), 180_000);
    const read = (chunk: Buffer) => {
      logStream.write(chunk);
      output = (output + chunk.toString()).slice(-4000);
      if (/waiting for a driver/.test(output)) settle();
    };
    host.stdout?.on('data', read);
    host.stderr?.on('data', read);
    // A suite that fails to load exits right after printing why, so its explanation is read in full here.
    host.once('exit', (code) => settle(new Error(`${/Test suite failed/.test(output) ? 'the host failed to start' : `the host exited (${code})`}: ${why()}`)));
  });
  // The listeners above stay: the log takes all the host prints until it stops.
  err(`host: up (its log: ${logFile})`);
  lastWords.set(host, () => `exited (${host.exitCode ?? host.signalCode}): ${why()} (its log: ${logFile})`);
  return host;
};

/** The whole message of the error a suite threw while loading, as one line; undefined when jest printed none. */
export const thrownMessage = (output: string): string | undefined => {
  const after = output.split(/Test suite failed to run\s*\n/)[1];
  if (!after) return undefined;
  const lines: string[] = [];
  for (const line of after.split('\n')) {
    if (/^\s*at\s|^\s*>?\s*\d+\s*\||^\s*(Details|Test Suites):/.test(line)) break;
    if (line.trim()) lines.push(line.trim());
    if (lines.length === 12) break;
  }
  return lines.length ? lines.join(' ') : undefined;
};

/** Why a headless host did not start, from what it printed: what `headless start` says it looks like, else what the suite threw. */
export const whyHostFailed = (plain: string): string | undefined => {
  const explained = plain.split('lynkeus: what this looks like')[1];
  if (explained)
    return explained
      .trim()
      .split('\n')
      .map((line) => line.trim())
      .join(' · ');
  // Jest prints a suite that throws while loading as "● Test suite failed to run", then the thrown message, which
  // can run over several lines ("doesn't seem to be linked. Make sure: …"): all of it, up to the stack or code frame.
  return thrownMessage(plain);
};

const exited = (host: ChildProcess) => host.exitCode !== null || host.signalCode !== null;

/**
 * What became of the run's host, worded to follow "the host": gone, or alive with no app attached; undefined while
 * it serves. An app that reloads redials within moments, so `waitMs` gives it that long before the host counts as lost.
 */
export const hostLost = async (
  host: ChildProcess,
  server: { connected: boolean; waitForApp: (ms: number) => Promise<unknown> } | undefined,
  waitMs = 0,
): Promise<string | undefined> => {
  if (exited(host)) return lastWords.get(host)?.() ?? `exited (${host.exitCode ?? host.signalCode})`;
  if (!server || server.connected) return undefined;
  if (
    waitMs > 0 &&
    (await server.waitForApp(waitMs).then(
      () => true,
      () => false,
    ))
  )
    return undefined;
  return 'is running but its app is not attached';
};

/**
 * A case that found no app while the host it started still runs: the host loaded the app, and the app's agent never
 * dialed in. That is a bundle with the agent off or left out, which the client's own hint (a dev build) does not name.
 */
export const agentSilent = (report: Pick<CaseReport, 'result' | 'steps'>, host: ChildProcess | undefined, headless = false): string | undefined => {
  if (!(report.result === 'failed' && host && !exited(host) && report.steps.some((s) => /(?:^|: )No app attached/.test(s.error ?? '')))) return undefined;
  // A headless host runs the agent whatever the bundle says: an app that never attached dialed elsewhere or was still starting.
  if (headless)
    return "is running, but its app never attached on this case's port: a headless host always runs the agent, so it dials another port (its LYNKEUS_PORT) or had not finished starting";
  return 'is running the app, but no Lynkeus agent dialed in: the bundle has the agent off (auto() or <Lynkeus> with enabled false; before lynkeus-agent 0.7.6 a FastSim bundle, a release build, left it off unless enabled said otherwise) or was made without it';
};

/**
 * Starts a case on a headless host an earlier case used, as on a host of its own: the host's reset empties its mocked
 * storage (MMKV, keychain, AsyncStorage), network rules, clock, offline state and native mocks, runs the app's own
 * `reset` command when it registered one, and mounts the app again. What the app keeps at module scope survives.
 */
export const resetSharedHost = async (base: Base, log: (line: string) => void): Promise<boolean> => {
  const started = Date.now();
  try {
    const device = await base.device();
    await device.command('reset');
    // The remount is done when reset answers; a short quiet lets the first effects (fonts, i18n, a stored session) land.
    await device.idle({ quietMs: 100, timeoutMs: 5000 }).catch(() => undefined);
    log(`  ↺ the shared host was reset for this case (${Date.now() - started} ms)`);
    return true;
  } catch (error) {
    log(`  ↺ the shared host could not be reset for this case: ${(error as Error).message}`);
    return false;
  }
};

/**
 * Moves the launch clock of a headless host shared by cases (`clock { launch }`): the next reset starts the app at
 * `at`, or at the host's own launch clock for null. False when the host could not, as one older than the option.
 */
export const setLaunchClock = async (base: Base, at: string | null): Promise<boolean> => {
  try {
    const answer = await (await base.device()).command<Record<string, unknown> | null>('clock', { launch: at });
    return !!answer && 'launch' in answer;
  } catch {
    return false;
  }
};

/** This same CLI as a command line: `{lynkeus}` in a host command, so a host started by `npx -y lynkeus@…` matches it. */
const selfCli = (): string => `${JSON.stringify(process.execPath)} ${JSON.stringify(process.argv[1] ?? 'lynkeus')}`;

/** The command a run uses to start a headless host of its own on a port: this same CLI, so the host matches it. */
export const selfHeadlessCommand = (): string => `LYNKEUS_PORT={port} ${selfCli()} headless start`;

/** A host command that starts a headless host (ours, `npx lynkeus headless start`, …), whose agent is always on. */
export const startsHeadless = (command: string | undefined): boolean => command !== undefined && /\bheadless(\s+start)?\b/.test(command);

export type HostMemory = { heapUsedMb?: number; heapLimitMb?: number };

/**
 * A host's heap past `percent` of where V8 gives up, as "<used> MB of <limit> MB"; undefined below it. A host that
 * does not say its limit is taken at node's usual 4 GB.
 */
export const heapPast = (memory: HostMemory | undefined, percent: number): string | undefined => {
  if (!memory?.heapUsedMb) return undefined;
  const limit = memory.heapLimitMb ?? 4096;
  return memory.heapUsedMb >= (limit * percent) / 100 ? `${memory.heapUsedMb} MB of ${limit} MB` : undefined;
};

const stopGroup = (pid: number) => {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {}
};

/**
 * Stops a host and waits until it is gone. The next case's host dials the same port, and a host still on
 * its way out dials it too: whichever reaches the driver first is the one the case talks to.
 */
export const stopHost = async (host: ChildProcess): Promise<void> => {
  if (!host.pid || host.exitCode !== null || host.signalCode !== null) return;
  const gone = new Promise<void>((resolve) => host.once('exit', () => resolve()));
  host.stdin?.end();
  stopGroup(host.pid);
  const late = setTimeout(() => {
    try {
      process.kill(-host.pid!, 'SIGKILL');
    } catch {}
  }, 2000);
  await gone;
  clearTimeout(late);
};

const OFFLINE_REQUESTS = /^\d+ request\(s\) off this machine got no answer, as this host has no network: /;

// A request worth a look: one that failed, never answered or was answered by the case's own mock.
const notable = (line: string) => !/^[23]\d\d /.test(line) || /\((mocked|patched)\)$/.test(line);

/**
 * A case that did not pass: the step that broke and its error, the screen it broke on, the requests and why. `verbose`
 * keeps all of it; otherwise the screen is cut to what a check can name and only requests worth a look are listed.
 * `headline: false` leaves out the result line, for a summary that already names the case.
 */
export const describe = (report: CaseReport, o: { verbose?: boolean; headline?: boolean; saidWhy?: Set<string>; noise?: readonly string[] } = {}): string => {
  const counts = { passed: 0, failed: 0, skipped: 0, unsupported: 0 };
  for (const s of report.steps) counts[s.status] += 1;
  const headline = {
    passed: '✅ PASSED',
    failed: report.knownBug ? '❌ PASSES NOW' : '❌ FAILED',
    unsupported: '🚫 NOT ON THIS HOST',
    knownBug: '🐞 KNOWN BUG',
  }[outcomeOf(report)];
  const lines =
    o.headline === false
      ? []
      : [
          `${headline}  ✅ ${counts.passed}${counts.failed ? `  ❌ ${counts.failed}` : ''}${counts.unsupported ? `  🚫 ${counts.unsupported}` : ''}${counts.skipped ? `  ⏭️ ${counts.skipped}` : ''}  — ${(report.ms / 1000).toFixed(1)}s`,
        ];
  if (report.knownBug && o.headline !== false) lines.push(report.result === 'passed' ? markOutOfDate(report.knownBug) : `known bug: ${report.knownBug}`);
  lines.push(...(report.diagnosis ?? []).filter((d) => isAnotherFailure(d) || isEditedNote(d)));
  // The step's own error first: the evidence after it is read from the app, and may say nothing about it.
  for (const [i, s] of report.steps.entries())
    if (s.status === 'failed' || s.status === 'unsupported') {
      const error = (s.error ?? 'no error was given').split('\n');
      const shown = o.verbose ? error : error.slice(0, COMPACT.errorLines);
      lines.push(
        `— failed at step ${i + 1} of ${report.steps.length}: ${s.step}`,
        ...shown.map((l) => `    ${l}`),
        ...(shown.length < error.length ? [`    … ${error.length - shown.length} more lines (verbose)`] : []),
      );
    }
  const screen = report.evidence?.screen;
  if (screen) lines.push('— screen at the failure:', ...(o.verbose ? screen.split('\n') : screenGist(screen)).map((l) => `    ${l}`));
  // The third-party hosts a host with no network never reaches are said once a session, not under every failure.
  const requests = (o.verbose ? report.evidence?.requests : report.evidence?.requests?.filter(notable))?.filter(
    (l) => !OFFLINE_REQUESTS.test(l) || !saidInSession(l.replace(/^\d+ /, ''), l),
  );
  if (requests?.length) lines.push(o.verbose ? '— requests:' : '— requests that failed or were mocked:', ...requests.map((l) => `    ${l}`));
  if (report.evidence?.why) {
    // A reason an earlier case (of this answer or an earlier one in the session) gave in the same words, or one the
    // project calls noise, is left out: said under every failure, it buries the rest.
    const folded = foldWhy(report.evidence.why, { noise: o.noise, verbose: o.verbose, session: o.saidWhy ?? new Set() });
    if (folded.trim()) lines.push('— why:', ...folded.split('\n').map((l) => `    ${l}`));
  }
  // Said only in the host's own log, and often the cause of an error that names nothing native.
  if (report.hostHints?.length) lines.push('— the host answered nothing for (its log):', ...report.hostHints.map((h) => `    ${h}`));
  if (report.nativeRequests?.length) lines.push(`— ${NATIVE_REQUESTS_HEAD}:`, ...report.nativeRequests.map((h) => `    ${h}`));
  if (report.warnings?.length) lines.push(...report.warnings.map((w) => `⚠ ${w}`));
  return lines.join('\n');
};

/**
 * Said when a run starts more hosts at once than the machine has cores: past about one per core, more jobs make no run
 * faster, only each case slower and more of them in need of a second attempt (measured on a 10-core machine, two
 * targets with jobs 12 took as long as with jobs 8, and one target after the other beat both at once). A filmed host
 * also encodes its film, and takes about four times the share: on the same machine 138 filmed cases failed 13 at jobs
 * 8, needed second attempts for 7 at jobs 4, and none at jobs 2.
 */
export const hostsLoadNote = (hosts: number, targets = 1, cores = os.availableParallelism(), filming = false, fits?: number): string | undefined => {
  const most = mostHosts(cores, filming);
  if (hosts <= most) return undefined;
  const per = filming ? 'a filmed host per four cores (each also encodes its film)' : 'about one host per core';
  return `⚠ ${hosts} ${filming ? 'filmed ' : ''}hosts at once on ${cores} cores: past ${per} more jobs add no speed, only slower cases and more second attempts; keep ${targets > 1 ? 'the hosts of all targets' : 'jobs'} at ${most} or below${targets > 1 ? `, jobs ${fits ?? Math.max(1, Math.floor(most / targets))} here, or run the targets one after the other` : ''}`;
};

/** The hosts a machine of `cores` runs at once before more only slow each case: one per core, a filmed one per four. */
export const mostHosts = (cores: number, filming: boolean): number => (filming ? Math.max(1, Math.floor(cores / 4)) : cores);

/**
 * The hosts targets run side by side really start: each as many as its jobs, and never more than the cases it takes
 * (a target with 2 cases starts 2 hosts whatever the jobs).
 */
export const hostsAtOnce = (jobs: number, casesPerTarget: number[]): number => casesPerTarget.reduce((n, k) => n + Math.min(jobs, k), 0);

/**
 * The most jobs whose hosts, over targets side by side, stay within `most`: a target with few cases leaves its share to
 * the others (on 10 cores, two full targets and one of 2 cases ran fastest with jobs 4, 160 s, where jobs 3 took 181 s).
 */
export const jobsThatFit = (casesPerTarget: number[], most: number): number => {
  let jobs = 1;
  while (hostsAtOnce(jobs + 1, casesPerTarget) <= most && jobs < Math.max(1, ...casesPerTarget)) jobs += 1;
  return jobs;
};

/** The environment variables the source reads beside `__DEV__` to show the same thing in a release bundle (`__DEV__ || process.env.TEST_BUILD === '1'`). */
export const devGates = (root: string): string[] => {
  try {
    const out = execFileSync(
      'git',
      ['grep', '-h', '-I', '-E', '__DEV__.*process\\.env|process\\.env.*__DEV__', '--', '*.ts', '*.tsx', '*.js', '*.jsx', ':!**/__tests__/**'],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const beside =
      /__DEV__\s*\|\|\s*!*process\.env\.(\w+)(?:\s*={2,3}\s*['"]([^'"]*)['"])?|process\.env\.(\w+)(?:\s*={2,3}\s*['"]([^'"]*)['"])?\s*\|\|\s*__DEV__/g;
    return [...new Set([...out.matchAll(beside)].map((m) => `${m[1] ?? m[3]}=${m[2] ?? m[4] ?? '1'}`))];
  } catch {
    return [];
  }
};

/** What a run on FastSim is planned with, said before it: over MCP a run's own notes come back only with its result. */
export const fastsimFacts = (cores: number, gates: string[] = []): string[] => [
  `FastSim runs about one host per core at its best: on these ${cores} cores, \`jobs\` up to ${mostHosts(cores, false)} on one target, ${jobsThatFit([cores, cores], cores)} on two at once; a filmed run (evidence, --video) up to ${mostHosts(cores, true)}`,
  `FastSim runs the release bundle (\`__DEV__\` is false): what the app shows only in development needs the variable that also turns it on, in \`build.env\` of lynkeus.config.json${gates.length ? `. This app's source reads ${gates.slice(0, 4).join(', ')} beside \`__DEV__\`` : ''}`,
];

/** The share of the machine's CPU that sat idle over the next 300 ms. */
const idleShare = async (): Promise<number> => {
  const total = () =>
    os.cpus().reduce(
      (sum, cpu) => {
        const t = cpu.times;
        return { idle: sum.idle + t.idle, all: sum.all + t.idle + t.user + t.sys + t.nice + t.irq };
      },
      { idle: 0, all: 0 },
    );
  const before = total();
  await new Promise((r) => setTimeout(r, 300));
  const after = total();
  return after.all > before.all ? (after.idle - before.idle) / (after.all - before.all) : 1;
};

/** Every case under a directory and its subdirectories, in path order, so a suite can group its cases in folders. */
export const casesIn = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules')
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return casesIn(full);
      return e.name.endsWith('.md') && !/^(README|FORMAT|CATALOG)\.md$/i.test(e.name) ? [full] : [];
    });

/** The case files named (a directory stands for every case under it), or every case under the cases directory; a sentence when there are none. */
/**
 * The files besides the app's source a run depends on, whether git tracks them or not: the config, the headless entry
 * and the cases folder's own files (fixtures, helpers), the case files left out (each case's version follows its own).
 */
const stampWatched = (ctx: Ctx): string[] => {
  const config = ctx.config.cases ?? {};
  const dir = path.resolve(config.base ?? ctx.root, config.dir ?? 'cases');
  let own: string[] = [];
  try {
    own = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isFile() && !f.name.endsWith('.md'))
      .map((f) => path.join(dir, f.name))
      .sort();
  } catch {}
  return [
    configFile(ctx.root),
    ...(process.env.LYNKEUS_CONFIG ? [path.resolve(process.env.LYNKEUS_CONFIG)] : []),
    path.resolve(ctx.root, headlessEntryOf(ctx.root, ctx.config)),
    ...own,
  ];
};

const writtenId = (file: string): string => /^id:\s*["']?([^\s"'#]+)/m.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? path.basename(file, '.md');

/** The cases whose path or id shares the most words with the file asked for, at most three; none when only one word of several is shared. */
const nearestCases = (wanted: string, files: string[]): string[] => {
  const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
  const sought = wordsOf(path.join(path.basename(path.dirname(wanted)), path.basename(wanted, '.md')));
  return files
    .map((file) => {
      const have = wordsOf(`${path.basename(path.dirname(file))} ${path.basename(file, '.md')} ${writtenId(file)}`);
      return { file, shared: [...sought].filter((w) => have.has(w)).length };
    })
    .filter((c) => c.shared >= Math.min(2, sought.size) && c.shared > 0)
    .sort((x, y) => y.shared - x.shared)
    .slice(0, 3)
    .map((c) => c.file);
};

export const caseFiles = (args: string[], home: string, casesDir: string | undefined): string[] | string => {
  const dir = path.resolve(home, casesDir ?? 'cases');
  const named = args.map((f) => {
    const file = path.resolve(f);
    if (fs.existsSync(file) || !fs.existsSync(dir)) return file;
    // Every report names a case by its id, so an id runs its file.
    const own = casesIn(dir).filter((c) => writtenId(c) === f);
    return own.length === 1 ? own[0]! : file;
  });
  const missing = named.find((f) => !fs.existsSync(f));
  if (missing) {
    const near = fs.existsSync(dir) ? nearestCases(missing, casesIn(dir)).map((c) => `${path.relative(process.cwd(), c)} (${writtenId(c)})`) : [];
    return `no such case file: ${path.relative(process.cwd(), missing) || missing}${near.length ? `; nearest: ${near.join(', ')}. A case's id works too` : ''}`;
  }
  // Named twice, or with the folder that holds it, a case would be counted twice for one run.
  const files = named.length ? [...new Set(named.flatMap((f) => (fs.statSync(f).isDirectory() ? casesIn(f) : [f])))] : fs.existsSync(dir) ? casesIn(dir) : [];
  const where = named.length === 1 ? path.relative(home, named[0]!) : path.relative(home, dir);
  return files.length > 0 ? files : `no cases under ${where || '.'}; \`lynkeus case init\` writes one`;
};

/** The files or ids named more than once: the case runs once, and a caller counting on two runs is told so. */
export const namedTwice = (args: string[], home: string, casesDir: string | undefined): string | undefined => {
  const seen = new Set<string>();
  const again = new Set<string>();
  for (const arg of args) {
    const file = caseFiles([arg], home, casesDir);
    // A folder beside a file in it is a way to name them all, not the same case asked for twice.
    if (typeof file === 'string' || file.length !== 1) continue;
    if (seen.has(file[0]!)) again.add(arg);
    seen.add(file[0]!);
  }
  return again.size ? `⚠ named more than once, and run once: ${[...again].join(', ')}. To run a case several times, call the run again` : undefined;
};

type PrepareOptions = { base: Base; config: CasesConfig; store: Store; open: () => Fixtures; limit: number; idle: number; jobs: number };

/**
 * Runs the setups of `cases` ahead of them, in order, `jobs` at a time: never more than `limit` waiting
 * to be taken, and only while the machine has `idle` of its CPU to spare. A case that started first is skipped.
 */
const prepareAhead = async (cases: Case[], o: PrepareOptions): Promise<{ made: number; skipped: number }> => {
  let next = 0;
  let made = 0;
  let skipped = 0;
  // Far enough ahead, or the machine busy: a setup made then only takes the CPU from the cases
  // running now, and the suite gains nothing from having it early.
  const room = async (): Promise<boolean> => {
    if (o.store.waiting() < o.limit) return (await idleShare()) >= o.idle;
    // A timer, not a bare check: the jobs that take the waiting setups may run in this same process,
    // and a loop that never yields to the event loop would keep them from ever taking one.
    await new Promise((r) => setTimeout(r, 100));
    return false;
  };
  const worker = async () => {
    const fixtures = o.open();
    await fixtures.ahead();
    try {
      for (let c = cases[next++]; c; c = cases[next++]) {
        while (!o.store.started(c) && !(await room()));
        if (o.store.started(c)) {
          skipped++;
          continue;
        }
        const done = c;
        await runCase(done, { base: o.base, config: o.config, fixtures, setupOnly: { keep: (p) => o.store.keep(done, p) } });
        made++;
      }
    } finally {
      fixtures.close();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.jobs) }, worker));
  return { made, skipped };
};

/** A host for one case, started by the project's own command: `{port}` is where it dials the driver; `{seed}`, `{locale}`, `{time-zone}` and `{epoch}` are the launch facts (also in the environment), with the seed made the case's own by `caseLaunch`. */
export const spawnHost = (
  command: string,
  port: number,
  job: number,
  cwd: string,
  env: NodeJS.ProcessEnv,
  launch?: RunLaunch,
  logFile?: string,
  /** A host that may outlive the run (`--leave-open`): its standard input is this FIFO, which never closes. */
  stdin?: string,
): ChildProcess => {
  // The run's own headless hosts (`--host` with jobs) keep a log, as the single `--host` does; a project's command logs where it says.
  const out = logFile ? fs.openSync(logFile, 'w') : 'ignore';
  const filled = fillLaunch(command.replaceAll('{port}', String(port)).replaceAll('{job}', String(job)).replaceAll('{lynkeus}', selfCli()), launch);
  const host = spawn(
    '/bin/sh',
    // Opened for reading and writing, the FIFO has a writer for as long as the host lives: no end of input ever comes,
    // whoever started it is still there or not.
    ['-c', stdin ? `rm -f "$LYNKEUS_OPEN_STDIN" && mkfifo "$LYNKEUS_OPEN_STDIN" && { ${filled}\n} 0<>"$LYNKEUS_OPEN_STDIN"` : filled],
    {
      cwd,
      env: { ...env, ...launchEnv(launch), ...(stdin ? { LYNKEUS_OPEN_STDIN: stdin } : {}) },
      // stdin stays open for the host's life: a host that serves until its stdin closes stops with the case.
      // Without a log of its own, its errors are kept here, so an exit says more than its code.
      stdio: [stdin ? 'ignore' : 'pipe', out, typeof out === 'number' ? out : 'pipe'],
      detached: true,
    },
  );
  if (typeof out === 'number') {
    fs.closeSync(out);
    lastWords.set(host, () => {
      let said = '';
      try {
        said = fs.readFileSync(logFile!, 'utf8');
      } catch {}
      const why = whyHostFailed(stripVTControlCharacters(said));
      return `exited (${host.exitCode ?? host.signalCode})${why ? `: ${why.slice(0, 900)}` : ''} (its log: ${logFile})`;
    });
  } else if (host.stderr) {
    let tail = '';
    host.stderr.setEncoding('utf8');
    host.stderr.on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-4000);
    });
    lastWords.set(host, () => {
      const said = tail
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const failed = whyHostFailed(stripVTControlCharacters(tail));
      const why = failed ?? said.find((l) => /\b(Error|error|Cannot|cannot|failed|not found)\b/.test(l)) ?? said.at(-1);
      return `exited (${host.exitCode ?? host.signalCode})${why ? `: ${why.slice(0, failed ? 600 : 300)}` : ''}`;
    });
  }
  return host;
};

/** A run that could not be uploaded still ran: the failure is said, not raised. */
// A run that kept evidence but none of a kind says so when it ends, not only as a gap in the report.
// The packages whose calls the agent and the hosts keep (lynkeus-agent's sdks.ts, lynkeus-headless's analytics mocks).
const ANALYTICS_PACKAGES = [
  'mixpanel-react-native',
  'react-native-appsflyer',
  '@react-native-firebase/analytics',
  '@react-native-firebase/crashlytics',
  '@datadog/mobile-react-native',
  '@sentry/react-native',
  '@intercom/intercom-react-native',
  '@amplitude/analytics-react-native',
  '@amplitude/react-native',
  '@braze/react-native-sdk',
  'react-native-branch',
  'react-native-adjust',
  '@bugsnag/react-native',
  'clevertap-react-native',
  'react-native-onesignal',
  'react-native-fbsdk-next',
  '@iterable/react-native-sdk',
];

/** The analytics, crash and support SDKs among the app's dependencies that Lynkeus keeps the calls of. */
export const analyticsSdksOf = (root: string): string[] => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return ANALYTICS_PACKAGES.filter((name) => manifest.dependencies?.[name] ?? manifest.devDependencies?.[name]);
  } catch {
    return [];
  }
};

/**
 * The cases a run was asked to film and that have no film that plays, with why the first of them has none (from its
 * warnings): a recorder that failed must not read as a run with films.
 */
export const filmGaps = (reports: CaseReport[], asked: boolean): string[] => {
  if (!asked) return [];
  const without = reports.filter((r) => !r.video && r.warnings?.some((w) => w.startsWith(NO_FILM)));
  if (without.length === 0) return [];
  const why = without[0]!.warnings!.find((w) => w.startsWith(NO_FILM))!.slice(NO_FILM.length + 2);
  const ids = without.map((r) => r.id);
  return [
    `⚠ --video: ${without.length} of ${reports.length} case(s) have no film that plays (${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ', …' : ''}): ${why}`,
  ];
};

/** `sdks`: the analytics SDKs the app depends on; an app with none sends no event, and that is nothing to warn about. */
export const missingEvidence = (reports: CaseReport[], asked: { video: boolean; sdks: string[]; screenshots?: boolean; ownHost?: boolean }): string[] => {
  if (reports.length === 0) return [];
  const steps = reports.flatMap((r) => r.steps);
  const fromApp = steps.some((s) => s.sent?.some((e) => e.via !== 'server')) || reports.some((r) => (r.events?.length ?? 0) > 0);
  return [
    ...(fromApp || asked.sdks.length === 0
      ? []
      : [
          `⚠ no case kept an analytics event from the app, which depends on ${asked.sdks.join(', ')} (the agent and the hosts keep the calls that reach them; on a simulator or emulator only where the SDK’s module can be wrapped).`,
        ]),
    ...(asked.screenshots && !steps.some((s) => s.screenshot)
      ? [
          asked.ownHost
            ? '⚠ --screenshots kept no frame: the host this run started does not take them. On Lynkeus FastSim the app needs lynkeus-agent 0.7.6 or newer and a bundle made by a fastsim-bundle that adds the host’s controls: update both and bundle again. The headless host draws nothing.'
            : '⚠ --screenshots kept no frame: neither the app nor the simulator or emulator gave one.',
        ]
      : []),
    ...filmGaps(reports, asked.video),
    ...(asked.video && !reports.some((r) => r.video) && !filmGaps(reports, true).length
      ? [
          asked.ownHost
            ? '⚠ --video kept no film: the host this run started does not film. Lynkeus FastSim films when its bundle has the host’s controls (lynkeus-agent 0.7.6 or newer, bundled again with a current fastsim-bundle); headless keeps nothing.'
            : '⚠ --video kept no film: the app’s host does not film and neither `xcrun simctl io recordVideo` (a Simulator) nor `adb shell screenrecord` (an emulator or phone) gave one. Headless keeps nothing.',
        ]
      : []),
  ];
};

/** What became of a run that was to be uploaded: its report, or the one line that says why not and how to retry. */
type Uploaded = { url?: string; refused?: string; lines: string[] };

const quoted = (arg: string) => (/^[\w./@:=-]+$/.test(arg) ? arg : JSON.stringify(arg));

// The tests ran whatever became of the upload: their results and exit code stand, and this says what is missing.
const notUploaded = (reason: string, dir: string, project: unknown, partial?: string): Uploaded => ({
  lines: [
    `⚠ the report was not uploaded: ${reason.replace(/\s*\n\s*/g, ' ')}. The results above stand; retry with \`lynkeus report push ${quoted(dir)}${typeof project === 'string' ? ` --project ${quoted(project)}` : ''}\`${partial ? ` (the partial report ${partial} stays unfinished)` : ''}`,
  ],
});

const pushed = async (
  dir: string,
  to: Service,
  project: string,
  err: (line: string) => void,
  afterPush: 'keep' | 'delete',
  retry: unknown,
  live?: { run: LiveRun; manifest: unknown },
): Promise<Uploaded> => {
  try {
    const run = live
      ? await live.run.finish(live.manifest)
      : await pushRun(dir, { ...to, project, onReady: (url) => err(`report: ${url} (its frames are on their way)`), onProgress: err });
    const refused = describeLeftOut(run);
    // The service compared with its own last passes (a CI machine has none of its own): kept beside the run, for the
    // pull request comment and anyone reading the folder.
    const local = keepServiceChanges(dir, run.changes?.events);
    return {
      url: run.url,
      ...(refused ? { refused } : {}),
      lines: [
        `report: ${run.url}${refused ? ` (${refused})` : ''}`,
        ...describeChanges(run.changes && local ? { ...run.changes, events: undefined } : run.changes),
        keptOrDeleted(dir, afterPush, run.refused.length + run.skipped.length === 0),
      ],
    };
  } catch (error) {
    return notUploaded(redact((error as Error).message, to.key), dir, retry, live?.run.url);
  }
};

/** Writes the service's event changes into run.json when the run compared none itself; true when the run's own stand. */
const keepServiceChanges = (dir: string, events: RunEventChange[] | undefined): boolean => {
  const file = path.join(dir, 'run.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as RunManifest;
    if (manifest.eventChanges?.length) return true;
    if (events?.length) fs.writeFileSync(file, `${JSON.stringify({ ...manifest, eventChanges: events }, null, 2)}\n`);
  } catch {}
  return false;
};

// Said once per process: a server answers many runs, and the same advice on each is noise.
let suggestedFasterRuns = false;

/** Ways to make runs on a Simulator, emulator or phone quicker, when this one shows they matter. */
export const iterationHints = (o: {
  reports: Pick<CaseReport, 'ms'>[];
  framesMs: number;
  target: string | undefined;
  /** These cases had run on a device before: someone is fixing and running again, or comparing runs. */
  rerun: boolean;
  framesOnChange: boolean;
}): string[] => {
  if (o.target !== 'ios' && o.target !== 'android') return [];
  const total = o.reports.reduce((sum, r) => sum + r.ms, 0);
  const frames = o.framesMs;
  const lines: string[] = [];
  if (!o.framesOnChange && frames > 10_000 && frames > total * 0.3)
    lines.push(
      `frames took ${Math.round(frames / 1000)} s of the cases' ${Math.round(total / 1000)} s; --frames-on-change gives a step that only looks at an unchanged screen the last frame`,
    );
  if (o.rerun && !suggestedFasterRuns) {
    suggestedFasterRuns = true;
    lines.push(
      'these cases ran on a device before: to iterate on a fix or compare runs, headless (`on: headless`) or Lynkeus FastSim take seconds a case; keep the Simulator or emulator for the final check',
    );
  }
  return lines;
};

// After a push: the folder deleted when the config asks and the service took every file, else how much it holds.
export const keptOrDeleted = (dir: string, afterPush: 'keep' | 'delete', complete: boolean): string => {
  const bytes = sizeOf(dir);
  if (afterPush === 'delete' && complete) {
    fs.rmSync(dir, { recursive: true, force: true });
    return `run folder deleted after the push (${megabytes(bytes)})`;
  }
  return `run folder: ${megabytes(bytes)} on disk${afterPush === 'delete' ? ', kept because some files were not taken' : ''} · \`lynkeus report prune ${path.dirname(dir)} --older 7d\` frees old ones`;
};

/** A run the config pushes by itself is a run with --push, into a folder of its own when --out gave none. */
const withConfiguredPush = (ctx: Ctx): Ctx => {
  if (ctx.flags.push || ctx.flags['no-push'] || ctx.flags['dry-run'] || !pushes(ctx.config, 'caseRun')) return ctx;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : path.join(runsDir(ctx.root), 'push', stamp);
  return { ...ctx, flags: { ...ctx.flags, push: true, out } };
};

/** The case runs going in this process, for `case stop`: each stops with a reason and says when it has let go. */
type ActiveRun = { label: string; progress?: string; stop: (why: string) => void; done: Promise<void> };
const active = new Set<ActiveRun>();

/**
 * The app's source newer than the JavaScript the app on a Simulator, emulator or phone runs (an edit Fast Refresh did
 * not apply); undefined when its code is current, it runs on a host, or its agent does not say how old it is.
 */
const staleOnDevice = async (device: Device, root: string, skip: string[]) => {
  if (!onPhone(device.server)) return undefined;
  const ask = async () => {
    const at = Date.now();
    const pong = await device.server.call('ping', undefined, 3000);
    return pong.js ? staleDeviceJs(root, pong.js, at, skip) : undefined;
  };
  let stale = await ask();
  // A file saved a moment ago may still be on its way through Metro: one more look before calling the code old.
  if (stale && stale.changedAgoS < 3) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    stale = await ask();
  }
  return stale;
};

/**
 * A device run on code older than the source proves nothing, so the app is relaunched to load it before the first
 * case. `refused` when even then it runs the old code, or when the build has no native module; `note` when a
 * relaunch fixed it.
 */
const freshDeviceJs = async (base: Base, root: string, skip: string[]): Promise<{ note?: string; refused?: string }> => {
  const device = await base.device().catch(() => undefined);
  if (!device) return {};
  // Not a stale bundle but a build that cannot press: every case would fail at its first step.
  if (withoutModule(device.server.hello)) return { refused: `${moduleFix(device.server.hello?.platform, device.server.hello?.appId)}. No case was run` };
  const stale = await staleOnDevice(device, root, skip).catch(() => undefined);
  if (!stale) return {};
  const failed = await device.relaunch().then(
    () => undefined,
    (error: unknown) => (error as Error).message,
  );
  const still = failed ? stale : await staleOnDevice(device, root, skip).catch(() => undefined);
  if (still)
    return {
      refused: `${staleJsWarning(still, device.info.name)}. No case was run${failed ? `: relaunching it failed (${failed})` : ': a relaunch did not load the new code'}`,
    };
  return { note: `↺ the app on ${device.info.name} ran JavaScript older than ${stale.newest}: relaunched it before the first case` };
};

const STOP_POLL_MS = 500;
// Timers do not fire while the machine sleeps: a tick this late means it did, however loaded it is.
const SLEPT_MS = 30_000;
/** Watches for the machine sleeping during a run; what it returns says so, or nothing, and ends the watch. */
export const sleepWatch = (everyMs = 5000, now: () => number = Date.now): (() => string | undefined) => {
  let last = now();
  const gaps: { at: number; ms: number }[] = [];
  const look = () => {
    const late = now() - last - everyMs;
    if (late > SLEPT_MS) gaps.push({ at: last, ms: late });
    last = now();
  };
  const timer = setInterval(look, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    look();
    if (!gaps.length) return undefined;
    const said = gaps.map((g) => `${Math.round(g.ms / 1000)} s from ${new Date(g.at).toTimeString().slice(0, 5)}`).join(', ');
    return `⚠ this machine slept during the run (${said}): steps that timed out or lost their host around then failed from that, not from the app. Keep it awake (on a Mac: \`caffeinate -i\`, on power with the lid open) and run those cases again`;
  };
};

const BUDGET_SPENT = "the run's budget of";
const budgetSpent = (seconds: number) => `${BUDGET_SPENT} ${seconds} s ran out`;
// Over MCP a run stops after this long unless told otherwise, short of the half hour some clients wait on a call.
const MCP_BUDGET_S = 1500;
// A host started again for `app.relaunch` boots as the case's first did: a FastSim host takes seconds, not minutes.
const HOST_RELAUNCH_MS = 120_000;
// How often a kept host still on its way up is asked whether its app attached, at most.
const ATTACH_PROBE_MS = 250;
// How long `--on` gives a FastSim host to bring its app, unless --host-timeout says otherwise.
const FASTSIM_ATTACH_MS = 30_000;

/** The app backend's host, from `apiUrl`: its failed requests are the app's own errors, not a third party's. */
const backendHosts = (apiUrl: string | undefined): string[] => {
  try {
    return apiUrl ? [new URL(apiUrl).hostname] : [];
  } catch {
    return [];
  }
};

/**
 * One run of `case run` on one place: the attached app, or the hosts its flags start. `as.target` names it when `--on`
 * runs it beside others, and `as.turns` is the turns those runs share, so an exclusive case runs alone on every target.
 */
/**
 * The cases that failed on a host another case had used, told with what to do first: a brief answer keeps only what
 * comes before the first colon.
 */
export const keptHostsNote = (failed: string[], ran: number): string[] =>
  failed.length === 0
    ? []
    : [
        `⚠ run again with --fresh-hosts (fresh_hosts over MCP), a host for each case, to rule out state left by another case: ${failed.length} of ${ran} case${ran === 1 ? '' : 's'} failed on a headless host another case ran on first. It is reset between cases, but what the app keeps in module scope (a store, a cache, a flag set at import) carries over. Failed there: ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ` and ${failed.length - 5} more` : ''}`,
      ];

// A known bug in a run's summary: its reason, and where it shows today.
const knownBugLine = (r: CaseReport): string => {
  const at = r.steps.findIndex((s) => s.status === 'failed');
  const step = r.steps[at];
  return `known bug: ${r.knownBug}${step ? ` (failed at step ${at + 1}/${r.steps.length} ${step.step}: ${(step.error ?? 'no error given').split('\n')[0]!.slice(0, 160)})` : ''}`;
};

/** Where the listings of `app.dump` are kept: with the run's own files when it was given a folder. */
const dumpsDirOf = (ctx: Ctx): string =>
  typeof ctx.flags.out === 'string' ? path.join(path.resolve(ctx.flags.out), 'dumps') : path.join(ctx.root, '.lynkeus', 'dumps');

const runSuite = async (ctx: Ctx, as: { target?: TargetName; turns?: Turns; progress?: string } = {}): Promise<SuiteResult> => {
  const config = ctx.config.cases ?? {};
  const home = config.base ?? ctx.root;
  const files = caseFiles(ctx.args, home, config.dir);
  if (typeof files === 'string') return { text: files, code: 1 };
  // The host the flags start is a target too: a case whose own targets leave it out is not run there (with or
  // without --jobs), as `--on` would leave it out.
  const hostCommand = typeof ctx.flags['host-command'] === 'string' ? ctx.flags['host-command'] : undefined;
  const target: TargetName | undefined = as.target
    ? undefined
    : ctx.flags.host && hostCommand === undefined
      ? 'headless'
      : startsHeadless(hostCommand)
        ? 'headless'
        : startsFastsim(hostCommand)
          ? 'fastsim'
          : undefined;
  // Said in the answer, and counted: a case left out without a word reads as one that does not exist.
  const left: string[] = [];
  const skippedHere: { id: string; why: string }[] = [...(ctx.skippedHere ?? [])];
  const all = files.flatMap(readCases);
  const picked = ctx.flags.left ? pickLeft(ctx.root, new Set(all.map((c) => c.id)), ctx.args.length > 0) : undefined;
  if (picked && 'none' in picked) return { text: picked.none };
  if (picked && 'refused' in picked) return { text: picked.refused, code: 2 };
  const pending = picked?.left;
  if (picked && !as.target) ctx.err(picked.note);
  const read = all.filter((c) => !pending || pending.some((l) => l.id === c.id));
  const shared = duplicateIds(read.map((c) => ({ id: c.id, file: path.relative(ctx.root, c.file) })));
  if (shared) return { text: shared, code: 2 };
  const clockProblem = read.map((c) => caseClock(c.meta, path.relative(ctx.root, c.file))).find((x): x is string => typeof x === 'string');
  if (clockProblem) return { text: clockProblem, code: 2 };
  const localeProblem = read.map((c) => caseLocale(c.meta, path.relative(ctx.root, c.file)).problem).find((x) => x !== undefined);
  if (localeProblem) return { text: localeProblem, code: 2 };
  const badMarks = read.flatMap((c) => {
    return [knownBugProblem(c.meta), configKeyProblem(c.meta)].flatMap((problem) => (problem ? [`${path.relative(ctx.root, c.file)}: ${problem}`] : []));
  });
  if (badMarks.length) return { text: badMarks.join('\n'), code: 2 };
  const cases = read.filter((c) => {
    const skip = target && skippedOn(c.meta, target);
    if (skip) {
      left.push(`⏭️ ${c.id}: ${skip}`);
      skippedHere.push({ id: c.id, why: skip.replace(/^skipped on [^:]+: /, '') });
    }
    return !skip;
  });
  const dry = !!ctx.flags['dry-run'];
  // One app is left open, for a person: the one case's, on the one host the run starts for it.
  const leaveOpen = !!ctx.flags['leave-open'] && !dry;
  if (leaveOpen && (cases.length !== 1 || Number(ctx.flags.jobs ?? 1) > 1))
    return { text: `--leave-open leaves one app open, as its case ends: give one case (this run has ${cases.length}) and one job`, code: 2 };
  const shot = typeof ctx.flags.shot === 'string' && !dry ? path.resolve(ctx.root, ctx.flags.shot) : undefined;
  if (shot && /\.png$/i.test(shot) && cases.length !== 1)
    return {
      text: `--shot ${ctx.flags.shot} names one picture, and this run has ${cases.length} cases: name a folder, and each case keeps <case id>.png in it`,
      code: 2,
    };
  const shotOf = (id: string): string | undefined => (shot ? (/\.png$/i.test(shot) ? shot : path.join(shot, `${id}.png`)) : undefined);
  const pace = Math.max(0, Number(ctx.flags.pace ?? 0)) || undefined;
  const verbose = !!ctx.flags.verbose;
  const launch = resolveLaunch(ctx.flags, ctx.config);
  if (typeof launch === 'string') return { text: launch, code: 2 };
  // Generated files the app reads, older than their sources: said before the run, and again in its answer.
  const staleCopies = ctx.flags['dry-run'] ? [] : staleGeneratedCopies(ctx.root);
  const copiesNote = staleCopies.length ? staleCopiesWarning(staleCopies) : undefined;
  if (copiesNote) ctx.err(copiesNote);
  const interruptions = interruptionsProblem(config.interruptions);
  if (interruptions) return { text: `${interruptions} (lynkeus.config.json)`, code: 2 };
  const views = nativeViewsProblem(config.nativeViews) ?? knownNoiseProblem(config.knownNoise);
  if (views) return { text: `${views} (lynkeus.config.json)`, code: 2 };
  // A run asked for other launch facts than the project's (a locale checked once) is not compared with its usual runs.
  const usual = resolveLaunch({}, ctx.config);
  const overridden =
    (['seed', 'locale', 'timeZone', 'epoch'] as const)
      .filter((fact) => launch?.[fact] !== undefined && (typeof usual === 'string' || launch[fact] !== usual?.[fact]))
      .map((fact) => `${fact}=${launch![fact]}`)
      .join(' ') || undefined;
  const startsHost = !!ctx.flags.host || typeof ctx.flags['host-command'] === 'string';
  const hostCommandFlag = typeof ctx.flags['host-command'] === 'string' ? ctx.flags['host-command'] : undefined;
  const hostIgnores = ignoredByHost(startsFastsim(hostCommandFlag), kitCapabilities(hostCommandFlag, ctx.root));
  // launch in lynkeus.config.json (and LYNKEUS_*) is what hosts launch with: an attached simulator or emulator is told
  // only about the facts this run's own flags asked for. run.json lists every fact either way.
  const notApplied = recordLaunch(launch, startsHost, hostIgnores)?.unsupported?.filter((fact) => startsHost || askedByFlag(ctx.flags, fact));
  if (notApplied?.length && startsHost && !ctx.flags['dry-run'])
    ctx.err(
      `launch: locale not applied: this Lynkeus FastSim does not set the app's language (expo-localization, Intl), so the app runs in the host's own language whatever ${launch.locale} says; run.json lists it under launch.unsupported. A newer FastSim may apply it; headless does today`,
    );
  else if (notApplied?.length && !ctx.flags['dry-run'])
    ctx.err(
      `launch: ${notApplied.join(', ')} not applied: the app is attached, not started by this run (start the host with them, or use --host or --host-command)${notApplied.includes('seed') ? "; the seed still makes the cases' {{random.*}} repeatable, not the app's Math.random" : ''}${notApplied.includes('locale') ? `; for the app's language on a Simulator or emulator run \`os language ${launch.locale}\` once, which every relaunch Lynkeus makes keeps` : ''}`,
    );
  const seenDir = dry ? undefined : typeof ctx.flags.seen === 'string' ? path.resolve(ctx.flags.seen) : path.join(ctx.root, SEEN_DIR);
  // A run of every case knows them all: what a deleted or renamed case left there would still count as covered.
  if (seenDir && ctx.args.length === 0) pruneSeen(seenDir, new Set(read.map((c) => c.id)));
  const out =
    typeof ctx.flags.out === 'string' && !dry
      ? new RunFile(path.resolve(ctx.flags.out), ctx.root, new Date(), recordLaunch(launch, startsHost, hostIgnores))
      : undefined;
  if ((ctx.flags.screenshots || ctx.flags.video) && !out)
    return { text: '--screenshots and --video keep what they take in the run directory: add --out <dir>', code: 2 };
  if (ctx.flags.push && !out) return { text: '--push uploads the run directory: add --out <dir>', code: 2 };
  const reportsTo = ctx.flags.push && out ? service(ctx.root) : undefined;
  // Said before the run, so a missing key does not surface only after every case has run; the cases run all the same.
  if (typeof reportsTo === 'string') ctx.err(`this run will not be uploaded: ${reportsTo}`);
  const progressMode = typeof ctx.flags.progress === 'string' ? ctx.flags.progress : undefined;
  if (progressMode !== undefined && progressMode !== 'json' && progressMode !== 'none') return { text: `--progress ${progressMode}: json or none`, code: 2 };
  // Over MCP or in a session stdout is the protocol's: the events go to the caller's progress instead.
  const jsonProgress = progressMode === 'json' && !ctx.attached;
  const project = reportProject(ctx.root, ctx.config, ctx.flags.project);
  const evidenceOf = (id: string, attempt: number) =>
    out && (ctx.flags.screenshots || ctx.flags.video)
      ? {
          dir: out.evidenceDir(id, attempt),
          screenshots: !!ctx.flags.screenshots,
          settleMs: Number(ctx.flags.settle ?? 150),
          ...(ctx.flags.still ? { stillMs: Number(ctx.flags.still) } : {}),
          ...(ctx.flags['frames-on-change'] ? { onChange: true } : {}),
          frames: ctx.flags.frames === 'png' ? ('png' as const) : ('avif' as const),
          ...(ctx.flags.video
            ? {
                video: {
                  fps: Number(ctx.flags['video-fps'] ?? 30),
                  ...(ctx.flags['video-scale'] ? { scale: Number(ctx.flags['video-scale']) } : {}),
                  ...(ctx.flags['video-touches'] ? { touches: true } : {}),
                },
              }
            : {}),
        }
      : undefined;
  // Asked before this run writes itself in.
  let ranOnDevice = false;
  let framesMs = 0;
  // What FastSim hosts said of native views they do not have: once each in the answer.
  const viewHints = new Set<string>();
  let ranOn: string | undefined;
  const ledger = dry ? undefined : new Flakes(path.resolve(ctx.root, typeof ctx.flags.flakes === 'string' ? ctx.flags.flakes : '.lynkeus/flakes.json'));
  const casesAt = path.relative(ctx.root, path.resolve(config.base ?? ctx.root, config.dir ?? 'cases'));
  // Runs are compared for flakiness only against the same app and the same files the case is written against: a
  // failure while the case, its config or its mocks were still being written is not the case failing on its own.
  const stamp = ledger
    ? appStamp(ctx.root, ['.lynkeus', ...(casesAt && !casesAt.startsWith('..') ? [`${casesAt}/**/*.md`] : [])], stampWatched(ctx))
    : undefined;
  // A run file files each event under its step, so it needs them collected.
  const events = typeof ctx.flags.events === 'string' || (out !== undefined && !ctx.flags['no-app-events']);
  const jobsAsked = Math.max(1, Number(ctx.flags.jobs ?? 1));
  // An app an earlier run left open still dials its port: a run on that port would be answered by it. Another
  // --leave-open takes its place; a run given its port closes it; any other run gets other ports and leaves it be.
  const stillOpen = dry ? undefined : leftOpen(ctx.root, lockDir());
  const portsGiven = typeof ctx.flags.ports === 'string' ? ctx.flags.ports.split(',').map(Number) : [];
  const onItsPort =
    !!stillOpen &&
    (portsGiven.includes(stillOpen.port) ||
      (portsGiven.length === 0 &&
        jobsAsked === 1 &&
        typeof ctx.flags['host-command'] !== 'string' &&
        !ctx.flags.host &&
        (portFromEnv(ctx.config) ?? DEFAULT_PORT) === stillOpen.port));
  let closedNote: string | undefined;
  if (stillOpen && (leaveOpen || onItsPort)) {
    await closeLeftOpen(ctx.root, lockDir());
    closedNote = `closed the app left open by ${stillOpen.case} (port ${stillOpen.port}): ${leaveOpen ? 'this run leaves its own open' : 'this run drives that port'}`;
    ctx.err(closedNote);
  }
  // Hosts side by side need a port each; with none given, free ones are picked, past the one an attached app dials.
  const runPorts =
    typeof ctx.flags.ports === 'string'
      ? ctx.flags.ports.split(',').map(Number)
      : (jobsAsked > 1 || typeof ctx.flags['host-command'] === 'string' || !!ctx.flags.host) && !dry
        ? await freePorts(jobsAsked, portFromEnv(ctx.config) ?? DEFAULT_PORT)
        : undefined;
  if (runPorts && typeof ctx.flags.ports !== 'string') ctx.err(`driver ports: ${runPorts.join(', ')} (picked free; --ports chooses them)`);
  const runLabel = `${cases.length === 1 ? cases[0]!.id : `${cases.length} cases (${cases[0]?.id ?? 'none'}…)`}, started ${new Date().toLocaleTimeString()}${out ? `, out ${out.directory}` : ''}`;
  const claimed = dry
    ? undefined
    : claimPorts(runPorts ? runPorts.filter(Number.isInteger).slice(0, jobsAsked) : [portFromEnv(ctx.config) ?? DEFAULT_PORT], undefined, runLabel, ctx.shares);
  if (claimed && 'refused' in claimed) return { text: claimed.refused, code: 1 };
  // Another process's driver on a host's port (a `lynkeus mcp` server on 8123) would take that host's app: the
  // run would wait on an app that never reaches it.
  const listened = claimed && runPorts ? await listenedPorts(runPorts.filter(Number.isInteger).slice(0, jobsAsked)) : [];
  if (listened.length > 0) {
    claimed?.release();
    return {
      text: `port ${listened.join(', ')} is already in use by another process (a \`lynkeus mcp\` server or another run's driver?): this run's hosts would dial it. Stop that process, or give this run other --ports`,
      code: 1,
    };
  }
  // Stopped by the caller giving up (an MCP client cancelling the call), by `case stop`, or not at all.
  const halt = new AbortController();
  // What ended the run when it could not go on (a host's port taken), as against a caller stopping it.
  let fatal: string | undefined;
  const stopWith = (why: string) => {
    if (!halt.signal.aborted) halt.abort(why);
  };
  // `--on` stops the run of each target with its own reason: a stop asked with case stop is not a cancelled call.
  const cancelled = () => stopWith(typeof ctx.signal?.reason === 'string' ? ctx.signal.reason : 'the caller cancelled case run');
  if (ctx.signal?.aborted) cancelled();
  ctx.signal?.addEventListener('abort', cancelled, { once: true });
  // A run held to a time (over MCP by default, so a call ends before its client gives up on it) stops as case stop does.
  const budgetS = Number(ctx.flags.budget ?? 0);
  const budget = budgetS > 0 && !dry ? setTimeout(() => stopWith(budgetSpent(budgetS)), budgetS * 1000) : undefined;
  budget?.unref();
  // A port claim left behind would refuse every later run of this process on that port.
  const letGo = () => {
    claimed?.release();
    clearTimeout(budget);
    ctx.signal?.removeEventListener('abort', cancelled);
  };
  const progressFile = dry
    ? undefined
    : out
      ? path.join(out.directory, PROGRESS_FILE)
      : as.target
        ? (as.progress ?? freeProgressFile(ctx.root)).replace(PROGRESS_FILE, `${targetSlug(as.target)}.${PROGRESS_FILE}`)
        : freeProgressFile(ctx.root);
  const hostPids = new HostPids(progressFile ? hostsFileOf(progressFile) : undefined);
  // `--host` starts a host per job on a free port of its own, as `lynkeus ci` and `--on headless` do. A host dialing the
  // configured port would meet whatever app is attached there (a Simulator's, an emulator's): the run would drive both,
  // mixing their screens and mocks, and with several jobs it would attach to no job's driver.
  const hostPerJob = !!ctx.flags.host && typeof ctx.flags['host-command'] !== 'string' && !dry;
  // With --keep-hosts, each job's own long-lived host, by job.
  const kept: (ChildProcess | undefined)[] = [];
  // One for every connection of the run: what one waits for, another may have been answered.
  const health = new FixturesHealth();
  const fixtures = config.fixtures && !dry ? new Fixtures(config.fixtures, home, health) : undefined;
  const traces = ctx.flags.traces && !dry ? new TraceSink(Number(ctx.flags['traces-port'] ?? 4318)) : undefined;
  if (traces) {
    try {
      await traces.start();
    } catch (error) {
      fixtures?.close();
      letGo();
      return { text: `--traces could not listen on port ${traces.port}: ${(error as Error).message}`, code: 2 };
    }
    ctx.err(`backend traces: listening on http://localhost:${traces.port} (the backend's OTEL_EXPORTER_OTLP_ENDPOINT)`);
  }
  // Where the run stands, as events: in the run directory (or the project's .lynkeus when there is none), on
  // stdout with --progress json, to an MCP caller, and on the live line in a terminal.
  // `case stop` from another process leaves this file; the run looks for it between its own steps' waits.
  const stopFile = progressFile ? `${progressFile}.stop` : undefined;
  if (progressFile) {
    fs.mkdirSync(path.dirname(progressFile), { recursive: true });
    fs.writeFileSync(progressFile, '');
    if (stopFile) fs.rmSync(stopFile, { force: true });
    // Beside other targets, `--on` keeps the last run's file for the whole run, so case status and case stop see all of it.
    if (!as.target) writeLastRun(ctx.root, progressFile, stopFile);
  }
  const watching = stopFile
    ? setInterval(() => {
        if (!fs.existsSync(stopFile)) return;
        fs.rmSync(stopFile, { force: true });
        stopWith('stopped with case stop');
      }, STOP_POLL_MS)
    : undefined;
  watching?.unref();
  const state = new RunState();
  let live: LiveLine | undefined;
  // A stopped run says it ended once; a case still finishing its step after that is not news.
  let ended = false;
  const emit = (e: ProgressEvent) => {
    if (ended) return;
    if (e.type === 'run-end') ended = true;
    state.apply(e);
    if (progressFile) fs.appendFileSync(progressFile, `${JSON.stringify(e)}\n`);
    if (jsonProgress) process.stdout.write(`${JSON.stringify(e)}\n`);
    ctx.progress?.(e);
    live?.refresh();
  };
  const now = () => new Date().toISOString();
  let liveRun: LiveRun | undefined;
  // Each case's last attempt as the run folder keeps it, to compare with its last pass.
  const lastLines = new Map<string, RunCase>();
  let eventChanges: RunEventChange[] = [];
  // Whose failed requests count as errors: on FastSim, which reaches only this machine, another host's unanswered is none.
  const errorHosts = (target: string | undefined): ErrorHosts => ({
    // The hosts the project lets FastSim reach are its own backend's: one that does not answer is an error.
    own: [...backendHosts(ctx.config.apiUrl), ...(ctx.config.network?.allow ?? []).map((name) => name.replace(/^\*\./, ''))],
    ignore: ctx.config.cases?.ignoreErrorHosts,
    ...(target?.startsWith('fastsim') ? { offline: true } : {}),
  });
  let offlineNote: string | undefined;
  const flapped = new Map<string, number>();
  // A line the report cannot take (a frame named outside the run folder) leaves the whole upload to the end, not the run.
  const addLive = (line: Parameters<LiveRun['add']>[0]) => {
    try {
      liveRun?.add(line);
    } catch (error) {
      ctx.err(`report: ${(error as Error).message}`);
      liveRun = undefined;
    }
  };
  // The hosts started for one case (--host-command), so a stopped run stops them too.
  const perCase = new Set<ChildProcess>();
  // The host of an app to leave open: a log of its own and a standard input that outlives this run.
  const openLog = path.join(ctx.root, '.lynkeus', 'left-open.log');
  const openHost: [string, string] | [] = leaveOpen ? [openLog, path.join(ctx.root, '.lynkeus', 'left-open.stdin')] : [];
  let leftOpenAt: number | undefined;
  let fastsimLeft = false;
  let hostStarted = false;
  const stop = () => {
    live?.stop();
    traces?.close();
    letGo();
    fixtures?.close();
    for (const h of kept) if (h?.pid) stopGroup(h.pid);
    for (const h of perCase) if (h.pid) stopGroup(h.pid);
    if (watching) clearInterval(watching);
    // An MCP server runs many case runs: one's handlers left behind would end the server for a run long over.
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
  };
  let keepLeft: () => void = () => undefined;
  const interrupted = () => {
    stop();
    keepLeft();
    process.exit(130);
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  let settle: () => void = () => undefined;
  const registered: ActiveRun = {
    label: runLabel,
    progress: progressFile,
    stop: stopWith,
    done: new Promise<void>((resolve) => {
      settle = resolve;
    }),
  };
  if (!dry) active.add(registered);
  const heapPercent = Number(ctx.flags['host-heap'] ?? 60);
  const reports: SuiteReport[] = [];
  const unreached = () => cases.filter((c) => !reports.some((r) => r.id === c.id)).map((c) => ({ id: c.id }));
  keepLeft = () => {
    if (!as.target && !dry) noteRunEnd(ctx.root, { ran: reports.map((r) => ({ id: r.id })), left: unreached(), asked: ctx.args, resumed: !!pending });
  };
  let localReport: ReturnType<typeof writeRunReport> | undefined;
  // Said again with the summary: over MCP the summary is all the caller reads.
  let rebundled: string | undefined;
  let loadNote: string | undefined;
  let placeWaitMs = 0;
  // Cases that failed on a kept headless host after another case ran on it: what the app keeps in module scope outlives
  // the reset between cases, and may be why.
  const afterAnother = new Set<string>();
  // An app on a device relaunched to load newer source, said again with the summary.
  let staleJs: string | undefined;
  let freshJs: Promise<boolean> | undefined;
  try {
    // A case that names a fixture the server does not have fails halfway, after it has changed the backend. Better not to start.
    const described = await fixtures?.describe();
    if (described?.down) return { text: `the fixtures server cannot serve: ${described.down}`, code: 1 };
    if (described) {
      const missing = cases.flatMap((c) => missingFixtures(c, config, described.commands).map((name) => `${c.id}: no fixture ${name}`));
      if (missing.length > 0) return { text: [...missing, `the fixtures command answers: ${described.commands.join(', ')}`].join('\n'), code: 1 };
    }
    const jobs = Math.max(1, Number(ctx.flags.jobs ?? 1));
    const ports = runPorts ?? [];
    const hostCommand = typeof ctx.flags['host-command'] === 'string' && !dry ? ctx.flags['host-command'] : hostPerJob ? selfHeadlessCommand() : undefined;
    // Nothing resets the app a FastSim host holds between cases (its storage, MMKV, navigation, module scope), and one
    // is up in well under a second: each case gets a host of its own, kept hosts or not.
    const fastsimHosts = startsFastsim(hostCommand);
    if (fastsimHosts && ctx.flags['keep-hosts'])
      ctx.err(
        '--keep-hosts: each case still gets a FastSim host of its own, as nothing would reset the app a kept one holds (storage, navigation, module scope); --keep-hosts is for headless hosts, which are reset between cases',
      );
    const keepHosts = (!!ctx.flags['keep-hosts'] || hostPerJob) && hostCommand !== undefined && !fastsimHosts && !ctx.flags['fresh-hosts'] && !leaveOpen;
    const headlessHosts = startsHeadless(hostCommand);
    // Beside other targets the run over all of them says it, for all their hosts at once.
    loadNote = !as.target && hostCommand && !dry ? hostsLoadNote(hostsAtOnce(jobs, [cases.length]), 1, undefined, !!ctx.flags.video) : undefined;
    if (loadNote) ctx.err(loadNote);
    if (hostPerJob)
      ctx.err(
        jobs > 1
          ? `--host with --jobs ${jobs}: one headless host per job, on ports ${ports.slice(0, jobs).join(', ')}, kept for the run`
          : `--host: a headless host on port ${ports[0]}, its own (an app attached on the configured port is left alone), kept for the run`,
      );
    // The hosts' grant, in their environment and renewed as the run goes on: fastsim-run would otherwise run
    // `npx --no-install lynkeus`, which finds nothing when lynkeus itself runs from the npx cache.
    let grants: Awaited<ReturnType<typeof runGrants>> | undefined;
    if (hostCommand) {
      // Never a run on a bundle older than the app's code: it would report on the app as it was.
      const fresh = await freshBundle(hostCommand, ctx.root, {
        skip: [path.resolve(home, config.dir ?? 'cases')],
        log: ctx.err,
        signal: halt.signal,
        token: readToken(ctx.root),
        ...appBuildEnv(ctx.config, ctx.root),
      });
      if (!fresh.ok) return { text: fresh.text, code: 1 };
      rebundled = fresh.note;
      if (rebundled) ctx.err(rebundled);
      // A bundle may need a host the installed FastSim does not hold yet: fetched once.
      const kit = fastsimKitOf(hostCommand, ctx.root);
      const bundle = fastsimBundleDir(hostCommand, ctx.root);
      if (kit && bundle) {
        const line = await ensureHostLine(ctx, { kit, host: bundleHost(bundle) });
        if ('failed' in line) return line.failed;
        if (line.fetched) ctx.err(line.fetched);
      }
      grants = await runGrants(ctx, hostCommand);
      if ('failed' in grants) return grants.failed;
    }
    // The config's native constants reach the host's environment: it reads them when it starts, before the app does.
    const nativeValues = nativeValuesEnv(config.nativeMocks, ctx.root);
    const nativeViews = nativeViewsEnv(config.nativeViews);
    // Asked for each host started: a run may outlast the grant it began with.
    const hostEnv = async (): Promise<NodeJS.ProcessEnv> => {
      const got = grants && 'env' in grants ? await grants.env() : { env: process.env };
      if ('failed' in got) throw new Error(`no Lynkeus FastSim grant for the next host: ${(got.failed.text ?? '').split('\n')[0]}`);
      // The host hands the app's agent the project's token when its bundle carries none.
      const token = readToken(ctx.root);
      return {
        ...got.env,
        // An app left open is for a person to look at and use: FastSim shows it in a window where it has one (a Mac).
        ...(leaveOpen && fastsimHosts && process.platform === 'darwin' && !/(^|\s)--window(\s|$)/.test(got.env.FASTSIM_HOST_FLAGS ?? '')
          ? { FASTSIM_HOST_FLAGS: `${got.env.FASTSIM_HOST_FLAGS ?? ''} --window`.trim() }
          : {}),
        ...(token && !got.env.LYNKEUS_TOKEN ? { LYNKEUS_TOKEN: token } : {}),
        ...(nativeValues ? { LYNKEUS_NATIVE_VALUES: nativeValues } : {}),
        ...(nativeViews ? { LYNKEUS_NATIVE_VIEWS: nativeViews } : {}),
      };
    };
    // Why a host that runs never brought its app, when its log or its bundle tells: an agent kept off for want of a token.
    const headlessLog = (port: number) => (hostPerJob ? path.join(os.tmpdir(), `lynkeus-headless-${process.pid}-${port}.log`) : undefined);
    const noAppWhy = (port: number): string => {
      if (!startsFastsim(hostCommand)) {
        if (!startsHeadless(hostCommand)) return '';
        const file = headlessLog(port);
        let printed = '';
        try {
          printed = file ? stripVTControlCharacters(fs.readFileSync(file, 'utf8')) : '';
        } catch {}
        const threw =
          whyHostFailed(printed) ??
          printed
            .split('\n')
            .find((l) => /\b\w*Error: /.test(l))
            ?.trim();
        return `${threw ? `: ${threw.slice(0, 600)}` : ''}. \`lynkeus headless doctor\` names what this project needs to run headless${file ? ` (the host's log: ${file})` : ''}`;
      }
      const log = hostCommand ? fastsimHostLog(hostCommand, port, ctx.root) : undefined;
      const said = (() => {
        try {
          return log ? fs.readFileSync(log, 'utf8') : '';
        } catch {
          return '';
        }
      })();
      const dir = hostCommand ? fastsimBundleDir(hostCommand, ctx.root) : undefined;
      const tokenless =
        /passed a token and it is empty|no token at all/.test(said) ||
        (!!dir && !kitGivesToken(hostCommand!, ctx.root) && bundleToken(dir, readToken(ctx.root)) === 'missing');
      return tokenless
        ? `: its app's agent stayed off, as the bundle carries no Lynkeus token; bundle it with the project's token (EXPO_PUBLIC_LYNKEUS_TOKEN="$(cat .lynkeus/token)" <FastSim folder>/bin/fastsim-bundle …), or let case run bundle it again`
        : ": the host runs, and no app dialed this port (a bundle without the project's token keeps its agent off; the host log is in its bundle folder, hosts/<port>.err)";
    };
    // Why a host this run started is gone, from how it exited and, for a FastSim host, the last line of its log.
    const hostGone = (host: ChildProcess, port: number): string | undefined => {
      if (!exited(host)) return undefined;
      const log = hostCommand ? fastsimHostLog(hostCommand, port, ctx.root) : undefined;
      // The error that stopped the app, when the log has one; its last line is often only the host's timing.
      const said = appNeverStarted(log, ctx.root) ?? lastLogLine(log);
      return `the host on port ${port} ${lastWords.get(host)?.() ?? `exited (${host.exitCode ?? host.signalCode})`}${said ? `: ${said}` : ''}`;
    };
    // A job whose host died, or never brought its app, cannot run the cases left: they are not run, and the run says why.
    const laneDown = async (why: string, host?: ChildProcess): Promise<void> => {
      fatal ??= `${why}; the cases left were not run`;
      stopWith(fatal);
      if (host) await stopHost(host);
    };
    // A job's kept host serves case after case; one that died, lost its app or is about to run out of heap
    // would fail every case after it, so it is checked before each case and started again. The connection that
    // checked it is the case's: each new one waits for the host to dial again (about 100 ms).
    type Scoped = ReturnType<NonNullable<typeof ctx.forPort>>;
    const keptUp = async (index: number, port: number, log: (line: string) => void, ended: () => string | undefined): Promise<Scoped | undefined> => {
      if (halt.signal.aborted) return;
      const host = kept[index];
      if (host && !exited(host)) {
        const probe = ctx.forPort!(port, { ended });
        const memory = await probe.base.device().then(
          (d) => d.command<HostMemory>('memory').catch(() => ({})),
          () => undefined,
        );
        const full = memory ? heapPast(memory, heapPercent) : undefined;
        if (memory && !full) return probe;
        await probe.stop();
        log(`host on port ${port}: ${full ? `its heap is at ${full}` : 'is running but its app is not attached'}; starting it again`);
        await stopHost(host);
      } else if (host) log(`${hostGone(host, port)}; starting it again`);
      const logFile = headlessLog(port);
      let env: NodeJS.ProcessEnv;
      try {
        env = await hostEnv();
      } catch (error) {
        await laneDown((error as Error).message);
        return undefined;
      }
      const started = spawnHost(hostCommand!, port, index, ctx.root, env, launch, logFile);
      if (logFile) log(`host on port ${port}: starting (its log: ${logFile})`);
      hostPids.add(started);
      kept[index] = started;
      const startedAt = Date.now();
      const until = startedAt + Number(ctx.flags['host-timeout'] ?? 600_000);
      while (!exited(started) && Date.now() < until && !halt.signal.aborted) {
        const probe = ctx.forPort!(port, { ended });
        const tried = Date.now();
        const failure = await probe.base.device().then(
          () => undefined,
          (error: unknown) => error ?? new Error('no app attached'),
        );
        if (failure === undefined) return probe;
        await probe.stop();
        // Waiting on would not free the port, and hosts dialing it reach the other process's driver.
        if ((failure as { code?: string }).code === 'port-in-use') {
          fatal ??= `port ${port} is taken by another process (a \`lynkeus mcp\` server or another run's driver?): its host cannot attach to this run. Stop that process, or give this run other --ports`;
          stopWith(fatal);
          return void (await stopHost(started));
        }
        // A probe that fails at once, with no wait for an app, would otherwise spin with no pause until the
        // timeout, starving the event loop and filling the heap.
        await new Promise((r) => setTimeout(r, Math.max(0, ATTACH_PROBE_MS - (Date.now() - tried))));
      }
      if (halt.signal.aborted) return void (await stopHost(started));
      const why = hostGone(started, port) ?? `the host on port ${port} did not bring its app within ${(until - startedAt) / 1000} s${noAppWhy(port)}`;
      log(why);
      await laneDown(why, started);
    };
    // A host started for one case brings its app before the case starts, or its job ends: one that exited or never
    // attaches would fail this case and every case after it, each step waiting out its time.
    const hostAttached = async (base: Base, host: ChildProcess, port: number): Promise<string | undefined> => {
      const waitMs = Number(ctx.flags['host-timeout'] ?? 600_000);
      const spawned = Date.now() - 1000;
      const until = Date.now() + waitMs;
      const late = Symbol('late');
      while (!halt.signal.aborted && !exited(host) && Date.now() < until) {
        const tried = Date.now();
        const failure = await Promise.race([
          base.device().then(
            () => undefined,
            (error: unknown) => error ?? new Error('no app attached'),
          ),
          new Promise<typeof late>((resolve) => setTimeout(() => resolve(late), Math.max(0, until - Date.now())).unref()),
        ]);
        if (failure === undefined) return undefined;
        if (failure === late) break;
        if ((failure as { code?: string }).code === 'port-in-use')
          return `port ${port} is taken by another process (a \`lynkeus mcp\` server or another run's driver?): its host cannot attach to this run. Stop that process, or give this run other --ports`;
        const dead = appNeverStarted(hostCommand ? fastsimHostLog(hostCommand, port, ctx.root) : undefined, ctx.root, spawned);
        if (dead) return `the host on port ${port} runs, and its app never started: ${dead}`;
        await new Promise((r) => setTimeout(r, Math.max(0, ATTACH_PROBE_MS - (Date.now() - tried))));
      }
      if (halt.signal.aborted) return undefined;
      return hostGone(host, port) ?? `the host on port ${port} did not bring its app within ${waitMs / 1000} s${noAppWhy(port)}`;
    };
    // A dry run starts no host and reaches no app: its jobs need no port.
    if (!dry && (jobs > 1 || hostCommand) && (ports.length < jobs || ports.some((p) => !Number.isInteger(p)) || !ctx.forPort))
      return { text: `--jobs and --host-command need a driver port per job: --ports with ${jobs}`, code: 2 };
    // One simulator or emulator, one log: with several jobs a line could not be told to its case.
    const native: NativeLogs | undefined =
      out && jobs === 1 && !hostCommand && !ctx.flags.host && ctx.config.app
        ? await ctx
            .device()
            .then((d) => d.resolved())
            .then((info) => startNativeLogs(info, ctx.config.app as string))
            .catch(() => undefined)
        : undefined;
    // Several jobs finish together only if the longest cases start first: one left for the end runs alone
    // while the other jobs wait. A case the ledger has not timed goes first too, as it may be long.
    if (jobs > 1 && ledger && !ctx.flags['in-order']) {
      const took = (id: string) => ledger.lastMs(id) ?? Number.POSITIVE_INFINITY;
      cases.sort((a, b) => took(b.id) - took(a.id));
    }
    emit({
      type: 'run-start',
      at: now(),
      pid: process.pid,
      total: cases.length,
      jobs,
      cases: cases.map((c) => {
        const expectedMs = ledger?.lastMs(c.id);
        return { id: c.id, ...(c.title ? { title: c.title } : {}), ...(expectedMs !== undefined ? { expectedMs } : {}) };
      }),
      ...(out ? { out: out.directory } : {}),
    });
    if (!dry && !jsonProgress && progressMode !== 'none' && !ctx.attached && process.stderr.isTTY && !process.env.CI)
      live = new LiveLine(process.stderr, () => statusLine(state.status()));
    // The report is made now and filled case by case; a service that cannot gets the whole run at the end.
    if (typeof reportsTo === 'object' && out)
      try {
        liveRun = await startLiveRun(out.directory, { ...reportsTo, project, planned: cases.length, onError: ctx.err });
        emit({ type: 'report', at: now(), url: liveRun.url });
        ctx.err(`report: ${liveRun.url} (it fills as the cases run)`);
      } catch (error) {
        ctx.err(`the report will be uploaded when the run ends: ${redact((error as Error).message, reportsTo.key)}`);
      }
    const limit = Number(ctx.flags.ahead ?? 0);
    const store: Store | undefined =
      typeof ctx.flags.prepared === 'string' && !dry ? new Ahead(path.resolve(ctx.flags.prepared)) : limit > 0 && fixtures ? new InMemory() : undefined;
    const declared = config.fixtures;
    // The setups of the cases to come, made while these run, in the order the jobs will take them.
    const preparing =
      limit > 0 && declared && store && !dry
        ? prepareAhead(
            // An exclusive case's setup may be what changes the shared state: it is made in its own turn.
            cases.filter((c) => preparable(c, config) && !c.exclusive),
            {
              base: ctx,
              config,
              store,
              open: () => new Fixtures(declared, home),
              limit,
              idle: Number(ctx.flags.idle ?? 0.25),
              jobs: 1,
            },
          )
        : undefined;
    let next = 0;
    const turns = as.turns ?? new Turns();
    // The shared hosts that have served a case, and which ones: the next case on one starts with a reset.
    const served = new WeakMap<ChildProcess, Set<string>>();
    // The shared hosts whose launch clock a case moved: the next case without a clock of its own moves it back.
    const clocked = new WeakSet<ChildProcess>();
    const job = async (index: number) => {
      // Each job keeps its own connection to the fixtures server, warm from one case to the next.
      const own = index === 0 ? fixtures : declared && !dry ? new Fixtures(declared, home, health) : undefined;
      const port = ports[index];
      try {
        for (let c = cases[next++]; c && !halt.signal.aborted; c = cases[next++]) {
          const lines: string[] = [];
          // With several jobs a case's lines are held and printed together, not interleaved.
          const log = jobs > 1 ? (line: string) => lines.push(line) : ctx.err;
          if (c.exclusive && turns.busy(true)) ctx.err(`… ${c.id} runs alone: waiting for the cases in flight${as.turns ? ' on every target' : ''} to end`);
          const release = await turns.take(!!c.exclusive);
          // Taken last, so nothing that holds a place waits for a turn. A run alone still gets every job it asked for.
          const place = hostCommand && !dry ? await takeHostPlace(Math.max(jobs, os.availableParallelism()), { signal: halt.signal }) : undefined;
          if (place) placeWaitMs += place.waitedMs;
          try {
            if (halt.signal.aborted) break;
            log(`▶ ${c.id}${c.title ? ` — ${c.title}` : ''}`);
            store?.start(c);
            // Where a FastSim host keeps the app's storage across a case's relaunches: a folder made for one attempt
            // alone, as targets run side by side in one process share job numbers (otherwise the iOS and Android hosts of
            // one job read each other's sign-in). It goes with the attempt, however that ends.
            const attempt = async (n: number, prepared?: Prepared) => {
              const storageDir = fastsimHosts ? fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-storage-')) : undefined;
              try {
                return await attemptWith(n, prepared, storageDir ? path.join(storageDir, 'storage.json') : undefined);
              } finally {
                // An app left open goes on keeping its storage there.
                if (storageDir && leftOpenAt === undefined) fs.rmSync(storageDir, { recursive: true, force: true });
              }
            };
            const attemptWith = async (n: number, prepared: Prepared | undefined, storage: string | undefined) => {
              let host: ChildProcess | undefined;
              // Between stopping a host for a relaunch and starting the next, the old one has exited on purpose.
              let swapping = false;
              // The attempt ended, and its host was stopped with it.
              let over = false;
              const ended = () => {
                const mine = keepHosts ? kept[index] : host;
                return mine && !swapping && port !== undefined ? hostGone(mine, port) : undefined;
              };
              const checked = keepHosts && port !== undefined ? await keptUp(index, port, log, ended) : undefined;
              const caseEnv = async () => ({ ...(await hostEnv()), ...(storage ? { FASTSIM_STORAGE: storage } : {}) });
              const where = port !== undefined ? { host: `port ${port}` } : ctx.flags.host ? { host: 'headless' } : {};
              const ownClock = caseClock(c.meta);
              const clock = typeof ownClock === 'object' ? ownClock : undefined;
              const { locale } = caseLocale(c.meta);
              let startedAt = new Date();
              // What runs before the host or without it: a step that reaches for the app fails at once.
              const appless = (why: string): Base => ({
                root: ctx.root,
                config: ctx.config,
                graph: ctx.graph,
                err: ctx.err,
                attached: false,
                device: () => Promise.reject(new Error(why)),
              });
              // A host started for the case launches its app at once, and the app reads the backend as it starts (its
              // flags, its session): the setup's first steps that need no app run before it, not beside it.
              const early = !prepared && !dry && hostCommand && port !== undefined && !keepHosts ? setupBeforeApp(c, config) : 0;
              let before: Prepared | undefined;
              if (early > 0 && !halt.signal.aborted) {
                emit({ type: 'case-start', at: startedAt.toISOString(), id: c.id, job: index, attempt: n, steps: c.setup.length + c.steps.length, ...where });
                await runCase(
                  { ...c, setup: c.setup.slice(0, early), steps: [], teardown: [] },
                  {
                    base: appless('the app starts once the setup steps before it have run'),
                    config,
                    fixtures: own,
                    log,
                    signal: halt.signal,
                    setupOnly: { keep: (p) => (before = { ...p, covered: early }), failed: true },
                    onStep: (p) => emit({ type: 'step', at: now(), id: c.id, job: index, ...p }),
                  },
                );
              }
              // The case's teardown, when its host never came after the setup changed the backend: what it can do without
              // the app still runs, so the next cases do not inherit the change.
              const putBack = async () => {
                if (!before) return;
                const teardown = c.teardown.filter((step) => setupBeforeApp({ setup: [step] }, config) === 1);
                if (teardown.length === 0) return;
                await runCase(
                  { ...c, setup: [], steps: [], teardown },
                  {
                    base: appless('the host did not start'),
                    config,
                    fixtures: own,
                    log,
                    prepared: { ...before, covered: 0 },
                  },
                ).catch(() => undefined);
              };
              // The case's first mocks start with its host, in force before the app's first request.
              const presets = hostCommand && port !== undefined && !keepHosts && !dry ? firstMocks(c, config) : [];
              if (hostCommand && port !== undefined && !keepHosts && !halt.signal.aborted) {
                const env = await caseEnv().catch(async (error: unknown) => void (await laneDown((error as Error).message)));
                // The run may have been stopped while the environment was made (a FastSim grant renewed over the network): a
                // host started then belongs to no case, stays up, and dials the driver of the next run on its port.
                if (env && !halt.signal.aborted)
                  host = spawnHost(
                    hostCommand,
                    port,
                    index,
                    ctx.root,
                    { ...env, ...netMocksEnv(presets) },
                    caseLaunch(launch, c.id, n, { clock, locale }),
                    ...openHost,
                  );
              }
              // A job whose host is down runs no case: each step would only wait out its time for an app that cannot come.
              if (halt.signal.aborted) {
                await checked?.stop();
                await putBack();
                return undefined;
              }
              if (host) {
                hostStarted = true;
                perCase.add(host);
                hostPids.add(host);
              }
              // A dry run reaches no app: asking for one (the hello after each case) would wait out the attach
              // timeout per case, on an app nobody started.
              const scoped =
                checked ??
                (dry
                  ? { base: appless('a dry run reaches no app'), stop: async () => undefined }
                  : port !== undefined && ctx.forPort
                    ? ctx.forPort(port, hostCommand ? { ended } : undefined)
                    : { base: ctx as Base, stop: async () => undefined });
              if (host && port !== undefined) {
                const down = await hostAttached(scoped.base, host, port);
                if (down || halt.signal.aborted) {
                  if (down) log(down);
                  await stopHost(host);
                  perCase.delete(host);
                  await scoped.stop();
                  await putBack();
                  if (down) await laneDown(down);
                  return undefined;
                }
              }
              if (!dry && !hostCommand && !ctx.flags.host) {
                freshJs ??= freshDeviceJs(scoped.base, ctx.root, [path.resolve(home, config.dir ?? 'cases')]).then(
                  ({ note, refused }) => {
                    staleJs = note;
                    if (note) ctx.err(note);
                    if (refused) {
                      fatal ??= refused;
                      stopWith(fatal);
                    }
                    return !refused;
                  },
                  () => true,
                );
                if (!(await freshJs)) return undefined;
              }
              if (!before) {
                startedAt = new Date();
                emit({
                  type: 'case-start',
                  at: startedAt.toISOString(),
                  id: c.id,
                  job: index,
                  attempt: n,
                  steps: (prepared ? 0 : c.setup.length) + c.steps.length,
                  ...where,
                });
              }
              try {
                // A host just started is still drawing its first screens; with the setup made ahead nothing
                // else gives it that moment before the first press.
                if (host)
                  await scoped.base
                    .device()
                    .then((d) => d.idle({ quietMs: 300, timeoutMs: 5000 }))
                    .catch(() => undefined);
                // A headless host shared by cases (`--host`, kept hosts) still holds what the last case left: mocked
                // storage, network rules, the clock, the screen. It starts this one as a host of its own would.
                const shared = headlessHosts && keepHosts && !host ? kept[index] : undefined;
                // A case with a clock of its own on a shared host: the host's launch clock moves before the reset that
                // mounts the app for it, and moves back for the next case without one.
                const clockAt = clock ? clockInstant(clock) : undefined;
                const reclocked =
                  !dry && shared !== undefined && (clockAt !== undefined || clocked.has(shared)) && (await setLaunchClock(scoped.base, clockAt ?? null));
                if (shared && reclocked) {
                  if (clockAt) clocked.add(shared);
                  else clocked.delete(shared);
                }
                const reset = shared !== undefined && (served.has(shared) || reclocked) && (await resetSharedHost(scoped.base, log));
                // A host started for this case launched with the clock in its environment; an attached app keeps its own.
                const clockApplied = !!host || (reclocked && reset);
                if (clock && clockApplied) log(`  🕐 ${clockSaid(clock)}: the app's clock started at ${caseLaunch(launch, c.id, n, { clock, locale })?.epoch}`);
                const servedBefore = shared ? (served.get(shared) ?? new Set<string>()) : undefined;
                const afterOther = !!reset && [...(servedBefore ?? [])].some((id) => id !== c.id);
                if (shared && servedBefore) served.set(shared, servedBefore.add(c.id));
                const report = await runCase(c, {
                  base: scoped.base,
                  config,
                  fixtures: own,
                  dry,
                  events,
                  evidence: evidenceOf(c.id, n),
                  onFrames: (ms: number) => {
                    framesMs += ms;
                  },
                  // A failed step keeps a picture of the screen in the run folder, frames asked for or not.
                  ...(out ? { failureShot: out.evidenceDir(c.id, n) } : {}),
                  ...(shotOf(c.id) ? { endShot: shotOf(c.id) } : {}),
                  ...(pace ? { pace } : {}),
                  leaveOpen,
                  keep: out !== undefined,
                  log,
                  prepared: prepared ?? before,
                  continue: !!ctx.flags.continue,
                  seed: launch.seed,
                  routes: seenDir ? (host || reset ? 'fresh' : true) : false,
                  traces,
                  nativeLogs: native,
                  ...(hostCommand && port !== undefined ? { hostLog: fastsimHostLog(hostCommand, port, ctx.root) } : {}),
                  ownHost: !!hostCommand,
                  presetMocks: !!host && presets.length > 0,
                  signal: halt.signal,
                  // A kept headless host is reset for a relaunch, as between cases: same isolation, without booting
                  // jest and the app again (2-3 s). One that cannot reset is started again.
                  ...(keepHosts && headlessHosts
                    ? {
                        remount: async () => {
                          try {
                            await (await scoped.base.device()).command('reset', { relaunch: true });
                            return true;
                          } catch (error) {
                            log(`  ↺ the kept host could not be reset for the relaunch (${(error as Error).message}): starting it again`);
                            return false;
                          }
                        },
                      }
                    : {}),
                  // A host the run started is started again for a relaunch, as the next case would find it.
                  // A headless host started again is a new process with in-memory stores: a kept one is remounted instead.
                  ...(fastsimHosts && !kitCapabilities(hostCommand, ctx.root).includes('keep-storage')
                    ? { forgetsStorage: 'a newer FastSim keeps it' }
                    : headlessHosts && !keepHosts
                      ? { forgetsStorage: 'with --keep-hosts (or --host) each job keeps its headless host, which a relaunch remounts with its storage' }
                      : {}),
                  ...(hostCommand && port !== undefined
                    ? {
                        relaunch: async (extra?: Record<string, string>) => {
                          const attached = nextHello((await scoped.base.device()).server, HOST_RELAUNCH_MS);
                          swapping = true;
                          try {
                            const env = { ...(await caseEnv()), ...extra };
                            // As at the case's start: nothing would stop a host started after its attempt ended.
                            if (over || halt.signal.aborted) throw new Error('the case ended before its host started again');
                            if (keepHosts) {
                              if (kept[index]) await stopHost(kept[index]!);
                              kept[index] = spawnHost(hostCommand, port, index, ctx.root, env, clock ? { ...launch, epoch: clockInstant(clock) } : launch);
                              hostPids.add(kept[index]!);
                            } else {
                              if (host) {
                                await stopHost(host);
                                perCase.delete(host);
                              }
                              if (over || halt.signal.aborted) throw new Error('the case ended before its host started again');
                              host = spawnHost(hostCommand, port, index, ctx.root, env, caseLaunch(launch, c.id, n, { clock, locale }), ...openHost);
                              perCase.add(host);
                              hostPids.add(host);
                            }
                          } finally {
                            swapping = false;
                          }
                          if (!(await attached.done)) throw new Error(`the host started again did not attach within ${HOST_RELAUNCH_MS / 1000} s`);
                        },
                      }
                    : {}),
                  // The steps after the ones run before the host count on from them.
                  onStep: (p) =>
                    emit({ type: 'step', at: now(), id: c.id, job: index, ...p, ...(before ? { index: p.index + early, steps: p.steps + early } : {}) }),
                });
                if (clock && !clockApplied && !dry)
                  report.warnings = [
                    ...(report.warnings ?? []),
                    shared !== undefined
                      ? `${clockSaid(clock)} not applied: this headless host cannot move its launch clock for one case (update lynkeus-headless, or run with host_command, a host per case); the case ran on the run's clock`
                      : `${clockSaid(clock)} not applied: the app was not started by this run (a Simulator, emulator or phone keeps the device's own clock, which Lynkeus does not move), so the case ran on the device's time; run it on FastSim or headless, or mock the answer that depends on the time`,
                  ];
                if (locale && !dry && (!host || hostIgnores.includes('locale')))
                  report.warnings = [
                    ...(report.warnings ?? []),
                    `launch.locale ${locale} not applied: ${
                      shared !== undefined
                        ? 'a host shared by the cases keeps the language it started in (run with a host per case)'
                        : host
                          ? "this Lynkeus FastSim does not set the app's language"
                          : `the app was not started by this run (\`os language ${locale}\` sets it on a Simulator or emulator)`
                    }, so the case ran in the app's own language`,
                  ];
                if (afterOther && report.result === 'failed') afterAnother.add(c.id);
                // A native view the host does not have, with a TextInput's props: the host names the config that fixes it.
                if (hostCommand && port !== undefined) for (const hint of nativeViewHints(fastsimHostLog(hostCommand, port, ctx.root))) viewHints.add(hint);
                const mine = keepHosts ? kept[index] : host;
                const lost = report.result === 'failed' && mine ? ((await hostLost(mine, undefined)) ?? agentSilent(report, mine, headlessHosts)) : undefined;
                if (lost) {
                  report.diagnosis = [...(report.diagnosis ?? []), `during this case the host ${lost}`];
                  report.evidence = {
                    ...report.evidence,
                    why: [report.evidence?.why, `  • during this case the host ${lost}`].filter(Boolean).join('\n'),
                  };
                }
                const marked = dry ? undefined : knownBugOf(c, report);
                if (marked?.is === 'known') report.knownBug = marked.reason;
                else if (marked) report.diagnosis = [marked.note, ...(report.diagnosis ?? [])];
                // A failing case is kept too, with the step it failed at: coverage counts only what it reached before it.
                const failedAt = report.result === 'failed' ? report.steps.findIndex((s) => s.status === 'failed') : -1;
                const answered = (await scoped.base.device().catch(() => undefined))?.server.hello ?? undefined;
                if (seenDir && (report.result === 'passed' || failedAt >= 0) && report.routes) {
                  const walked = report.steps.map((s) => (s.route ? { step: s.step, route: s.route } : { step: s.step }));
                  // A case that never navigates still passed on a screen, and a record says where it was.
                  const routes = [...new Set([...report.routes, ...report.steps.flatMap((s) => s.route ?? [])])].sort();
                  const ran = runTargetOf(answered);
                  const must = declaredTargets(c.meta, config.targets);
                  const off = ran && Array.isArray(must) && !isDeclared(ran, must) ? { offTarget: ran } : {};
                  keepSeen(seenDir, c.id, { routes, steps: walked, ...(failedAt >= 0 ? { failedAt } : {}), ...off });
                }
                return { report, startedAt, hello: answered };
              } finally {
                over = true;
                if (host && leaveOpen && port !== undefined && host.pid && !exited(host) && !halt.signal.aborted) {
                  // The person's from here: nothing of this run stops it, and the process may end without it.
                  perCase.delete(host);
                  hostPids.forget(host);
                  keepLeftOpen(ctx.root, { pid: host.pid, port, case: c.id, at: new Date().toISOString(), log: openLog }, lockDir());
                  host.unref();
                  leftOpenAt = port;
                  fastsimLeft = fastsimHosts;
                } else if (host) {
                  await stopHost(host);
                  perCase.delete(host);
                }
                await scoped.stop();
              }
            };
            const version = caseVersion(c, config.macros);
            const firstTry = await attempt(1, store?.take(c));
            // What a stopped case did after the stop is not a result: it ran only until its step ended.
            if (!firstTry || halt.signal.aborted) break;
            firstTry.report.version = version;
            // A case edited since it last passed says so first: the edit is the likeliest cause, and why reads only the app.
            const edited =
              firstTry.report.result === 'failed' && firstTry.hello
                ? ledger?.changedSincePass(
                    c.id,
                    version,
                    firstTry.report.steps.map((s) => s.step),
                  )
                : undefined;
            if (edited) {
              firstTry.report.diagnosis = [edited, ...(firstTry.report.diagnosis ?? [])];
              noteEdited(c.id, targetOf(firstTry.hello), edited);
            }
            let { report, startedAt, hello }: { report: SuiteReport; startedAt: Date; hello?: { platform?: string; native?: boolean; commands?: string[] } } =
              firstTry;
            seen ??= hello;
            // A known bug is expected to fail: a second try would only take longer to say so.
            // An app left open stays where its case stopped: a second try would start another.
            const retry = report.result === 'failed' && !report.knownBug && !ctx.flags.once && !dry && !leaveOpen;
            emit({
              type: 'case-end',
              at: now(),
              id: c.id,
              job: index,
              attempt: 1,
              result: report.result,
              ...(report.knownBug ? { knownBug: report.knownBug } : {}),
              ms: report.ms,
              ...(retry ? { retrying: true } : {}),
            });
            log(describe(report, { verbose }));
            const compare = (r: CaseReport, attempt: number) => {
              const target = runTargetOf(hello);
              if (!target || !out) return;
              if (typeof ctx.flags['keep-frames'] === 'string') keepFrames(path.resolve(ctx.root, ctx.flags['keep-frames']), target, r);
              if (typeof ctx.flags['base-frames'] === 'string')
                attachBaseFrame(path.resolve(ctx.root, ctx.flags['base-frames']), target, r, out.evidenceDir(c.id, attempt));
            };
            compare(report, 1);
            const first = out?.add(c, { report, attempt: 1, startedAt });
            if (first) {
              addLive(first);
              lastLines.set(first.id, first);
            }
            if (retry) {
              log(`  retrying ${c.id} once`);
              const again = await attempt(2);
              if (!again || halt.signal.aborted) break;
              const firstTry = again.report.result === 'passed' ? retryNote(report, again.report) : undefined;
              report = { ...again.report, retried: true, version, ...(firstTry ? { firstTry } : {}) };
              if (edited && report.result === 'failed') {
                report.diagnosis = [edited, ...(report.diagnosis ?? [])];
                noteEdited(c.id, targetOf(again.hello), edited);
              }
              startedAt = again.startedAt;
              emit({
                type: 'case-end',
                at: now(),
                id: c.id,
                job: index,
                attempt: 2,
                result: report.result,
                ...(report.knownBug ? { knownBug: report.knownBug } : {}),
                ms: report.ms,
              });
              log(describe(report, { verbose }));
              compare(report, 2);
              const second = out?.add(c, { report, attempt: 2, startedAt });
              if (second) {
                addLive(second);
                lastLines.set(second.id, second);
              }
            }
            if (jobs > 1) ctx.err(lines.join('\n'));
            // A case whose app never attached did not run: its failure says nothing about the case.
            // Nor is a known bug that fails news of whether it is flaky.
            if (hello && outcomeOf(report) !== 'knownBug')
              ledger?.note(report, new Date(), version, {
                where: whereOf(hello),
                app: stamp,
                launch: overridden,
                evidence: !!(ctx.flags.screenshots || ctx.flags.video),
              });
            if (typeof ctx.flags.events === 'string' && report.events) {
              const dir = path.resolve(ctx.flags.events as string, caseArtifactId(c.id));
              fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(eventsFile(dir), report.events.map((e) => `${JSON.stringify(e)}\n`).join(''));
            }
            reports.push(report);
            if (ctx.flags.report) fs.appendFileSync(path.resolve(ctx.flags.report as string), `${JSON.stringify(report)}\n`);
          } finally {
            place?.leave();
            release();
          }
        }
      } finally {
        if (own !== fixtures) own?.close();
      }
    };
    ranOnDevice = cases.some((c) => ledger?.ranOnDevice(c.id));
    let seen: { platform?: string; native?: boolean; commands?: string[] } | undefined;
    // A stop does not wait for the case on the app to reach the end of its step: the hosts and ports are let go
    // now, and that case ends on its own, starting no other step.
    const halted = new Promise<void>((resolve) => {
      if (halt.signal.aborted) resolve();
      halt.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    await Promise.race([Promise.all(Array.from({ length: jobs }, (_, i) => job(i))), halted]);
    if (!halt.signal.aborted) await preparing;
    ranOn = runTargetOf(seen);
    if (out) {
      const target = runTargetOf(seen);
      // Without the app's events kept, every event of the last pass would read as gone.
      if (target && events && !halt.signal.aborted)
        eventChanges = compareWithLastPass(
          ctx.root,
          target,
          [...lastLines.values()],
          { at: out.current.startedAt, commit: out.current.git?.commit },
          errorHosts(target),
          flapped,
        );
      if (target?.startsWith('fastsim')) {
        const off = offlineHosts([...lastLines.values()], errorHosts(target));
        if (off.hosts.length)
          offlineNote = `· ${off.cases} case${off.cases === 1 ? '' : 's'} asked hosts off this machine, which FastSim does not reach by design (${off.hosts.slice(0, 4).join(', ')}${off.hosts.length > 4 ? ` and ${off.hosts.length - 4} more` : ''}): not counted as new errors; mock one (app.mock) where a screen needs its answer`;
      }
      out.finish({
        platform: seen?.platform,
        native: seen?.native,
        target,
        nativeValues: mergeNativeValues(reports.map((r) => r.nativeValues)),
        eventChanges,
        skipped: skippedHere,
      });
    }
    native?.stop();
    if (out) localReport = writeRunReport(out.directory, { project });
  } finally {
    stop();
    // Signalled is not gone: a run that ends while its hosts are still on their way out leaves them listed and
    // alive for whoever started it (`lynkeus ci` stops "hosts the run left running").
    await Promise.all([...kept, ...perCase].flatMap((h) => (h ? [stopHost(h)] : [])));
    active.delete(registered);
    settle();
  }
  const stoppedBy = halt.signal.aborted ? String(halt.signal.reason) : undefined;
  const count = (outcome: Outcome) => reports.filter((r) => outcomeOf(r) === outcome).length;
  const unsupported = count('unsupported');
  // A stopped run's report is finished with what ran; one that was to be uploaded at the end is not.
  const runDir = out ? path.resolve(ctx.flags.out as string) : '';
  const uploaded =
    !reportsTo || !out
      ? undefined
      : typeof reportsTo === 'string'
        ? notUploaded(reportsTo, runDir, ctx.flags.project)
        : stoppedBy && !liveRun
          ? notUploaded('the run was stopped before its end', runDir, ctx.flags.project)
          : await pushed(
              runDir,
              reportsTo,
              project,
              ctx.err,
              ctx.config.report?.afterPush === 'delete' ? 'delete' : 'keep',
              ctx.flags.project,
              liveRun ? { run: liveRun, manifest: out.current } : undefined,
            );
  // Beside other targets, `--on` keeps what is left for all of them.
  if (!as.target && !dry)
    noteRunEnd(ctx.root, { ran: reports.map((r) => ({ id: r.id })), left: stoppedBy ? unreached() : [], asked: ctx.args, resumed: !!pending });
  emit({
    type: 'run-end',
    at: now(),
    passed: count('passed'),
    failed: count('failed'),
    unsupported,
    ...(count('knownBug') ? { knownBugs: count('knownBug') } : {}),
    ms: state.status().elapsedMs,
    ...(uploaded?.url ? { report: uploaded.url } : {}),
    ...(stoppedBy ? { stopped: stoppedBy } : {}),
  });
  // A native value the project accepts unanswered (cases.knownNoise) is not said run after run.
  const nativeReads = mergeNativeValues(reports.map((r) => r.nativeValues)).filter(
    (r) => !noisy(`${r.module}${r.property ? `.${r.property}` : ''}`, config.knownNoise),
  );
  const nativeNotice = [
    ...describeNativeValues(nativeReads, {
      entry: headlessEntryOf(ctx.root, ctx.config),
      nativeMocks: ctx.config.cases?.nativeMocks,
      specs: readNativeSpecs(ctx.root, new Set(nativeReads.filter((r) => r.readAs === 'function' && !r.called).map((r) => r.module))),
    }),
    // What FastSim guessed is no unanswered read, so no host reports it.
    ...(as.target?.startsWith('fastsim') || startsFastsim(ctx.flags['host-command'] as string | undefined) || nativeReads.some((r) => r.host === 'fastsim')
      ? describeGuessed(appFacts(ctx.root, ctx.config.app), ctx.config.cases?.nativeMocks, {
          hostApplies: kitCapabilities(ctx.flags['host-command'] as string | undefined, ctx.root).includes('expo-native-mocks'),
        })
      : []),
  ];
  const nativeShort = shortNotice(nativeNotice);
  const hostHints = hostHintsNote(reports);
  // Kept by the calls it names, not by the cases that made them.
  const hostHead = hostHints[0]?.split('\n')[0];
  // Said once a run, when its cases mock or check requests an app's native HTTP client would send unseen.
  const nativeHttp = cases.some((c) => /"verb":"app\.(mock|requests)"|"request":/.test(JSON.stringify([...c.setup, ...c.steps])))
    ? nativeHttpNote(nativeHttpClients(ctx.root))
    : undefined;
  // Said in full once; a later run says it in a line, unless verbose.
  const httpKnown = !!nativeHttp && !verbose && saidBefore(ctx.root, nativeHttp);
  // An event change is said in full the first run it shows; one that holds again run after run is counted, not repeated.
  const changeKey = (line: string) => `${ranOn ?? ''} ${line.replace(/ \(compared with its pass of [^)]*\)$/, '')}`;
  const changeLines = eventChanges.map((c) => ({ id: c.id, line: describeEventChanges([c])[0]! }));
  const freshChanges = verbose ? changeLines : changeLines.filter((c) => !saidBefore(ctx.root, changeKey(c.line)));
  const knownChanges = changeLines.filter((c) => !freshChanges.includes(c));
  const shots = reports.flatMap((r) => (r.endShot ? [`picture of the last screen of ${r.id}: ${r.endShot}`] : []));
  const notes = [
    ...(picked && !as.target ? [picked.note] : []),
    ...(loadNote ? [loadNote] : []),
    ...(closedNote ? [closedNote] : []),
    ...shots,
    ...(leaveOpen
      ? [
          leftOpenAt !== undefined
            ? `the app is left open${fastsimLeft ? (process.platform === 'darwin' ? ', in a window' : ' (no window on this machine)') : ''}, where ${reports[0]?.id ?? 'the case'} ${reports[0]?.result === 'passed' ? 'ended' : 'stopped'}: it dials port ${leftOpenAt} (LYNKEUS_PORT=${leftOpenAt} drives it). \`lynkeus case close\` (case_close) closes it, and so does the next --leave-open`
            : hostStarted
              ? 'the app was not left open: its host was gone when the case ended'
              : 'the app was not started by this run, so it stays open as it is; only the teardown was left out',
        ]
      : []),
    ...(placeWaitMs >= 5000
      ? [
          `… the cases waited ${Math.round(placeWaitMs / 1000)} s in all for a place: the runs on this machine share one host per core (${os.availableParallelism()}), so more runs at once add no speed`,
        ]
      : []),
    ...keptHostsNote(
      reports.filter((r) => r.result === 'failed' && !r.knownBug && afterAnother.has(r.id)).map((r) => r.id),
      reports.length,
    ),
    ...(copiesNote ? [copiesNote] : []),
    // Beside other targets, `--on` says it once for all of them.
    ...(!as.target && !dry ? skippedEverywhere([{ label: ranOn ?? 'this run', reports }]) : []),
    ...(nativeHttp ? [`⚠ ${httpKnown ? knownLine(nativeHttp) : nativeHttp}`] : []),
    // Over MCP the line said when the run began went by as progress; the answer says it too.
    ...(ctx.attached && notApplied?.length && !dry
      ? [`launch: ${notApplied.join(', ')} not applied on this target (run.json lists them under launch.unsupported)`]
      : []),
    ...(fatal
      ? [`✖ the run could not go on after ${reports.length} of ${cases.length} cases: ${fatal}`]
      : stoppedBy
        ? [
            `⏹ stopped (${stoppedBy}) after ${reports.length} of ${cases.length} cases; no step starts after it, any host it started is stopped and its ports are let go`,
            // Beside other targets, `--on` names what the budget left out once, for all of them.
            ...(stoppedBy.startsWith(BUDGET_SPENT) && !as.target
              ? [budgetAdvice(cases.filter((c) => !reports.some((r) => r.id === c.id)).map((c) => c.id))]
              : []),
          ]
        : []),
    // Its full path: a relative --out resolves against where the CLI was started, which over MCP is the app's folder.
    ...(out ? [`run kept in ${path.resolve(ctx.flags.out as string)}`] : []),
    // A push may have deleted the folder (report.afterPush: delete).
    ...(localReport && 'file' in localReport && fs.existsSync(localReport.file) ? [`report: ${localReport.file} (open it in a browser, offline)`] : []),
    ...(rebundled ? [rebundled] : []),
    ...(staleJs ? [staleJs] : []),
    ...(out
      ? missingEvidence(reports, {
          video: !!ctx.flags.video,
          screenshots: !!ctx.flags.screenshots,
          sdks: analyticsSdksOf(ctx.root),
          ownHost: typeof ctx.flags['host-command'] === 'string' || !!ctx.flags.host,
        })
      : []),
    // In full once a session: verbose is asked for the whole screen, run after run, and the list does not change.
    ...(verbose && nativeNotice.length && !saidInSession(nativeNotice.join('\n'), nativeNotice[0])
      ? nativeNotice
      : nativeShort.map((l) =>
          verbose
            ? l.replace(/; verbose says .*$/, '; said in full earlier in this session')
            : // The same list as an earlier run's: its count, not its names again.
              saidBefore(ctx.root, l)
              ? `${l.replace(/: .*$/, '')}, as in earlier runs; verbose lists them`
              : l,
        )),
    // The host's hint (a native call it answered nothing for) in full once; a later run that hears it again says its head.
    ...(hostHead && !verbose && saidBefore(ctx.root, hostHead)
      ? [`${hostHead.replace(/: give .*$/, '')}, as in earlier runs; verbose says how to answer it`]
      : hostHints),
    ...nativeRequestsNote(reports),
    ...[...viewHints].map((hint) => `⚠ ${hint}`),
    ...infrastructureNote(reports),
    ...(ledger ? ledger.flaky(reports.map((r) => r.id)) : []),
    ...iterationHints({
      reports,
      framesMs,
      target: ranOn,
      rerun: ranOnDevice,
      framesOnChange: !!ctx.flags['frames-on-change'],
    }),
    ...describeEventChanges(eventChanges.filter((c) => freshChanges.some((f) => f.id === c.id))),
    ...describeFlapping(flapped),
    ...(offlineNote && !saidInSession(offlineNote.replace(/^· \d+ cases?/, '·'), offlineNote) ? [offlineNote] : []),
    ...(knownChanges.length
      ? [
          `· ${knownChanges.length} event change(s) said in earlier runs hold again (${knownChanges
            .slice(0, 5)
            .map((c) => c.id)
            .join(', ')}${knownChanges.length > 5 ? ` and ${knownChanges.length - 5} more` : ''}); verbose repeats them`,
        ]
      : []),
  ];
  if (!dry)
    noteSaid(ctx.root, [...(nativeHttp ? [nativeHttp] : []), ...changeLines.map((c) => changeKey(c.line)), ...nativeShort, ...(hostHead ? [hostHead] : [])]);
  // The report's address goes on the count line; under it, only what more there is to say of the upload.
  const uploadedUnder = uploaded?.url ? [...(uploaded.refused ? [uploaded.refused] : []), ...uploaded.lines.slice(1)] : (uploaded?.lines ?? []);
  // A dry run ran nothing: each case is said parsed, and its steps opened only where one cannot run (or verbose asks):
  // every case's full listing fills an agent's context with nothing it has to read.
  const dryLines = (id: string): string => {
    const listed = expandSteps(cases.find((c) => c.id === id)!, config);
    const steps = listed.filter((l) => /^\s+\d+\. /.test(l)).length;
    return verbose || listed.some((l) => l.includes('✗')) ? `\n${listed.join('\n')}` : ` (${steps} step${steps === 1 ? '' : 's'}; verbose lists them)`;
  };
  // A warning several passing cases give word for word (a press on part of a label in a shared login) is said under
  // the first; the others are named once at the end.
  const warnedBy = new Map<string, string>();
  const warnedAgain = new Set<string>();
  const moving = movingByItself(
    reports.flatMap((r) => (r.warnings ?? []).filter((w) => w.startsWith(FRAME_MOVING)).map((warning) => ({ case: r.id, warning }))),
  );
  const ownWarnings = (r: (typeof reports)[number]): string[] =>
    (r.warnings ?? []).filter((w) => {
      if (!verbose && moving.explained(w)) return false;
      const first = warnedBy.get(w);
      if (first === undefined) warnedBy.set(w, r.id);
      else if (!verbose && first !== r.id) warnedAgain.add(r.id);
      return verbose || first === undefined || first === r.id;
    });
  // Reasons said in full once in this process (an MCP session) are said in a line after, run after run. This answer's
  // own copy: what it says counts for the session only if it reaches the caller (a target of `on` is cut to a line).
  const saidWhy = new Set(saidThisSession());
  const dumpsDir = dumpsDirOf(ctx);
  const summary = [
    ...reports.map((r) => {
      const warned = ctx.attached && r.result !== 'passed' ? [] : ownWarnings(r);
      return (
        `${dry ? (r.result === 'passed' ? '·' : '✗') : { passed: '✅', failed: '❌', unsupported: '🚫', knownBug: '🐞' }[outcomeOf(r)]} ${r.id}${r.knownBug ? ` — ${r.result === 'passed' ? markOutOfDate(r.knownBug) : knownBugLine(r)}` : ''}${r.retried && r.result === 'passed' ? `  ⚠ passed on retry${r.firstTry ? ` (${r.firstTry})` : ''}` : ''}` +
        // In a session or over MCP the caller reads this answer and nothing else: a case that did not pass brings its steps.
        (ctx.attached && r.result !== 'passed' && (verbose || !r.knownBug)
          ? `\n${describe(r, { verbose, headline: false, saidWhy, noise: config.knownNoise })}`
          : warned.length
            ? `\n${warned.map((w) => `  ⚠ ${w}`).join('\n')}`
            : '') +
        (dry ? dryLines(r.id) : '') +
        (r.dumps?.length ? `\n${dumpLines(r, '  ', as.target ? undefined : keepDumps(r, ranOn ?? 'app', dumpsDir)).join('\n')}` : '')
      );
    }),
    ...(warnedAgain.size
      ? [
          `⚠ ${[...warnedAgain].slice(0, 8).join(', ')}${warnedAgain.size > 8 ? ` and ${warnedAgain.size - 8} more` : ''} gave a warning said above in the same words (verbose repeats it under each)`,
        ]
      : []),
    ...moving.lines.map((l) => `⚠ ${l}`),
    ...left,
    dry
      ? `${reports.length} case${reports.length === 1 ? '' : 's'} parsed, nothing run${count('failed') ? `; ${count('failed')} cannot run as written` : ''}`
      : `${count('passed')}/${reports.length} passed${onRetry(reports)}${knownBugsNote(count('knownBug'))}${unsupported ? `, ${unsupported} cannot run on this host` : ''}${left.length ? `, ${left.length} skipped` : ''}${uploaded ? (uploaded.url ? ` · report: ${uploaded.url}` : ' · ⚠ report not uploaded') : ''}`,
    // The deliberate failure (a check for text no screen has) was how authors printed a screen mid-case.
    ...(ctx.attached && !as.target && !dry ? [dumpHint(reports)].flatMap((h) => (h ? [`· ${h}`] : [])) : []),
    ...(as.target ? [] : dumpsKeptNote(reports, dumpsDir)),
    ...notes,
    ...uploadedUnder,
  ].join('\n');
  ledger?.save();
  // A case this host cannot run is not a failure of the app; only a failed case fails the run.
  const code = fatal ? 1 : stoppedBy ? 130 : count('failed') === 0 ? 0 : 1;
  // stdout holds the events alone: the summary goes where the run's lines went.
  const told = [...notes, ...(uploaded ? [uploaded.lines.join('\n')] : [])];
  if (jsonProgress) {
    ctx.err(summary);
    return { code, reports, notes: told };
  }
  return { text: summary, json: reports, code, reports, notes: told };
};

export const NATIVE_REQUESTS_HEAD = 'a native value the host does not know reaches what the app sends (its log)';

/**
 * The request headers the hosts of a run said carry a native value they do not know, on one line (what `brief` keeps),
 * then each with the cases it came up in. Such a request may be refused by the backend (a version gate's 417): the
 * constant is the cause of every failure after it.
 */
export const nativeRequestsNote = (reports: Pick<CaseReport, 'id' | 'nativeRequests'>[]): string[] => {
  const said = new Map<string, { hint: string; cases: string[] }>();
  for (const r of reports)
    for (const hint of r.nativeRequests ?? []) {
      const header = hint.slice(0, hint.indexOf(':'));
      const seen = said.get(header) ?? { hint, cases: [] };
      seen.cases.push(r.id);
      said.set(header, seen);
    }
  if (!said.size) return [];
  return [
    [
      `⚠ ${[...said.keys()].join(', ')} carr${said.size === 1 ? 'ies' : 'y'} a native value the host does not know (said only in its log): give the constant in cases.nativeMocks, or the backend may refuse every request`,
      ...[...said.values()].map(
        ({ hint, cases }) => `  ${hint} (${cases.length > 3 ? `${cases.slice(0, 3).join(', ')} and ${cases.length - 3} more` : cases.join(', ')})`,
      ),
    ].join('\n'),
  ];
};

/**
 * The native calls the hosts of a run said, in their own logs only, that they answered nothing for: their names on the
 * first line (what `brief` keeps), then each with how to answer it in cases.nativeMocks.
 */
export const hostHintsNote = (reports: Pick<CaseReport, 'id' | 'hostHints'>[]): string[] => {
  const hints = new Map<string, { hint: string; cases: string[] }>();
  for (const r of reports)
    for (const hint of r.hostHints ?? []) {
      const call = hintedCall(hint);
      const seen = hints.get(call) ?? { hint, cases: [] };
      seen.cases.push(r.id);
      hints.set(call, seen);
    }
  if (!hints.size) return [];
  return [
    [
      `⚠ the host answered nothing for ${[...hints.keys()].join(', ')} (said only in its log): give their values in cases.nativeMocks`,
      ...[...hints.values()].map(
        ({ hint, cases }) => `  ${hint} (${cases.length > 3 ? `${cases.slice(0, 3).join(', ')} and ${cases.length - 3} more` : cases.join(', ')})`,
      ),
    ].join('\n'),
  ];
};

/**
 * Why a host's app never started, read off the host's log: the JavaScript threw a fatal error or failed before it
 * registered, so nothing will attach however long the run waits. The error and the log's path;
 * undefined while the log says no such thing, or is older than `since` (an earlier host's, on the same port).
 */
export const appNeverStarted = (log: string | undefined, root?: string, since?: number): string | undefined => {
  if (!log) return undefined;
  let said: string;
  try {
    if (since !== undefined && fs.statSync(log).mtimeMs < since) return undefined;
    said = fs.readFileSync(log, 'utf8');
  } catch {
    return undefined;
  }
  const call = unansweredCall(said);
  const fatal = fatalJsError(said);
  if (fatal && !/has not been registered/.test(said))
    return `${call.line(fatal)} (a fatal error in the app's JavaScript as it loaded${call.hint}; the host's log: ${log})`;
  if (!/has not been registered/.test(said)) return undefined;
  const lines = said.split('\n').map((l) => l.trim());
  const thrown = lines.find((l) => /\b(Error|ReferenceError|TypeError|SyntaxError|Invariant Violation)\b/.test(l) && !/has not been registered/.test(l));
  const registered = lines.find((l) => /has not been registered/.test(l))!;
  // FastSim names the native module whose constants it could not give: the package that owns it says what they are.
  const unanswered = root ? /\[FastSim: ([\w$]+)\.getConstants\(\) answered nothing/.exec(said)?.[1] : undefined;
  const owner = unanswered ? nativeModuleOwner(root!, unanswered) : undefined;
  const owned = owner
    ? `; ${unanswered} is ${owner.pkg}'s native module (spec ${owner.spec}${owner.constants.length ? `; its constants: ${owner.constants.join(', ')}` : ''}): give FastSim their values in cases.nativeMocks, as "${unanswered}.${owner.constants[0] ?? 'name'}": { "value": … }`
    : '';
  return `${call.line(fatal ?? thrown ?? registered).slice(0, 300)} (the app's JavaScript failed before it registered${owned}${call.hint}; the host's log: ${log})`;
};

/**
 * Why the app did not start on the last FastSim host this project ran, from that host's log (the newest of every
 * bundle's hosts/<port>.err); undefined when it started, or no host ran.
 */
export const fastsimNeverStarted = (root: string): string | undefined => {
  let newest: { file: string; at: number } | undefined;
  for (const bundle of fastsimBundles(root)) {
    let logs: string[] = [];
    try {
      logs = fs.readdirSync(path.join(bundle, 'hosts')).filter((f) => f.endsWith('.err'));
    } catch {
      continue;
    }
    for (const name of logs) {
      const file = path.join(bundle, 'hosts', name);
      try {
        const at = fs.statSync(file).mtimeMs;
        if (!newest || at > newest.at) newest = { file, at };
      } catch {}
    }
  }
  return newest ? appNeverStarted(newest.file, root) : undefined;
};

// Folders under .lynkeus that hold a run's output, never a bundle: not looked into.
const NOT_BUNDLES = new Set(['runs', 'seen', 'prepared']);

/**
 * The folders fastsim-bundle made under the project's .lynkeus (each holds host.args), the last bundled first: its own
 * (`fastsim-ios`) and those one level into another folder (`fastsim/ios`, `bundles/android`).
 */
export const fastsimBundles = (root: string): string[] => {
  const folders = (dir: string): string[] => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join(dir, e.name));
    } catch {
      return [];
    }
  };
  const isBundle = (dir: string) => fs.existsSync(path.join(dir, 'host.args'));
  const built = (bundle: string) => fs.statSync(path.join(bundle, 'app.hbc'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return folders(path.join(root, '.lynkeus'))
    .flatMap((dir) => (isBundle(dir) ? [dir] : NOT_BUNDLES.has(path.basename(dir)) ? [] : folders(dir).filter(isBundle)))
    .sort((a, b) => built(b) - built(a));
};

/**
 * The host binary a bundle fastsim-bundle made runs on: its `host` file, else `host` in its bundle.json, else the
 * default `fastsim-host` (older bundles).
 */
export const bundleHost = (bundle: string): string => {
  const valid = (h: unknown) => (typeof h === 'string' && /^fastsim-host(-[a-z0-9]{1,16})?$/.test(h.trim()) ? h.trim() : undefined);
  try {
    const named = valid(fs.readFileSync(path.join(bundle, 'host'), 'utf8'));
    if (named) return named;
  } catch {}
  try {
    const named = valid((JSON.parse(fs.readFileSync(path.join(bundle, 'bundle.json'), 'utf8')) as { host?: unknown }).host);
    if (named) return named;
  } catch {}
  return 'fastsim-host';
};

/** The platform a bundle fastsim-bundle made draws, from its host.args; undefined when it has none. */
export const bundlePlatform = (bundle: string): string | undefined => {
  try {
    return /--platform (\w+)/.exec(fs.readFileSync(path.join(bundle, 'host.args'), 'utf8'))?.[1] ?? 'ios';
  } catch {
    return undefined;
  }
};

/** Where the host a `fastsim-run` command starts on `port` writes its errors; undefined for any other command. */
export const fastsimHostLog = (command: string, port: number, cwd: string): string | undefined => {
  const bundle = fastsimBundleDir(command, cwd);
  return bundle ? path.join(bundle, 'hosts', `${port}.err`) : undefined;
};

/** The last line a log says, clipped; undefined for no log or an empty one. */
export const lastLogLine = (file: string | undefined): string | undefined => {
  if (!file) return undefined;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const tail = Buffer.alloc(Math.min(size, 4096));
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      const line = tail.toString('utf8').trim().split('\n').pop()?.trim();
      return line ? (line.length > 300 ? `${line.slice(0, 299)}…` : line) : undefined;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

/** The platform a bundle folder fastsim-bundle has not made yet is for, from its name (`fastsim-ios`, `bundles/android`). */
export const platformInName = (dir: string): 'ios' | 'android' | undefined => {
  const named = /(?:^|[^a-z])(ios|android)(?:[^a-z]|$)/i.exec(path.relative(path.dirname(path.dirname(dir)), dir))?.[1]?.toLowerCase();
  return named === 'ios' || named === 'android' ? named : undefined;
};

/**
 * The host command of a FastSim target: the one `ci.hosts.command` gives when it starts fastsim-run (on a bundle of
 * `platform`, when one is asked for), else the installed kit's fastsim-run on `bundle` or the last bundle under
 * .lynkeus (of `platform`). With no bundle there yet, the command names the folder to make it in (`bundle`, else
 * `.lynkeus/fastsim-<platform>`) and `missing` says so: the run makes it before its first host (see `freshBundle`).
 * Why there is none, when there is none.
 */
export const fastsimHostCommand = (
  root: string,
  o: { bundle?: string; configured?: string; kits?: string; platform?: 'ios' | 'android' } = {},
): { command: string; missing?: true } | { unavailable: string } => {
  const configuredBundle = o.configured ? fastsimBundleDir(o.configured, root) : undefined;
  if (!o.bundle && o.configured && configuredBundle && (!o.platform || bundlePlatform(configuredBundle) === o.platform)) return { command: o.configured };
  const anyKit = o.platform ? installedKit(o.platform, o.kits) : (installedKit('ios', o.kits) ?? installedKit('android', o.kits));
  if (installedFastsim(o.kits).length === 0 || !anyKit)
    return {
      unavailable: `not installed in ${fastsimCacheNote(o.kits)}: \`lynkeus fastsim install --platform ${o.platform ?? 'ios|android'}\` (when your organization has Lynkeus FastSim enabled)`,
    };
  const run = (kit: string, bundle: string) => `${JSON.stringify(path.join(kit, 'bin', 'fastsim-run'))} ${JSON.stringify(bundle)} {port}`;
  const given = o.bundle ? path.resolve(root, o.bundle) : undefined;
  // A folder given that holds no bundle yet is made for the platform its name says, else the one asked for.
  if (given && !bundlePlatform(given)) {
    const p = platformInName(given) ?? o.platform ?? (installedKit('ios', o.kits) ? 'ios' : 'android');
    const kit = installedKit(p, o.kits);
    if (o.platform && p !== o.platform) return fastsimHostCommand(root, { ...o, bundle: undefined });
    if (!kit)
      return {
        unavailable: `${given} is to hold a ${p} bundle, and no Lynkeus FastSim for ${p} is installed in ${fastsimCacheNote(o.kits)}: \`lynkeus fastsim install --platform ${p}\``,
      };
    return { command: run(kit, given), missing: true };
  }
  // A bundle given for the other platform is that target's: this one takes its own platform's last bundle.
  const bundle =
    given && (!o.platform || bundlePlatform(given) === o.platform) ? given : fastsimBundles(root).find((b) => !o.platform || bundlePlatform(b) === o.platform);
  if (!bundle) {
    const p = o.platform ?? (installedKit('ios', o.kits) ? 'ios' : 'android');
    return { command: run(installedKit(p, o.kits) ?? anyKit, path.join(root, '.lynkeus', `fastsim-${p}`)), missing: true };
  }
  const platform = bundlePlatform(bundle);
  if (!platform) return { unavailable: `${bundle} has no host.args: is it a folder fastsim-bundle made?` };
  const kit = installedKit(platform, o.kits);
  if (!kit)
    return {
      unavailable: `the bundle draws ${platform}, and no Lynkeus FastSim for it is installed in ${fastsimCacheNote(o.kits)}: \`lynkeus fastsim install --platform ${platform}\``,
    };
  return { command: run(kit, bundle) };
};

/**
 * `fastsimHostCommand`, with the grant asked before a bundle is made: an organization that cannot start a host is told
 * so before it waits for one.
 */
export const fastsimTarget = async (
  root: string,
  o: Parameters<typeof fastsimHostCommand>[1] = {},
  refusal: (kits: string[]) => Promise<string | undefined> = fastsimRefusal,
): Promise<{ command: string; missing?: true } | { unavailable: string }> => {
  const found = fastsimHostCommand(root, o);
  if (!('missing' in found)) return found;
  const kits = (['ios', 'android'] as const).flatMap((p) => installedKit(p, o.kits) ?? []);
  const refused = await refusal(kits);
  return refused ? { unavailable: `installed, but it cannot start: ${refused}` } : found;
};

/**
 * Each case's declared targets (`--on targets`), in the order of `cases`; a sentence when a case declares none and
 * the project neither, or one names something that is not a target.
 */
export const casesDeclared = (cases: Case[], project: readonly string[] | undefined): { id: string; targets: TargetName[] }[] | string => {
  const out: { id: string; targets: TargetName[] }[] = [];
  const bare: string[] = [];
  for (const c of cases) {
    const targets = declaredTargets(c.meta, project, path.basename(c.file));
    if (typeof targets === 'string') return targets;
    if (!targets) bare.push(c.id);
    else out.push({ id: c.id, targets });
  }
  if (bare.length > 0)
    return `--on targets: the project declares no targets (cases.targets in lynkeus.config.json)${out.length ? ` and ${bare.length} case(s) none of their own (${bare.slice(0, 3).join(', ')}${bare.length > 3 ? ', …' : ''})` : ''}. Ask the person where cases must pass (\`lynkeus status\` proposes a value from this machine), then set it, e.g. "cases": { "targets": ["headless", "ios"] }`;
  return out;
};

/**
 * Cases that cannot run as written, refused before any host starts or bundle is made: every problem of every case
 * named at once, each with its file and step, rather than one per run a few minutes in. A file whose YAML cannot be
 * read is one of them. Undefined when all can run.
 */
const misshapen = (ctx: Ctx): Result | undefined => {
  const config = ctx.config.cases ?? {};
  const files = caseFiles(ctx.args, config.base ?? ctx.root, config.dir);
  if (typeof files === 'string') return undefined;
  const cases: Case[] = [];
  const unread: string[] = [];
  for (const file of files)
    try {
      cases.push(...readCases(file));
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      unread.push(`  ${said.replace(file, () => path.relative(ctx.root, file)).replace(/\n+/g, '\n    ')}`);
    }
  const found = [...unread, ...cases.flatMap((c) => shapeProblems(c, config).map((p) => `  ${path.relative(ctx.root, c.file)} (${c.id}) ${p}`))];
  if (!found.length) return undefined;
  return {
    text: [`✗ nothing run: ${found.length} problem(s) found before starting any host; fix them and run again`, ...found].join('\n'),
    code: 2,
  };
};

// The flags that pick one place to run: `--on` picks each target's itself.
const ONE_PLACE = ['host', 'host-command', 'keep-hosts', 'ports'];

/** `case run --on`: each target that can run here gets the cases, side by side; see cases/onTargets.ts. */
const casesOnTargets = async (ctx: Ctx): Promise<Result> => {
  const on = parseTargets(String(ctx.flags.on));
  if (typeof on === 'string' && on !== 'declared') return { text: on, code: 2 };
  const clash = ONE_PLACE.filter((f) => f !== 'ports' && ctx.flags[f] !== undefined && ctx.flags[f] !== false);
  if (clash.length > 0) return { text: `--on starts each target's hosts itself: leave out ${clash.map((f) => `--${f}`).join(', ')}`, code: 2 };
  const config = ctx.config.cases ?? {};
  const files = caseFiles(ctx.args, config.base ?? ctx.root, config.dir);
  if (typeof files === 'string') return { text: files, code: 1 };
  const all = files.flatMap(readCases);
  const picked = ctx.flags.left ? pickLeft(ctx.root, new Set(all.map((c) => c.id)), ctx.args.length > 0) : undefined;
  if (picked && 'none' in picked) return { text: picked.none };
  if (picked && 'refused' in picked) return { text: picked.refused, code: 2 };
  const pending = picked?.left;
  if (picked) ctx.err(picked.note);
  const cases = all.filter((c) => !pending || pending.some((l) => l.id === c.id));
  const shared = duplicateIds(cases.map((c) => ({ id: c.id, file: path.relative(ctx.root, c.file) })));
  if (shared) return { text: shared, code: 2 };
  const declared = on === 'declared' ? casesDeclared(cases, config.targets) : undefined;
  if (typeof declared === 'string') return { text: declared, code: 2 };
  const targets = declared ? TARGETS.filter((t) => declared.some((c) => c.targets.includes(t))) : (on as TargetName[]);
  const given = typeof ctx.flags.bundle === 'string' ? path.resolve(ctx.root, ctx.flags.bundle) : undefined;
  // Made side by side, two platforms' bundles in one folder would overwrite each other.
  if (given && !bundlePlatform(given) && !platformInName(given) && targets.includes('fastsim:ios') && targets.includes('fastsim:android'))
    return {
      text: `--bundle ${ctx.flags.bundle} holds no bundle yet, and both FastSim targets would make theirs there: leave --bundle out (each target's is made under .lynkeus/fastsim-<platform>), or name a folder per platform (fastsim-ios)`,
      code: 2,
    };
  if (ctx.flags['leave-open'] && targets.length !== 1)
    return { text: `--leave-open leaves one app open: name one target (--on ${targets[0] ?? 'fastsim:ios'}), not ${targets.join(', ')}`, code: 2 };
  const shot = typeof ctx.flags.shot === 'string' ? ctx.flags.shot : undefined;
  if (shot && targets.length > 1 && /\.png$/i.test(shot))
    return {
      text: `--shot ${shot} names one picture and the run has ${targets.length} targets: name a folder, and each target keeps its pictures in one of its own`,
      code: 2,
    };
  const port = portFromEnv(ctx.config) ?? DEFAULT_PORT;
  const jobs = Math.max(1, Number(ctx.flags.jobs ?? 1));
  const hostTargets: TargetName[] = targets.filter((t) => !DEVICE_TARGETS.includes(t));
  const wanted = jobs * hostTargets.length;
  const chosen = typeof ctx.flags.ports === 'string' ? [...new Set(ctx.flags.ports.split(',').map(Number))] : undefined;
  if (chosen && (chosen.length < wanted || chosen.some((p) => !Number.isInteger(p) || p <= 0)))
    return {
      text: `--ports ${ctx.flags.ports}: this run needs ${wanted} different port(s), one per job (${jobs}) on each of ${hostTargets.join(', ')}. Leave --ports out and free ones are picked, also when other runs are going`,
      code: 2,
    };
  // Picked together, so two targets starting side by side cannot pick the same free port.
  const hostPorts = chosen ?? (wanted > 0 ? await freePorts(wanted, port) : []);
  const portsOf = (t: TargetName) => hostPorts.slice(hostTargets.indexOf(t) * jobs, (hostTargets.indexOf(t) + 1) * jobs);
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : undefined;
  const ledger = typeof ctx.flags.flakes === 'string' ? ctx.flags.flakes : path.join('.lynkeus', 'flakes.json');
  const turns = new Turns();
  const own = (t: TargetName): FlagValues => ({
    ...Object.fromEntries(ONE_PLACE.map((f) => [f, undefined])),
    ...(out ? { out: path.join(out, targetSlug(t)) } : {}),
    ...(typeof ctx.flags.events === 'string' ? { events: path.join(ctx.flags.events, targetSlug(t)) } : {}),
    ...(shot && targets.length > 1 ? { shot: path.join(shot, targetSlug(t)) } : {}),
    // A case may pass on one target and fail on another without being flaky, and runs side by side must not write one
    // file: the hosts keep their own ledger; the attached app keeps the one a plain run on it keeps.
    ...(t === 'simulator' ? {} : { flakes: ledger.replace(/(\.json)?$/, `.${targetSlug(t)}.json`) }),
  });
  const onHosts = async (t: TargetName, command: string): Promise<TargetPlan> => {
    const ports = portsOf(t);
    if (ports.length < jobs) return { unavailable: `no ${jobs} free driver port(s) past ${port}` };
    // A FastSim host is up in well under a second: one whose app has not come in this long will not come.
    const timeout = t.startsWith('fastsim') && ctx.flags['host-timeout'] === undefined ? { 'host-timeout': FASTSIM_ATTACH_MS } : {};
    // A headless host takes seconds to start and is reset between cases; a FastSim host is started for each case.
    const keep = t === 'headless' && !ctx.flags['fresh-hosts'] ? { 'keep-hosts': true } : {};
    return { flags: { ...own(t), 'host-command': command, ...keep, ports: ports.join(','), jobs, ...timeout }, jobs };
  };
  // `ios` and `android` each attach their own platform's app on the same port, side by side (the driver hands each app
  // to the connection that takes its platform); `simulator` takes whichever app is attached.
  const onDevice = async (t: TargetName): Promise<TargetPlan> => {
    const platform = t === 'ios' || t === 'android' ? t : undefined;
    const probe = await phoneProbe(ctx, platform);
    if (probe) return { unavailable: probe };
    const where = platform === 'ios' ? 'the iOS Simulator' : platform === 'android' ? 'the Android emulator or phone' : 'a booted Simulator or emulator';
    // A build without the native module is taken too, to be refused with what to do rather than waited for.
    const scoped = platform ? ctx.forApp?.((hello) => hello.platform === platform && (onPhone({ hello }) || withoutModule(hello)), platform) : undefined;
    if (platform && !scoped)
      return { unavailable: `cannot attach the ${platform} app on a connection of its own here: run --on ${platform} from the CLI or the MCP server` };
    const base = scoped?.base ?? ctx;
    const unavailable = async (why: string): Promise<TargetPlan> => {
      await scoped?.stop().catch(() => undefined);
      return { unavailable: why };
    };
    const asking = base.device().catch((error: unknown) => (error as Error).message.split('\n')[0] ?? 'no app');
    // Something is running, but a development build already open dials in within a second or two: waiting the
    // whole attach timeout is for an app being launched.
    const patient =
      ctx.flags.launch ||
      ctx.flags['attach-timeout'] !== undefined ||
      process.env.LYNKEUS_ATTACH_TIMEOUT_MS !== undefined ||
      ctx.config.attachTimeout !== undefined;
    let device = patient
      ? await asking
      : await Promise.race([
          asking,
          new Promise<string>((resolve) => setTimeout(() => resolve(`none within ${QUICK_ATTACH_MS / 1000} s`), QUICK_ATTACH_MS).unref()),
        ]);
    // An app alive but not attached (stuck on "Refreshing..." after a change) is launched again once.
    if (typeof device === 'string' && platform && (await relaunchStuck(ctx, platform).catch(() => false)))
      device = await base.device().catch((error: unknown) => (error as Error).message.split('\n')[0] ?? 'no app');
    if (typeof device === 'string') return unavailable(`no app attached from ${where} on port ${port} (${device}): open the development build there`);
    const hello = device.server.connected ? device.server.hello : await device.server.waitForApp(3000).catch(() => null);
    if (!hello) return unavailable(`the app on port ${port} is gone: open the development build on ${where} again`);
    if (withoutModule(hello)) return unavailable(`on port ${port}, ${moduleFix(hello.platform, hello.appId)}`);
    if (!onPhone({ hello }))
      return unavailable(
        `the app on port ${port} runs on ${hello.app?.runtime === 'headless' ? 'the headless host' : 'a host (FastSim)'}, not on a Simulator or emulator`,
      );
    return {
      flags: { ...own(t), jobs: 1 },
      jobs: 1,
      label: platform ?? (hello.platform === 'android' ? 'emulator' : 'simulator'),
      ...(scoped ? { base: scoped.base, stop: scoped.stop } : {}),
    };
  };
  const plan = async (t: TargetName): Promise<TargetPlan> => {
    if (DEVICE_TARGETS.includes(t)) return onDevice(t);
    if (t === 'headless') {
      const check = (await runtimeAt(ctx.root)).headlessCheck(ctx.root, headlessEntryOf(ctx.root, ctx.config));
      if (!check.ok) return { unavailable: `not set up${check.fix ? `: ${check.fix}` : ''}` };
      return onHosts(t, selfHeadlessCommand());
    }
    const found = await fastsimTarget(ctx.root, {
      bundle: typeof ctx.flags.bundle === 'string' ? ctx.flags.bundle : undefined,
      configured: ctx.config.ci?.hosts?.command,
      ...(t === 'fastsim:ios' ? { platform: 'ios' as const } : t === 'fastsim:android' ? { platform: 'android' as const } : {}),
    });
    if ('unavailable' in found) return found;
    // Asked before the run, so a missing sign-in or access is a target this machine cannot use, not a failed run.
    const granted = await hostGrantEnv(ctx, found.command);
    if ('failed' in granted) return { unavailable: (granted.failed.text ?? 'no grant').split('\n')[0] ?? 'no grant' };
    return onHosts(t, found.command);
  };
  // Named targets still honor what a case itself declares; only `--on targets` also falls back to the project's.
  const targetsOf = (i: number, c: Case): TargetName[] | undefined => {
    const own = declared ? declared[i]!.targets : declaredTargets(c.meta, undefined);
    const its = Array.isArray(own) ? own : undefined;
    if (!pending) return its;
    // Where the stopped run left it out: on the targets it did run on, it has its result.
    const undone = targets.filter((t) => pending.some((l) => l.id === c.id && (!l.target || l.target === t)));
    return undone.filter((t) => !its || its.includes(t));
  };
  // Targets run side by side: their hosts load the machine together, each as many as the cases it takes allow.
  const casesPerTarget = hostTargets.map((t) => cases.filter((c, i) => wants({ targets: targetsOf(i, c) }, t)).length).filter((n) => n > 0);
  const filming = !!ctx.flags.video;
  const loadNote = hostsLoadNote(
    hostsAtOnce(jobs, casesPerTarget),
    casesPerTarget.length,
    undefined,
    filming,
    jobsThatFit(casesPerTarget, mostHosts(os.availableParallelism(), filming)),
  );
  if (loadNote) ctx.err(loadNote);
  let stoppedShort = false;
  // A target this machine lacks ran nothing: what a stopped run left there is still left.
  const started = new Set<TargetName>();
  const endedWith = (left: LeftCase[]) => {
    const planned = cases.flatMap((c, i) => (targetsOf(i, c) ?? targets).filter((t) => started.has(t)).map((target) => ({ id: c.id, target })));
    const ran = planned.filter((p) => !left.some((l) => l.id === p.id && l.target === p.target));
    noteRunEnd(ctx.root, { ran, left, asked: ctx.args, resumed: !!pending });
  };
  const progress = out ? path.join(path.resolve(out), PROGRESS_FILE) : freeProgressFile(ctx.root);
  const result = await runOnTargets(ctx, {
    targets,
    partial: !!pending,
    cases: cases.map((c, i) => ({ id: c.id, file: c.file, ...(c.title ? { title: c.title } : {}), ...(targetsOf(i, c) ? { targets: targetsOf(i, c)! } : {}) })),
    ...(declared ? { declared: true, ...(config.targets ? { project: config.targets as TargetName[] } : {}) } : {}),
    plan,
    // The targets share one backend: a case that changes what every case sees runs with no other case on any of them.
    run: (sub, target) => {
      started.add(target);
      return runSuite(sub, { target, turns, progress });
    },
    detail: (report) => describe(report, { verbose: true, headline: false }),
    verbose: !!ctx.flags.verbose,
    brief: !!ctx.flags.brief && !ctx.flags.verbose,
    onStopped: (left) => {
      stoppedShort = true;
      endedWith(left);
    },
    dumpsDir: dumpsDirOf(ctx),
    progressFile: progress,
    jsonProgress: ctx.flags.progress === 'json' && !ctx.attached,
    ...(Number(ctx.flags.budget ?? 0) > 0 ? { budget: { stop: budgetSpent(Number(ctx.flags.budget)), ms: Number(ctx.flags.budget) * 1000 } } : {}),
  });
  if (!stoppedShort) endedWith([]);
  const notes = [picked?.note, loadNote].filter(Boolean);
  return notes.length && result.text ? { ...result, text: [result.text, ...notes].join('\n') } : result;
};

export const caseCommands = [
  define({
    name: 'case run',
    group: 'runs',
    summary: 'Run cases: setup through fixtures, steps against the app, the evidence when one fails',
    details:
      "A case is a markdown file with `setup`, `steps` and `expected` (`lynkeus case init` writes an example and the reference). Without files, every case in `cases.dir`. A failed case runs once more before it counts as failed, unless `--once`. A step that runs past its own `timeoutMs` plus 30 s (one with none: 180 s, `cases.stepCeilingMs`) fails as stuck. `--host` hosts the app in Node for the run. `--on targets` runs each case on the targets the project declared (`cases.targets` in lynkeus.config.json, or the case's own `targets:`) at once and answers one line per case per target: that is how a case is checked done, and a declared target this machine lacks leaves the check incomplete (named with why, and the run fails). `--on all` runs them on every target this machine has (the app on the iOS Simulator, the app on the Android emulator, FastSim for each platform, headless); a target it lacks is named with why and fails nothing. Each case on FastSim gets a host of its own; headless keeps a host per job and resets it between cases. The iOS and Android apps both dial the driver's port and each is driven on its own connection, without a rebuild; the two take turns (ios, then android), since run at once a relaunch of one could come back on the other's connection, and the hosts run beside them; `simulator` is whichever device's app is attached. With `backend` ({ up, ready }) in lynkeus.config.json, a backend that does not answer at `ready` is started with `up` first and left up (`--no-backend`: not). A case is also how a person gets the app in a state: `--leave-open` leaves the app of one case open where it ends, `--shot` keeps a picture of the screen it ends on, and `--pace` slows the steps to follow them by eye.",
    positionals: [{ name: 'files', help: 'case files or ids (default: every .md under cases.dir)', rest: true }],
    flags: {
      on: {
        type: 'string',
        help: "run the cases on several targets at once: targets (each case's declared ones, cases.targets; a missing one makes the check incomplete), all (every one this machine has; a missing one is said, not failed), or names, comma-separated: headless, fastsim:ios, fastsim:android, ios (the app on the iOS Simulator), android (the app on the Android emulator or a phone), fastsim (the last bundle), simulator (whichever device app is attached; emulator and device are the same)",
        value: 'targets',
      },
      bundle: {
        type: 'string',
        help: "with --on and a FastSim target: the folder fastsim-bundle made, or the one to make it in (default: the last one under .lynkeus of the target's platform, else .lynkeus/fastsim-<platform>, made first)",
        value: 'dir',
      },
      host: { type: 'boolean', help: 'start `headless start` for the run (one per job with --jobs), each on a free driver port of its own, and stop it after' },
      'host-heap': {
        type: 'number',
        help: 'with --host or --keep-hosts: start a host again before a case when its heap is past this percent of its limit',
        value: 'percent',
        default: 60,
      },
      seed: {
        type: 'string',
        help: 'make the random values of the cases repeatable, and tell a host the run starts (default: launch.seed, LYNKEUS_SEED)',
        value: 'text',
      },
      locale: {
        type: 'string',
        help: 'the language tag a host the run starts launches with, as in es-AR (default: launch.locale, LYNKEUS_LOCALE)',
        value: 'tag',
      },
      'time-zone': {
        type: 'string',
        help: 'the IANA time zone a host the run starts launches with, as in Europe/Madrid (default: launch.timeZone, LYNKEUS_TIME_ZONE)',
        value: 'zone',
      },
      epoch: {
        type: 'string',
        help: 'the instant the app’s clock starts at on a host the run starts, ISO 8601 or milliseconds (default: launch.epoch, LYNKEUS_EPOCH)',
        value: 'iso',
      },
      once: { type: 'boolean', help: 'no second chance for a case that fails' },
      'leave-open': {
        type: 'boolean',
        help: 'one case: leave its app open where the case ends or stops, for a person to look at and use. The host the run started is not stopped (a FastSim host shows a window on a Mac), the teardown is not run, mocks stay, and there is no second try. `case close` closes it, and so does the next --leave-open',
      },
      pace: { type: 'number', help: 'wait this long after each step of the app, to follow a case by eye (default: no wait)', value: 'ms' },
      shot: {
        type: 'string',
        help: 'keep a picture of the screen each case ends on, taken before its teardown: a .png for one case, else a folder that gets <case id>.png each',
        value: 'file|dir',
      },
      'no-backend': { type: 'boolean', help: 'do not start the backend when `backend.ready` does not answer' },
      continue: { type: 'boolean', help: "keep running a case's steps after one fails (a failed setup still stops it)" },
      seen: {
        type: 'string',
        help: 'where to write <case id>.json with the screens each passing case went through, step by step, for `case coverage` and `case new` (default .lynkeus/seen)',
        value: 'dir',
      },
      report: { type: 'string', help: 'append one JSON line per case', value: 'file' },
      events: { type: 'string', help: 'keep what the app told its analytics, per case, as <dir>/<case id>/events.jsonl', value: 'dir' },
      out: { type: 'string', help: 'write the run as a directory a report can read: run.json and cases.jsonl, a line per attempt', value: 'dir' },
      'no-app-events': {
        type: 'boolean',
        help: "with --out: leave the app's own event list unread. Reading it can turn on the app's tracking debug, which may draw on the screen; frames two runs compare should not have it",
      },
      screenshots: { type: 'boolean', help: 'with --out: a frame of the screen after every step of the app (a step that fails keeps one without it)' },
      settle: {
        type: 'number',
        help: 'with --screenshots: how long the screen must stay still before a frame, in ms; 700 for frames two runs can be compared by',
        default: 150,
        value: 'ms',
      },
      'keep-frames': { type: 'string', help: 'with --screenshots: keep each passing case’s frames here, to compare a later failure with', value: 'dir' },
      'base-frames': { type: 'string', help: 'with --out: put the frame kept here of a failed step beside it', value: 'dir' },
      'frames-on-change': {
        type: 'boolean',
        help: 'with --screenshots: a step that only looks (app.see, app.wait) on an unchanged screen shares the last frame',
      },
      still: {
        type: 'number',
        help: 'with --screenshots, on a simulator or emulator: take each frame again until two in a row match, this many ms apart (a native transition the agent cannot see)',
        value: 'ms',
      },
      frames: {
        type: 'string',
        help: "with --screenshots: avif, the default and a few percent of the bytes (a simulator's or emulator's PNG is encoded again), or png, exact, only for frames two runs are compared by pixel for pixel",
        default: 'avif',
        value: 'avif|png',
      },
      video: {
        type: 'boolean',
        help: 'with --out: film each case: a host that films, a Simulator (simctl) or an emulator (screenrecord); each step says at what second it began',
      },
      traces: {
        type: 'boolean',
        help: 'listen for the backend’s OpenTelemetry traces (OTLP over HTTP) and keep, under each step, what the backend did for it; point the backend’s OTEL_EXPORTER_OTLP_ENDPOINT at http://localhost:<traces-port>',
      },
      'traces-port': { type: 'number', help: 'where --traces listens', default: 4318, value: 'port' },
      push: {
        type: 'boolean',
        help: 'with --out: upload the run to the reports service and print the report’s address; the report is made when the run starts and fills case by case. On by itself with report.push.caseRun (then --out defaults under .lynkeus/runs/push). An upload that fails changes neither the results nor the exit code',
      },
      'no-push': { type: 'boolean', help: 'do not upload this run, whatever report.push says' },
      project: { type: 'string', help: 'the project the run is filed under (default: report.project, else the app’s folder name)', value: 'name' },
      'video-fps': { type: 'number', help: 'frames per second of the film', default: 30, value: 'n' },
      'video-scale': { type: 'number', help: 'pixels per point of the film, where the host takes one (FastSim: 1 to 3, 2 unless told)', value: 'n' },
      'video-touches': { type: 'boolean', help: 'with --video: keep where each step tapped or swiped, for the report to mark it over the film' },
      flakes: { type: 'string', help: 'the ledger of how each case did across runs (default .lynkeus/flakes.json)', value: 'file' },
      prepared: { type: 'string', help: 'where `case prepare` leaves setups made ahead; a case found there skips its setup', value: 'dir' },
      jobs: { type: 'number', help: 'cases at once, each on its own host', value: 'n', default: 1 },
      ports: {
        type: 'string',
        help: 'the driver port of each job, comma-separated: where its host dials in (default: free ones, also with other runs going). With --on, one per job on each host target',
        value: 'list',
      },
      'host-command': {
        type: 'string',
        help: 'starts a fresh host for every case and stops it after; {port} is where the host dials, {job} the job, {lynkeus} this same CLI (LYNKEUS_PORT={port} {lynkeus} headless start)',
        value: 'command',
      },
      'keep-hosts': {
        type: 'boolean',
        help: 'with a headless --host-command: start each job’s host once and keep it for the job’s cases, reset between them, starting it again when it exits, its app stops answering or its heap passes --host-heap percent (a FastSim host is started for every case all the same)',
      },
      'fresh-hosts': {
        type: 'boolean',
        help: 'start a headless host for every case instead of keeping one per job and resetting it between cases (--host, --keep-hosts, --on headless): slower, but nothing the app keeps in module scope carries over to the next case',
      },
      'host-timeout': {
        type: 'number',
        help: 'how long a host the run starts may take to attach, kept or for one case (a headless host builds the app first); past it the job ends',
        default: 600000,
        value: 'ms',
      },
      'in-order': { type: 'boolean', help: 'with --jobs: take the cases in the order given, not the longest first' },
      ahead: { type: 'number', help: 'make up to this many setups ahead of their cases while others run (0: none)', value: 'n', default: 0 },
      idle: { type: 'number', help: 'with --ahead: start a setup only while this share of the CPU is idle', value: 'share', default: 0.25 },
      'dry-run': { type: 'boolean', help: 'parse and list the steps without running them' },
      brief: {
        type: 'boolean',
        help: "with --on: only the cases that did not pass, each target's count and notes cut to a line, a long one to its first clause, and a failure's first screen line (a suite on several targets)",
      },
      verbose: {
        type: 'boolean',
        help: 'a failed case with its whole screen, every request and its full error; without it the screen is cut to what a check can name, and the native values notice is one line',
      },
      left: {
        type: 'boolean',
        help: 'only the cases a stopped run (its budget ran out, or case stop) did not reach, on the targets it left them out of; when several stopped runs left some, name the files of the one to finish',
      },
      budget: {
        type: 'number',
        help: `stop the run after this many seconds, as case stop does: no case starts after it and the answer names the cases not run (over MCP ${MCP_BUDGET_S} unless given; 0: none)`,
        value: 's',
      },
      progress: {
        type: 'string',
        help: `how the run says where it is, besides <out>/${PROGRESS_FILE} (\`case status\` reads it): json, one event per line on stdout (the summary then goes to stderr); none, no live status line in a terminal`,
        value: 'json|none',
      },
    },
    needs: 'nothing',
    session: false,
    mcp: 'core',
    mcpDefaults: { budget: MCP_BUDGET_S },
    mcpOmit: [
      'progress',
      'seen',
      'report',
      'events',
      'frames-on-change',
      'traces-port',
      'video-fps',
      'video-scale',
      'flakes',
      'prepared',
      'ahead',
      'idle',
      'continue',
      'project',
    ],
    mcpDetails:
      "Runs case files (default: all in cases.dir) against the attached app, or with `host` in Node. A case that fails comes back with its screen and reason; a step stuck past its timeoutMs plus 30 s (else 180 s) fails. Progress reaches the caller at least every 20 s. For a person who wants the app in a state, not a test result: one case with `leave_open` leaves its app open where it ends (a FastSim window on a Mac; `case_close` closes it), `shot` keeps a picture of its last screen and answers its path, `pace` slows the steps to follow them; with `backend` in the config a backend that is down is started first. `on: targets` runs each case on the project's declared targets (cases.targets, or the case's own `targets:`) at once and answers one line per case per target (`brief`: only the cases that did not pass, and each target's count); a declared target not available here leaves the check incomplete and fails the run. `on: all` runs them on every target this machine has, and one not available is named and fails nothing; or name them: headless, fastsim:ios, fastsim:android, ios, android (`bundle`: the FastSim bundle, default the last under .lynkeus of the target's platform; with none, the run makes one in .lynkeus/fastsim-<platform> first, about 1-2 min, and says so). `out` + `screenshots` + `push` uploads the run and prints its address; the report fills case by case from the first. With report.push.caseRun it uploads without `push` (`no_push` skips); a failed upload is said and changes no result. For frames two runs are compared by pixel for pixel, add `frames: \"png\"`, `settle: 700` and, on a simulator or emulator, `still: 300`. `jobs` runs cases side by side, each on its own host (`ports`; `host` starts one headless host per job, `host_command` one per case); a case with `exclusive: true` in its frontmatter runs alone. With `host`, a host that dies or passes `host_heap` percent of its heap is started again before the next case. A headless host that serves several cases (`host`, or `keep_hosts` with a headless `host_command`) is reset before each case after its first and for each `app.relaunch` (mocked storage, network rules, clock, a new tree); what the app keeps at module scope survives, and such an app wants `fresh_hosts`, a host per case. On FastSim (`on: fastsim:ios`, `fastsim:android`, or a fastsim-run `host_command`) every case gets a host of its own, started in well under a second, `keep_hosts` or not: nothing carries over from the case before (storage, MMKV, navigation, module scope). `seed`, `locale`, `time_zone` and `epoch` pin the launch facts on a host the run starts (`host` or `host_command`); an attached simulator or emulator keeps its own, listed under `launch.unsupported` in run.json and warned about only when this run's own flags asked for them (guide determinism launch-facts). On FastSim and headless the answer names the native values the app read that the host does not know; `verbose` gives each a `nativeMocks` snippet to fill from the library's native code (guide troubleshooting native-values).",
    run: async (ctx) => {
      // What `why` explains next is this run's last failed case, on whichever lane.
      if (ctx.flags.push && ctx.flags['no-push']) return { text: '--push and --no-push together: pick one', code: 2 };
      ctx = withConfiguredPush(ctx);
      const ended = ctx.flags['dry-run'] ? () => undefined : noteRunStart();
      const slept = sleepWatch();
      const withSleep = <T extends Result>(result: T): T => {
        const note = slept();
        const config = ctx.config.cases ?? {};
        const notes = [namedTwice(ctx.args, config.base ?? ctx.root, config.dir), note].filter(Boolean);
        return notes.length ? { ...result, text: [result.text, ...notes].join('\n') } : result;
      };
      try {
        let backendNote: string | undefined;
        if (!ctx.flags['dry-run']) {
          const refused = misshapen(ctx);
          if (refused) return refused;
          if (!ctx.flags['no-backend']) {
            const backend = await ensureBackend(ctx.config, ctx.root, { log: ctx.err, signal: ctx.signal });
            if ('failed' in backend) return { text: backend.failed, code: 1 };
            backendNote = backend.started;
          }
        }
        const withBackend = <T extends Result>(result: T): T =>
          backendNote ? { ...result, text: [result.text, backendNote].filter(Boolean).join('\n') } : result;
        if (typeof ctx.flags.on === 'string' && !ctx.flags['dry-run']) return withSleep(withBackend(await casesOnTargets(ctx)));
        const { reports: _reports, notes: _notes, ...result } = await runSuite(ctx);
        return withSleep(withBackend(result));
      } finally {
        slept();
        ended();
      }
    },
  }),
  define({
    name: 'case close',
    group: 'runs',
    summary: 'Close the app a case run left open with --leave-open',
    details:
      'Stops the host `case run --leave-open` left running for this project (its window closes) and lets its driver port go. Says so when nothing is open: an app whose window the person closed is already gone.',
    needs: 'nothing',
    session: false,
    mcp: 'core',
    mcpDetails: 'Closes the app case_run left open with leave_open. Nothing to close is not an error.',
    run: async (ctx) => {
      const was = await closeLeftOpen(ctx.root, lockDir());
      return { text: was ? `closed the app left open by ${was.case} (port ${was.port})` : 'no app is left open here', json: { closed: was ?? null } };
    },
  }),
  define({
    name: 'case status',
    group: 'runs',
    summary: 'Where a run of cases is: how many are done, what each job is running and in which section, and the time left',
    details: `Reads ${PROGRESS_FILE}, which \`case run\` writes as it goes: in the run directory given (its --out), or the last run of this project. It works while the run goes on, from another terminal or an MCP client, and after it: a run whose process is gone without finishing says so. The time left comes from how long each case took when it last passed, else from the run's own cases. --json gives the same as an object.`,
    positionals: [{ name: 'dir', help: `the run directory (case run --out), or its ${PROGRESS_FILE}; default: the last run here` }],
    needs: 'nothing',
    session: false,
    mcp: 'core',
    mcpDetails: `Where a case run stands: cases done, what each job runs and in which section, failures so far and the time left. Give the run's out directory, or nothing for the project's last run. Call it while case_run runs (from here or from a terminal) to follow a long suite.`,
    run: async (ctx) => {
      const given = ctx.args[0];
      let file: string | undefined;
      if (given) {
        const full = path.resolve(given);
        file = fs.existsSync(full) && fs.statSync(full).isDirectory() ? path.join(full, PROGRESS_FILE) : full;
      } else {
        try {
          file = (JSON.parse(fs.readFileSync(lastRunFile(ctx.root), 'utf8')) as { progress?: string }).progress;
        } catch {
          file = undefined;
        }
      }
      if (!file || !fs.existsSync(file))
        return {
          text: given
            ? `no ${PROGRESS_FILE} at ${given}: is it a directory \`case run --out\` wrote?`
            : 'no run here yet: `case run` keeps where it is as it goes',
          code: 1,
        };
      const status = statusOf(file);
      const others = given ? [] : runsGoingOn(ctx.root).filter((f) => f !== file);
      const beside = others.map((f) => {
        const s = statusOf(f);
        return `also running: ${s.done}/${s.total} done${s.running.length ? `, now ${s.running.map((r) => r.id).join(', ')}` : ''} — ${path.relative(ctx.root, f)} (give it as dir)`;
      });
      const text = [describeStatus(status, file), ...beside].join('\n');
      return { text: status.state === 'running' ? `${text}\nto stop it: \`lynkeus case stop\` (case_stop over MCP)` : text, json: status };
    },
  }),
  define({
    name: 'case stop',
    group: 'runs',
    summary: 'Stop a case run that is going: no step starts after the current one, the hosts it started stop and its ports are let go',
    details: `Without a directory: every run of this Lynkeus (an MCP server or a session) at once, else the last run of this project, from any process. A run in another process stops when it next looks (within a second); this waits for it to say so. A run stopped this way ends with what it ran, and \`case status\` says it was stopped.`,
    positionals: [
      { name: 'dir', help: `the run directory (case run --out), or its ${PROGRESS_FILE}; default: the runs of this Lynkeus, else the last run here` },
    ],
    needs: 'nothing',
    session: false,
    mcp: 'core',
    mcpDetails:
      "Stops a case_run that is still going (one a client moved to the background, or another from a terminal): no step starts after the current one, the hosts it started stop and its port is let go. Give the run's out directory, or nothing for the runs of this server, else the project's last run.",
    run: async (ctx) => {
      const given = ctx.args[0];
      const progressOf = (dir: string) => {
        const full = path.resolve(dir);
        return fs.existsSync(full) && fs.statSync(full).isDirectory() ? path.join(full, PROGRESS_FILE) : full;
      };
      const wanted = given ? progressOf(given) : undefined;
      const here = [...active].filter((r) => !wanted || r.progress === wanted);
      if (here.length > 0) {
        for (const r of here) r.stop('stopped with case stop');
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([Promise.all(here.map((r) => r.done)), new Promise((resolve) => (timer = setTimeout(resolve, 10_000)))]);
        clearTimeout(timer);
        return here.map((r) => `stopped: ${r.label}`).join('\n');
      }
      let file = wanted;
      let stopFile: string | undefined;
      if (!file) {
        try {
          const last = JSON.parse(fs.readFileSync(lastRunFile(ctx.root), 'utf8')) as { progress?: string; stop?: string };
          file = last.progress;
          stopFile = last.stop;
        } catch {
          file = undefined;
        }
      }
      if (!file || !fs.existsSync(file))
        return { text: given ? `no ${PROGRESS_FILE} at ${given}: is it a directory \`case run --out\` wrote?` : 'no run here to stop', code: 1 };
      const before = statusOf(file);
      if (before.state !== 'running') return { text: `nothing to stop: the last run is ${describeStatus(before).split('\n')[0]}` };
      fs.writeFileSync(stopFile ?? `${file}.stop`, '');
      const until = Date.now() + 10_000;
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS));
        const now = statusOf(file);
        if (now.state !== 'running') return describeStatus(now, file);
      }
      return {
        text: `asked the run (pid ${before.pid ?? '?'}) to stop, and it has not said it did: a Lynkeus before case stop does not look for it; end that process instead`,
        code: 1,
      };
    },
  }),
  define({
    name: 'case prepare',
    group: 'runs',
    summary: 'Run the setup of cases ahead of them, so each starts at its first step',
    details:
      'For a suite that starts `case run --prepared <dir>` once per case: start this first, with the same cases in the order they will run, and leave it running. It runs every setup made only of the project fixtures and leaves what each produced in <dir>; a case that starts before its setup is ready runs its own, and this skips it. It asks the fixtures server for a lower priority (`lynkeus.ahead`), so it takes what the running cases leave of the machine.',
    positionals: [{ name: 'files', help: 'case files, in the order they will run (default: every .md under cases.dir)', rest: true }],
    flags: {
      prepared: { type: 'string', help: 'where to leave the setups (emptied first)', value: 'dir', default: '.lynkeus/prepared' },
      jobs: { type: 'number', help: 'setups made at once', value: 'n', default: 1 },
      ahead: { type: 'number', help: 'setups kept ready and not yet taken, at most', value: 'n', default: 4 },
      idle: { type: 'number', help: 'start a setup only while at least this share of the CPU is idle (0 to 1)', value: 'share', default: 0.25 },
    },
    needs: 'nothing',
    session: false,
    mcp: false,
    run: async (ctx) => {
      const config = ctx.config.cases ?? {};
      if (!config.fixtures) return { text: 'the project declares no fixtures (cases.fixtures in lynkeus.config.json): nothing to prepare', code: 1 };
      const declared = config.fixtures;
      const home = config.base ?? ctx.root;
      const files = caseFiles(ctx.args, home, config.dir);
      if (typeof files === 'string') return { text: files, code: 1 };
      const cases = files.flatMap(readCases).filter((c) => preparable(c, config));
      const probe = new Fixtures(declared, home);
      const described = await probe.describe().finally(() => probe.close());
      if (described?.down) return { text: `the fixtures server cannot serve: ${described.down}`, code: 1 };
      const store = new Ahead(path.resolve(ctx.root, String(ctx.flags.prepared ?? '.lynkeus/prepared')));
      store.clear();
      const { made, skipped } = await prepareAhead(cases, {
        base: ctx,
        config,
        store,
        open: () => new Fixtures(declared, home),
        limit: Math.max(1, Number(ctx.flags.ahead ?? 4)),
        idle: Number(ctx.flags.idle ?? 0.25),
        jobs: Number(ctx.flags.jobs ?? 1),
      });
      return { text: `${made} setups made ahead, ${skipped} cases had started first`, json: { made, skipped } };
    },
  }),
  define({
    name: 'case init',
    group: 'runs',
    summary: 'Write an example case, the reference of the format and a fixtures server to start from',
    flags: { force: { type: 'boolean', help: 'overwrite what is there' } },
    needs: 'nothing',
    session: false,
    mcp: 'core',
    run: async (ctx) => {
      const dir = path.resolve(ctx.root, ctx.config.cases?.dir ?? 'cases');
      const shown = path.relative(ctx.root, dir).split(path.sep).join('/') || '.';
      fs.mkdirSync(dir, { recursive: true });
      const notes: string[] = [];
      const write = (file: string, content: string) => {
        if (fs.existsSync(file) && !ctx.flags.force) return notes.push(`kept ${path.relative(ctx.root, file)}`);
        fs.writeFileSync(file, content);
        notes.push(`wrote ${path.relative(ctx.root, file)}`);
      };
      write(path.join(dir, 'example.md'), EXAMPLE_CASE);
      write(path.join(dir, 'README.md'), formatFor(shown));
      write(path.join(dir, 'fixtures.mjs'), FIXTURES);
      const file = configFile(ctx.root);
      // `lynkeus init` may have written `cases.targets` alone, or the person only the folder: not a cases setup to keep.
      const setUp = Object.keys(ctx.config.cases ?? {}).some((k) => !['targets', 'base', 'dir'].includes(k));
      if (setUp && !ctx.flags.force) notes.push('kept cases in lynkeus.config.json');
      else {
        const current = fs.existsSync(file) ? readJson<Record<string, unknown>>(file) : {};
        const targets = (current.cases as { targets?: unknown } | undefined)?.targets;
        writeJson(file, {
          ...current,
          cases: { ...CONFIG, dir: shown, fixtures: { command: `node ${shown}/fixtures.mjs` }, ...(targets !== undefined ? { targets } : {}) },
        });
        notes.push('added cases to lynkeus.config.json');
      }
      notes.push(`next: \`lynkeus case run ${shown}/example.md --dry-run\`, then make fixtures.mjs talk to your backend`);
      return { text: notes.join('\n'), json: { dir } };
    },
  }),
];
