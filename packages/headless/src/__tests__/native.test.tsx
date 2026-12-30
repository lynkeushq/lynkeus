import { beforeAll, describe, expect, it } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { host } from 'lynkeus-agent';
import { createElement } from 'react';
import { NativeModules } from 'react-native';

import { installNativeMocks, NativeMockScreen } from '../mocks/native.js';
import { installNativeValues } from '../mocks/nativeValues.js';
import { reset } from '../runtime.js';

type Launch = () => Promise<unknown>;
const nativeMocks = (params: unknown) => (host.get('nativeMocks') as (p: unknown) => unknown)(params);

const SUMSUB = {
  screen: {
    title: 'Sumsub',
    subtitle: 'Identity verification',
    buttons: { Submit: { success: true, status: 'Pending' }, Close: { success: false, status: 'Incomplete' } },
  },
};

beforeAll(() => {
  installNativeMocks();
  installNativeValues();
});

describe('nativeMocks', () => {
  it('has no stand-in an app did not ask for', () => {
    expect(NativeModules.SNSMobileSDKModule).toBeUndefined();
  });

  it('calls the callback a method in callback style was passed', async () => {
    nativeMocks({ replace: { 'CallbackFiles.stat': { result: { size: 1 } }, 'CallbackFiles.exists': { callback: [true, false] } } });
    const files = NativeModules.CallbackFiles as Record<string, (...args: unknown[]) => unknown>;
    const got = (method: string, ...before: unknown[]) => new Promise((resolve) => files[method]!(...before, (...args: unknown[]) => resolve(args)));
    await expect(got('stat', '/a')).resolves.toEqual([null, { size: 1 }]);
    await expect(got('stat', '/a', () => undefined)).resolves.toEqual([{ size: 1 }]);
    await expect(got('exists', '/a')).resolves.toEqual([true, false]);
  });

  it('stands in for a configured SDK with a page whose buttons answer the launch', async () => {
    nativeMocks({ replace: { 'SNSMobileSDKModule.launch': SUMSUB } });
    await render(createElement(NativeMockScreen));
    let launched: Promise<unknown> | undefined;
    await act(async () => {
      launched = (NativeModules.SNSMobileSDKModule!.launch as Launch)();
    });
    expect(screen.getByText('Sumsub')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId('native-mock-submit'));
    });
    await expect(launched).resolves.toEqual({ success: true, status: 'Pending' });
    expect(screen.queryByTestId('native-mock')).toBeNull();
  });

  it('answers a configured result at once', async () => {
    nativeMocks({ set: { 'SNSMobileSDKModule.launch': { result: { success: false, status: 'Failed' } } } });
    await expect((NativeModules.SNSMobileSDKModule!.launch as Launch)()).resolves.toEqual({ success: false, status: 'Failed' });
    reset();
  });

  it('answers a library that asks TurboModuleRegistry for the module, as react-native-config does', () => {
    nativeMocks({ set: { 'RNCConfigModule.getConfig': { result: { config: { ENV: 'dev' } }, sync: true } } });
    const { TurboModuleRegistry } = require('react-native') as { TurboModuleRegistry: { get: (n: string) => { getConfig: () => { config: object } } | null } };
    expect(TurboModuleRegistry.get('RNCConfigModule')?.getConfig().config).toEqual({ ENV: 'dev' });
    reset();
  });
});
