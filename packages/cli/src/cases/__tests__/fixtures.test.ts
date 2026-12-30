import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Fixtures } from '../fixtures.js';

test('a fixtures command that cannot start is not started again for every case', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-fixtures-'));
  const starts = path.join(dir, 'starts');
  const fixtures = new Fixtures({ command: `echo x >> ${starts}; echo 'cd: ../backend: No such file or directory' >&2; exit 1` }, dir);
  for (let i = 0; i < 2; i++) await assert.rejects(fixtures.call('login_state', {}), /the fixtures command ended: cd: \.\.\/backend/);
  await assert.rejects(fixtures.call('login_state', {}), /not started again in this run/);
  assert.equal(fs.readFileSync(starts, 'utf8').trim().split('\n').length, 2);
  fixtures.close();
});

test('a request names the case it belongs to, so a server can start each case afresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-fixtures-'));
  const echo = path.join(dir, 'echo.mjs');
  fs.writeFileSync(
    echo,
    "import readline from 'node:readline';\nfor await (const line of readline.createInterface({ input: process.stdin })) console.log(JSON.stringify({ ok: true, got: JSON.parse(line) }));\n",
  );
  const fixtures = new Fixtures({ command: `node ${echo}` }, dir);
  const inCase = await fixtures.call('create_user', { country: 'ar' }, 'sign-up');
  assert.deepEqual(inCase.got, { command: 'create_user', params: { country: 'ar' }, env: { COUNTRY: 'ar' }, request: 'lk-1', case: 'sign-up' });
  const alone = await fixtures.call('create_user', {});
  assert.equal((alone.got as Record<string, unknown>).case, undefined);
  fixtures.close();
});

test('a fixture that failed without a reason is asked once more, and the caller hears it; one with a reason is not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-fixtures-'));
  const server = path.join(dir, 'server.mjs');
  // The first create_user dies before it prints, as a command killed under load; the next one answers.
  fs.writeFileSync(
    server,
    "import readline from 'node:readline';\nlet n = 0;\nfor await (const line of readline.createInterface({ input: process.stdin })) { const r = JSON.parse(line); n += 1; console.log(JSON.stringify(r.command === 'create_user' ? (n === 1 ? { ok: false, error: 'no output from create_user: ' } : { ok: true, id: n }) : { ok: false, error: 'no such user' })); }\n",
  );
  const fixtures = new Fixtures({ command: `node ${server}` }, dir);
  const heard: string[] = [];
  const answer = await fixtures.call('create_user', {}, 'c', [], (note) => heard.push(note));
  assert.equal(answer.id, 2);
  assert.match(
    heard[0] ?? '',
    /^create_user failed without a reason the first time \(create_user: no output from create_user:\): the fixtures server answered, so it was neither slow nor gone.*asked once more, and answered$/,
  );
  await assert.rejects(
    fixtures.call('inspect', {}, 'c', [], (note) => heard.push(note)),
    /^Error: inspect: no such user$/,
  );
  assert.equal(heard.length, 1);
  fixtures.close();
});

const serverOf = (body: string): Fixtures => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-fixtures-'));
  fs.writeFileSync(path.join(dir, 'server.mjs'), `import readline from 'node:readline';\nconst say = (a) => console.log(JSON.stringify(a));\n${body}`);
  return new Fixtures({ command: 'exec node server.mjs', timeoutMs: 1500 }, dir);
};

test('a refused fixture says what it was sent, with the params the step did not name', async () => {
  const fixtures = serverOf(
    "for await (const line of readline.createInterface({ input: process.stdin })) say({ ok: false, error: 'Insufficient balance' });\n",
  );
  await assert.rejects(
    fixtures.call('deposit', { amount: 100, user_id: 'u-1' }, 'c', ['user_id']),
    /^Error: deposit: Insufficient balance \(asked with amount 100, user_id "u-1" \(the latest, added by cases\.refs\)\)$/,
  );
  fixtures.close();
});

test("a fixture's late answer is never taken for the next one's", async () => {
  const fixtures = serverOf(
    "for await (const line of readline.createInterface({ input: process.stdin })) { const { command } = JSON.parse(line); if (command === 'slow') setTimeout(() => say({ ok: true, of: command }), 1700); else setTimeout(() => say({ ok: true, of: command }), 400); }",
  );
  await assert.rejects(fixtures.call('slow', {}), /slow: the fixtures command did not answer within 1500 ms.*on a new connection/);
  assert.equal((await fixtures.call('create_user', {})).of, 'create_user');
  assert.equal((await fixtures.call('inspect', {})).of, 'inspect');
  fixtures.close();
});

test('a line nobody asked for is no answer to the next fixture', async () => {
  const fixtures = serverOf(
    "for await (const line of readline.createInterface({ input: process.stdin })) { const { command } = JSON.parse(line); await new Promise((r) => setTimeout(r, 50)); say({ ok: true, of: command }); say({ log: 'done' }); }",
  );
  assert.equal((await fixtures.call('a', {})).of, 'a');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await fixtures.call('b', {})).of, 'b');
  fixtures.close();
});

test('a server that repeats `request` has an answer to another request passed over', async () => {
  const fixtures = serverOf(
    "for await (const line of readline.createInterface({ input: process.stdin })) { const { command, request } = JSON.parse(line); say({ ok: true, of: 'another', request: 'lk-999' }); say({ ok: true, of: command, request }); }",
  );
  assert.equal((await fixtures.call('create_user', {})).of, 'create_user');
  fixtures.close();
});

test('closing while a fixture is awaited fails that fixture', async () => {
  const fixtures = serverOf('for await (const _ of readline.createInterface({ input: process.stdin }));');
  const asked = fixtures.call('create_user', {});
  setTimeout(() => fixtures.close(), 100);
  await assert.rejects(asked, /create_user: the fixtures command ended/);
});

test('fixtures asked at once each get their own answer', async () => {
  const fixtures = serverOf(
    'for await (const line of readline.createInterface({ input: process.stdin })) { const { command } = JSON.parse(line); await new Promise((r) => setTimeout(r, 30)); say({ ok: true, of: command }); }',
  );
  const answers = await Promise.all(['a', 'b', 'c'].map((name) => fixtures.call(name, {})));
  assert.deepEqual(
    answers.map((a) => a.of),
    ['a', 'b', 'c'],
  );
  fixtures.close();
});
