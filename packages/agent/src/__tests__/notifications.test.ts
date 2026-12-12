import { describe, expect, it, jest } from '@jest/globals';
import { DeviceEventEmitter, Linking, NativeEventEmitter } from 'react-native';

import { openNotification } from '../notifications';

describe('notificationOpen', () => {
  const firebase = { library: 'firebase', emitter: 'device' as const, event: 'rnfb_messaging_notification_opened', payload: { data: { screen: 'Inbox' } } };
  const notifee = { library: 'notifee', emitter: 'device' as const, event: 'app.notifee.notification-event', payload: { type: 1 } };

  it('raises the event where a library listens, and only there', async () => {
    const heard = jest.fn();
    // As React Native Firebase subscribes: a NativeEventEmitter, which listens on the device emitter.
    const sub = new NativeEventEmitter({ addListener: () => undefined, removeListeners: () => undefined }).addListener(
      'rnfb_messaging_notification_opened',
      heard,
    );
    try {
      const answer = await openNotification({ emits: [firebase, notifee] });
      expect(answer).toEqual({ delivered: ['firebase'] });
      expect(heard).toHaveBeenCalledWith({ data: { screen: 'Inbox' } });
    } finally {
      sub.remove();
    }
  });

  it("raises an Expo module's event on the module's own emitter", async () => {
    const listeners = new Map<string, (p: unknown) => void>();
    const heard = jest.fn();
    listeners.set('onDidReceiveNotificationResponse', heard);
    const g = globalThis as { expo?: unknown };
    g.expo = {
      modules: {
        ExpoNotificationsEmitter: {
          emit: (event: string, payload: unknown) => listeners.get(event)?.(payload),
          listenerCount: (event: string) => (listeners.has(event) ? 1 : 0),
        },
      },
    };
    try {
      const answer = await openNotification({
        emits: [
          {
            library: 'expo-notifications',
            emitter: 'expo:ExpoNotificationsEmitter',
            event: 'onDidReceiveNotificationResponse',
            payload: { actionIdentifier: 'x' },
          },
        ],
      });
      expect(answer.delivered).toEqual(['expo-notifications']);
      expect(heard).toHaveBeenCalledWith({ actionIdentifier: 'x' });
    } finally {
      delete g.expo;
    }
  });

  it('skips an event of the other platform', async () => {
    const heard = jest.fn();
    const sub = DeviceEventEmitter.addListener('localNotificationReceived', heard);
    try {
      await expect(
        openNotification({ emits: [{ library: 'pn-ios', emitter: 'device', event: 'localNotificationReceived', payload: {}, platform: 'android' }] }),
      ).rejects.toThrow(/no notification listener in the app heard it/);
      expect(heard).not.toHaveBeenCalled();
    } finally {
      sub.remove();
    }
  });

  it('opens the link a notification carries, even when no library listens', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    try {
      expect(await openNotification({ emits: [notifee], url: 'myapp://inbox/1' })).toEqual({ delivered: [], opened: 'myapp://inbox/1' });
      expect(open).toHaveBeenCalledWith('myapp://inbox/1');
    } finally {
      open.mockRestore();
    }
  });
});
