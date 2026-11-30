import { describe, expect, it, jest } from '@jest/globals';

import { fabricBackend } from '../backends/fabric';
import { createHandlers, dispatch } from '../handlers';
import { observeModule, observeNativeHttp, urlOf } from '../nativeHttp';
import { noNavigation } from '../navigation';
import { installNetmock } from '../netmock';
import { recentRequests } from '../requests';

describe('native HTTP clients', () => {
  it('keeps a request a native client sends, with its method, URL, status and the method that sent it', async () => {
    const client = {
      get: (base: string, endpoint: string) => Promise.resolve({ ok: true, code: 200, headers: {}, data: { status: 'OK', base, endpoint } }),
      post: (_base: string, _endpoint: string) => Promise.reject(new Error('offline')),
    };
    const registry = { get: (name: string) => (name === 'ApiClient' ? client : null) };
    expect(observeNativeHttp(registry)).toEqual(['ApiClient']);
    const answer = await client.get('https://mm.test', '/api/v4/system/ping');
    expect(answer).toMatchObject({ code: 200 });
    await expect(client.post('https://mm.test', '/api/v4/users/login')).rejects.toThrow('offline');
    const seen = recentRequests().filter((r) => r.via?.startsWith('ApiClient'));
    expect(seen.map((r) => [r.method, r.url, r.status, r.via])).toEqual([
      ['GET', 'https://mm.test/api/v4/system/ping', 200, 'ApiClient.get'],
      ['POST', 'https://mm.test/api/v4/users/login', 0, 'ApiClient.post'],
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

  it('sees @mattermost/react-native-network-client as it is: ApiClient and GenericClient, not WebSocketClient nor setup calls', async () => {
    const ok = (code: number, data: unknown) =>
      Promise.resolve({ ok: code < 400, code, headers: { 'content-type': 'application/json' }, data, redirectUrls: [] });
    const apiClient = {
      get: (_base: string, _endpoint: string | null, _options?: object) => ok(200, { status: 'OK' }),
      methodDelete: (_base: string, _endpoint: string | null) => ok(404, { id: 'api.post.not_found' }),
      post: (_base: string, _endpoint: string | null) =>
        Promise.reject({ code: -1009, message: 'The Internet connection appears to be offline.', domain: 'NSURLErrorDomain' }),
      createClientFor: (_base: string) => Promise.resolve(undefined),
      addClientHeadersFor: (_base: string, _headers: object) => Promise.resolve(undefined),
    };
    const genericClient = { get: (_url: string, _options?: object) => ok(200, { latest: '2.46.2' }) };
    const connect = () => Promise.resolve(undefined);
    const webSocketClient = { connectFor: connect };
    const registry = {
      get: (name: string) => ({ ApiClient: apiClient, GenericClient: genericClient, WebSocketClient: webSocketClient })[name] ?? null,
    };
    expect(observeNativeHttp(registry)).toEqual(['ApiClient', 'GenericClient']);
    expect(registry.get('WebSocketClient')).toBe(webSocketClient);
    expect(webSocketClient.connectFor).toBe(connect);
    const from = recentRequests().length;
    await apiClient.createClientFor('https://mm.test');
    await apiClient.addClientHeadersFor('https://mm.test', { 'X-Requested-With': 'XMLHttpRequest' });
    await apiClient.get('https://mm.test', '/api/v4/system/ping', { headers: {} });
    await apiClient.methodDelete('https://mm.test', '/api/v4/posts/x');
    await expect(apiClient.post('https://mm.test', '/api/v4/users/login')).rejects.toMatchObject({ code: -1009 });
    await genericClient.get('https://releases.mattermost.com/latest.json');
    expect(
      recentRequests()
        .slice(from)
        .map((r) => [r.method, r.url, r.status, r.via, r.error]),
    ).toEqual([
      ['GET', 'https://mm.test/api/v4/system/ping', 200, 'ApiClient.get', undefined],
      ['DELETE', 'https://mm.test/api/v4/posts/x', 404, 'ApiClient.methodDelete', undefined],
      ['POST', 'https://mm.test/api/v4/users/login', 0, 'ApiClient.post', 'The Internet connection appears to be offline. (NSURLErrorDomain -1009)'],
      ['GET', 'https://releases.mattermost.com/latest.json', 200, 'GenericClient.get', undefined],
    ]);
  });

  it('reads a URL from a base and a path, a whole URL, or an object’s url', () => {
    expect(urlOf(['https://mm.test/', '/api/v4/me', {}])).toBe('https://mm.test/api/v4/me');
    expect(urlOf([{ url: 'https://x.test/a', method: 'POST' }])).toBe('https://x.test/a');
    expect(urlOf(['key', 'value'])).toBeUndefined();
  });
});

describe('a case’s mock on a native HTTP client', () => {
  installNetmock();
  const handlers = createHandlers(noNavigation, fabricBackend());
  const command = (name: string, params: unknown) => dispatch(handlers, name, params);

  it('answers in the client’s own shape, without asking the native side, and is kept as mocked', async () => {
    const native = jest.fn(() => Promise.resolve({ ok: true, code: 200, data: {} }));
    const apiClient = { get: native };
    observeModule('ApiClient', apiClient);
    await command('nativeHttp', { shapes: { ApiClient: { status: 'code', ok: 'ok', headers: 'headers', body: 'data' } } });
    await command('netmock', { action: 'add', method: 'GET', path: '/api/v4/posts/flagged', status: 200, body: { order: [], posts: {} } });
    const answer = await (apiClient.get as (b: string, e: string) => Promise<unknown>)('https://mm.test', '/api/v4/posts/flagged');
    expect(answer).toEqual({ code: 200, ok: true, headers: {}, data: { order: [], posts: {} } });
    expect(native).not.toHaveBeenCalled();
    const kept = recentRequests().at(-1)!;
    expect([kept.via, kept.mocked, kept.status]).toEqual(['ApiClient.get', true, 200]);
    await command('netmock', { action: 'clear' });
  });

  it('fails the app’s call and says to set the shape when the client has none', async () => {
    const native = jest.fn(() => Promise.resolve({ ok: true, code: 200 }));
    const generic = { get: native };
    observeModule('GenericClient', generic);
    await command('nativeHttp', { shapes: {} });
    await command('netmock', { action: 'add', method: 'GET', path: '/latest.json', status: 200, body: '{}' });
    await expect((generic.get as (u: string) => Promise<unknown>)('https://releases.test/latest.json')).rejects.toThrow(
      /app\.mock matched GenericClient\.get \(GET https:\/\/releases\.test\/latest\.json\).*set cases\.nativeHttp\.GenericClient in lynkeus\.config\.json/,
    );
    expect(native).not.toHaveBeenCalled();
    const told = (await command('nativeHttp', { take: true })) as { unshaped: { via: string }[] };
    expect(told.unshaped.map((u) => u.via)).toEqual(['GenericClient.get']);
    expect(((await command('nativeHttp', {})) as { unshaped: unknown[] }).unshaped).toEqual([]);
    await command('netmock', { action: 'clear' });
  });
});
