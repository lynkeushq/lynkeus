import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type { Platform } from '../device/devices.js';
import { iosLanguageArgs, iosLaunchArgv, keepLaunchArgs } from '../device/launchArgs.js';

const run = promisify(execFile);

/** `optional`: a failure is the desired end state too (terminating an app that is not running). */
type Invocation = { bin: string; args: string[]; optional?: boolean };

const IOS_SERVICES = new Set([
  'all',
  'calendar',
  'contacts-limited',
  'contacts',
  'location',
  'location-always',
  'photos-add',
  'photos',
  'media-library',
  'microphone',
  'motion',
  'reminders',
  'siri',
  'camera',
]);

// The names the iOS services go by, as Android's runtime permissions: `os permissions grant notifications` on either.
const ANDROID_PERMISSIONS: Record<string, string> = {
  notifications: 'POST_NOTIFICATIONS',
  location: 'ACCESS_FINE_LOCATION',
  photos: 'READ_MEDIA_IMAGES',
  contacts: 'READ_CONTACTS',
  microphone: 'RECORD_AUDIO',
  calendar: 'READ_CALENDAR',
};

export const simulatorArgv = (platform: Platform, deviceId: string, sub: string, args: string[], appId?: string): Invocation[] => {
  const needApp = (): string => {
    if (!appId) throw new Error(`os ${sub} needs the app’s id: pass app (--app <id>), or set app in lynkeus.config.json`);
    return appId;
  };
  if (platform === 'ios') {
    switch (sub) {
      case 'permissions': {
        const [action, service] = args;
        if (!action || !['grant', 'revoke', 'reset'].includes(action)) throw new Error('lynkeus os permissions grant|revoke|reset <service> --app <bundleId>');
        if (service === 'notifications')
          throw new Error(
            'the iOS Simulator cannot answer the notifications prompt beforehand (simctl privacy has no such service): answer it once on the Simulator ("Allow" or "Don\'t Allow", in its language); the answer is kept until the app is erased',
          );
        if (!service || !IOS_SERVICES.has(service)) throw new Error(`service must be one of ${[...IOS_SERVICES].join(', ')}`);
        return [{ bin: 'xcrun', args: ['simctl', 'privacy', deviceId, action, service, needApp()] }];
      }
      case 'push': {
        const [payload] = args;
        if (!payload) throw new Error("lynkeus os push '<json>' | <file.json> --app <bundleId>");
        let file = payload;
        if (!fs.existsSync(payload)) {
          file = path.join(os.tmpdir(), `lynkeus-push-${Date.now()}.json`);
          // simctl wants an APNS payload: wrap a bare notification under "aps".
          const parsed = JSON.parse(payload) as Record<string, unknown>;
          fs.writeFileSync(file, JSON.stringify('aps' in parsed ? parsed : { aps: parsed }));
        }
        return [{ bin: 'xcrun', args: ['simctl', 'push', deviceId, needApp(), file] }];
      }
      case 'appearance': {
        const [mode] = args;
        if (mode !== 'light' && mode !== 'dark') throw new Error('lynkeus os appearance light|dark');
        return [{ bin: 'xcrun', args: ['simctl', 'ui', deviceId, 'appearance', mode] }];
      }
      case 'location': {
        const [where] = args;
        if (where === 'clear') return [{ bin: 'xcrun', args: ['simctl', 'location', deviceId, 'clear'] }];
        if (!where || !/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(where)) throw new Error('lynkeus os location <lat>,<lon> | clear');
        return [{ bin: 'xcrun', args: ['simctl', 'location', deviceId, 'set', where] }];
      }
      case 'language': {
        // No system-wide switch on a booted simulator: relaunch the app with the
        // launch arguments iOS reads for its locale.
        const [tag] = args;
        if (!tag) throw new Error('lynkeus os language <bcp47, e.g. de-DE> --app <bundleId>');
        const app = needApp();
        return [
          { bin: 'xcrun', args: ['simctl', 'terminate', deviceId, app], optional: true },
          { bin: 'xcrun', args: ['simctl', 'launch', deviceId, app, ...iosLanguageArgs(tag)] },
        ];
      }
      case 'biometrics': {
        // The simulator's Face ID / Touch ID enrollment, as Features ▸ Face ID ▸ Enrolled toggles it; which of the two
        // the device has is its model's.
        const [available] = args;
        if (!available) throw new Error('lynkeus os biometrics --available FaceID|TouchID|none on a simulator');
        const enrolled = available === 'none' ? '0' : '1';
        return [
          { bin: 'xcrun', args: ['simctl', 'spawn', deviceId, 'notifyutil', '-s', 'com.apple.BiometricKit.enrollmentChanged', enrolled] },
          { bin: 'xcrun', args: ['simctl', 'spawn', deviceId, 'notifyutil', '-p', 'com.apple.BiometricKit.enrollmentChanged'] },
        ];
      }
      case 'appstate': {
        // Another app in front puts this one in the background; launching it again brings it back as it was.
        const [state] = args;
        if (state === 'background') return [{ bin: 'xcrun', args: ['simctl', 'launch', deviceId, 'com.apple.Preferences'] }];
        // An app that is not running any more starts as Lynkeus last launched it (in the language `os language` set).
        if (state === 'active') return [{ bin: 'xcrun', args: iosLaunchArgv(deviceId, needApp(), false) }];
        throw new Error('lynkeus os appstate background|active on a simulator');
      }
      default:
        throw new Error(`unknown os subcommand "${sub}"; one of permissions, push, appearance, location, language, appstate`);
    }
  }
  const adb = (a: string[]): Invocation => ({ bin: 'adb', args: ['-s', deviceId, ...a] });
  switch (sub) {
    case 'permissions': {
      const [action, service] = args;
      if (!action || !['grant', 'revoke'].includes(action) || !service)
        throw new Error('lynkeus os permissions grant|revoke <android.permission.X> --app <applicationId>');
      return [
        adb([
          'shell',
          'pm',
          action,
          needApp(),
          service.includes('.') ? service : `android.permission.${ANDROID_PERMISSIONS[service] ?? service.toUpperCase()}`,
        ]),
      ];
    }
    case 'appearance': {
      const [mode] = args;
      if (mode !== 'light' && mode !== 'dark') throw new Error('lynkeus os appearance light|dark');
      return [adb(['shell', 'cmd', 'uimode', 'night', mode === 'dark' ? 'yes' : 'no'])];
    }
    case 'location': {
      const [where] = args;
      if (!where || !/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(where)) throw new Error('lynkeus os location <lat>,<lon>');
      const [lat, lon] = where.split(',');
      return [adb(['emu', 'geo', 'fix', lon!, lat!])];
    }
    case 'language': {
      const [tag] = args;
      if (!tag) throw new Error('lynkeus os language <bcp47, e.g. de-DE> --app <applicationId>');
      // The app's own locale (API 33+), the system language stays. Android restarts nothing when the locale is already
      // that one, so the app is stopped and launched, as on iOS (the same PID after `os language` means it never restarted).
      const app = needApp();
      return [
        adb(['shell', 'am', 'force-stop', app]),
        adb(['shell', 'cmd', 'locale', 'set-app-locales', app, '--locales', tag]),
        adb(['shell', 'monkey', '--pct-syskeys', '0', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1']),
      ];
    }
    case 'appstate': {
      // Home sends the app to the background; its launcher intent brings the same task back, not a new one.
      const [state] = args;
      if (state === 'background') return [adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])];
      if (state === 'active') return [adb(['shell', 'monkey', '--pct-syskeys', '0', '-p', needApp(), '-c', 'android.intent.category.LAUNCHER', '1'])];
      throw new Error('lynkeus os appstate background|active on an emulator or a phone');
    }
    default:
      throw new Error(`"${sub}" is not available on Android through Lynkeus; permissions, appearance, location, language and appstate are`);
  }
};

export const MIN_APP_LOCALE_API = 33;

type Runner = (bin: string, args: string[]) => Promise<{ stdout: string }>;

export const simulatorCommand = async (
  platform: Platform,
  deviceId: string,
  sub: string,
  args: string[],
  appId?: string,
  exec: Runner = run,
): Promise<string[]> => {
  const argv = simulatorArgv(platform, deviceId, sub, args, appId);
  if (platform === 'android' && sub === 'language') {
    const level = await exec('adb', ['-s', deviceId, 'shell', 'getprop', 'ro.build.version.sdk']).then(
      ({ stdout }) => Number.parseInt(stdout.trim(), 10),
      () => Number.NaN,
    );
    if (!(level >= MIN_APP_LOCALE_API)) {
      throw new Error(
        `os language on Android sets the app's own locale with \`cmd locale set-app-locales\`, which needs API ${MIN_APP_LOCALE_API}+; ${deviceId} ${Number.isNaN(level) ? 'did not report its API level' : `is on API ${level}`}.`,
      );
    }
  }
  const ran = await runAll(argv, exec);
  if (platform === 'ios' && sub === 'language' && args[0] && appId) keepLaunchArgs(deviceId, appId, iosLanguageArgs(args[0]));
  return ran;
};

const runAll = async (argv: Invocation[], exec: Runner): Promise<string[]> => {
  const out: string[] = [];
  for (const c of argv) {
    try {
      const { stdout } = await exec(c.bin, c.args);
      // `monkey` only launches here; what it prints is its own debugging.
      out.push(`${c.bin} ${c.args.join(' ')}${stdout.trim() && !c.args.includes('monkey') ? `\n${stdout.trim()}` : ''}`);
    } catch (error) {
      if (c.optional) continue;
      throw new Error(`${c.bin} ${c.args.join(' ')} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return out;
};
