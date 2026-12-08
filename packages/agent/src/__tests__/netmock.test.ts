import { describe, expect, it, jest } from '@jest/globals';

describe('netmock on a device', () => {
  it('matches a rule copied with a trailing slash, and a request sent with one', async () => {
    await jest.isolateModulesAsync(async () => {
      const { trackRequests } = require('../requests') as typeof import('../requests');
      const { mockFor } = require('../netmock') as typeof import('../netmock');
      const { host } = require('../registry') as typeof import('../registry');
      trackRequests();
      const netmock = host.get('netmock')!;
      await netmock({ method: 'GET', path: '/v1/eligibility/', status: 200, body: {} });
      expect(mockFor('GET', 'https://api.example.test/v1/eligibility?eligible=true')?.status).toBe(200);
      await netmock({ action: 'clear' });
      await netmock({ method: 'GET', path: '/v1/eligibility', status: 201, body: {} });
      expect(mockFor('GET', 'https://api.example.test/v1/eligibility/')?.status).toBe(201);
      // The exact path a request list shows, sent with an empty query.
      await netmock({ action: 'clear' });
      await netmock({ method: 'POST', path: '/v3/deposit_applications/', status: 202, body: {} });
      expect(mockFor('POST', 'http://localhost:3006/api/v3/deposit_applications/?')?.status).toBe(202);
      expect(mockFor('POST', 'http://localhost:3006/api/v3/deposit_applications?')?.status).toBe(202);
    });
  });

  it("matches a ^regex rule on the request's own path where the runtime's URL adds a slash to it, as React Native's does", async () => {
    // React Native's URL appends a slash to a URL with no query or hash: its pathname of `/v3/user` is `/v3/user/`.
    class RnUrl {
      private readonly url: string;
      constructor(url: string) {
        this.url = url.endsWith('/') || url.includes('?') || url.includes('#') ? url : `${url}/`;
      }
      get pathname() {
        return /https?:\/\/[^/]+(\/[^?#]*)?/.exec(this.url)?.[1] ?? '/';
      }
      get search() {
        const q = /\?([^#]*)/.exec(this.url);
        return q ? `?${q[1]}` : '';
      }
    }
    const g = globalThis as { URL: unknown };
    const before = g.URL;
    g.URL = RnUrl;
    try {
      await jest.isolateModulesAsync(async () => {
        const { mockFor, pathOf } = require('../netmock') as typeof import('../netmock');
        const { patchFor } = require('../netpatch') as typeof import('../netpatch');
        const { trackRequests } = require('../requests') as typeof import('../requests');
        const { host } = require('../registry') as typeof import('../registry');
        trackRequests();
        expect(pathOf('http://localhost:3006/api/v3/user')).toBe('/api/v3/user');
        expect(pathOf('http://localhost:3006/api/v3/user?a=1#top')).toBe('/api/v3/user?a=1');
        expect(pathOf('https://api.example.test')).toBe('/');
        expect(pathOf('https://api.example.test?x=1')).toBe('/?x=1');
        expect(pathOf('/relative/path')).toBe('/relative/path');
        await host.get('netmock')!({ method: 'GET', path: '^/api/v3/user$', status: 200, body: {} });
        expect(mockFor('GET', 'http://localhost:3006/api/v3/user')?.status).toBe(200);
        await host.get('netpatch')!({ method: 'GET', path: '^/api/v3/user$', patch: { can_serve: 'no' } });
        expect(patchFor('GET', 'http://localhost:3006/api/v3/user')?.patch).toEqual({ can_serve: 'no' });
      });
    } finally {
      g.URL = before;
    }
  });

  it("answers a matching request from its rule through React Native's XMLHttpRequest callbacks, and sends the rest", async () => {
    const sent: string[] = [];
    // The callbacks React Native's networking module calls on its XMLHttpRequest.
    class RnXhr {
      responseType = '';
      status = 0;
      responseText = '';
      done = false;
      private id = 0;
      private url = '';
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {}
      addEventListener() {}
      getAllResponseHeaders() {
        return '';
      }
      send() {
        sent.push(this.url);
      }
      __didCreateRequest(id: number) {
        this.id = id;
      }
      __didReceiveResponse(id: number, status: number) {
        if (id === this.id) this.status = status;
      }
      __didReceiveData(id: number, data: string) {
        if (id === this.id) this.responseText = data;
      }
      __didCompleteResponse(id: number) {
        if (id === this.id) this.done = true;
      }
    }
    const g = globalThis as unknown as { XMLHttpRequest?: unknown };
    const before = g.XMLHttpRequest;
    g.XMLHttpRequest = RnXhr;
    try {
      await jest.isolateModulesAsync(async () => {
        const { trackRequests } = require('../requests') as typeof import('../requests');
        const { host } = require('../registry') as typeof import('../registry');
        trackRequests();
        const netmock = host.get('netmock')!;
        await netmock({ method: 'GET', path: '/v1/orders', status: 200, body: { items: [] }, times: 1 });

        const mocked = new RnXhr();
        mocked.open('GET', 'http://localhost:3000/api/v1/orders?page=1');
        mocked.send();
        await new Promise((r) => setTimeout(r, 5));
        expect(mocked).toMatchObject({ status: 200, responseText: '{"items":[]}', done: true });

        // Used once: the next one goes to the network, as does any other path.
        const again = new RnXhr();
        again.open('GET', 'http://localhost:3000/api/v1/orders?page=1');
        again.send();
        const other = new RnXhr();
        other.open('GET', 'http://localhost:3000/api/v1/user');
        other.send();
        expect(sent).toEqual(['http://localhost:3000/api/v1/orders?page=1', 'http://localhost:3000/api/v1/user']);
      });
    } finally {
      g.XMLHttpRequest = before;
    }
  });

  it('sends a request whose answer is lost, and reports it as failed whatever the server answered', async () => {
    const sent: string[] = [];
    class RnXhr {
      status = 0;
      error = '';
      done = false;
      private id = 0;
      private url = '';
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {}
      addEventListener() {}
      getAllResponseHeaders() {
        return '';
      }
      send() {
        sent.push(this.url);
        // The networking module answers the request it sent.
        this.__didCreateRequest(7);
        this.__didReceiveResponse(7, 201);
        this.__didReceiveData(7, '{}');
        this.__didCompleteResponse(7, '');
      }
      __didCreateRequest(id: number) {
        this.id = id;
      }
      __didReceiveResponse(id: number, status: number) {
        if (id === this.id) this.status = status;
      }
      __didReceiveData(_id: number, _data: string) {}
      __didCompleteResponse(id: number, error: string) {
        if (id !== this.id) return;
        this.error = error;
        this.done = true;
      }
    }
    const g = globalThis as unknown as { XMLHttpRequest?: unknown };
    const before = g.XMLHttpRequest;
    g.XMLHttpRequest = RnXhr;
    try {
      await jest.isolateModulesAsync(async () => {
        const { trackRequests } = require('../requests') as typeof import('../requests');
        const { host } = require('../registry') as typeof import('../registry');
        trackRequests();
        await host.get('netmock')!({ method: 'POST', path: '/v1/sessions', lost: true, times: 1 });

        const lost = new RnXhr();
        lost.open('POST', 'http://localhost:3000/api/v1/sessions');
        lost.send();
        expect(sent).toEqual(['http://localhost:3000/api/v1/sessions']);
        expect(lost).toMatchObject({ status: 0, error: 'Network request failed', done: true });
      });
    } finally {
      g.XMLHttpRequest = before;
    }
  });

  it('holds a matching request until it is released, then sends it or answers it from its rule', async () => {
    const sent: string[] = [];
    class RnXhr {
      responseType = '';
      status = 0;
      responseText = '';
      readyState = 1;
      private id = 0;
      private url = '';
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {}
      addEventListener() {}
      getAllResponseHeaders() {
        return '';
      }
      send() {
        sent.push(this.url);
      }
      __didCreateRequest(id: number) {
        this.id = id;
      }
      __didReceiveResponse(id: number, status: number) {
        if (id === this.id) this.status = status;
      }
      __didReceiveData(id: number, data: string) {
        if (id === this.id) this.responseText = data;
      }
      __didCompleteResponse() {}
    }
    const g = globalThis as unknown as { XMLHttpRequest?: unknown };
    const before = g.XMLHttpRequest;
    g.XMLHttpRequest = RnXhr;
    try {
      await jest.isolateModulesAsync(async () => {
        const { trackRequests, requestsHeld, requestsInFlight } = require('../requests') as typeof import('../requests');
        const { host } = require('../registry') as typeof import('../registry');
        trackRequests();
        const netmock = host.get('netmock')!;
        await netmock({ action: 'hold', method: 'GET', path: '/v1/orders' });
        await netmock({ method: 'GET', path: '/v1/user', status: 200, body: { name: 'Ana' } });

        const slow = new RnXhr();
        slow.open('GET', 'http://localhost:3000/api/v1/orders?page=1');
        slow.send();
        const free = new RnXhr();
        free.open('GET', 'http://localhost:3000/api/v1/other');
        free.send();
        await new Promise((r) => setTimeout(r, 5));
        // Only the request nobody held went out; the held one is reported apart, not waited for.
        expect(sent).toEqual(['http://localhost:3000/api/v1/other']);
        expect(requestsInFlight()).toBe(1);
        expect(requestsHeld()).toBe(1);
        expect(await netmock({ action: 'list' })).toMatchObject({ held: [{ method: 'GET', path: '/api/v1/orders?page=1' }] });

        // A release for another route lets nothing through.
        expect(await netmock({ action: 'release', path: '/v1/user' })).toEqual({ released: 0, held: 1 });
        expect(await netmock({ action: 'release', path: '/v1/orders' })).toEqual({ released: 1, held: 0 });
        await new Promise((r) => setTimeout(r, 5));
        expect(sent).toEqual(['http://localhost:3000/api/v1/other', 'http://localhost:3000/api/v1/orders?page=1']);

        // The hold stays: the next one waits again, and clear lets it go.
        const next = new RnXhr();
        next.open('GET', 'http://localhost:3000/api/v1/orders?page=2');
        next.send();
        await new Promise((r) => setTimeout(r, 5));
        expect(sent).toHaveLength(2);
        await netmock({ action: 'clear' });
        await new Promise((r) => setTimeout(r, 5));
        expect(sent).toHaveLength(3);

        // A request aborted while held is not sent when it is released.
        await netmock({ action: 'hold', path: '/v1/gone' });
        const gone = new RnXhr();
        gone.open('GET', 'http://localhost:3000/api/v1/gone');
        gone.send();
        gone.readyState = 0;
        await netmock({ action: 'release' });
        await new Promise((r) => setTimeout(r, 5));
        expect(sent).toHaveLength(3);
      });
    } finally {
      g.XMLHttpRequest = before;
    }
  });
});
