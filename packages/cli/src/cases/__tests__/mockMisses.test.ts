import assert from 'node:assert/strict';
import test from 'node:test';

import type { RequestRecord } from 'lynkeus-protocol';

import { describeEscapes, describeMockMiss, describeSocketMiss, givenUpWhileHeld, ruleKeyOf } from '../mockMisses.js';

const sent = (id: number, method: string, url: string, mocked = false): RequestRecord => ({ id, method, url, startedAt: 0, ...(mocked ? { mocked } : {}) });

test('a mock command line names its rule as a host lists it', () => {
  assert.equal(ruleKeyOf(['mock', 'get /a', '--status', '500']), 'GET /a');
  assert.equal(ruleKeyOf(['os', 'mock', '/a']), '* /a');
  assert.equal(ruleKeyOf(['mock', '--clear']), undefined);
});

test('a request the rule fits that came before the rule is said as such, also after a relaunch set the rules again', () => {
  const rule = { method: 'GET', path: '/api/v1/apps/abc' };
  const requests = [sent(5, 'GET', 'https://auth.example.com/api/v1/apps/abc'), sent(7, 'POST', 'http://localhost/api/session')];
  assert.equal(
    describeMockMiss('mock rule GET /api/v1/apps/abc', rule, requests, { from: 6 }),
    'mock rule GET /api/v1/apps/abc never matched: the app asked for GET /api/v1/apps/abc before the rule was set, so it went to the network then, and did not ask again; set the mock before the step that makes the request',
  );
  assert.match(
    describeMockMiss('mock rule GET /api/v1/apps/abc', rule, requests, { from: 6, again: true }),
    /before the rule was set again after the app started anew/,
  );
});

test('a rule naming the exact path a request list shows fits the request sent with an empty query', () => {
  const rule = { method: 'POST', path: '/api/v3/deposit_applications/' };
  assert.match(
    describeMockMiss('mock rule POST /api/v3/deposit_applications/', rule, [sent(4, 'POST', 'http://localhost:3006/api/v3/deposit_applications/?')], {
      from: 6,
    }),
    /the app asked for POST \/api\/v3\/deposit_applications\/ before the rule was set/,
  );
});

test('a request the rule fits that went through fetch after it was set says the rule was not in place, not a native client', () => {
  const said = describeMockMiss('mock rule GET /a/', { method: 'GET', path: '/a/' }, [sent(9, 'GET', 'http://x/a?b=1')], { from: 6 });
  assert.match(said, /^mock rule GET \/a\/ never matched, though GET \/a went to the network after it was set, through fetch, and fits it by method and path/);
  assert.match(said, /not in place when it was sent/);
  assert.doesNotMatch(said, /native HTTP client/);
});

test('a request a native client sent is said as such, with the client', () => {
  const native = { ...sent(9, 'GET', 'http://x/a'), via: 'BlobClient.fetch' };
  assert.match(
    describeMockMiss('mock rule GET /a', { method: 'GET', path: '/a' }, [native], { from: 6 }),
    /through a native HTTP client \(BlobClient\.fetch\)/,
  );
});

test('a rule with times 0 is said to allow no answer, and how to make it unlimited', () => {
  const said = describeMockMiss('mock rule GET /a', { method: 'GET', path: '/a', times: 0 }, [sent(9, 'GET', 'http://x/a')], { from: 6 });
  assert.equal(
    said,
    'mock rule GET /a never matched: its times is 0, so it may answer no request; GET /a fits it and went to the network. Leave times out for a rule that answers every matching request',
  );
});

test('the part that differs is named: the method, a host in the rule, or the path', () => {
  assert.equal(
    describeMockMiss('mock rule GET /orders', { method: 'GET', path: '/orders' }, [sent(2, 'POST', 'http://x/orders')], { from: 1 }),
    'mock rule GET /orders never matched: POST /orders went to the network; its path fits the rule, its method does not (the rule says GET)',
  );
  assert.match(
    describeMockMiss('mock rule GET https://auth.example.com/apps', { method: 'GET', path: 'https://auth.example.com/apps' }, [
      sent(2, 'GET', 'https://auth.example.com/apps'),
    ]),
    /its path names a scheme and host \(https:\/\/auth\.example\.com\/apps\), and a rule matches the path and query of a request only/,
  );
  assert.match(
    describeMockMiss(
      'mock rule GET /orders/7',
      { method: 'GET', path: '/orders/7' },
      [sent(2, 'GET', 'http://x/news'), sent(3, 'GET', 'http://x/orders/7', true)],
      {
        from: 1,
      },
    ),
    /never matched: GET \/orders\/7 fits it and another mock rule answered it first/,
  );
  assert.equal(
    describeMockMiss('mock rule GET /feed', { method: 'GET', path: '/feed' }, [sent(2, 'GET', 'http://x/api/news'), sent(3, 'GET', 'http://x/n', true)], {
      from: 1,
    }),
    "mock rule GET /feed never matched; GET /api/news went to the network, and none has a path that contains the rule's (a trailing slash on either does not matter)",
  );
  assert.equal(describeMockMiss('mock rule GET /feed', { method: 'GET', path: '/feed' }, [], { from: 1 }), 'mock rule GET /feed never matched');
});

test('a rule no HTTP request fits, in an app that keeps a WebSocket, says app.mock cannot answer a socket', () => {
  const rule = { method: 'GET', path: '/api/cable' };
  const requests = [sent(3, 'GET', 'http://localhost/api/home')];
  const miss = describeMockMiss('mock rule GET /api/cable', rule, requests, { from: 1 }, ['@rails/actioncable']);
  assert.match(miss, /^mock rule GET \/api\/cable never matched; GET \/api\/home went to the network/);
  assert.match(
    miss,
    /If it is a WebSocket endpoint \(this app depends on @rails\/actioncable, which talks over one\), a route does not name it.*app\.mock: \{ socket:/,
  );
  // A request that fits the rule's path explains the miss on its own; an app with no socket client gets no such note.
  assert.doesNotMatch(
    describeMockMiss('mock rule GET /api/home', { method: 'GET', path: '/api/home' }, requests, { from: 5 }, ['@rails/actioncable']),
    /WebSocket/,
  );
  assert.doesNotMatch(describeMockMiss('mock rule GET /api/cable', rule, requests, { from: 1 }), /WebSocket/);
});

test('a held request the app gave up on is told from one it still waits for', () => {
  const failed = { ...sent(4, 'POST', 'http://x/api/sessions?v=1'), status: 0, ms: 20_004 };
  const held = [{ method: 'POST', path: '/api/sessions?v=1' }];
  assert.deepEqual(givenUpWhileHeld(held, [failed]), [failed]);
  // One held, one waited for: the failed one went before the hold.
  assert.deepEqual(givenUpWhileHeld(held, [failed, sent(5, 'POST', 'http://x/api/sessions?v=1')]), []);
  assert.deepEqual(givenUpWhileHeld([...held, ...held], [failed, sent(5, 'POST', 'http://x/api/sessions?v=1')]), [failed]);
  assert.deepEqual(givenUpWhileHeld(held, [{ ...sent(4, 'GET', 'http://x/api/sessions'), status: 0 }]), []);
});

test('a request sent before the mocks were in force again is said, one held, mocked or past a counted rule is not', () => {
  const rules = [
    { method: 'GET', path: '/a' },
    { method: '*', path: '/b', times: 1 },
  ];
  assert.match(describeEscapes(rules, [sent(1, 'GET', 'http://x/a')], []) ?? '', /^GET \/a went to the network as the app started again/);
  assert.equal(describeEscapes(rules, [sent(1, 'GET', 'http://x/a', true), sent(2, 'GET', 'http://x/b'), sent(3, 'GET', 'http://x/c')], []), undefined);
  assert.equal(describeEscapes(rules, [sent(1, 'GET', 'http://x/a')], [{ method: 'GET', path: '/a' }]), undefined);
});

test('a socket rule that did nothing says whether its socket spoke at all; one that worked says nothing', () => {
  const rule = { socket: '/cable', message: 'balance', does: 'drop', hits: 0, arrived: 0 };
  assert.match(describeSocketMiss(rule) ?? '', /^mock drop socket \/cable message balance never matched: no message came on a socket/);
  assert.match(describeSocketMiss({ ...rule, arrived: 3 }) ?? '', /3 messages came on that socket, and none was one it takes/);
  assert.equal(describeSocketMiss({ ...rule, arrived: 3, hits: 1 }), undefined);
  assert.match(
    describeSocketMiss({ ...rule, does: 'patch', hits: 1, arrived: 1, patched: 0, unchanged: 'the message was not JSON' }) ?? '',
    /matched 1 message and changed none: the message was not JSON/,
  );
});
