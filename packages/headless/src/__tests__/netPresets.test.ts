import { beforeAll, describe, expect, it } from '@jest/globals';
import { host } from 'lynkeus-agent';

import { installControls, netControls, type NetRule } from '../mocks/controls.js';
import { reset } from '../runtime.js';

type Listed = { rules: (NetRule & { preset?: boolean })[]; holds: { path: string; preset?: boolean }[] };
const netmock = (params: unknown) => (host.get('netmock') as (p: unknown) => unknown)(params);
const listed = () => netmock({ action: 'list' }) as Listed;

// What a host started for a case is given: the case's first `app.mock` steps, as the mock command sends them.
beforeAll(() => {
  process.env.LYNKEUS_NET_MOCKS = JSON.stringify([
    { action: 'add', method: 'GET', path: '/v1/flags', status: 200, body: '{"on":true}', times: 1, sticky: true },
    { action: 'add', method: '*', path: '/v1/user', status: 401, sticky: true },
    { action: 'hold', method: 'GET', path: '/v1/feed' },
  ]);
  process.env.LYNKEUS_NET_PATCHES = '[{"path":"/v1/me","patch":{"a":1}}]';
  installControls();
  delete process.env.LYNKEUS_NET_MOCKS;
  delete process.env.LYNKEUS_NET_PATCHES;
});

describe('rules a host starts with', () => {
  it('leaves the patches where the agent takes them as it starts', () => {
    expect((globalThis as Record<string, unknown>).__lynkeusNetPatches).toBe('[{"path":"/v1/me","patch":{"a":1}}]');
  });

  it('answer the first requests, are kept when the case starts, and are taken over by the same rule from the driver', async () => {
    expect(netControls.match('GET', 'https://api.test/v1/flags')?.body).toBe('{"on":true}');
    expect(netControls.match('GET', 'https://api.test/v1/flags')).toBeNull();
    expect(netControls.match('GET', 'https://api.test/v1/user/')?.status).toBe(401);
    const held = netControls.hold('GET', 'https://api.test/v1/feed');
    expect(held).toBeDefined();

    // The case starts: what an earlier case left goes, these stay, and what they hold stays held.
    expect(netmock({ action: 'clear', keep: 'preset' })).toEqual({ rules: 2 });
    expect(listed().rules.map((r) => [r.path, r.hits, !!r.preset])).toEqual([
      ['/v1/user', 1, true],
      ['/v1/flags', 1, true],
    ]);
    expect((netmock({ action: 'list' }) as { held: unknown[] }).held).toHaveLength(1);

    // The case's steps send the same rules: taken over, not set twice; another is added.
    expect(netmock({ action: 'add', method: 'GET', path: '/v1/flags', status: 200, body: '{"on":true}', times: 1, sticky: true })).toEqual({
      rules: 2,
      preset: true,
    });
    expect(netmock({ action: 'hold', method: 'GET', path: '/v1/feed' })).toEqual({ holds: 1, held: 1 });
    expect(netmock({ action: 'add', method: 'GET', path: '/v1/user', status: 401, sticky: true })).toEqual({ rules: 3 });
    expect(listed().rules.map((r) => [r.method, r.path, r.hits, !!r.preset])).toEqual([
      ['GET', '/v1/user', 0, false],
      ['*', '/v1/user', 1, true],
      ['GET', '/v1/flags', 1, false],
    ]);

    // A reset is a new launch: a rule nobody took over goes, the case's sticky ones stay.
    reset();
    expect(listed().rules.map((r) => [r.method, r.path])).toEqual([
      ['GET', '/v1/user'],
      ['GET', '/v1/flags'],
    ]);
    netmock({ action: 'clear' });
    await held;
    expect(listed().rules).toEqual([]);
  });
});
