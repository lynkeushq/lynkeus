import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { logboxCommand, logboxShown, resetLogBox, watchLogBox } from '../logbox';

type Log = { level: string; message: { content: string } };
type State = { logs: Set<Log>; isDisabled: boolean; selectedLogIndex: number };

/** LogBox's store as React Native's development build has it: observers told on every change, clear() empties it. */
const fakeStore = () => {
  let state: State = { logs: new Set(), isDisabled: false, selectedLogIndex: -1 };
  const observers: Array<(s: State) => void> = [];
  const tell = () => {
    for (const o of observers) o(state);
  };
  return {
    observe: (observer: (s: State) => void) => {
      observers.push(observer);
      observer(state);
      return { unsubscribe: () => undefined };
    },
    clear: () => {
      state = { ...state, logs: new Set(), selectedLogIndex: -1 };
      tell();
    },
    add: (level: string, content: string, open = false) => {
      const logs = new Set(state.logs).add({ level, message: { content } });
      state = { ...state, logs, selectedLogIndex: open ? logs.size - 1 : state.selectedLogIndex };
      tell();
    },
    disable: (isDisabled: boolean) => {
      state = { ...state, isDisabled };
      tell();
    },
  };
};

afterEach(() => {
  resetLogBox();
  jest.useRealTimers();
});

describe('LogBox', () => {
  it('a release build has none: nothing is watched or reported', () => {
    expect(watchLogBox(null)).toBe(false);
    expect(logboxShown()).toBeUndefined();
  });

  it('says what the inspector has open, and what the bar shows only while the bar is on', () => {
    const store = fakeStore();
    expect(watchLogBox(store)).toBe(true);
    expect(logboxShown()).toBeUndefined();
    store.add('warn', 'Each child in a list should have a unique "key" prop.');
    store.add('error', 'Failed prop type: Invalid prop `title`');
    expect(logboxShown()).toEqual({ level: 'error', message: 'Failed prop type: Invalid prop `title`', shown: 'notification', logs: 2 });
    // The agent turns the bar off while a driver is connected: no longer in front of anything.
    store.disable(true);
    expect(logboxShown()).toBeUndefined();
    // A render error opens the inspector whatever the bar does.
    store.add('fatal', "TypeError: Cannot read property 'name' of undefined", true);
    expect(logboxShown()).toEqual({ level: 'fatal', message: "TypeError: Cannot read property 'name' of undefined", shown: 'inspector', logs: 3 });
  });

  it('kept out, it is closed each time it comes up, and what it showed is handed over once', () => {
    jest.useFakeTimers();
    const store = fakeStore();
    watchLogBox(store);
    expect(logboxCommand({ keepOut: true })).toEqual({ dismissed: [] });
    store.add('fatal', 'Error: boom', true);
    jest.runAllTimers();
    expect(logboxShown()).toBeUndefined();
    store.add('error', 'Warning: setState on an unmounted component');
    jest.runAllTimers();
    expect(logboxCommand({})).toEqual({
      dismissed: [
        { level: 'fatal', message: 'Error: boom' },
        { level: 'error', message: 'Warning: setState on an unmounted component' },
      ],
    });
    expect(logboxCommand({}).dismissed).toEqual([]);
  });

  it('dismissed once, it says what was up and comes back on the next error', () => {
    jest.useFakeTimers();
    const store = fakeStore();
    watchLogBox(store);
    store.add('fatal', 'Error: first', true);
    const answer = logboxCommand({ dismiss: true });
    expect(answer.shown).toMatchObject({ level: 'fatal', message: 'Error: first', shown: 'inspector' });
    expect(answer.dismissed).toEqual([{ level: 'fatal', message: 'Error: first' }]);
    jest.runAllTimers();
    expect(logboxShown()).toBeUndefined();
    store.add('fatal', 'Error: second', true);
    jest.runAllTimers();
    expect(logboxShown()).toMatchObject({ message: 'Error: second', shown: 'inspector' });
  });
});
