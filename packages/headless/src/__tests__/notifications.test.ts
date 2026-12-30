import { beforeAll, describe, expect, it } from '@jest/globals';
import { host } from 'lynkeus-agent';
import { Linking, NativeModules } from 'react-native';

import { installControls } from '../mocks/controls.js';
import { installNativeMocks } from '../mocks/native.js';
import { installNotifications } from '../mocks/notifications.js';
import { reset } from '../runtime.js';

type Call = () => Promise<unknown>;
const launch = (params: unknown) => (host.get('notificationLaunch') as (p: unknown) => unknown)(params);
const nativeMocks = (params: unknown) => (host.get('nativeMocks') as (p: unknown) => unknown)(params);

const MESSAGE = { messageId: 'm1', data: { screen: 'Inbox' } };

beforeAll(() => {
  installControls();
  installNativeMocks();
  installNotifications();
});

describe('notificationLaunch', () => {
  it('answers the initial-notification call of the launch it is for, once, and the launch URL', async () => {
    launch({ answers: { 'RNFBMessagingModule.getInitialNotification': { result: MESSAGE } }, url: 'myapp://inbox' });
    // The relaunch: the reset that mounts the app again keeps it.
    reset();
    // The driver puts the config's nativeMocks back after a relaunch: the launch's answers stay.
    nativeMocks({ replace: {} });
    const initial = NativeModules.RNFBMessagingModule!.getInitialNotification as Call;
    await expect(initial()).resolves.toEqual(MESSAGE);
    // The native side forgets it once read.
    await expect(initial()).resolves.toBeUndefined();
    await expect(Linking.getInitialURL()).resolves.toBe('myapp://inbox');
  });

  it('is gone on the launch after', async () => {
    launch({ answers: { 'NotifeeApiModule.getInitialNotification': { result: { notification: { id: 'n1' } } } } });
    reset();
    reset();
    await expect((NativeModules.NotifeeApiModule!.getInitialNotification as Call)()).resolves.toBeUndefined();
    await expect(Linking.getInitialURL()).resolves.toBeNull();
  });

  it('answers a synchronous call with its value', () => {
    launch({ answers: { 'ExpoNotificationsEmitter.getLastNotificationResponse': { result: { actionIdentifier: 'x' }, sync: true } } });
    reset();
    expect((NativeModules.ExpoNotificationsEmitter!.getLastNotificationResponse as () => unknown)()).toEqual({ actionIdentifier: 'x' });
  });
});
