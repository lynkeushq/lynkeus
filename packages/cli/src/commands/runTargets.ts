/** Where `status` says cases can run on this machine, where a case must pass for the project, where to write them, and which to use in CI. */
import fs from 'node:fs';
import path from 'node:path';

import { CI_TARGETS, type TargetName } from '../cases/onTargets.js';
import { androidDevices, bootedSimulators, type DeviceInfo } from '../device/devices.js';
import type { SetupCheck } from './init.js';

export type Platform = 'ios' | 'android';

/**
 * The platforms the app builds for, from its native folders; an app with neither (Expo with no prebuild) builds for
 * both.
 */
export const appPlatforms = (root: string): Platform[] => {
  const found = (['ios', 'android'] as const).filter((p) => fs.existsSync(path.join(root, p)));
  return found.length > 0 ? [...found] : ['ios', 'android'];
};

/** Whether the folder is an app's, for which a project's targets mean something. */
export const isAppFolder = (root: string): boolean => ['package.json', 'pubspec.yaml'].some((f) => fs.existsSync(path.join(root, f)));

/**
 * The `cases.targets` to propose when a project declares none: FastSim for each of the app's platforms when this
 * machine has it installed, else headless and the app's device platforms.
 */
export const proposeTargets = (o: { fastsim: readonly Platform[]; platforms: readonly Platform[]; headlessFails?: boolean }): TargetName[] =>
  o.fastsim.length > 0 ? o.platforms.map((p): TargetName => `fastsim:${p}`) : [...(o.headlessFails ? [] : (['headless'] as TargetName[])), ...o.platforms];

/**
 * Headless runs this app's cases as far as its record says: set up and passed one; set up and never passed one in
 * several tries, nor drew one of its screens; neither yet.
 */
export const headlessProven = (facts: Pick<RunFacts, 'headless' | 'headlessRecord'>): 'yes' | 'no' | 'unknown' | 'unset' =>
  !facts.headless.ok
    ? 'unset'
    : !facts.headlessRecord || facts.headlessRecord.passed > 0
      ? 'yes'
      : facts.headlessRecord.failed > 0 && !facts.headlessRecord.rendered
        ? 'no'
        : 'unknown';

/**
 * FastSim runs this app as far as its record says: a case passed on it; the last host's app never started, or cases
 * only failed there; installed and never tried. A host that starts is no proof: the app may still throw at module
 * init.
 */
export const fastsimProven = (facts: Pick<RunFacts, 'fastsim' | 'fastsimRefused' | 'fastsimRecord' | 'fastsimDied'>): 'yes' | 'no' | 'unknown' | 'unset' =>
  !facts.fastsim.length || facts.fastsimRefused
    ? 'unset'
    : !facts.fastsimRecord || facts.fastsimRecord.passed > 0
      ? 'yes'
      : facts.fastsimDied || facts.fastsimRecord.failed > 0
        ? 'no'
        : 'unknown';

/** The simulators, emulators and phones this machine has up; asking takes a fraction of a second, and none without Xcode or adb. */
export const machineTargets = async (): Promise<{ simulators: DeviceInfo[]; android: DeviceInfo[]; simulatorsError?: string }> => {
  let simulatorsError: string | undefined;
  const [simulators, android] = await Promise.all([
    bootedSimulators().catch((error: unknown): DeviceInfo[] => {
      // Not "none booted": `case run --on ios` takes a failed ask as no proof either way, and status says the same.
      simulatorsError = (error instanceof Error ? error.message : String(error)).split('\n')[0];
      return [];
    }),
    androidDevices().catch(() => []),
  ]);
  return { simulators, android, ...(simulatorsError ? { simulatorsError } : {}) };
};

export type RunFacts = {
  attached?: string;
  port: number;
  /** Undefined when the machine was not asked (`--offline`). */
  simulators?: DeviceInfo[];
  /** Why `xcrun simctl` could not say which Simulators are booted; `simulators` is then empty and proves nothing. */
  simulatorsError?: string;
  android?: (DeviceInfo & { reversed?: boolean })[];
  headless: SetupCheck;
  /** The cases headless has passed and failed on this app; undefined when not read. */
  headlessRecord?: { passed: number; failed: number; rendered?: boolean };
  fastsim: { version: string; variant: string }[];
  /** The cases FastSim has passed and failed on this app; undefined when not read (not an app's folder). */
  fastsimRecord?: { passed: number; failed: number };
  /** Why the app did not start on the last FastSim host, from its log. */
  fastsimDied?: string;
  /** Why the installed FastSim cannot start here (not enabled for the organization, no sign-in), when lynkeus.io said so. */
  fastsimRefused?: string;
  /** Installed, but whether it may start was not asked (`--offline`). */
  fastsimUnchecked?: boolean;
  /** Whether the signed-in organization has Lynkeus FastSim, as lynkeus.io said; undefined when it could not be asked. */
  fastsimEntitled?: boolean;
  /** The FastSim folder those were read from, with the variable that moved it. */
  fastsimCache?: string;
  /** What `cases.targets` says and what to propose without it; left out, status says nothing of the project's targets. */
  targets?: {
    /** The project's targets, a sentence when they name something that is not one, undefined when none are declared. */
    declared: TargetName[] | string | undefined;
    /** The app's platforms. */
    platforms: Platform[];
    /** The platforms an installed FastSim draws, and those a bundle under .lynkeus is for. */
    kits: Platform[];
    bundles: string[];
  };
};

/** Whether this machine can run on a target now, from what status found: undefined when ready, else why not. */
export const targetGap = (t: TargetName, facts: RunFacts): string | undefined => {
  const kits = facts.targets?.kits ?? [];
  if (t.startsWith('fastsim') && facts.fastsimRefused) return facts.fastsimRefused;
  // A platform with no bundle yet is still ready: the first run makes it.
  const fastsim = (p: Platform) =>
    kits.includes(p)
      ? undefined
      : `Lynkeus FastSim for ${p} not installed${facts.fastsimCache ? ` in ${facts.fastsimCache}` : ''} (\`lynkeus fastsim install --platform ${p}\`)`;
  const devices = (list: DeviceInfo[] | undefined, none: string) => (list === undefined ? 'not asked (--offline)' : list.length ? undefined : none);
  switch (t) {
    case 'headless':
      return facts.headless.ok ? undefined : `not set up${facts.headless.fix ? ` (${facts.headless.fix})` : ''}`;
    case 'fastsim:ios':
      return fastsim('ios');
    case 'fastsim:android':
      return fastsim('android');
    case 'fastsim':
      return kits.length ? undefined : `Lynkeus FastSim not installed${facts.fastsimCache ? ` in ${facts.fastsimCache}` : ''}`;
    case 'ios':
      return facts.simulatorsError
        ? `whether an iOS Simulator is booted is not known (xcrun simctl failed: ${facts.simulatorsError})`
        : devices(facts.simulators, 'no iOS Simulator booted with the app');
    case 'android':
      return devices(facts.android, 'no Android emulator or phone with the app');
    case 'simulator':
      return facts.simulators === undefined && facts.android === undefined
        ? 'not asked (--offline)'
        : facts.simulators?.length || facts.android?.length
          ? undefined
          : 'no Simulator, emulator or phone up';
  }
};

const json = (targets: readonly string[]) => JSON.stringify(targets);

/** The lines status gives the project's targets: each declared one and whether it runs here, or the value to propose. */
const declaredChecks = (facts: RunFacts): SetupCheck[] => {
  const t = facts.targets;
  if (!t) return [];
  const group = 'targets' as const;
  if (typeof t.declared === 'string') return [{ what: t.declared, ok: false, group, fix: 'fix cases.targets in lynkeus.config.json' }];
  if (!t.declared) {
    const proposed = proposeTargets({
      fastsim: facts.fastsimRefused || fastsimProven(facts) === 'no' ? [] : t.kits,
      platforms: t.platforms,
      headlessFails: headlessProven(facts) === 'no',
    });
    return [
      {
        what: 'cases.targets: none declared, so nothing says where a case must pass',
        ok: false,
        optional: true,
        group,
        fix: `propose ${json(proposed)} (from this machine and the app's platforms) to the person and, once they confirm, set "cases": { "targets": ${json(proposed)} } in lynkeus.config.json`,
      },
    ];
  }
  return t.declared.map((target) => {
    const gap = targetGap(target, facts);
    if (gap) return { what: `${target}: not available here`, ok: false, group, fix: gap };
    const unbundled = (target === 'fastsim:ios' || target === 'fastsim:android') && !t.bundles.includes(target.slice(8));
    return {
      what: `${target}: available here${unbundled ? `, and the first run makes its bundle in .lynkeus/fastsim-${target.slice(8)} (about 1-2 min)` : ''}`,
      ok: true,
      group,
    };
  });
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const kitsOf = (facts: RunFacts): string =>
  `${facts.fastsim.map((h) => `${h.version}, ${h.variant}`).join('; ')}${facts.fastsimCache ? `, in ${facts.fastsimCache}` : ''}${facts.fastsimUnchecked ? '; whether it may start was not checked (--offline)' : ''}`;

export const runTargets = (facts: RunFacts): { checks: SetupCheck[]; declared: SetupCheck[]; advice: string } => {
  const group = 'runs-on' as const;
  const checks: SetupCheck[] = [];
  if (facts.simulators)
    checks.push(
      facts.simulators.length
        ? { what: `iOS Simulator: ${facts.simulators.map((d) => `${d.name} (booted, ${d.id})`).join(', ')}`, ok: true, group }
        : facts.simulatorsError
          ? {
              what: `iOS Simulator: not known (xcrun simctl failed: ${facts.simulatorsError})`,
              ok: false,
              optional: true,
              group,
              fix: 'run `xcrun simctl list devices booted` to see why',
            }
          : { what: 'iOS Simulator: none booted', ok: false, optional: true, group, fix: 'boot one and open a development build of the app on it' },
    );
  if (facts.android) {
    const emulators = facts.android.filter((d) => d.type === 'emulator');
    const phones = facts.android.filter((d) => d.type === 'physical');
    const listed = (list: (DeviceInfo & { reversed?: boolean })[]) =>
      list.map((d) => `${d.name}${d.reversed ? ` (adb reverse tcp:${facts.port} done)` : ''}`).join(', ');
    checks.push(
      emulators.length
        ? { what: `Android emulator: ${listed(emulators)}`, ok: true, group }
        : { what: 'Android emulator: none running', ok: false, optional: true, group, fix: 'start one and open a development build of the app on it' },
    );
    // A phone nobody named is left alone (no adb reverse, no app opened on it): naming it is what puts it to use.
    const untouched = phones.filter((d) => !d.reversed);
    if (phones.length)
      checks.push({
        what: `${plural(phones.length, 'phone')} on adb: ${listed(phones)}`,
        ok: untouched.length === 0,
        optional: true,
        group,
        ...(untouched.length
          ? {
              fix: `Lynkeus does not touch a phone it was not asked to use: to run on ${untouched.map((d) => d.id).join(' or ')}, set "device" in lynkeus.config.json (or LYNKEUS_DEVICE, or --device) to its serial`,
            }
          : {}),
      });
  }
  const proven = headlessProven(facts);
  const record = facts.headlessRecord;
  checks.push(
    !facts.headless.ok
      ? { ...facts.headless, what: 'headless, in Node with no simulator: not set up', optional: true, group }
      : proven === 'yes'
        ? { ...facts.headless, what: `headless, in Node with no simulator: ready${record?.passed ? ', and cases passed on it' : ''}`, optional: true, group }
        : proven === 'no'
          ? {
              what: `headless, in Node with no simulator: set up, and no case has passed on it (${record!.failed} failed): it may not render this app`,
              ok: false,
              optional: true,
              group,
              fix: '`lynkeus headless doctor` says which native module it lacks; a Simulator or emulator runs the app as it is',
            }
          : record?.rendered
            ? {
                what: `headless, in Node with no simulator: set up, and it drew this app's screen; no case has passed on it yet${record.failed ? ` (${record.failed} failed)` : ''}`,
                ok: false,
                optional: true,
                group,
                fix: 'pass one case there (`case run --host <case>`) before writing on it',
              }
            : {
                what: 'headless, in Node with no simulator: set up, not yet seen running this app',
                ok: false,
                optional: true,
                group,
                fix: 'run one case there (`case run --host <case>`) before writing on it: a host that starts may still render nothing of an app whose native modules it lacks',
              },
  );
  checks.push(
    facts.fastsim.length && facts.fastsimRefused
      ? {
          what: 'Lynkeus FastSim: installed, but it cannot start',
          ok: false,
          optional: true,
          group,
          fix: `${facts.fastsimRefused}; headless and a Simulator or emulator cover the same cases`,
        }
      : facts.fastsim.length && fastsimProven(facts) === 'no'
        ? {
            what: `Lynkeus FastSim: ${kitsOf(facts)}; ${facts.fastsimDied ? `this app did not start on its last host: ${facts.fastsimDied}` : `no case has passed on it (${facts.fastsimRecord!.failed} failed)`}`,
            ok: false,
            optional: true,
            group,
            fix: facts.fastsimDied
              ? 'what the app called that FastSim lacks is what to report to Lynkeus; a Simulator or emulator runs the app as it is'
              : 'run one case on it with `case run --on fastsim:<platform> <case>` and read why; a Simulator or emulator runs the app as it is',
          }
        : facts.fastsim.length && fastsimProven(facts) === 'unknown'
          ? {
              what: `Lynkeus FastSim: ${kitsOf(facts)}; installed, not yet seen running this app`,
              ok: false,
              optional: true,
              group,
              fix: 'run one case there (`case run --on fastsim:<platform> <case>`) before writing on it: FastSim may start and still not start an app whose native modules it lacks',
            }
          : facts.fastsim.length
            ? {
                what: `Lynkeus FastSim: ${kitsOf(facts)}${facts.fastsimRecord?.passed ? ', and cases passed on it' : ''}`,
                ok: true,
                group,
              }
            : facts.fastsimUnchecked && facts.fastsimEntitled === undefined
              ? {
                  what: `Lynkeus FastSim: not installed${facts.fastsimCache ? ` in ${facts.fastsimCache}` : ''}`,
                  ok: false,
                  optional: true,
                  group,
                  fix: '`lynkeus fastsim install --platform ios|android` when your organization has Lynkeus FastSim enabled (to ask for it, write to admin@lynkeus.io); headless and a Simulator or emulator cover the same cases',
                }
              : facts.fastsimEntitled === true
                ? {
                    what: `Lynkeus FastSim: not installed${facts.fastsimCache ? ` in ${facts.fastsimCache}` : ''}; your organization has it`,
                    ok: false,
                    optional: true,
                    group,
                    fix: '`lynkeus fastsim install --platform ios|android`',
                  }
                : facts.fastsimEntitled === false
                  ? {
                      what: 'Lynkeus FastSim: your organization does not have it enabled',
                      ok: false,
                      optional: true,
                      group,
                      fix: 'to ask for it, write to admin@lynkeus.io; headless and a Simulator or emulator cover the same cases',
                    }
                  : {
                      what: `Lynkeus FastSim: not installed${facts.fastsimCache ? ` in ${facts.fastsimCache}` : ''}; whether your organization has it is not known here`,
                      ok: false,
                      optional: true,
                      group,
                      fix: '`lynkeus login` (the person, in a terminal) lets status ask lynkeus.io; with Lynkeus FastSim enabled, `lynkeus fastsim install --platform ios|android` (to ask for it, write to admin@lynkeus.io); headless and a Simulator or emulator cover the same cases',
                    },
  );
  const device = facts.simulators?.[0]?.name ?? facts.android?.[0]?.name;
  // Write where a run is cheapest and has no system prompts or browsers to wander into; a device when the case needs
  // one. FastSim only where it can start and the project's targets, when it declared them, include it.
  const named = Array.isArray(facts.targets?.declared) ? facts.targets.declared : undefined;
  const fastsimSays = fastsimProven(facts);
  const usable = fastsimSays !== 'unset' && fastsimSays !== 'no' && (!named || named.some((t) => t.startsWith('fastsim')));
  const write = usable
    ? fastsimSays === 'unknown'
      ? 'FastSim once one case passes there (`case run --on fastsim:<platform> <case>`)'
      : 'FastSim'
    : proven === 'yes'
      ? 'headless (`case run --host`)'
      : facts.attached
        ? `the attached app (${facts.attached})`
        : device
          ? `a development build on ${device}`
          : proven === 'unknown'
            ? 'headless once one case passes there (`case run --host <case>`), else a development build on a Simulator or emulator'
            : 'a development build on a Simulator or emulator, or headless after `lynkeus headless init`';
  const declared = Array.isArray(facts.targets?.declared) ? facts.targets.declared : undefined;
  const inCi = declared?.filter((t) => CI_TARGETS.includes(t));
  const ci = inCi?.length
    ? `\`lynkeus ci\` runs the declared ${inCi.join(', ')}${inCi.length < declared!.length ? ` (${declared!.filter((t) => !inCi.includes(t)).join(', ')} need a device)` : ''}`
    : usable
      ? 'FastSim hosts side by side (`case run --jobs <n> --host-command`, see its README)'
      : proven === 'no'
        ? 'nothing yet: no case has passed on headless for this app, and devices are not in CI'
        : `headless (\`case run --host\`, no simulator and no build${facts.headless.ok ? '' : ', after `lynkeus headless init`'})`;
  const done = declared
    ? `a case is done when \`case run --on targets\` passes on the project's targets (${declared.join(', ')})`
    : facts.targets
      ? `a case is done when it passes on the project's targets, and none are declared: ask the person which matter (proposed: ${json(proposeTargets({ fastsim: facts.fastsimRefused || fastsimProven(facts) === 'no' ? [] : facts.targets.kits, platforms: facts.targets.platforms, headlessFails: headlessProven(facts) === 'no' }))}), set cases.targets, then check with \`case run --on targets\``
      : 'a case is done when `case run --on targets` passes on the targets the project declared (cases.targets)';
  return { checks, declared: declaredChecks(facts), advice: `write cases on ${write}; ${done}; in CI: ${ci}` };
};
