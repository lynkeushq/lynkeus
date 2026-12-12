/**
 * A push notification a person opens, and what each notification library an app may use hands its JavaScript when
 * that happens: the event its native side raises while the app runs (a warm open), and what its "initial
 * notification" call answers when the tap launched the app (a cold open). The shapes are the ones the libraries'
 * native code builds, so the app's own listeners and parsers run as they do on a phone.
 */

/** A notification as a case writes it (`app.notification`). */
export type PushOpen = {
  title?: string;
  body?: string;
  /** The payload's custom keys: what the app's handler reads to decide where to go. */
  data?: Record<string, unknown>;
  /** A link the notification carries, opened as the OS hands a link to the app. */
  url?: string;
  /** The notification's id; one is made up when absent. */
  id?: string;
};

/**
 * An event raised inside the app for a warm open: on React Native's device event emitter (what NativeEventEmitter
 * listens to), or on an Expo module's own emitter (`expo:<Module>`). `platform` limits it to the one its library runs on.
 */
export type NotificationEmit = {
  library: string;
  emitter: 'device' | `expo:${string}`;
  event: string;
  payload: unknown;
  platform?: 'ios' | 'android';
};

/** What a native method answers when the app was launched from the notification: its value (`sync`) or a Promise of it. */
export type NotificationAnswer = { result: unknown; sync?: boolean };

/** What a host keeps for the next launch of the app: the answers by `Module.method`, and the launch URL. */
export type NotificationLaunch = { answers: Record<string, NotificationAnswer>; url?: string };

/** The libraries `app.notification` speaks to, by package name. */
export const NOTIFICATION_LIBRARIES = [
  '@react-native-firebase/messaging',
  '@notifee/react-native',
  'expo-notifications',
  '@react-native-community/push-notification-ios',
] as const;

const EXPO_DEFAULT_ACTION = 'expo.modules.notifications.actions.DEFAULT';
const IOS_DEFAULT_ACTION = 'com.apple.UNNotificationDefaultActionIdentifier';

const idOf = (n: PushOpen, now: number): string => n.id ?? `lynkeus-${now.toString(36)}`;

// FCM carries its data as a map of strings: a number or an object a case writes arrives as its text.
const fcmData = (data: Record<string, unknown> = {}): Record<string, string> =>
  Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));

const firebaseMessage = (n: PushOpen, now: number) => ({
  messageId: idOf(n, now),
  data: fcmData(n.data),
  ...(n.title !== undefined || n.body !== undefined
    ? { notification: { ...(n.title !== undefined ? { title: n.title } : {}), ...(n.body !== undefined ? { body: n.body } : {}) } }
    : {}),
  sentTime: now,
  ttl: 0,
});

const notifeeNotification = (n: PushOpen, now: number) => ({
  id: idOf(n, now),
  ...(n.title !== undefined ? { title: n.title } : {}),
  ...(n.body !== undefined ? { body: n.body } : {}),
  data: n.data ?? {},
});

const expoResponse = (n: PushOpen, now: number) => ({
  notification: {
    date: now,
    request: {
      identifier: idOf(n, now),
      content: { title: n.title ?? null, subtitle: null, body: n.body ?? null, data: n.data ?? {}, sound: null, badge: null },
      trigger: { type: 'push' },
    },
  },
  actionIdentifier: EXPO_DEFAULT_ACTION,
});

/** The events a warm open raises, one per library; a library the app does not use has no listener and hears nothing. */
export const notificationEmits = (n: PushOpen, now: number = Date.now()): NotificationEmit[] => [
  // React Native Firebase prefixes its native events with `rnfb_` on the device emitter (RNFBNativeEventEmitter).
  { library: '@react-native-firebase/messaging', emitter: 'device', event: 'rnfb_messaging_notification_opened', payload: firebaseMessage(n, now) },
  // notifee's onForegroundEvent; a press is EventType.PRESS (1).
  {
    library: '@notifee/react-native',
    emitter: 'device',
    event: 'app.notifee.notification-event',
    payload: { type: 1, detail: { notification: notifeeNotification(n, now), pressAction: { id: 'default' } } },
  },
  // expo-notifications' addNotificationResponseReceivedListener, on the module's own emitter (SDK 52 and later)…
  { library: 'expo-notifications', emitter: 'expo:ExpoNotificationsEmitter', event: 'onDidReceiveNotificationResponse', payload: expoResponse(n, now) },
  // …and on the device emitter, where older SDKs' LegacyEventEmitter listens.
  { library: 'expo-notifications', emitter: 'device', event: 'onDidReceiveNotificationResponse', payload: expoResponse(n, now) },
  // A tapped notification reaches PushNotificationIOS as `localNotification`, with userInteraction set (RCTConvert+Notification.m).
  {
    library: '@react-native-community/push-notification-ios',
    emitter: 'device',
    event: 'localNotificationReceived',
    platform: 'ios',
    payload: {
      identifier: idOf(n, now),
      date: new Date(now).toISOString(),
      ...(n.title !== undefined ? { title: n.title } : {}),
      ...(n.body !== undefined ? { body: n.body } : {}),
      badge: null,
      sound: null,
      userInfo: { ...(n.data ?? {}), userInteraction: 1, actionIdentifier: IOS_DEFAULT_ACTION },
      actionIdentifier: IOS_DEFAULT_ACTION,
    },
  },
];

/** What each library's "initial notification" call answers after the tap launched the app, keyed `Module.method`. */
export const notificationLaunch = (n: PushOpen, now: number = Date.now()): NotificationLaunch => {
  const message = firebaseMessage(n, now);
  const response = expoResponse(n, now);
  const alert = { ...(n.title !== undefined ? { title: n.title } : {}), ...(n.body !== undefined ? { body: n.body } : {}) };
  return {
    answers: {
      // React Native Firebase before 27 (RNFBMessagingModule) and from 27 on (its TurboModule).
      'RNFBMessagingModule.getInitialNotification': { result: message },
      'NativeRNFBTurboMessaging.getInitialNotification': { result: message },
      'NotifeeApiModule.getInitialNotification': { result: { notification: notifeeNotification(n, now), pressAction: { id: 'default' } } },
      'ExpoNotificationsEmitter.getLastNotificationResponse': { result: response, sync: true },
      'ExpoNotificationsEmitter.getLastNotificationResponseAsync': { result: response },
      // The launch options' remote notification, as RNCPushNotificationIOS.m hands it over.
      'RNCPushNotificationIOS.getInitialNotification': {
        result: { aps: { alert }, ...(n.data ?? {}), userInteraction: 1, remote: true },
      },
    },
    ...(n.url ? { url: n.url } : {}),
  };
};
