import { describe, expect, it, jest } from '@jest/globals';

import { fabricBackend } from '../backends/fabric';
import { createHandlers, dispatch } from '../handlers';
import { noNavigation } from '../navigation';
import * as requests from '../requests';
import { host, qa } from '../registry';
import { lastSeq, record } from '../trace';

describe('dispatch', () => {
  const handlers = createHandlers(noNavigation, fabricBackend());

  it('serves core methods and app commands, and refuses the rest', async () => {
    const ping = (await dispatch(handlers, 'ping', undefined)) as { pong: boolean };
    expect(ping.pong).toBe(true);

    const reset = jest.fn(() => 'fresh');
    const off = qa.register('reset', reset);
    expect(await dispatch(handlers, 'reset', { hard: true })).toBe('fresh');
    expect(reset).toHaveBeenCalledWith({ hard: true });
    off();

    await expect(dispatch(handlers, 'nope', undefined)).rejects.toThrow(/Unknown method/);
  });

  it('refuses a reset the app never registered, naming what it did register, unless the host resets by itself', async () => {
    const off = qa.register('seedUser', () => null);
    await expect(dispatch(handlers, 'reset', undefined)).rejects.toThrow(/^no command reset registered; registered: .*seedUser/);
    off();
    const remount = jest.fn(async () => undefined);
    host.onReset(remount);
    const forget = jest.spyOn(requests, 'forgetRequests');
    try {
      expect(await dispatch(handlers, 'reset', undefined)).toBeNull();
      expect(remount).toHaveBeenCalled();
      expect(forget).toHaveBeenCalled();
    } finally {
      host.onReset(undefined);
    }
  });

  it('says, in a release bundle, why a command the app registered behind __DEV__ is missing', async () => {
    const g = globalThis as { __DEV__?: boolean };
    const dev = g.__DEV__;
    try {
      g.__DEV__ = true;
      await expect(dispatch(handlers, 'signIn', undefined)).rejects.toThrow(/^Unknown method signIn$/);
      g.__DEV__ = false;
      await expect(dispatch(handlers, 'signIn', undefined)).rejects.toThrow(
        /^Unknown method signIn \(this is a release bundle, __DEV__ is false.*if \(__DEV__\)/,
      );
      await expect(dispatch(handlers, 'reset', undefined)).rejects.toThrow(/^no command reset registered; registered: .* \(this is a release bundle/);
    } finally {
      g.__DEV__ = dev;
    }
  });

  it('runs a batch in order and stops at the first error', async () => {
    const calls = [{ method: 'ping' }, { method: 'nope' }, { method: 'ping' }];
    await expect(dispatch(handlers, 'batch', { calls })).rejects.toThrow(/Unknown method/);
    const ok = (await dispatch(handlers, 'batch', { calls: [{ method: 'ping' }, { method: 'ping' }] })) as {
      results: unknown[];
    };
    expect(ok.results).toHaveLength(2);
  });

  it('counts a route reached after `since` and already left', async () => {
    const since = lastSeq();
    record({ kind: 'route', route: 'Pay.Success', path: ['Pay', 'Pay.Success'] });
    record({ kind: 'route', route: 'Pay.MoneySent', path: ['Pay', 'Pay.MoneySent'] });
    const passed = (await dispatch(handlers, 'waitFor', { route: 'Pay.Success', since, timeoutMs: 200 })) as { passed?: boolean };
    expect(passed.passed).toBe(true);
    await expect(dispatch(handlers, 'waitFor', { route: 'Pay.Success', since: lastSeq(), timeoutMs: 100 })).rejects.toThrow(/Timed out/);
  });

  it('names the targets of an anyOf it timed out on', async () => {
    await expect(dispatch(handlers, 'waitFor', { anyOf: [{ testId: 'a' }, { text: 'B' }], timeoutMs: 50 })).rejects.toThrow(
      /^Timed out waiting for\s+any of \{"testId":"a"\}, \{"text":"B"\} \(on /,
    );
  });
});

describe('a relaunch on a host that resets itself', () => {
  it('remounts keeping storage, without the app’s own reset command', async () => {
    const own = jest.fn(() => 'signed out');
    const off = qa.register('reset', own);
    const asked: unknown[] = [];
    host.onReset((o) => {
      asked.push(o);
    });
    try {
      const handlers = createHandlers(noNavigation, fabricBackend());
      expect(await dispatch(handlers, 'reset', { relaunch: true })).toBeNull();
      expect(own).not.toHaveBeenCalled();
      expect(asked).toEqual([{ keepStorage: true }]);
    } finally {
      host.onReset(undefined);
      off();
    }
  });
});
