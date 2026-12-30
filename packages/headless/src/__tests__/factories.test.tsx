import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ComponentType } from 'react';
import { host } from 'lynkeus-agent';
import { render } from '@testing-library/react-native';

import { installControls } from '../mocks/controls.js';
import { biometrics, cameras, deviceInfo, imagePicker, keychain, mmkv, pickerQueue, vectorIconsNative, visionCamera } from '../mocks/factories.js';
import { reset } from '../runtime.js';

type Command = (params: unknown) => unknown;
const command = (name: string): Command => {
  const handler = host.get(name);
  if (!handler) throw new Error(`command "${name}" is not registered`);
  return handler as Command;
};

beforeAll(() => {
  installControls();
});

describe('biometrics', () => {
  type Sensor = {
    isSensorAvailable(): Promise<{ available: boolean; biometryType?: string }>;
    simplePrompt(): Promise<{ success: boolean; error?: string }>;
    createKeys(): Promise<unknown>;
    biometricKeysExist(): Promise<{ keysExist: boolean }>;
  };
  type State = { available: string | null; queue: string[]; fallback: string; prompts: number };
  let sensor: Sensor;
  const control = (params: unknown) => command('biometrics')(params) as State;

  beforeEach(() => {
    reset();
    const { default: ReactNativeBiometrics } = biometrics() as { default: new () => Sensor };
    sensor = new ReactNativeBiometrics();
  });

  it('reports FaceID by default', async () => {
    await expect(sensor.isSensorAvailable()).resolves.toEqual({ available: true, biometryType: 'FaceID' });
  });

  it('available none removes the sensor', async () => {
    control({ available: 'none' });
    await expect(sensor.isSensorAvailable()).resolves.toMatchObject({ available: false });
  });

  it('prompts answer the queued outcomes in order, then the fallback', async () => {
    control({ next: ['success', 'cancel'] });
    await expect(sensor.simplePrompt()).resolves.toEqual({ success: true });
    await expect(sensor.simplePrompt()).resolves.toEqual({ success: false, error: 'User cancellation' });
    await expect(sensor.simplePrompt()).resolves.toEqual({ success: false, error: 'Authentication failed' });
  });

  it('a single next outcome is queued like a list', async () => {
    control({ next: 'success' });
    expect(control({}).queue).toEqual(['success']);
    await expect(sensor.simplePrompt()).resolves.toEqual({ success: true });
  });

  it('the fallback can be made to succeed', async () => {
    control({ fallback: 'success' });
    await expect(sensor.simplePrompt()).resolves.toEqual({ success: true });
  });

  it('counts prompts, and a reset sets them, the queue and the fallback back', async () => {
    control({ next: ['success', 'success'], fallback: 'success' });
    await sensor.simplePrompt();
    expect(control({})).toMatchObject({ prompts: 1, queue: ['success'] });
    reset();
    expect(control({})).toMatchObject({ prompts: 0, queue: [], fallback: 'fail' });
    await expect(sensor.simplePrompt()).resolves.toMatchObject({ success: false });
  });

  it('keys exist once created and are gone after a reset', async () => {
    await expect(sensor.biometricKeysExist()).resolves.toEqual({ keysExist: false });
    await sensor.createKeys();
    await expect(sensor.biometricKeysExist()).resolves.toEqual({ keysExist: true });
    reset();
    await expect(sensor.biometricKeysExist()).resolves.toEqual({ keysExist: false });
  });
});

describe('visionCamera', () => {
  type CameraProps = { codeScanner?: unknown; isActive?: boolean; testID?: string };
  const { Camera } = visionCamera() as { Camera: ComponentType<CameraProps> };

  it('mounting a Camera registers it and unmounting removes it', async () => {
    const rendered = await render(<Camera />);
    expect(cameras).toHaveLength(1);
    await rendered.unmount();
    expect(cameras).toHaveLength(0);
  });

  it('the stub is on screen, labelled with whether the camera is active', async () => {
    const rendered = await render(<Camera isActive={false} />);
    expect(rendered.getByLabelText('camera inactive')).toBeTruthy();
    await rendered.unmount();
  });

  it('scan hands the value to the mounted camera codeScanner', async () => {
    const onCodeScanned = jest.fn();
    const rendered = await render(<Camera codeScanner={{ onCodeScanned }} />);
    const result = command('scan')({ value: 'pay:123', type: 'ean13' });
    expect(onCodeScanned).toHaveBeenCalledTimes(1);
    const [codes, frame] = onCodeScanned.mock.calls[0] as [Array<{ value: string; type: string }>, { width: number }];
    expect(codes).toHaveLength(1);
    expect(codes[0]).toMatchObject({ value: 'pay:123', type: 'ean13' });
    expect(frame.width).toBe(1080);
    expect(result).toEqual({ scanned: 'pay:123', cameras: 1 });
    await rendered.unmount();
  });

  it('scan defaults the code type to qr', async () => {
    const onCodeScanned = jest.fn();
    const rendered = await render(<Camera codeScanner={{ onCodeScanned }} />);
    command('scan')({ value: 'x' });
    expect((onCodeScanned.mock.calls[0] as [Array<{ type: string }>])[0][0]?.type).toBe('qr');
    await rendered.unmount();
  });

  it('scan with no camera mounted is refused', () => {
    expect(() => command('scan')({ value: 'x' })).toThrow(/no camera mounted.*import \{ installDefaultMocks, visionCamera \} from 'lynkeus-headless\/mocks'/);
  });

  it('scan without a value is refused', () => {
    expect(() => command('scan')({})).toThrow(/needs \{ value \}/);
  });
});

describe('imagePicker', () => {
  type Answer = { didCancel: boolean; assets: Array<{ uri?: string; fileName?: string; type?: string }> };
  const { launchImageLibrary } = imagePicker() as { launchImageLibrary: (opts: unknown, cb?: (r: Answer) => void) => Promise<Answer> };

  beforeEach(() => {
    pickerQueue.length = 0;
  });

  it('answers with the queued asset over sensible defaults', async () => {
    pickerQueue.push({ uri: 'file:///a.jpg', type: 'image/jpeg' });
    const answer = await launchImageLibrary({});
    expect(answer.didCancel).toBe(false);
    expect(answer.assets[0]).toMatchObject({ uri: 'file:///a.jpg', type: 'image/jpeg', fileName: 'headless.png' });
    expect(pickerQueue).toHaveLength(0);
  });

  it('an empty queue means the user cancelled', async () => {
    await expect(launchImageLibrary({})).resolves.toEqual({ didCancel: true, assets: [] });
  });

  it('the callback form receives the same answer', async () => {
    pickerQueue.push({ uri: 'file:///b.png' });
    const cb = jest.fn();
    const answer = await launchImageLibrary({}, cb);
    expect(cb).toHaveBeenCalledWith(answer);
  });

  it('the gallery command queues a pick', async () => {
    expect(command('gallery')({ uri: 'file:///c.png', fileName: 'c.png' })).toEqual({ queued: 1 });
    expect((await launchImageLibrary({})).assets[0]).toMatchObject({ uri: 'file:///c.png', fileName: 'c.png' });
  });

  it('the gallery command can queue a cancel', async () => {
    command('gallery')({ cancel: true });
    await expect(launchImageLibrary({})).resolves.toMatchObject({ didCancel: true });
  });

  it('the gallery command needs a uri or a cancel', () => {
    expect(() => command('gallery')({})).toThrow(/needs \{ uri \}/);
  });

  it('a reset empties the queue', () => {
    pickerQueue.push({ uri: 'file:///a.png' }, null);
    reset();
    expect(pickerQueue).toHaveLength(0);
  });
});

describe('vectorIconsNative', () => {
  type Native = {
    getImageForFont: (font: string, glyph: string, size: number, color: number) => Promise<string>;
    getImageForFontSync: (font: string, glyph: string, size: number, color: number) => string;
  };
  const native = (vectorIconsNative() as { default: Native }).default;

  it('hands back a distinct image path for each glyph, size and color, as the native module does', async () => {
    const home = native.getImageForFontSync('Ionicons', '', 40, 0xffe63946);
    expect(home).toMatch(/^file:\/\/\/.+\.png$/);
    expect(native.getImageForFontSync('Ionicons', '', 32, 0xffe63946)).not.toBe(home);
    await expect(native.getImageForFont('Ionicons', '', 40, 0xffe63946)).resolves.toBe(home);
  });
});

describe('a relaunch', () => {
  it('keeps what the app stored, as a device does, where a reset between cases empties it', async () => {
    const MMKV = (mmkv() as { MMKV: new () => { set: (k: string, v: string) => void; getString: (k: string) => string | undefined } }).MMKV;
    const vault = keychain() as { setGenericPassword: (u: string, p: string) => Promise<unknown>; getGenericPassword: () => Promise<unknown> };
    new MMKV().set('auth', 'token');
    await vault.setGenericPassword('me', 'secret');
    reset({ keepStorage: true });
    expect(new MMKV().getString('auth')).toBe('token');
    expect(await vault.getGenericPassword()).toBeTruthy();
    reset();
    expect(new MMKV().getString('auth')).toBeUndefined();
    expect(await vault.getGenericPassword()).toBeFalsy();
  });

  it('holds what the keychain command put there before the app reads it, until the reset between cases', async () => {
    type Vault = { getGenericPassword: (o?: { service?: string }) => Promise<false | { username: string; password: string }> };
    const vault = keychain() as Vault;
    expect(command('keychain')({ set: { session: 'abc', login: { username: 'ana', password: 'pw' } } })).toEqual({ services: ['login', 'session'] });
    expect(await vault.getGenericPassword({ service: 'session' })).toEqual({ username: 'session', password: 'abc' });
    expect(await vault.getGenericPassword({ service: 'login' })).toEqual({ username: 'ana', password: 'pw' });
    reset({ keepStorage: true });
    expect(await vault.getGenericPassword({ service: 'session' })).toBeTruthy();
    expect(command('keychain')({ set: { session: null } })).toEqual({ services: ['login'] });
    expect(() => command('keychain')({ set: { other: {} } })).toThrow(/needs a password/);
    reset();
    expect(await vault.getGenericPassword({ service: 'login' })).toBe(false);
  });
});

describe('react-native-device-info', () => {
  type DeviceInfo = Record<string, () => unknown>;
  const withValues = (values: Record<string, unknown> | undefined, make: () => DeviceInfo): DeviceInfo => {
    if (values) process.env.LYNKEUS_NATIVE_VALUES = JSON.stringify(values);
    try {
      return make();
    } finally {
      delete process.env.LYNKEUS_NATIVE_VALUES;
    }
  };

  it('reports a version above any server gate by default', () => {
    const info = withValues(undefined, () => deviceInfo()() as DeviceInfo);
    expect(info.getVersion!()).toBe('9.9.9');
    expect(info.getBuildNumber!()).toBe('9999');
  });

  it('answers what nativeMocks sets on RNDeviceInfo, as a device does, since nothing reads the mocked module', () => {
    const info = withValues(
      {
        'RNDeviceInfo.appVersion': { value: '3.2.3' },
        'RNDeviceInfo.buildNumber': { value: 1 },
        'RNDeviceInfo.isTablet': { value: false },
        'RNDeviceInfo.model': { ios: 'iPhone 17', android: 'Pixel 9' },
        'RNOther.appVersion': { value: '0.0.1' },
      },
      () => deviceInfo()() as DeviceInfo,
    );
    expect(info.getVersion!()).toBe('3.2.3');
    expect(info.getBuildNumber!()).toBe('1');
    expect(info.getReadableVersion!()).toBe('3.2.3.1');
    expect(info.isTablet!()).toBe(false);
    expect(info.getModel!()).toBe(require('react-native').Platform.OS === 'android' ? 'Pixel 9' : 'iPhone 17');
  });

  it('lets the entry’s deviceVersion win over nativeMocks', () => {
    const info = withValues({ 'RNDeviceInfo.appVersion': { value: '3.2.3' } }, () => deviceInfo({ version: '4.0.0' })() as DeviceInfo);
    expect(info.getVersion!()).toBe('4.0.0');
  });
});
