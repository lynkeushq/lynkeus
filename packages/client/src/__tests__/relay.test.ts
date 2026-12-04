import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { type WebSocket, WebSocketServer } from 'ws';

import { RelayClient, relayBackend, relayService } from '../relay.js';

const listenHttp = async (server: http.Server) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
};

type Wire = { id: string; status: number; headers: Record<string, string>; body: string };
const next = (socket: WebSocket) => new Promise<Wire>((resolve) => socket.once('message', (data) => resolve(JSON.parse(String(data)) as Wire)));

test('a relay forwards only requests under its prefix to the loopback backend', async () => {
  let backendHits = 0;
  let seenAppHeader: string | undefined;
  const backend = http.createServer((req, res) => {
    backendHits++;
    seenAppHeader = req.headers['x-app-header'] as string | undefined;
    if (req.url === '/api/large') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(Buffer.alloc(8 * 1024 * 1024 + 1));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const backendPort = await listenHttp(backend);
  const cloud = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => cloud.once('listening', resolve));
  const cloudPort = (cloud.address() as { port: number }).port;
  let app: WebSocket | undefined;
  let authorization: string | undefined;
  cloud.on('connection', (socket, request) => {
    app = socket;
    authorization = request.headers.authorization;
  });
  const token = `relay_${'a'.repeat(64)}`;
  const socketSecret = `relaysock_${'b'.repeat(64)}`;
  const client = new RelayClient({ cloud: `ws://127.0.0.1:${cloudPort}`, token, socketSecret, backend: `http://127.0.0.1:${backendPort}`, prefix: '/api/' });
  await client.listen();
  try {
    if (!app) throw new Error('relay did not attach');
    // The socket is opened with the CLI's secret, never with the token the app's URL carries.
    assert.equal(authorization, `Bearer ${socketSecret}`);

    const requested = next(app);
    app.send(JSON.stringify({ id: 'one', method: 'GET', path: '/api/ping?x=1', headers: { 'x-app-header': 'app-secret' } }));
    const answer = await requested;
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(Buffer.from(answer.body, 'base64').toString()), { ok: true, path: '/api/ping?x=1' });
    assert.equal(seenAppHeader, 'app-secret');

    const refused = next(app);
    app.send(JSON.stringify({ id: 'two', method: 'GET', path: '/admin', headers: {} }));
    assert.equal((await refused).status, 403);
    const escaped = next(app);
    app.send(JSON.stringify({ id: 'three', method: 'GET', path: '//example.test/admin', headers: {} }));
    assert.equal((await escaped).status, 403);
    for (const [n, path] of ['/api/..%2fadmin', '/api/%5cadmin', '/api/%2e%2e/admin', '/api/a%00'].entries()) {
      const encoded = next(app);
      app.send(JSON.stringify({ id: `enc-${n}`, method: 'GET', path, headers: {} }));
      assert.equal((await encoded).status, 403, path);
    }
    assert.equal(backendHits, 1);

    const oversized = next(app);
    app.send(JSON.stringify({ id: 'four', method: 'POST', path: '/api/upload', headers: {}, body: Buffer.alloc(1024 * 1024 + 1).toString('base64') }));
    assert.equal((await oversized).status, 413);
    assert.equal(backendHits, 1);

    const large = next(app);
    app.send(JSON.stringify({ id: 'five', method: 'GET', path: '/api/large', headers: {} }));
    assert.equal((await large).status, 413);
    assert.equal(backendHits, 2);

    const valid = next(app);
    app.send(JSON.stringify({ id: 'six', method: 'POST', path: '/api/upload', headers: {}, body: Buffer.alloc(900 * 1024).toString('base64') }));
    assert.equal((await valid).status, 200);
    assert.equal(backendHits, 3);
  } finally {
    client.close();
    await client.finished;
    backend.close();
    cloud.close();
  }
});

test('the relay refuses non-loopback backends and malformed tokens', () => {
  assert.throws(() => relayBackend('https://example.test'), /loopback/);
  assert.throws(() => relayBackend('http://10.0.2.2:3000'), /loopback/);
  assert.throws(() => relayService('http://10.0.2.2:8787'), /TLS/);
  assert.throws(() => relayBackend('http://user:pass@127.0.0.1'), /credentials/);
  const socketSecret = `relaysock_${'b'.repeat(64)}`;
  assert.throws(() => new RelayClient({ cloud: 'https://example.test', token: 'short', socketSecret, backend: 'http://127.0.0.1' }), /token/);
  assert.throws(
    () =>
      new RelayClient({
        cloud: 'https://example.test',
        token: `relay_${'a'.repeat(64)}`,
        socketSecret: `relay_${'a'.repeat(64)}`,
        backend: 'http://127.0.0.1',
      }),
    /socket secret/,
  );
  assert.throws(
    () =>
      new RelayClient({ cloud: 'https://example.test', token: `relay_${'a'.repeat(64)}`, socketSecret, backend: 'http://127.0.0.1', prefix: '/api/../admin' }),
    /prefix/,
  );
});

test('an IPv6 loopback address is a loopback address', () => {
  assert.equal(relayBackend('http://[::1]:3000').hostname, '[::1]');
  assert.equal(relayService('ws://[::1]:8787').hostname, '[::1]');
  assert.throws(() => relayBackend('http://[2001:db8::1]:3000'), /loopback/);
  assert.throws(() => relayService('ws://[2001:db8::1]:8787'), /TLS/);
});

test('by default a relay forwards every path and every header but hop-by-hop ones; headers narrows them', async () => {
  const seen: { url?: string; headers: http.IncomingHttpHeaders }[] = [];
  const backend = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const backendPort = await listenHttp(backend);
  const cloud = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => cloud.once('listening', resolve));
  const cloudPort = (cloud.address() as { port: number }).port;
  const sockets: WebSocket[] = [];
  cloud.on('connection', (socket) => sockets.push(socket));
  const token = `relay_${'a'.repeat(64)}`;
  const socketSecret = `relaysock_${'b'.repeat(64)}`;
  const options = { cloud: `ws://127.0.0.1:${cloudPort}`, token, socketSecret, backend: `http://127.0.0.1:${backendPort}` };
  const open = new RelayClient(options);
  const narrow = new RelayClient({ ...options, headers: ['X-Trace'] });
  await open.listen();
  await narrow.listen();
  try {
    const [first, second] = sockets;
    if (!first || !second) throw new Error('relay did not attach');
    const headers = { 'x-trace': 't1', 'x-custom': 'c1', connection: 'keep-alive, x-custom', 'transfer-encoding': 'chunked' };
    const all = next(first);
    first.send(JSON.stringify({ id: 'a', method: 'GET', path: '/orders/1', headers }));
    assert.equal((await all).status, 200);
    const some = next(second);
    second.send(JSON.stringify({ id: 'b', method: 'GET', path: '/orders/2', headers }));
    assert.equal((await some).status, 200);
    assert.equal(seen[0]?.url, '/orders/1');
    assert.equal(seen[0]?.headers['x-trace'], 't1');
    assert.equal(seen[0]?.headers['x-custom'], 'c1');
    assert.equal(seen[0]?.headers['transfer-encoding'], undefined);
    assert.equal(seen[1]?.headers['x-trace'], 't1');
    assert.equal(seen[1]?.headers['x-custom'], undefined);
  } finally {
    open.close();
    narrow.close();
    backend.close();
    cloud.close();
  }
});
