import type { LogBoxEntry, LogBoxShown } from './protocol';

/**
 * React Native's LogBox in a development build. Its notification bar sits over the bottom of the app (a tab bar, a
 * submit button) and its inspector takes the whole screen in a window of its own, so presses under either fail. What
 * it shows is read from LogBox's own store, which React Native's development builds have whatever the app is built
 * with; a release build has no LogBox, and none is ever reported there.
 */
type Log = { level?: string; count?: number; message?: { content?: string } };
type State = { logs: Iterable<Log>; isDisabled?: boolean; selectedLogIndex?: number };
export type LogBoxStore = { observe?: (observer: (state: State) => void) => unknown; clear?: () => void };

const LEVELS = new Set(['warn', 'error', 'fatal', 'syntax']);
// Kept for the driver to read; a run that never reads them does not grow the app's memory past this.
const MAX_KEPT = 50;

let state: State | undefined;
let store: LogBoxStore | undefined;
let keepOut = false;
let clearing = false;
const dismissed: LogBoxEntry[] = [];

const load = (): LogBoxStore | undefined => {
  try {
    const module = require('react-native/Libraries/LogBox/Data/LogBoxData') as { default?: LogBoxStore } & LogBoxStore;
    return module.observe ? module : module.default;
  } catch {
    return undefined;
  }
};

const entryOf = (log: Log | undefined): LogBoxEntry | undefined => {
  if (!log) return undefined;
  const level = LEVELS.has(log.level ?? '') ? (log.level as LogBoxEntry['level']) : 'error';
  const message = String(log.message?.content ?? '').trim();
  return { level, message: message.length > 500 ? `${message.slice(0, 500)}…` : message };
};

/** What LogBox shows now, if anything: the log its inspector has open, or the latest one its bar shows. */
export const logboxShown = (now: State | undefined = state): LogBoxShown | undefined => {
  if (!now) return undefined;
  const logs = [...now.logs];
  if (logs.length === 0) return undefined;
  const selected = now.selectedLogIndex ?? -1;
  if (selected >= 0) {
    const entry = entryOf(logs[selected] ?? logs.at(-1));
    return entry ? { ...entry, shown: 'inspector', logs: logs.length } : undefined;
  }
  // The agent turns the bar off while a driver is connected (LogBox.ignoreAllLogs); an app can turn it back on.
  if (now.isDisabled) return undefined;
  const entry = entryOf([...logs].reverse().find((l) => l.level === 'error') ?? logs.at(-1));
  return entry ? { ...entry, shown: 'notification', logs: logs.length } : undefined;
};

const sweep = () => {
  if (!keepOut || clearing || !store?.clear) return;
  const shown = logboxShown();
  if (!shown) return;
  for (const log of state ? [...state.logs] : []) {
    const entry = entryOf(log);
    if (entry && !dismissed.some((d) => d.level === entry.level && d.message === entry.message)) dismissed.push(entry);
  }
  dismissed.splice(0, Math.max(0, dismissed.length - MAX_KEPT));
  clearing = true;
  // Cleared after LogBox has told every observer: clearing from inside its own notification would nest updates.
  setTimeout(() => {
    try {
      store?.clear?.();
    } catch {}
    clearing = false;
  }, 0);
};

/** Whether there is a LogBox to watch: only a development build has one. */
export const watchLogBox = (given: LogBoxStore | null | undefined = typeof __DEV__ !== 'undefined' && __DEV__ ? load() : undefined): boolean => {
  if (store) return true;
  if (!given?.observe) return false;
  store = given;
  try {
    given.observe((next) => {
      state = next;
      sweep();
    });
    return true;
  } catch {
    store = undefined;
    return false;
  }
};

/**
 * The `logbox` command. `keepOut: true` makes the agent close LogBox each time it comes up, until the app restarts;
 * `dismiss: true` closes it once. Either way what it showed is kept and handed over by the next call, so a run that
 * keeps LogBox off the screen still reports every error it would have shown.
 */
export const logboxCommand = (params: unknown): { shown?: LogBoxShown; dismissed: LogBoxEntry[] } => {
  const { keepOut: keep, dismiss } = (params ?? {}) as { keepOut?: boolean; dismiss?: boolean };
  if (typeof keep === 'boolean') keepOut = keep;
  const shown = logboxShown();
  if (dismiss || keep) {
    const was = keepOut;
    keepOut = true;
    sweep();
    keepOut = was;
  }
  return { ...(shown ? { shown } : {}), dismissed: dismissed.splice(0) };
};

/** For tests: forget the store, the state and what was kept. */
export const resetLogBox = (): void => {
  state = undefined;
  store = undefined;
  keepOut = false;
  clearing = false;
  dismissed.length = 0;
};
