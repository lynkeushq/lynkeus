import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { crawlLogin, fixturesOf } from '../commands/runs.js';
import type { Ctx } from '../registry.js';

test("crawl.login's macro calls the project's fixtures, started on first use and ended with the command", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-crawl-login-'));
  const server = path.join(dir, 'fixtures.mjs');
  fs.writeFileSync(
    server,
    "import readline from 'node:readline';\nfor await (const line of readline.createInterface({ input: process.stdin })) { const r = JSON.parse(line); console.log(JSON.stringify({ ok: r.command === 'create_user', user_id: 'u_1', error: r.command === 'create_user' ? undefined : `no ${r.command}` })); }\n",
  );
  const config = {
    crawl: { login: 'app.signIn' },
    cases: { fixtures: { command: `node ${server}` }, macros: { 'app.signIn': [{ create_user: { as: 'u' } }] } },
  };
  const ctx = {
    root: dir,
    config,
    attached: false,
    flags: {},
    args: [],
    out: () => undefined,
    err: () => undefined,
    device: async () => {
      throw new Error('no app in this test');
    },
  } as unknown as Ctx;
  const fixtures = fixturesOf(ctx);
  const login = crawlLogin(ctx, fixtures.get);
  assert.equal(typeof login, 'object');
  try {
    const failed = await (login as Exclude<typeof login, string | undefined>).signIn();
    assert.equal(failed, undefined, failed);
  } finally {
    fixtures.close();
  }
});
