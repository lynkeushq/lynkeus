import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Fixtures, FixturesHealth } from '../fixtures.js';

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

const serverDir = (body: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-fixtures-'));
  fs.writeFileSync(path.join(dir, 'server.mjs'), `import readline from 'node:readline';\nconst say = (a) => console.log(JSON.stringify(a));\n${body}`);
  return dir;
};
const command = 'exec node server.mjs';

test('a request that others like it overtook on other connections hangs, and fails long before its time is up', async () => {
  // The user named "stuck" is never answered; every other request is, at once.
  const dir = serverDir(
    'for await (const line of readline.createInterface({ input: process.stdin })) { const { params } = JSON.parse(line); if (params.name !== "stuck@x1") say({ ok: true }); }',
  );
  const health = new FixturesHealth();
  const open = () => new Fixtures({ command, timeoutMs: 20_000 }, dir, health, { hungAfterMs: 800 });
  const [one, two] = [open(), open()];
  await two.call('create_user', { name: 'warm@x0' });
  const from = Date.now();
  const stuck = assert.rejects(
    one.call('create_user', { name: 'stuck@x1' }),
    /^Error: create_user: the fixtures command did not answer within \d+ ms, while 5 requests like it sent later were answered on other connections/,
  );
  await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 5; i++) await two.call('create_user', { name: `u${i}@x2` });
  await stuck;
  assert.ok(Date.now() - from < 10_000);
  one.close();
  two.close();
});

test('a slow request is waited for: one nothing overtook, or whose like take as long', () => {
  const health = new FixturesHealth();
  const now = Date.now();
  assert.equal(health.overtaken('a', now - 60_000), undefined);
  // Five sent later were answered, and one of them took 10 s: a minute is no hang.
  for (let i = 0; i < 5; i++) health.answered('a', 'a', now - 10_000);
  assert.equal(health.overtaken('a', now - 60_000), undefined);
  assert.equal(health.overtaken('b', now - 200_000), undefined);
  assert.equal(health.overtaken('a', now - 110_000)?.by, 5);
});

test('after a server stops answering, the next fixture asks whether it is there instead of waiting its whole time', async () => {
  const dir = serverDir(
    'import fs from "node:fs";\nfor await (const line of readline.createInterface({ input: process.stdin })) { const { command } = JSON.parse(line); if (!fs.existsSync("down")) say({ ok: true, commands: [], of: command }); }',
  );
  const health = new FixturesHealth();
  const open = () => new Fixtures({ command, timeoutMs: 3000 }, dir, health, { probeMs: 1000 });
  const [one, two] = [open(), open()];
  await one.describe();
  fs.writeFileSync(path.join(dir, 'down'), '');
  await assert.rejects(one.call('deposit', {}), /deposit: the fixtures command did not answer within 3000 ms/);
  await assert.rejects(
    two.call('create_user', {}),
    /^Error: create_user: the fixtures command did not answer within \d+ ms when asked lynkeus\.describe first: nothing has answered since deposit got no answer in \d+ ms, so create_user was not sent$/,
  );
  // Back again, it serves the next case as before.
  fs.rmSync(path.join(dir, 'down'));
  assert.equal((await two.call('create_user', {})).of, 'create_user');
  one.close();
  two.close();
});
