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
    // Not a widely used library's module: wrapped when the app looks it up, by its name.
    expect(observeNativeHttp(registry)).toEqual([]);
    expect(registry.get('ApiClient')).toBe(client);
    const answer = await client.get('https://api.test', '/v4/system/ping');
    expect(answer).toMatchObject({ code: 200 });
    await expect(client.post('https://api.test', '/v4/users/login')).rejects.toThrow('offline');
    const seen = recentRequests().filter((r) => r.via?.startsWith('ApiClient'));
    expect(seen.map((r) => [r.method, r.url, r.status, r.via])).toEqual([
      ['GET', 'https://api.test/v4/system/ping', 200, 'ApiClient.get'],
      ['POST', 'https://api.test/v4/users/login', 0, 'ApiClient.post'],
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
    observeModule('HttpClient', client);
    const before = recentRequests().length;
    expect(client.configure({ timeout: 5 })).toBe(5);
    expect(client.ping('https://api.test/x')).toBe(18);
    expect(recentRequests().length).toBe(before);
  });

  it('sees a client whose name says HTTP when the app looks it up, one named otherwise once cases.nativeHttp names it, never a socket client', async () => {
    const ok = (code: number, data: unknown) => Promise.resolve({ ok: code < 400, code, headers: { 'content-type': 'application/json' }, data });
    const networkClient = {
      get: (_base: string, _endpoint: string | null, _options?: object) => ok(200, { status: 'OK' }),
      delete: (_base: string, _endpoint: string | null) => ok(404, { id: 'not_found' }),
      post: (_base: string, _endpoint: string | null) =>
        Promise.reject({ code: -1009, message: 'The Internet connection appears to be offline.', domain: 'NSURLErrorDomain' }),
      createClientFor: (_base: string) => Promise.resolve(undefined),
    };
    const transport = { get: (_url: string) => ok(200, { latest: '2.0' }) };
    const connect = () => Promise.resolve(undefined);
    const webSocketClient = { connectFor: connect };
    const modules: Record<string, object> = { NetworkClient: networkClient, AppTransport: transport, WebSocketClient: webSocketClient };
    const registry = { get: (name: string) => modules[name] ?? null };
    observeNativeHttp(registry);
    // The app looks them up after the agent loaded: the HTTP one is wrapped, the others come back as they are.
    for (const name of Object.keys(modules)) registry.get(name);
    expect(webSocketClient.connectFor).toBe(connect);
    const from = recentRequests().length;
    await networkClient.createClientFor('https://api.test');
    await networkClient.get('https://api.test', '/v4/system/ping', { headers: {} });
    await networkClient.delete('https://api.test', '/v4/posts/x');
    await expect(networkClient.post('https://api.test', '/v4/users/login')).rejects.toMatchObject({ code: -1009 });
    await transport.get('https://releases.test/latest.json');
    // Named in the project's config, the app's own transport is a client too, though the app already holds it.
    await dispatch(createHandlers(noNavigation, fabricBackend()), 'nativeHttp', { shapes: { AppTransport: { status: 'code', body: 'data' } } });
    await transport.get('https://releases.test/latest.json');
    expect(
      recentRequests()
        .slice(from)
        .map((r) => [r.method, r.url, r.status, r.via, r.error]),
    ).toEqual([
      ['GET', 'https://api.test/v4/system/ping', 200, 'NetworkClient.get', undefined],
      ['DELETE', 'https://api.test/v4/posts/x', 404, 'NetworkClient.delete', undefined],
      ['POST', 'https://api.test/v4/users/login', 0, 'NetworkClient.post', 'The Internet connection appears to be offline. (NSURLErrorDomain -1009)'],
      ['GET', 'https://releases.test/latest.json', 200, 'AppTransport.get', undefined],
    ]);
    await dispatch(createHandlers(noNavigation, fabricBackend()), 'nativeHttp', { shapes: {} });
  });

  it('reads a URL from a base and a path, a whole URL, or an object’s url', () => {
    expect(urlOf(['https://api.test/', '/v4/me', {}])).toBe('https://api.test/v4/me');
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
    await command('netmock', { action: 'add', method: 'GET', path: '/v4/posts/flagged', status: 200, body: { order: [], posts: {} } });
    const answer = await (apiClient.get as (b: string, e: string) => Promise<unknown>)('https://api.test', '/v4/posts/flagged');
    expect(answer).toEqual({ code: 200, ok: true, headers: {}, data: { order: [], posts: {} } });
    expect(native).not.toHaveBeenCalled();
    const kept = recentRequests().at(-1)!;
    expect([kept.via, kept.mocked, kept.status]).toEqual(['ApiClient.get', true, 200]);
    await command('netmock', { action: 'clear' });
  });

  it('fails the app’s call and says to set the shape when the client has none', async () => {
    const native = jest.fn(() => Promise.resolve({ ok: true, code: 200 }));
    const generic = { get: native };
    observeModule('HttpClient', generic);
    await command('nativeHttp', { shapes: {} });
    await command('netmock', { action: 'add', method: 'GET', path: '/latest.json', status: 200, body: '{}' });
    await expect((generic.get as (u: string) => Promise<unknown>)('https://releases.test/latest.json')).rejects.toThrow(
      /app\.mock matched HttpClient\.get \(GET https:\/\/releases\.test\/latest\.json\).*set cases\.nativeHttp\.HttpClient in lynkeus\.config\.json/,
    );
    expect(native).not.toHaveBeenCalled();
    const told = (await command('nativeHttp', { take: true })) as { unshaped: { via: string }[] };
    expect(told.unshaped.map((u) => u.via)).toEqual(['HttpClient.get']);
    expect(((await command('nativeHttp', {})) as { unshaped: unknown[] }).unshaped).toEqual([]);
    await command('netmock', { action: 'clear' });
  });
});
