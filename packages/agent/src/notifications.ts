import { DeviceEventEmitter, Linking, Platform } from 'react-native';

import type { NotificationEmit } from './protocol';

type Emitter = { emit?: (event: string, ...args: unknown[]) => void; listenerCount?: (event: string) => number };

// An Expo module is an emitter of its own (expo-modules-core's EventEmitter), found where requireNativeModule looks first.
const expoModule = (name: string): Emitter | undefined => {
  const expo = (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo;
  try {
    const found = expo?.modules?.[name];
    return found && typeof found === 'object' ? (found as Emitter) : undefined;
  } catch {
    return undefined;
  }
};

const deviceListeners = (event: string): number => {
  const count = (DeviceEventEmitter as unknown as Emitter).listenerCount;
  return typeof count === 'function' ? count.call(DeviceEventEmitter, event) : 0;
};

/**
 * A notification the person opened while the app runs, raised where each library's native side raises it: React
 * Native's device event emitter (what NativeEventEmitter subscribes to) or an Expo module's own emitter. Only an event
 * someone listens to is raised, so a library the app does not use hears nothing and is not reported as delivered.
 */
export const openNotification = async (params: { emits: NotificationEmit[]; url?: string }): Promise<{ delivered: string[]; opened?: string }> => {
  const delivered = new Set<string>();
  for (const e of params.emits ?? []) {
    if (e.platform && e.platform !== Platform.OS) continue;
    if (e.emitter === 'device') {
      if (deviceListeners(e.event) === 0) continue;
      DeviceEventEmitter.emit(e.event, e.payload);
      delivered.add(e.library);
      continue;
    }
    const module = expoModule(e.emitter.slice('expo:'.length));
    if (typeof module?.emit !== 'function') continue;
    // A module without listenerCount is an older core: raised anyway, and reported only when it says someone listened.
    const listening = typeof module.listenerCount === 'function' ? module.listenerCount(e.event) : undefined;
    if (listening === 0) continue;
    module.emit(e.event, e.payload);
    if (listening !== undefined) delivered.add(e.library);
  }
  // A link the notification carries reaches the app the way the OS hands it one.
  if (params.url) await Linking.openURL(params.url);
  if (!delivered.size && !params.url)
    throw new Error(
      `no notification listener in the app heard it: none of ${[...new Set((params.emits ?? []).map((e) => e.library))].join(', ')} has a listener now. The app subscribes to opened notifications (onNotificationOpenedApp, addNotificationResponseReceivedListener, onForegroundEvent, addEventListener('localNotification')) only once it runs that code: after a sign-in, say. A launch from a notification is app.notification with cold: true`,
    );
  return { delivered: [...delivered], ...(params.url ? { opened: params.url } : {}) };
};
