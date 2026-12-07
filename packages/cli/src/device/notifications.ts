import { notificationEmits, notificationLaunch, type PushOpen } from 'lynkeus-protocol';

/** Why a cold open cannot run on a Simulator, emulator or phone. */
export const PHONE_COLD =
  '(a Simulator, emulator or phone opens an app from a notification only when a person taps one, and its initial-notification call answers only a notification the OS really delivered: run the cold open on headless or Lynkeus FastSim, or open the notification with the app running, app.notification without cold)';

const OLD_AGENT = '(lynkeus-agent before 0.7.7 cannot open a notification: update it)';
const OLD_HOST = '(this host keeps no notification for a launch: update Lynkeus FastSim (`lynkeus fastsim install`) or lynkeus-headless)';

/** The notification a command or a step describes; `data` as an object, or JSON text. */
export const pushOpenOf = (given: Record<string, unknown>): PushOpen => {
  const raw = given.data;
  let data: Record<string, unknown> | undefined;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new Error(`notification: data is not JSON: ${raw.slice(0, 80)}`);
    }
  } else if (raw && typeof raw === 'object') data = raw as Record<string, unknown>;
  if (data !== undefined && (typeof data !== 'object' || data === null || Array.isArray(data)))
    throw new Error('notification: data is an object of the payload’s keys');
  const text = (key: string) => (typeof given[key] === 'string' && given[key] ? (given[key] as string) : undefined);
  const n: PushOpen = {};
  for (const key of ['title', 'body', 'url', 'id'] as const) {
    const value = text(key);
    if (value !== undefined) n[key] = value;
  }
  if (data) n.data = data;
  return n;
};

type Commanding = { command: <T = unknown>(name: string, params?: unknown) => Promise<T> };

/** A notification opened while the app runs: its agent raises each library's event. */
export const openNotification = async (device: Commanding, n: PushOpen): Promise<{ delivered: string[]; opened?: string }> =>
  device
    .command<{ delivered: string[]; opened?: string }>('notificationOpen', { emits: notificationEmits(n), ...(n.url ? { url: n.url } : {}) })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw /Unknown method notificationOpen\b/.test(message) && !message.includes('(') ? new Error(`Unknown method notificationOpen ${OLD_AGENT}`) : error;
    });

/** Tells the host the next launch is from the notification. */
export const launchFromNotification = async (device: Commanding, n: PushOpen): Promise<void> => {
  await device.command('notificationLaunch', notificationLaunch(n)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    throw /Unknown method notificationLaunch\b|no command notificationLaunch/.test(message)
      ? new Error(`Unknown method notificationLaunch ${OLD_HOST}`)
      : error;
  });
};
