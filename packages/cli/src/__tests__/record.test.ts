import assert from 'node:assert/strict';
import { test } from 'node:test';

import { simulatorArgv, simulatorCommand } from '../commands/device.js';
import { draftFlow } from '../commands/record.js';
import type { TraceEvent } from 'lynkeus-protocol';

const ev = (partial: Record<string, unknown>, seq: number): TraceEvent => ({ seq, t: seq * 100, ...partial }) as unknown as TraceEvent;

test('a recording becomes presses with what each one caused', () => {
  const flow = draftFlow([
    ev({ kind: 'route', route: 'First.Screen', path: ['First.Screen'] }, 1),
    ev({ kind: 'touch', x: 10, y: 20, testId: 'primary-button', route: 'First.Screen' }, 2),
    ev({ kind: 'request', method: 'GET', url: 'http://x/api/items', status: 200, ms: 40 }, 3),
    ev({ kind: 'route', route: 'Second.Screen', path: ['Second.Screen'] }, 4),
    ev({ kind: 'touch', x: 10, y: 20, text: 'Second option', route: 'Second.Screen' }, 5),
    ev({ kind: 'store', store: 'session', changed: { step: { from: 1, to: 2 } } }, 6),
    ev({ kind: 'touch', x: 5, y: 5, route: 'Second.Screen' }, 7),
  ]);
  assert.deepEqual(flow.steps, [
    { press: { testId: 'primary-button' } },
    { waitFor: { route: 'Second.Screen', timeoutMs: 10000 } },
    { note: 'requests: GET /api/items 200' },
    { press: { text: 'Second option' } },
    { note: 'stores changed: session.step' },
    { note: 'touch at 5,5 on Second.Screen hit nothing Lynkeus could name' },
  ]);
});

test('device subcommands map to simctl and adb', () => {
  assert.deepEqual(simulatorArgv('ios', 'UDID', 'permissions', ['grant', 'camera'], 'com.example.myapp')[0], {
    bin: 'xcrun',
    args: ['simctl', 'privacy', 'UDID', 'grant', 'camera', 'com.example.myapp'],
  });
  assert.deepEqual(simulatorArgv('ios', 'UDID', 'appearance', ['dark'])[0]!.args, ['simctl', 'ui', 'UDID', 'appearance', 'dark']);
  assert.deepEqual(simulatorArgv('ios', 'UDID', 'location', ['-34.6,-58.4'])[0]!.args, ['simctl', 'location', 'UDID', 'set', '-34.6,-58.4']);
  assert.equal(simulatorArgv('ios', 'UDID', 'language', ['de-DE'], 'com.example.myapp').length, 2);
  // Android restarts nothing for the locale it already has: stopped and launched whatever it was.
  assert.deepEqual(
    simulatorArgv('android', 'emu', 'language', ['en-US'], 'com.example.myapp').map((c) => c.args.slice(3, 5).join(' ')),
    ['am force-stop', 'cmd locale', 'monkey --pct-syskeys'],
  );
  assert.deepEqual(simulatorArgv('android', 'emu', 'permissions', ['grant', 'camera'], 'com.example.myapp')[0]!.args, [
    '-s',
    'emu',
    'shell',
    'pm',
    'grant',
    'com.example.myapp',
    'android.permission.CAMERA',
  ]);
  assert.throws(() => simulatorArgv('ios', 'UDID', 'permissions', ['grant', 'camera']), /--app/);
  // The notifications prompt: Android grants it by its own name; the iOS Simulator cannot, and says what to do.
  assert.equal(
    simulatorArgv('android', 'emu', 'permissions', ['grant', 'notifications'], 'com.example.myapp')[0]!.args.at(-1),
    'android.permission.POST_NOTIFICATIONS',
  );
  assert.throws(
    () => simulatorArgv('ios', 'UDID', 'permissions', ['grant', 'notifications'], 'com.example.myapp'),
    /cannot answer the notifications prompt beforehand.*answer it once on the Simulator/,
  );
  assert.throws(() => simulatorArgv('ios', 'UDID', 'appearance', ['blue']), /light\|dark/);
});

test('appstate on a simulator or emulator moves the app for real', () => {
  assert.deepEqual(simulatorArgv('ios', 'SIM', 'appstate', ['background']), [{ bin: 'xcrun', args: ['simctl', 'launch', 'SIM', 'com.apple.Preferences'] }]);
  assert.deepEqual(simulatorArgv('ios', 'SIM', 'appstate', ['active'], 'app.id'), [{ bin: 'xcrun', args: ['simctl', 'launch', 'SIM', 'app.id'] }]);
  assert.deepEqual(simulatorArgv('android', 'emulator-5554', 'appstate', ['background']), [
    { bin: 'adb', args: ['-s', 'emulator-5554', 'shell', 'input', 'keyevent', 'KEYCODE_HOME'] },
  ]);
  assert.throws(() => simulatorArgv('android', 'emulator-5554', 'appstate', ['inactive']), /background\|active/);
});

test('biometrics on a simulator sets whether a face or finger is enrolled', () => {
  const off = simulatorArgv('ios', 'SIM', 'biometrics', ['none']);
  assert.deepEqual(off[0]!.args, ['simctl', 'spawn', 'SIM', 'notifyutil', '-s', 'com.apple.BiometricKit.enrollmentChanged', '0']);
  assert.equal(simulatorArgv('ios', 'SIM', 'biometrics', ['FaceID'])[0]!.args.at(-1), '1');
});

test('os language on Android sets the app locale, and says so below API 33', async () => {
  assert.deepEqual(simulatorArgv('android', 'emu', 'language', ['de-DE'], 'com.example.myapp')[1]!.args, [
    '-s',
    'emu',
    'shell',
    'cmd',
    'locale',
    'set-app-locales',
    'com.example.myapp',
    '--locales',
    'de-DE',
  ]);
  const calls: string[][] = [];
  const device = (api: string) => async (_bin: string, args: string[]) => {
    calls.push(args);
    return { stdout: args.includes('getprop') ? `${api}\n` : '' };
  };
  await assert.rejects(simulatorCommand('android', 'emu', 'language', ['de-DE'], 'com.example.myapp', device('31')), /needs API 33\+.*API 31/);
  assert.equal(calls.length, 1);
  const lines = await simulatorCommand('android', 'emu', 'language', ['de-DE'], 'com.example.myapp', device('34'));
  assert.equal(lines.length, 3);
  assert.match(lines[1]!, /set-app-locales com\.example\.myapp --locales de-DE/);
});

test('a press of a button on a prompt the OS draws says the app is under it and how to answer it beforehand', async () => {
  const { driveCommands } = await import('../commands/drive.js');
  const { register } = await import('../registry.js');
  const { execute } = await import('../runtime.js');
  register(driveCommands);
  const device = {
    server: { connected: true, appState: 'inactive', hello: { platform: 'ios', native: true, commands: [] }, call: async () => null },
    screen: async () => ({ route: 'Login', path: ['Login'], elements: [], window: { w: 390, h: 844 }, commit: 1, busy: false, costMs: 1 }),
    waitFor: async () => {
      throw new Error('Timed out');
    },
    press: async () => {
      throw new Error('No element matches {"text":"No permitir"}');
    },
  };
  const base = { root: '/tmp', config: {}, attached: true, err: () => undefined, graph: () => ({}) as never, device: async () => device as never };
  const outcome = await execute(['press', '"No permitir"'], base);
  assert.match(
    outcome.error ?? outcome.text ?? '',
    /No element matches \{"text":"No permitir"\}: the app is inactive, under a prompt the OS draws[\s\S]*os permissions grant <service>/,
  );
});
