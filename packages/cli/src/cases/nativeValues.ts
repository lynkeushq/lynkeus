/**
 * The native values an app read that its host could not answer (`nativeValues`, see lynkeus-protocol's
 * RunNativeValue), and the `nativeMocks` that set them. The host reports them; here they are kept per run, told to
 * the person and handed to the host as configuration.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { RequestRecord, RunNativeValue } from 'lynkeus-protocol';

import { appIdsOf } from '../device/devMenu.js';

import { type NativeSpecs, readSyncMethods } from './nativeSpecs.js';

/** Whether a `nativeMocks` entry sets a constant (and not what a call answers). */
const isConstant = (entry: unknown): boolean =>
  typeof entry === 'object' && entry !== null && ['value', 'ios', 'android', 'absent'].some((key) => Object.hasOwn(entry, key));

/**
 * Whether a `nativeMocks` entry says what a call answers, without a stand-in screen (`"DeviceKit.isSplitScreen": { "result": … }`),
 * or that the call restarts the app (`"AppUpdater.restart": { "restart": true }`).
 */
const isCall = (entry: unknown): entry is { result?: unknown; callback?: unknown; sync?: unknown; restart?: unknown } =>
  typeof entry === 'object' &&
  entry !== null &&
  (Object.hasOwn(entry, 'result') || Object.hasOwn(entry, 'callback') || (entry as { restart?: unknown }).restart === true) &&
  !Object.hasOwn(entry, 'screen');

/**
 * What is wrong with the `restart` of `nativeMocks` entries: it is `true` or `false`, on a call (`Module.method`), and
 * never beside a constant's keys or a stand-in screen. Thrown, as a host given it could not apply it.
 */
export const restartProblems = (mocks: Record<string, unknown> | undefined): void => {
  for (const [key, entry] of Object.entries(mocks ?? {})) {
    if (typeof entry !== 'object' || entry === null || !Object.hasOwn(entry, 'restart')) continue;
    const { restart } = entry as { restart: unknown };
    const form = `write "${key.includes('.') ? key : `${key}.restart`}": { "restart": true }, with "result" for what the call answers`;
    if (typeof restart !== 'boolean') throw new Error(`nativeMocks ${key}: restart is true or false, not ${JSON.stringify(restart)}; ${form}`);
    if (!key.includes('.')) throw new Error(`nativeMocks ${key}: restart marks a call, named Module.method; ${form}`);
    const beside = ['value', 'ios', 'android', 'absent', 'screen'].filter((k) => Object.hasOwn(entry, k));
    if (beside.length)
      throw new Error(`nativeMocks ${key}: restart marks a call, and ${beside.join(', ')} ${beside.length === 1 ? 'is' : 'are'} not a call's; ${form}`);
  }
};

/**
 * The constants and call results of the cases config's `nativeMocks`, as JSON for the host's environment
 * (`LYNKEUS_NATIVE_VALUES`): a host reads them when it starts, before the app's first read of a native module. A call
 * result goes as `{ "result": r }`, which a FastSim host answers as a Promise, or with `"sync": true` as the value
 * itself: what the module's TurboModule spec declares under `root` (a method that returns no Promise, such as
 * an app module's isSplitScreen), unless the entry sets `sync`. `"restart": true` goes along: FastSim restarts the
 * app's JavaScript when the call is made. Undefined when there are none.
 */
export const nativeValuesEnv = (mocks: Record<string, unknown> | undefined, root?: string): string | undefined => {
  restartProblems(mocks);
  callbackProblems(mocks);
  const entries = Object.entries(mocks ?? {});
  const calls = entries.filter((pair): pair is [string, { result?: unknown; sync?: unknown; restart?: unknown }] => isCall(pair[1]));
  const unsaid = calls.filter(([, e]) => typeof e.sync !== 'boolean').map(([key]) => key.slice(0, Math.max(0, key.indexOf('.'))));
  const declared = root && unsaid.length ? readSyncMethods(root, unsaid.filter(Boolean)) : new Map<string, Set<string>>();
  // getConstants is synchronous on every module, spec or not.
  const syncOf = (key: string, e: { sync?: unknown }) =>
    typeof e.sync === 'boolean'
      ? e.sync
      : key.endsWith('.getConstants') || !!declared.get(key.slice(0, key.indexOf('.')))?.has(key.slice(key.indexOf('.') + 1));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of entries) {
    if (isConstant(entry)) out[key] = entry;
    else if (isCall(entry) && key.includes('.'))
      out[key] = {
        ...(Object.hasOwn(entry, 'result') ? { result: entry.result } : {}),
        ...(Object.hasOwn(entry, 'callback') ? { callback: entry.callback } : {}),
        ...(syncOf(key, entry) ? { sync: true } : {}),
        ...(entry.restart === true ? { restart: true } : {}),
      };
  }
  // Each constant of a getConstants entry also goes as its own entry: a FastSim kit up to 2026.12.07 applies constants
  // only by name and left the module's getConstants() and properties without them.
  for (const [key, constants] of getConstantsEntries(mocks)) {
    // As a call's answer, also when written as a value: a value would make getConstants no longer a function.
    out[key] = { result: constants, sync: true };
    const module = key.slice(0, key.indexOf('.'));
    for (const [name, value] of Object.entries(constants)) if (!Object.hasOwn(mocks ?? {}, `${module}.${name}`)) out[`${module}.${name}`] = { value };
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : undefined;
};

/** A `callback` is the list of arguments the app's callback gets, on a call. Thrown, as `restartProblems` is. */
const callbackProblems = (mocks: Record<string, unknown> | undefined): void => {
  for (const [key, entry] of Object.entries(mocks ?? {})) {
    if (typeof entry !== 'object' || entry === null || !Object.hasOwn(entry, 'callback')) continue;
    const { callback } = entry as { callback: unknown };
    const form = `write "${key.includes('.') ? key : `${key}.method`}": { "callback": [null, "…"] }`;
    if (!Array.isArray(callback))
      throw new Error(`nativeMocks ${key}: callback is the list of arguments the app's callback gets, not ${JSON.stringify(callback)}; ${form}`);
    if (!key.includes('.')) throw new Error(`nativeMocks ${key}: callback answers a call, named Module.method; ${form}`);
    const beside = ['value', 'ios', 'android', 'absent', 'screen', 'sync'].filter((k) => Object.hasOwn(entry, k));
    if (beside.length) throw new Error(`nativeMocks ${key}: callback does not go with ${beside.join(', ')}; ${form}`);
  }
};

/**
 * The `"Module.getConstants"` entries of `nativeMocks`, each with the constants it gives (its `result`, or its `value`).
 * One whose answer is not an object of constants is refused: no host could apply it, and a run that went on would test
 * the app without the values the entry was written for.
 */
export const getConstantsEntries = (mocks: Record<string, unknown> | undefined): [string, Record<string, unknown>][] =>
  Object.entries(mocks ?? {}).flatMap(([key, entry]): [string, Record<string, unknown>][] => {
    if (!key.endsWith('.getConstants') || key.indexOf('.') !== key.lastIndexOf('.') || typeof entry !== 'object' || entry === null) return [];
    if (Object.hasOwn(entry, 'absent') || Object.hasOwn(entry, 'ios') || Object.hasOwn(entry, 'android')) return [];
    const given = Object.hasOwn(entry, 'result') ? (entry as { result: unknown }).result : (entry as { value?: unknown }).value;
    if (typeof given === 'object' && given !== null && !Array.isArray(given)) return [[key, given as Record<string, unknown>]];
    const module = key.slice(0, key.indexOf('.'));
    throw new Error(
      `nativeMocks ${key}: getConstants() answers an object of the module's constants, and this entry gives ${JSON.stringify(given) ?? 'nothing'}; write { "result": { "NAME": value, … } }, or one entry per constant ("${module}.NAME": { "value": … })`,
    );
  });

const keyOf = (r: RunNativeValue) => `${r.platform}:${r.module}.${r.property ?? ''}`;

const isRead = (value: unknown): value is RunNativeValue => {
  const r = value as Partial<RunNativeValue> | null;
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.module === 'string' &&
    (r.platform === 'ios' || r.platform === 'android') &&
    (r.host === 'fastsim' || r.host === 'headless')
  );
};

/** What a host answered `nativeValues` with, without what is not a read. */
export const readsOf = (answer: unknown): RunNativeValue[] => (Array.isArray(answer) ? answer.filter(isRead) : []);

/** Every case's reads as one list: a property read in several cases once, called if any case called it. */
export const mergeNativeValues = (lists: (RunNativeValue[] | undefined)[]): RunNativeValue[] => {
  const merged = new Map<string, RunNativeValue>();
  for (const read of lists.flatMap((l) => l ?? [])) {
    const seen = merged.get(keyOf(read));
    if (!seen) merged.set(keyOf(read), { ...read });
    else {
      if (read.called) seen.called = true;
      if (read.callback) seen.callback = true;
    }
  }
  return [...merged.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
};

/** A module the config's `nativeMocks` declares absent (`{ "absent": true }`, or listing this platform): the host's undefined is the answer asked for. */
const declaredAbsent = (entry: unknown, platform: string): boolean => {
  const absent = (entry as { absent?: unknown } | null | undefined)?.absent;
  return absent === true || (Array.isArray(absent) && absent.includes(platform));
};

const HOST = { fastsim: 'Lynkeus FastSim', headless: 'headless' } as const;

/**
 * What to tell after a run: each property the app read that its host did not know, as what it read as, and the
 * `nativeMocks` to paste with the value left for the person (or an agent, from the library's native code) to fill.
 * A property FastSim answered with a function the app then called is a no-op call, not a constant: it is left out. So
 * is one the app read and never called when the module's spec declares it a method: a reference taken and not used
 * (`setFocusTo: Native.setFocusTo`) is not wrong. One the spec does not cover may be either, and is told as such.
 */
export const describeNativeValues = (
  reads: RunNativeValue[],
  options: { entry?: string; nativeMocks?: Record<string, unknown>; specs?: NativeSpecs } = {},
): string[] => {
  const entryOf = (r: RunNativeValue) => (r.property === undefined ? undefined : options.nativeMocks?.[`${r.module}.${r.property}`]);
  // FastSim answers a call nativeMocks gives through the function it hands out for the method, so its read is no news.
  // One answered too late shows as the call answering nothing, which the host's log names.
  reads = reads.filter((r) => !declaredAbsent(options.nativeMocks?.[r.module], r.platform) && !isCall(entryOf(r)));
  // A host that has a constant's mock never reports a read of it: one reported anyway was read before the mock was in place.
  const mocked = (r: RunNativeValue) => r.host === 'fastsim' && isConstant(entryOf(r));
  const early = reads.filter(mocked);
  reads = reads.filter((r) => !mocked(r));
  const late = early.length ? lateMocks(early) : [];
  const rest = describeUnanswered(reads, options);
  return [...late, ...rest];
};

/**
 * The constants a FastSim host read before the config's nativeMocks reached it. The host takes them from its
 * environment as it starts, so this is a host started without them, or an older FastSim.
 */
export const lateMocks = (reads: RunNativeValue[]): string[] => {
  const keys = [...new Set(reads.map((r) => `${r.module}.${r.property}`))];
  const platforms = [...new Set(reads.map((r) => r.platform))];
  return [
    `nativeMocks not in place when the app read them on Lynkeus FastSim (${keys.length}):`,
    ...keys.map((k) => `  • ${k}`),
    `  this FastSim did not have ${keys.length === 1 ? 'it' : 'them'} when the app read ${keys.length === 1 ? 'it' : 'them'}: a host lynkeus starts (case run, fastsim start) gets nativeMocks as it starts, before the bundle's first module runs; on an older FastSim, install the latest: ${platforms.map((p) => `\`lynkeus fastsim install --platform ${p}\``).join(', ')}`,
  ];
};

const SHOWN_READS = 12;

const describeUnanswered = (reads: RunNativeValue[], options: { entry?: string; nativeMocks?: Record<string, unknown>; specs?: NativeSpecs }): string[] => {
  const fallback = new Set(reads.filter((r) => r.readAs === 'empty').map((r) => `${r.platform}:${r.module}`));
  const answered = describeFallbacks(
    reads.filter((r) => fallback.has(`${r.platform}:${r.module}`)),
    options.entry,
  );
  const kind = (r: RunNativeValue) => (r.property === undefined ? undefined : options.specs?.get(r.module)?.get(r.property));
  // A method of the app's own module that restarts it (an updater's restart, a theme change's reload), answered with
  // nothing: the app waits for a restart that never comes and its screen stays blank. FastSim restarts it once told.
  const restarts = [
    ...new Set(
      reads
        .filter(
          (r) =>
            r.host === 'fastsim' &&
            r.called &&
            r.property !== undefined &&
            /^(restart|reload|relaunch|reboot)(App|Application|Bundle|JS|WithReason)?$/i.test(r.property),
        )
        .map((r) => `${r.module}.${r.property}`),
    ),
  ];
  const restartLines = restarts.length
    ? [
        `restarts Lynkeus FastSim did not do (${restarts.length}):`,
        ...restarts.map((key) => `  • ${key}`),
        `  your app called ${restarts.length === 1 ? 'it' : 'them'} and Lynkeus FastSim answered with nothing. If ${restarts.length === 1 ? 'it restarts' : 'they restart'} the app (its screen stays blank after it), mark ${restarts.length === 1 ? 'it' : 'them'} in nativeMocks, and FastSim starts its JavaScript over, keeping its storage:`,
        JSON.stringify({ nativeMocks: Object.fromEntries(restarts.map((key) => [key, { restart: true }])) }, null, 2)
          .split('\n')
          .map((l) => `  ${l}`)
          .join('\n'),
      ]
    : [];
  // A method that answers through a callback nobody called: the app waits, with no error to show for it.
  const waiting = [...new Set(reads.filter((r) => r.callback && r.property !== undefined).map((r) => `${r.module}.${r.property}`))].filter(
    (key) => !restarts.includes(key),
  );
  const waitingLines = waiting.length
    ? [
        `callbacks nothing answered (${waiting.length}):`,
        ...waiting.slice(0, SHOWN_READS).map((key) => `  • ${key}`),
        ...(waiting.length > SHOWN_READS ? [`  … ${waiting.length - SHOWN_READS} more`] : []),
        '  your app passed each a callback and waits for it. Say what a device answers in nativeMocks: `result` calls it with (null, result), `callback` with exactly the arguments listed:',
        JSON.stringify({ nativeMocks: { [waiting[0]!]: { callback: [null, null] } } }, null, 2)
          .split('\n')
          .map((l) => `  ${l}`)
          .join('\n'),
      ]
    : [];
  const shown = reads.filter((r) => !r.called && !fallback.has(`${r.platform}:${r.module}`) && !(r.readAs === 'function' && kind(r) === 'method'));
  if (shown.length === 0) return [...answered, ...restartLines, ...waitingLines];
  const unsure = (r: RunNativeValue) => r.readAs === 'function' && kind(r) === undefined;
  const lines = shown.map((r) => {
    const what = r.property === undefined ? `the native module ${r.module}` : `${r.module}.${r.property}`;
    const outcome =
      r.readAs === 'function'
        ? unsure(r)
          ? 'it read as a function and was never called: a constant read as true, or a method the app only took a reference to (then nothing is wrong)'
          : 'its spec declares it a constant, and it read as true (a function)'
        : r.property === undefined
          ? 'the module is not there: it read as undefined'
          : `it read as undefined${/^[A-Z][A-Z0-9_]*$/.test(r.property) ? `, a constant${VERSIONISH.test(r.property) ? ': sent on in a request header, a version reaches the backend as "undefined", which may refuse it' : ''}` : ''}`;
    return `  • your app read ${what} on ${r.platform}, which ${HOST[r.host]} does not know; ${outcome}`;
  });
  const allProperties = [...new Set(shown.filter((r) => r.property !== undefined).map((r) => `${r.module}.${r.property}`))];
  // An app with dozens of them would fill the answer: the first ones are enough to start from, the rest come next run.
  const properties = allProperties.slice(0, SHOWN_READS);
  const cut = shown.length > SHOWN_READS ? [`  … ${shown.length - SHOWN_READS} more (a run with out keeps every one in its run.json, under nativeValues)`] : [];
  const snippet =
    properties.length > 0
      ? [
          `  Set what a device answers in the cases config (\`value\` for both platforms, \`ios\` and \`android\` for one each, \`absent: true\` where the platform has none; the library's native code in node_modules says which)${shown.some(unsure) ? ', for a constant only: a method given a value stops being callable' : ''}:`,
          JSON.stringify({ nativeMocks: Object.fromEntries(properties.map((key) => [key, { value: null }])) }, null, 2)
            .split('\n')
            .map((l) => `  ${l}`)
            .join('\n'),
        ]
      : [];
  return [
    ...answered,
    `native values ${HOST[shown[0]!.host]} could not answer (${shown.length}):`,
    ...lines.slice(0, SHOWN_READS),
    ...cut,
    ...snippet,
    ...restartLines,
    ...waitingLines,
  ];
};

const list = (names: string[], max = 6) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));

/**
 * A notice as the one line a run ends with unless asked for more: its title and what it is about, from the lines in
 * full. No platform in it, so the same notice from two targets of one run is one line.
 */
export const shortNotice = (lines: string[]): string[] => {
  const out: { title: string; names: Set<string> }[] = [];
  for (const line of lines) {
    const title =
      /^(native values .+?|nativeMocks not in place .+?|answered empty by default|restarts Lynkeus FastSim did not do|callbacks nothing answered) \((\d+)/.exec(
        line,
      )?.[1];
    if (title) out.push({ title, names: new Set() });
    const name = /^ {2}• (?:your app read (?:the native module )?)?([\w$.]+)/.exec(line)?.[1];
    if (name) out.at(-1)?.names.add(name);
  }
  return out.map(({ title, names }) => {
    const note =
      /does not apply nativeMocks to Expo modules/.test(lines.join('\n')) && /guessed/.test(title)
        ? ' (this FastSim does not apply nativeMocks to them)'
        : /^nativeMocks not in place/.test(title)
          ? ' (the latest FastSim gets them as it starts: `lynkeus fastsim install`)'
          : /^restarts/.test(title)
            ? ' (a restart nativeMocks marks `restart: true` starts the app over)'
            : '';
    return `${title} (${names.size}): ${list([...names], 4)}${note}; verbose says what each read as and how to answer it`;
  });
};

/**
 * The modules headless's fallback answered, one line each, and how to answer better: never silent, and short, since an
 * agent reads it at the end of every run. A library is mocked in the headless entry; a call or a constant can also be
 * set in the cases config's `nativeMocks`.
 */
export const describeFallbacks = (reads: RunNativeValue[], entry = 'the headless entry'): string[] => {
  const modules = reads.filter((r) => r.readAs === 'empty' && r.property === undefined);
  if (modules.length === 0) return [];
  const lines = modules.map((m) => {
    const own = reads.filter((r) => r.module === m.module && r.platform === m.platform && r.property !== undefined);
    const called = own.filter((r) => r.called).map((r) => r.property!);
    const unused = own.filter((r) => !r.called).map((r) => r.property!);
    const parts = [called.length ? `called ${list(called)}` : '', unused.length ? `read, never called: ${list(unused)}` : ''].filter(Boolean);
    return `  • ${m.module} (${m.package ?? 'the app’s own code'})${parts.length ? `: ${parts.join('; ')}` : ''}`;
  });
  const packages = [...new Set(modules.map((m) => m.package).filter((p): p is string => !!p))];
  const firstCall = reads.find((r) => r.readAs === 'function' && r.called);
  return [
    `answered empty by default (${modules.length} native module${modules.length === 1 ? '' : 's'} with no mock; each method resolves undefined, which may not be what the app needs):`,
    ...lines,
    ...(packages.length
      ? [
          `  a better answer goes in ${entry}, where the app keeps its own mocks:`,
          ...packages.map((p) => `    jest.mock('${p}', () => ({ /* what the app uses, as a device answers */ }))`),
        ]
      : []),
    `  or per call in the cases config: "nativeMocks": { "${firstCall ? `${firstCall.module}.${firstCall.property}` : `${modules[0]!.module}.<method>`}": { "result": <what it resolves> } }`,
  ];
};

/**
 * The constants Lynkeus FastSim answers with a placeholder rather than the app's own (expo-application's id, name and
 * versions: `com.example.app`, `App`, `1.0.0`, `1`), set beside what the app's config says, with the `nativeMocks`
 * that give the real ones. A host reports what it could not answer, never what it guessed, so these are named from
 * the app's dependencies; none when the app does not use expo-application.
 */
export const describeGuessed = (
  app: { dependencies: string[]; ids: { ios?: string; android?: string }; name?: string; version?: string; build?: { ios?: string; android?: string } },
  nativeMocks: Record<string, unknown> = {},
  /** The host applies `nativeMocks` to Expo modules (`expo-native-mocks`); an older FastSim does not. */
  o: { hostApplies?: boolean } = {},
): string[] => {
  if (!app.dependencies.includes('expo-application')) return [];
  const pick = (ios?: string, android?: string) =>
    ios && android && ios !== android ? { ios, android } : ios || android ? { value: (ios ?? android)! } : undefined;
  const guessed: [string, string, ReturnType<typeof pick>][] = [
    ['ExpoApplication.applicationId', 'com.example.app', pick(app.ids.ios, app.ids.android)],
    ['ExpoApplication.applicationName', 'App', pick(app.name)],
    ['ExpoApplication.nativeApplicationVersion', '1.0.0', pick(app.version)],
    ['ExpoApplication.nativeBuildVersion', '1', pick(app.build?.ios, app.build?.android)],
  ];
  const real = (v: ReturnType<typeof pick>) => (v ? ('value' in v ? v.value : `${v.ios} on iOS, ${v.android} on Android`) : undefined);
  const line = ([key, placeholder, v]: (typeof guessed)[number], mocked: boolean) =>
    `  • ${key} reads ${JSON.stringify(placeholder)}${mocked ? ', though nativeMocks sets it' : real(v) ? `; the app's config says ${JSON.stringify(real(v))}` : ''}`;
  if (!o.hostApplies) {
    // A mock that changed nothing must not read as a fix: the app still shows the placeholder.
    const mocked = guessed.filter(([key]) => nativeMocks[key] !== undefined);
    return [
      `native values Lynkeus FastSim guessed (${guessed.length}): the app reads expo-application, which this FastSim answers with placeholders, and it does not apply nativeMocks to Expo modules${mocked.length ? `: the ${mocked.length} set there had no effect` : ''}`,
      ...guessed.map((g) => line(g, nativeMocks[g[0]] !== undefined)),
      "  A check of these values passes on a device or headless, not on this FastSim; a FastSim that applies nativeMocks to Expo modules reads them from the app's config and nativeMocks.",
    ];
  }
  // Such a host reads the identity from the app's config: only what neither it nor nativeMocks gives is a placeholder.
  const open = guessed.filter(([key, , v]) => v === undefined && nativeMocks[key] === undefined);
  if (open.length === 0) return [];
  return [
    `native values Lynkeus FastSim guessed (${open.length}): the app reads expo-application and its config gives none of these, so FastSim answers placeholders`,
    ...open.map((g) => line(g, false)),
    '  Give the real ones in the cases config:',
    JSON.stringify({ nativeMocks: Object.fromEntries(open.map(([key]) => [key, { value: null }])) }, null, 2)
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n'),
  ];
};

const readJsonFile = (file: string): Record<string, unknown> => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** What `describeGuessed` sets beside FastSim's placeholders: the app's dependencies, ids, name and versions from its config. */
export const appFacts = (root: string, configured?: string): Parameters<typeof describeGuessed>[0] => {
  const pkg = readJsonFile(path.join(root, 'package.json')) as { dependencies?: object; devDependencies?: object; version?: string };
  const json = readJsonFile(path.join(root, 'app.json')) as { expo?: Record<string, unknown> } & Record<string, unknown>;
  const expo = (json.expo ?? json) as { name?: unknown; version?: unknown; ios?: { buildNumber?: unknown }; android?: { versionCode?: unknown } };
  const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);
  const ios = text(expo.ios?.buildNumber);
  const android = text(expo.android?.versionCode);
  return {
    dependencies: [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})],
    ids: appIdsOf(root, configured),
    ...(text(expo.name) ? { name: text(expo.name) } : {}),
    ...((text(expo.version) ?? pkg.version) ? { version: text(expo.version) ?? pkg.version } : {}),
    ...(ios || android ? { build: { ...(ios ? { ios } : {}), ...(android ? { android } : {}) } } : {}),
  };
};

/** The statuses a backend answers when it wants a newer app: expectation failed (417) and upgrade required (426). */
const VERSION_GATE = new Set([417, 426]);
const VERSIONISH = /version|build|bundle|release/i;

/** Where libraries keep the app's version, as a host's stand-in answers it rather than the app's own build. */
const LIBRARY_VERSIONS: Record<string, string[]> = {
  'react-native-device-info': ['RNDeviceInfo.appVersion', 'RNDeviceInfo.buildNumber'],
  'expo-application': ['ExpoApplication.nativeApplicationVersion', 'ExpoApplication.nativeBuildVersion'],
};

const MODULE_REF =
  /NativeModules\.(\w+)|NativeModules\[['"](\w+)['"]\]|TurboModuleRegistry\.get(?:Enforcing)?\s*(?:<[^>]*>)?\(\s*['"](\w+)['"]|\{\s*(\w+)\s*\}\s*=\s*NativeModules(?!\s*[.[]|\w)/g;
const VERSION_CONSTANT = /\b([A-Z][A-Z0-9_]*VERSION[A-Z0-9_]*)\b/g;

/**
 * The version constants the app's own native modules hold (`NativeModules.AppUpdater` beside `BUNDLE_VERSION`), as
 * `Module.CONSTANT`: no host knows them, so they read as nothing there. From a file that names one native module and
 * such a constant; none outside a git checkout.
 */
export const ownVersionConstants = (root: string): string[] => {
  let files: string[];
  try {
    files = execFileSync('git', ['grep', '-l', '-I', '-E', 'NativeModules|TurboModuleRegistry', '--', '*.ts', '*.tsx', '*.js', '*.jsx'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .filter(Boolean)
      .slice(0, 200);
  } catch {
    return [];
  }
  const found = new Set<string>();
  for (const file of files) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    const modules = [...new Set([...text.matchAll(MODULE_REF)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]).filter((n): n is string => !!n))];
    if (modules.length !== 1) continue;
    // One the file imports is held where it comes from, by the module of that file.
    const imported = [...text.matchAll(/import\s*(?:\w+\s*,\s*)?\{([^}]*)\}/g)].map((m) => m[1]).join(',');
    for (const m of text.matchAll(VERSION_CONSTANT)) if (!new RegExp(`\\b${m[1]}\\b`).test(imported)) found.add(`${modules[0]}.${m[1]}`);
  }
  return [...found].sort();
};

/**
 * For a failed case whose requests a backend refused as from an app too old (417, 426), on a host that answers native
 * values itself (FastSim, headless): the values the app may have read its version from, which the host answered with a
 * stand-in or nothing, and the `nativeMocks` that set them. `reads` are what the host reported it could not answer;
 * `own` the app's native version constants (`ownVersionConstants`); `dependencies` the app's packages. Undefined when no
 * request was refused so, or every candidate is set in `nativeMocks` already.
 */
export const versionGateNote = (
  requests: Pick<RequestRecord, 'status' | 'method' | 'url'>[],
  o: { reads?: RunNativeValue[]; own?: string[]; dependencies?: string[]; nativeMocks?: Record<string, unknown>; host: 'fastsim' | 'headless' },
): string | undefined => {
  const gated = requests.filter((r) => r.status !== undefined && VERSION_GATE.has(r.status));
  if (!gated.length) return undefined;
  const set = (key: string) => o.nativeMocks?.[key] !== undefined;
  const unanswered = [
    ...new Set(
      (o.reads ?? [])
        .filter((r) => r.property !== undefined && !r.called && VERSIONISH.test(`${r.module}.${r.property}`))
        .map((r) => `${r.module}.${r.property}`),
    ),
  ];
  const nothing = [...new Set([...unanswered, ...(o.own ?? [])])].filter((k) => !set(k));
  const standIn = Object.entries(LIBRARY_VERSIONS)
    .filter(([pkg]) => o.dependencies?.includes(pkg))
    .flatMap(([, keys]) => keys)
    .filter((k) => !set(k));
  if (!nothing.length && !standIn.length) return undefined;
  const asked = [...new Set(gated.map((r) => `${r.status} ${r.method.toUpperCase()} ${r.url.replace(/^\w+:\/\/[^/]+/, '').split('?')[0]}`))].slice(0, 2);
  const parts = [
    ...(nothing.length ? [`${list(nothing, 4)} (no value: the host does not know ${nothing.length === 1 ? 'it' : 'them'})`] : []),
    ...(standIn.length ? [`${list(standIn, 4)} (a stand-in's guess, not your build's)`] : []),
  ];
  const mocks = JSON.stringify({
    nativeMocks: Object.fromEntries([...nothing, ...standIn].slice(0, 4).map((k) => [k, { value: '<a version the backend accepts>' }])),
  });
  const where = o.host === 'headless' ? ' (or mock the module in the headless entry)' : '';
  return `${asked.join(', ')} refused the app as too old (an "update required" gate), and ${HOST[o.host]} guessed the values the app may send as its version: ${parts.join('; ')}. Set them in the cases config${where}: ${mocks}`;
};

/**
 * Before any run: the version-like constants the app's own native modules hold, which FastSim and headless have no
 * module to answer (the backend may refuse an app whose version header reads "undefined"), with the `nativeMocks` to
 * paste. The value is left as a placeholder: only the app's native code, or the person, knows it. Undefined when there
 * are none, or `nativeMocks` sets them all.
 */
export const ownNativeConstantsNote = (root: string, nativeMocks?: Record<string, unknown>): string[] | undefined => {
  const missing = ownVersionConstants(root).filter((k) => nativeMocks?.[k] === undefined);
  if (!missing.length) return undefined;
  const shown = missing.slice(0, 6);
  return [
    `Native constants of the app's own modules (${missing.length}) that FastSim and headless do not provide, so the app reads them as undefined:`,
    ...shown.map((k) => `  ⚠ ${k}`),
    ...(missing.length > shown.length ? [`  … and ${missing.length - shown.length} more`] : []),
    '  A version the app sends on (a request header) reaches the backend as "undefined", which may refuse every request. If one is that, set it in the cases config, with the value from the native code:',
    ...JSON.stringify({ nativeMocks: Object.fromEntries(shown.map((k) => [k, { value: '<what the device answers>' }])) }, null, 2)
      .split('\n')
      .map((l) => `  ${l}`),
  ];
};
