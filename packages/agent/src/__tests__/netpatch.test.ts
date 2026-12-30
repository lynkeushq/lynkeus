import { describe, expect, it, jest } from '@jest/globals';
import { mergePatch, patchText, removePath } from '../netpatch';
import type { PatchRule } from '../netpatch';

// The callbacks React Native's networking module calls on every XMLHttpRequest; each keeps its own request's.
class RnXhr {
  responseType = '';
  status = 0;
  responseText = '';
  done = false;
  progress: number[] = [];
  private id = 0;
  private listeners: (() => void)[] = [];
  open(_method: string, _url: string) {}
  setRequestHeader() {}
  addEventListener(_type: string, listener: () => void) {
    this.listeners.push(listener);
  }
  getAllResponseHeaders() {
    return '';
  }
  getResponseHeader() {
    return null;
  }
  send() {}
  __didCreateRequest(id: number) {
    this.id = id;
  }
  __didReceiveResponse(id: number, status: number, _headers?: Record<string, string>) {
    if (id === this.id) this.status = status;
  }
  __didReceiveData(id: number, data: string) {
    if (id === this.id) this.responseText = data;
  }
  __didReceiveIncrementalData(id: number, data: string, progress: number, total: number) {
    if (id !== this.id) return;
    this.responseText += data;
    this.__didReceiveDataProgress(id, progress, total);
  }
  __didReceiveDataProgress(id: number, progress: number, _total?: number) {
    if (id === this.id) this.progress.push(progress);
  }
  __didCompleteResponse(id: number) {
    if (id !== this.id) return;
    this.done = true;
    for (const listener of this.listeners) listener();
  }
}

// The agent wraps the prototype it finds: each test gets its own class, so no earlier test's wrapper stays on it.
const withXhr = async (run: (Xhr: typeof RnXhr) => Promise<void>) => {
  const g = globalThis as unknown as { XMLHttpRequest?: unknown };
  const before = g.XMLHttpRequest;
  const Xhr = class extends RnXhr {};
  g.XMLHttpRequest = Xhr;
  try {
    await jest.isolateModulesAsync(() => run(Xhr));
  } finally {
    g.XMLHttpRequest = before;
  }
};

const REAL = '{"user":{"name":"Ada","can_serve":"yes","tags":["a","b"]},"plan":"free"}';

describe('netpatch', () => {
  it('merges objects key by key and lets anything else, a list or null, take the place of what was there', () => {
    expect(
      mergePatch({ user: { name: 'Ada', can_serve: 'yes', tags: ['a', 'b'] }, plan: 'free' }, { user: { can_serve: 'no', tags: ['c'] }, plan: null }),
    ).toEqual({
      user: { name: 'Ada', can_serve: 'no', tags: ['c'] },
      plan: null,
    });
    expect(mergePatch({ a: 1 }, { b: { c: 2 } })).toEqual({ a: 1, b: { c: 2 } });
    expect(mergePatch({ a: [1, 2] }, { a: { x: 1 } })).toEqual({ a: { x: 1 } });
    const hostile = mergePatch({}, JSON.parse('{"__proto__":{"polluted":true}}')) as Record<string, unknown>;
    expect(Object.getPrototypeOf(hostile)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('adds items to the list that is there, or takes some out, with $add and $remove', () => {
    const user = { user: { capabilities: ['usdc', 'cards'], tags: [{ id: 1 }] } };
    expect(mergePatch(user, { user: { capabilities: { $add: ['payout', 'usdc'], $remove: ['cards'] } } })).toEqual({
      user: { capabilities: ['usdc', 'payout'], tags: [{ id: 1 }] },
    });
    expect(mergePatch(user, { user: { tags: { $remove: [{ id: 1 }] } } })).toEqual({ user: { capabilities: ['usdc', 'cards'], tags: [] } });
    expect(mergePatch({}, { a: { b: { $add: [1] } } })).toEqual({ a: { b: [1] } });
    expect(mergePatch({ a: 1 }, { a: { $add: 'x' } })).toEqual({ a: { $add: 'x' } });
  });

  it('deletes the keys a rule removes after the merge, a list item by its index, and leaves a missing path alone', () => {
    const rule: PatchRule = {
      method: '*',
      path: '/api/user',
      patch: { plan: 'pro' },
      remove: ['user.can_serve', 'user.tags.0', 'nothing.here'],
      hits: 1,
      patched: 0,
    };
    expect(JSON.parse(patchText(rule, REAL)!)).toEqual({ user: { name: 'Ada', tags: ['b'] }, plan: 'pro' });
    const only: PatchRule = { method: '*', path: '/api/user', patch: {}, remove: ['user'], hits: 1, patched: 0 };
    expect(JSON.parse(patchText(only, REAL)!)).toEqual({ plan: 'free' });
    const list: PatchRule = { method: '*', path: '/api/cards', patch: {}, remove: ['0', '0.last4'], hits: 1, patched: 0 };
    expect(JSON.parse(patchText(list, '[{"id":1},{"id":2,"last4":"1234"}]')!)).toEqual([{ id: 2 }]);
    const merge: PatchRule = { method: '*', path: '/api/cards', patch: { a: 1 }, remove: ['0'], hits: 1, patched: 0 };
    expect(patchText(merge, '[{"id":1}]')).toBeNull();
    expect(merge.unchanged).toMatch(/list/);
    const body = { a: { b: 1 } };
    removePath(body, 'a.b.c');
    expect(body).toEqual({ a: { b: 1 } });
  });

  it("starts with the host's patches, keeps them as the case starts, and takes the same patch from the driver as that one", async () => {
    await jest.isolateModulesAsync(async () => {
      const env = globalThis as Record<string, unknown>;
      env.__lynkeusNetPatches = JSON.stringify([{ action: 'add', method: 'GET', path: '/api/user', patch: { plan: 'pro' }, remove: ['user'] }]);
      const { host } = require('../registry') as typeof import('../registry');
      const { installNetpatch, patchFor } = require('../netpatch') as typeof import('../netpatch');
      installNetpatch();
      expect(env.__lynkeusNetPatches).toBeUndefined();
      expect(patchFor('GET', 'https://x.test/api/user')?.patch).toEqual({ plan: 'pro' });
      const netpatch = host.get('netpatch')!;
      await netpatch({ method: 'GET', path: '/api/old', patch: { a: 1 } });
      expect(await netpatch({ action: 'clear', keep: 'preset' })).toEqual({ patches: 1 });
      expect(await netpatch({ action: 'add', method: 'GET', path: '/api/user', patch: { plan: 'pro' }, remove: ['user'] })).toEqual({ patches: 1, removes: 1 });
      expect(await netpatch({ action: 'clear', keep: 'preset' })).toEqual({ patches: 0 });
    });
  });

  it('takes remove alone, says it kept it, and refuses a path that is no dotted path', async () => {
    await jest.isolateModulesAsync(async () => {
      const { host } = require('../registry') as typeof import('../registry');
      const { installNetpatch } = require('../netpatch') as typeof import('../netpatch');
      installNetpatch();
      expect(await host.get('netpatch')!({ method: 'GET', path: '/api/user', remove: ['user'] })).toEqual({ patches: 1, removes: 1 });
      expect(() => host.get('netpatch')!({ path: '/api/user', remove: ['user..name'] })).toThrow(/dotted paths/);
    });
  });

  it("patches the real answer a request gets through React Native's XMLHttpRequest, and leaves other requests' alone", async () => {
    await withXhr(async (Xhr) => {
      const { trackRequests, recentRequests } = require('../requests') as typeof import('../requests');
      const { host } = require('../registry') as typeof import('../registry');
      trackRequests();
      const netpatch = host.get('netpatch')!;
      await netpatch({ method: 'GET', path: '/api/user', patch: '{"user":{"can_serve":"no"}}' });

      const patched = new Xhr();
      // whatwg-fetch asks for a blob, which the native module keeps on its side.
      patched.responseType = 'blob';
      patched.open('GET', 'http://localhost:3000/api/user');
      patched.send();
      const other = new Xhr();
      other.open('GET', 'http://localhost:3000/api/orders');
      other.send();
      expect(patched.responseType).toBe('text');
      expect(other.responseType).toBe('');

      // The native module answers both; its events reach every XMLHttpRequest.
      for (const xhr of [patched, other]) xhr.__didCreateRequest(xhr === patched ? 7 : 8);
      for (const xhr of [patched, other]) {
        xhr.__didReceiveResponse(7, 200, { 'content-type': 'application/json' });
        xhr.__didReceiveResponse(8, 200, {});
        xhr.__didReceiveData(8, REAL);
        xhr.__didReceiveData(7, REAL);
        xhr.__didCompleteResponse(7);
        xhr.__didCompleteResponse(8);
      }
      expect(JSON.parse(patched.responseText)).toEqual({ user: { name: 'Ada', can_serve: 'no', tags: ['a', 'b'] }, plan: 'free' });
      expect(patched.status).toBe(200);
      expect(other.responseText).toBe(REAL);

      expect(recentRequests().map((r) => [r.url.split('/api/')[1], r.patched ?? false, r.mocked ?? false])).toEqual([
        ['user', true, false],
        ['orders', false, false],
      ]);
      expect(await netpatch({ action: 'list' })).toMatchObject({ patches: [{ method: 'GET', path: '/api/user', hits: 1, patched: 1 }] });
    });
  });

  it('patches a body that comes in pieces once it is whole, and passes a non-JSON answer unchanged, saying why', async () => {
    await withXhr(async (Xhr) => {
      const { trackRequests } = require('../requests') as typeof import('../requests');
      const { host } = require('../registry') as typeof import('../registry');
      trackRequests();
      const netpatch = host.get('netpatch')!;
      await netpatch({ path: '/api/user', patch: { plan: 'pro' }, times: 2 });

      const pieces = new Xhr();
      pieces.open('GET', 'http://localhost:3000/api/user');
      pieces.send();
      pieces.__didCreateRequest(3);
      pieces.__didReceiveResponse(3, 200, {});
      pieces.__didReceiveIncrementalData(3, REAL.slice(0, 20), 20, REAL.length);
      pieces.__didReceiveIncrementalData(3, REAL.slice(20), REAL.length, REAL.length);
      expect(pieces.responseText).toBe('');
      expect(pieces.progress).toEqual([20, REAL.length]);
      pieces.__didCompleteResponse(3);
      expect(JSON.parse(pieces.responseText)).toMatchObject({ plan: 'pro', user: { can_serve: 'yes' } });

      const html = new Xhr();
      html.open('POST', 'http://localhost:3000/api/user');
      html.send();
      html.__didCreateRequest(4);
      html.__didReceiveResponse(4, 502, {});
      html.__didReceiveData(4, '<html>bad gateway</html>');
      html.__didCompleteResponse(4);
      expect(html.responseText).toBe('<html>bad gateway</html>');

      // Its two times are used: a third request is left alone.
      const third = new Xhr();
      third.responseType = 'blob';
      third.open('GET', 'http://localhost:3000/api/user');
      third.send();
      expect(third.responseType).toBe('blob');

      expect(await netpatch({ action: 'list' })).toMatchObject({
        patches: [{ method: '*', hits: 2, patched: 1, unchanged: 'the answer was not JSON' }],
      });
      expect(await netpatch({ action: 'clear' })).toEqual({ patches: 0 });
      expect(() => netpatch({ path: '/x', patch: '[1]' })).toThrow(/JSON object/);
    });
  });

  it("leaves alone an answer a host's mock gave, not the server", async () => {
    await withXhr(async (Xhr) => {
      const { trackRequests } = require('../requests') as typeof import('../requests');
      const { host } = require('../registry') as typeof import('../registry');
      trackRequests();
      await host.get('netpatch')!({ path: '/api/user', patch: { plan: 'pro' } });
      const xhr = new Xhr();
      xhr.open('GET', 'http://localhost:3000/api/user');
      xhr.send();
      xhr.__didCreateRequest(5);
      xhr.__didReceiveResponse(5, 200, { 'X-Lynkeus-Mocked': '1' });
      xhr.__didReceiveData(5, '{"plan":"free"}');
      xhr.__didCompleteResponse(5);
      expect(xhr.responseText).toBe('{"plan":"free"}');
    });
  });

  it('patches the answer on a Node host, through the tracked fetch and the one its XMLHttpRequest sends through', async () => {
    const g = globalThis as unknown as { XMLHttpRequest?: unknown; fetch?: unknown; __lynkeusUntrackedFetch?: unknown };
    const beforeXhr = g.XMLHttpRequest;
    const beforeFetch = g.fetch;
    delete g.XMLHttpRequest;
    g.fetch = async (url: string) =>
      url.endsWith('/text')
        ? new Response('plain', { status: 200 })
        : new Response(REAL, { status: 201, statusText: 'Created', headers: { 'content-type': 'application/json', 'x-server': 'real' } });
    try {
      await jest.isolateModulesAsync(async () => {
        const { trackRequests, recentRequests } = require('../requests') as typeof import('../requests');
        const { host } = require('../registry') as typeof import('../registry');
        trackRequests();
        await host.get('netpatch')!({ method: 'GET', path: '/api/user', patch: { user: { can_serve: 'no' } } });
        const tracked = g.fetch as typeof fetch;
        const untracked = g.__lynkeusUntrackedFetch as typeof fetch;

        const first = await tracked('http://localhost:3000/api/user');
        expect(first.status).toBe(201);
        expect(first.statusText).toBe('Created');
        expect(first.headers.get('x-server')).toBe('real');
        expect((await first.json()).user).toEqual({ name: 'Ada', can_serve: 'no', tags: ['a', 'b'] });

        const second = await untracked('http://localhost:3000/api/user', { method: 'GET' });
        expect((await second.json()).user.can_serve).toBe('no');
        // Another method, another path, or an answer that is no JSON stays as the server gave it.
        expect(await (await untracked('http://localhost:3000/api/user', { method: 'POST' })).text()).toBe(REAL);
        expect(await (await tracked('http://localhost:3000/api/user/text')).text()).toBe('plain');

        expect(recentRequests().map((r) => [r.url.split('3000/')[1], r.patched ?? false])).toEqual([
          ['api/user', true],
          ['api/user/text', false],
        ]);
        expect(await host.get('netpatch')!({ action: 'list' })).toMatchObject({
          patches: [{ hits: 3, patched: 2, unchanged: 'the answer was not JSON' }],
        });
      });
    } finally {
      g.XMLHttpRequest = beforeXhr;
      g.fetch = beforeFetch;
    }
  });
});
