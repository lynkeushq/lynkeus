import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { LynkeusConfig } from '../config.js';

const run = promisify(execFile);

// A wedged CoreSimulator or adb server would hold every caller (an app's attach waits on this listing) for good.
const LIST_TIMEOUT_MS = 30_000;

export type Platform = 'ios' | 'android';

export type DeviceInfo = {
  id: string;
  name: string;
  platform: Platform;
  type: 'simulator' | 'emulator' | 'physical';
  connected: boolean;
};

/** The Simulators this process last found booted, and when: a later answer of none is told against it. */
let lastBooted: { at: number; devices: DeviceInfo[] } | undefined;

/**
 * The booted iOS Simulators, as `xcrun simctl` lists them now: the one source `status`, `case run --on` and setup ask.
 * Each asks at its own moment, so a Simulator shut down between two calls is booted for the first and not the second;
 * `simulatorsLastSeen` keeps what an earlier call found, for the later one to say so.
 */
export const bootedSimulators = async (): Promise<DeviceInfo[]> => {
  // No Xcode (Linux, CI) means no simulators, not a crash: the app may be hosted headless.
  let stdout: string;
  try {
    ({ stdout } = await run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { timeout: LIST_TIMEOUT_MS }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const parsed = JSON.parse(stdout) as { devices: Record<string, { udid: string; name: string; state: string }[]> };
  const booted = Object.values(parsed.devices)
    .flat()
    .filter((d) => d.state === 'Booted')
    .map((d): DeviceInfo => ({ id: d.udid, name: d.name, platform: 'ios', type: 'simulator', connected: true }));
  if (booted.length) lastBooted = { at: Date.now(), devices: booted };
  return booted;
};

export const simulatorsLastSeen = (): { at: number; devices: DeviceInfo[] } | undefined => lastBooted;

/** Why no iOS Simulator is there, with the one an earlier call of this process found booted when there was one. */
export const noSimulatorBooted = (seen: { at: number; devices: DeviceInfo[] } | undefined): string => {
  if (!seen) return 'no iOS Simulator is booted (xcrun simctl lists none)';
  const time = new Date(seen.at).toTimeString().slice(0, 8);
  const names = seen.devices.map((d) => `${d.name} (${d.id})`).join(', ');
  return `no iOS Simulator is booted now (xcrun simctl lists none): ${names} was booted when Lynkeus asked at ${time}, and has been shut down since`;
};

/** The serials `adb devices` lists as ready, in its order; none when there is no adb to ask. */
export const parseAdbDevices = (stdout: string): DeviceInfo[] =>
  stdout
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device')
    .map(([serial]) => ({ id: serial!, name: serial!, platform: 'android', type: serial!.startsWith('emulator-') ? 'emulator' : 'physical', connected: true }));

export const androidDevices = async (): Promise<DeviceInfo[]> => {
  try {
    return parseAdbDevices((await run('adb', ['devices'], { timeout: LIST_TIMEOUT_MS })).stdout);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};

/**
 * The Android devices Lynkeus may change anything on: the one asked for (`--device`, LYNKEUS_DEVICE, the config's
 * `device`) when it is on adb, else the emulators. A phone attached over adb that nobody named is someone's own
 * device: Lynkeus leaves it alone.
 */
export const androidAllowed = (devices: DeviceInfo[], wanted?: string): DeviceInfo[] => {
  const android = devices.filter((one) => one.platform === 'android');
  const asked = wanted ? android.filter((one) => one.id === wanted || one.name === wanted) : [];
  return asked.length ? asked : android.filter((one) => one.type === 'emulator');
};

/**
 * Gives the Android devices Lynkeus may use (`androidAllowed`) the driver's port at their own localhost. A phone on USB
 * cannot reach this machine at 10.0.2.2 as the emulator can, and an emulator whose network blocks 10.0.2.2 (or an app
 * whose network security config does) reaches nothing either; `localhost` after `adb reverse` works on both, and the
 * agent tries it next. The serials it reversed; none, quietly, without adb or a device.
 */
export const reverseAndroid = async (port: number, devices?: DeviceInfo[], extra: number[] = [], wanted?: string): Promise<string[]> => {
  const list = devices ?? (await androidDevices().catch(() => []));
  const done: string[] = [];
  // One after the other: a few milliseconds each, and adb's own server takes them in turn anyway.
  for (const d of androidAllowed(list, wanted ?? process.env.LYNKEUS_DEVICE)) {
    const reversed = await run('adb', ['-s', d.id, 'reverse', `tcp:${port}`, `tcp:${port}`]).then(
      () => true,
      () => false,
    );
    for (const other of extra.filter((p) => p !== port)) await run('adb', ['-s', d.id, 'reverse', `tcp:${other}`, `tcp:${other}`]).catch(() => undefined);
    if (reversed) done.push(d.id);
  }
  return done;
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The port of a URL on this machine (`http://localhost:3000`), if it is one. */
export const localPort = (url: string | undefined): number | undefined => {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (!LOCAL_HOSTS.has(u.hostname)) return undefined;
    return Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  } catch {
    return undefined;
  }
};

/**
 * The ports an Android app reaches at its own localhost besides the driver's and Metro's: `build.android.reverse`, and
 * the port of a backend on this machine the config already names (`apiUrl`, `ci.backend.ready`).
 */
export const androidReversePorts = (config: Pick<LynkeusConfig, 'build' | 'apiUrl' | 'ci'>): number[] => [
  ...new Set(
    [...(config.build?.android?.reverse ?? []), localPort(config.apiUrl), localPort(config.ci?.backend?.ready)].filter(
      (p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 0 && p < 65536,
    ),
  ),
];

/** The Android device an app that said it runs on Android is on: the one asked for, or the first that is up. */
export const pickAndroidDevice = async (wanted?: string): Promise<DeviceInfo> => {
  const devices = await androidDevices();
  const id = wanted ?? process.env.LYNKEUS_DEVICE;
  // A name meant for a simulator (the config's `device` when both platforms are driven) is not a reason to fail here.
  const device = (id ? devices.find((d) => d.id === id) : undefined) ?? devices[0];
  if (!device) throw new Error('No Android device or emulator is up (adb devices lists none).');
  return device;
};

/** launchd lists an app as `<pid> <status> UIKitApplication:<bundle id>[…]`, with `-` for a pid once it has exited. */
export const runsInLaunchctl = (listing: string, appId: string): boolean =>
  listing.split('\n').some((line) => {
    const [pid, , label] = line.trim().split(/\s+/);
    return !!label?.startsWith(`UIKitApplication:${appId}[`) && /^\d+$/.test(pid ?? '');
  });

/** Whether the app with this id has a process on the device now: asked of the OS, false when it cannot say. */
export const runsApp = async (device: DeviceInfo, appId: string): Promise<boolean> => {
  try {
    if (device.platform === 'android') return (await run('adb', ['-s', device.id, 'shell', 'pidof', appId])).stdout.trim().length > 0;
    const { stdout } = await run('xcrun', ['simctl', 'spawn', device.id, 'launchctl', 'list'], { maxBuffer: 8 * 1024 * 1024 });
    return runsInLaunchctl(stdout, appId);
  } catch {
    return false;
  }
};

/**
 * The Simulator whose process holds `port` towards the driver: its app runs from that Simulator's folder. Undefined
 * for what is not a Simulator on this Mac, or when lsof cannot say.
 */
export const simulatorOfPeer = async (port: number | undefined, exec: typeof run = run): Promise<string | undefined> => {
  if (!port || process.platform !== 'darwin') return undefined;
  try {
    const { stdout } = await exec('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-Fpn']);
    let pid: string | undefined;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) pid = line.slice(1);
      else if (pid && line.startsWith('n') && new RegExp(`:${port}->`).test(line)) {
        const command = (await exec('ps', ['-o', 'command=', '-p', pid])).stdout;
        return /CoreSimulator\/Devices\/([0-9A-F-]{36})\//.exec(command)?.[1];
      }
    }
  } catch {
    // No lsof, or the app has gone.
  }
  return undefined;
};

const nameMatches = (device: DeviceInfo, wanted: string) => device.id === wanted || (device.platform === 'ios' && device.name.includes(wanted));

/**
 * The device an app that dialed in runs on: of the platform it said, the one where its process is (when it said its
 * id and more than one is up), the one asked for among those, else the one asked for, else the only or first one up.
 * Never a device of the other platform: an iOS Simulator booted beside the emulator the app runs on is not its device.
 */
export const appDevice = async (
  platform: Platform,
  appId: string | null | undefined,
  wanted?: string,
  probe: { list?: (platform: Platform) => Promise<DeviceInfo[]>; runs?: typeof runsApp; peer?: () => Promise<string | undefined> } = {},
): Promise<DeviceInfo> => {
  const list = probe.list ?? ((p: Platform) => (p === 'android' ? androidDevices() : bootedSimulators()));
  const runs = probe.runs ?? runsApp;
  const devices = await list(platform);
  if (devices.length === 0)
    throw new Error(platform === 'android' ? 'No Android device or emulator is up (adb devices lists none).' : 'No booted simulator. Boot one first.');
  const asked = wanted ? devices.filter((d) => nameMatches(d, wanted)) : [];
  if (devices.length === 1) return devices[0]!;
  // The app that dialed in says where it is, whatever else runs the same app (or os language relaunches
  // the other Simulator's).
  const dialed = await probe.peer?.();
  const there = devices.find((d) => d.id === dialed);
  if (there) return there;
  if (appId) {
    const running = (await Promise.all(devices.map(async (d) => ((await runs(d, appId)) ? d : undefined)))).filter((d): d is DeviceInfo => !!d);
    const pick = running.find((d) => asked.includes(d)) ?? running[0];
    if (pick) return pick;
  }
  return asked[0] ?? devices[0]!;
};

export const HEADLESS_HOST: DeviceInfo = { id: 'headless', name: 'headless host', platform: 'ios', type: 'simulator', connected: true };

export const pickAgentDevice = async (wanted?: string): Promise<DeviceInfo> => {
  const devices = await bootedSimulators();
  const id = wanted ?? process.env.LYNKEUS_DEVICE;
  const device = id ? devices.find((d) => d.id === id || d.name.includes(id)) : devices[0];
  if (!device && id) {
    // An adb serial names an Android device; which platform the app is on is only known once it dials in.
    const android = (await androidDevices()).find((d) => d.id === id);
    if (android) return android;
  }
  if (!device) {
    // A headless host dials the driver itself: nothing to boot or attach to.
    if (!id && devices.length === 0) return HEADLESS_HOST;
    throw new Error(id ? `No booted simulator matching "${id}".` : 'No booted simulator. Boot one first.');
  }
  return device;
};

/**
 * The Android permission prompt in front of the app, from the window that has the focus: the package that draws it
 * (the permission controller is its own activity, so the app reads as gone to the background). Undefined for any
 * other window, or when adb cannot say.
 */
export const permissionPromptOf = (dumpsys: string): string | undefined => {
  const pkg = focusedWindowOf(dumpsys)?.split('/')[0];
  return pkg && /permissioncontroller/i.test(pkg) ? pkg : undefined;
};

/**
 * The window that has the focus, as `package/Activity` (or the window's name when it has no activity), from
 * `dumpsys window`: what is in front of the app. The focused app's activity stands in when no window has the focus.
 */
export const focusedWindowOf = (dumpsys: string): string | undefined =>
  /mCurrentFocus=Window\{[^}]*?\su\d+\s([^\s}]+)\}/.exec(dumpsys)?.[1] ?? /mFocusedApp=ActivityRecord\{[^}]*?\su\d+\s([^\s}]+)/.exec(dumpsys)?.[1];

/** What is in front on an Android device: a permission prompt by its package, else the focused window; empty when adb cannot say. */
export const androidInFront = async (serial: string): Promise<{ prompt?: string; window?: string }> => {
  try {
    const { stdout } = await run('adb', ['-s', serial, 'shell', 'dumpsys', 'window'], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
    const prompt = permissionPromptOf(stdout);
    const window = focusedWindowOf(stdout);
    return { ...(prompt ? { prompt } : {}), ...(window ? { window } : {}) };
  } catch {
    return {};
  }
};

export const androidPermissionPrompt = async (serial: string): Promise<string | undefined> => (await androidInFront(serial)).prompt;
