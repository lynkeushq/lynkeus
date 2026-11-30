import { describe, expect, it, jest } from '@jest/globals';

import { observeModule, observeNativeHttp, urlOf } from '../nativeHttp';
import { recentRequests } from '../requests';

describe('native HTTP clients', () => {
  it('keeps a request a native client sends, with its method, URL, status and the method that sent it', async () => {
    const client = {
      get: (base: string, endpoint: string) => Promise.resolve({ ok: true, code: 200, headers: {}, data: { status: 'OK', base, endpoint } }),
      post: (_base: string, _endpoint: string) => Promise.reject(new Error('offline')),
    };
    const registry = { get: (name: string) => (name === 'APIClient' ? client : null) };
    expect(observeNativeHttp(registry)).toEqual(['APIClient']);
    const answer = await client.get('https://mm.test', '/api/v4/system/ping');
    expect(answer).toMatchObject({ code: 200 });
    await expect(client.post('https://mm.test', '/api/v4/users/login')).rejects.toThrow('offline');
    const seen = recentRequests().filter((r) => r.via?.startsWith('APIClient'));
    expect(seen.map((r) => [r.method, r.url, r.status, r.via])).toEqual([
      ['GET', 'https://mm.test/api/v4/system/ping', 200, 'APIClient.get'],
      ['POST', 'https://mm.test/api/v4/users/login', 0, 'APIClient.post'],
    ]);
  });

  it('leaves a module whose name is not an HTTP client untouched: same object, same methods, nothing recorded', async () => {
    const getItem = jest.fn(() => Promise.resolve('https://example.com/stored'));
    const storage = { getItem };
    const before = recentRequests().length;
    const registry = { get: (name: string) => (name === 'RNCAsyncStorage' ? storage : null) };
    observeNativeHttp(registry);
    const looked = registry.get('RNCAsyncStorage');
    expect(looked).toBe(storage);
    expect(storage.getItem).toBe(getItem);
    await storage.getItem();
    expect(recentRequests().length).toBe(before);
    expect(observeModule('RNCAsyncStorage', storage)).toBe(false);
  });

  it('on a client, a call without a URL or that answers no Promise goes through as it is, unrecorded', () => {
    const client = { configure: (o: { timeout: number }) => o.timeout, ping: (url: string) => url.length };
    observeModule('GenericClient', client);
    const before = recentRequests().length;
    expect(client.configure({ timeout: 5 })).toBe(5);
    expect(client.ping('https://mm.test/x')).toBe(17);
    expect(recentRequests().length).toBe(before);
  });

  it('reads a URL from a base and a path, a whole URL, or an object’s url', () => {
    expect(urlOf(['https://mm.test/', '/api/v4/me', {}])).toBe('https://mm.test/api/v4/me');
    expect(urlOf([{ url: 'https://x.test/a', method: 'POST' }])).toBe('https://x.test/a');
    expect(urlOf(['key', 'value'])).toBeUndefined();
  });
});
