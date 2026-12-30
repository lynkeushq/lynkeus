import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { makeFastsimCommands } from '../commands/fastsim.js';
import { credentialsPath, login, loginCommands, savedLogin, saveLogin, signedInToken, withCredentialsLock } from '../commands/login.js';
import type { Ctx } from '../registry.js';

const pair = crypto.generateKeyPairSync('ed25519');

type Seen = { method?: string; url?: string; auth?: string; body: string };

const body = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });

// A fake lynkeus.io: OAuth endpoints, and fastsim routes that need the bearer it issued.
// With rotate, every refresh issues a new refresh token and a used one is refused, as lynkeus.io does.
const fakeCloud = async (
  opts: { expiresIn?: number; redirectReleasesTo?: string; who?: object; rejectCode?: boolean; rotate?: boolean; refreshDelayMs?: number } = {},
) => {
  const seen: Seen[] = [];
  const issued = { code: 'code-1', access: 'lka_one', refresh: 'lkr_one', challenge: '', clientId: 'client-1', redirectUri: '', refreshes: 0, reused: 0 };
  const used = new Set<string>();
  const archive = (() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-login-src-'));
    fs.writeFileSync(path.join(dir, 'README.md'), 'hi');
    const file = `${dir}.tar.gz`;
    assert.equal(spawnSync('tar', ['-czf', file, '-C', dir, '.']).status, 0);
    return fs.readFileSync(file);
  })();
  const sha = crypto.createHash('sha256').update(archive).digest('hex');
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const text = await body(req);
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: text });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (req.url === '/.well-known/oauth-authorization-server')
      return json({ authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register` });
    if (req.url === '/register') {
      const registered = JSON.parse(text) as { client_name: string; redirect_uris: string[] };
      // lynkeus.io offers fastsim:download only to a client registered under exactly this name.
      if (registered.client_name !== 'lynkeus CLI') return json({ error: 'invalid_client_metadata' }, 400);
      issued.redirectUri = registered.redirect_uris[0] ?? '';
      return json({ client_id: issued.clientId });
    }
    if (req.url === '/token') {
      const form = new URLSearchParams(text);
      if (form.get('grant_type') === 'authorization_code') {
        const verifierOk =
          crypto
            .createHash('sha256')
            .update(form.get('code_verifier') ?? '')
            .digest('base64url') === issued.challenge;
        if (opts.rejectCode) return json({ error: 'invalid_grant', error_description: 'the code is unknown, used or expired' }, 400);
        if (form.get('code') !== issued.code || !verifierOk || form.get('redirect_uri') !== issued.redirectUri) return json({ error: 'invalid_grant' }, 400);
        return json({ access_token: issued.access, refresh_token: issued.refresh, expires_in: opts.expiresIn ?? 3600, scope: 'fastsim:download', ...opts.who });
      }
      if (form.get('grant_type') === 'refresh_token' && opts.refreshDelayMs) await new Promise((r) => setTimeout(r, opts.refreshDelayMs));
      if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === issued.refresh) {
        issued.refreshes++;
        issued.access = `lka_refreshed${issued.refreshes}`;
        if (opts.rotate) {
          used.add(issued.refresh);
          issued.refresh = `lkr_rotated${issued.refreshes}`;
        }
        return json({ access_token: issued.access, refresh_token: issued.refresh, expires_in: 3600, scope: 'fastsim:download' });
      }
      if (used.has(form.get('refresh_token') ?? '')) {
        issued.reused++;
        return json({ error: 'invalid_grant', error_description: 'the refresh token is unknown, used or expired' }, 400);
      }
      return json({ error: 'invalid_grant' }, 400);
    }
    if (req.url?.startsWith('/v1/fastsim/')) {
      if (opts.redirectReleasesTo) return res.writeHead(302, { location: opts.redirectReleasesTo }).end();
      if (req.headers.authorization !== `Bearer ${issued.access}`) return json({ error: 'bad key' }, 401);
      if (req.url === '/v1/fastsim/releases')
        return json({
          releases: [
            {
              version: '2026.11.17',
              variant: 'linux-x64-ios',
              sha256: sha,
              bytes: archive.length,
              signature: crypto.sign(null, archive, pair.privateKey).toString('base64'),
            },
          ],
        });
      return res.writeHead(200).end(archive);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, issued, close: () => server.closeAllConnections() ?? server.close() };
};

const isolate = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-login-home-'));
  process.env.XDG_CONFIG_HOME = path.join(home, 'config');
  process.env.LYNKEUS_FASTSIM_DIR = path.join(home, 'fastsim');
  delete process.env.LYNKEUS_CLOUD_KEY;
  delete process.env.LYNKEUS_REPORTS_KEY;
  return home;
};

// Plays the browser: reads the authorization URL and calls the loopback the way the service's redirect would.
const browser = (cloud: Awaited<ReturnType<typeof fakeCloud>>, answer: (url: URL) => string) => async (authorizeUrl: string) => {
  const url = new URL(authorizeUrl);
  cloud.issued.challenge = url.searchParams.get('code_challenge') ?? '';
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), 'fastsim:download');
  assert.equal(url.searchParams.get('response_type'), 'code');
  setTimeout(() => void fetch(answer(url)).catch(() => {}), 10);
  return true;
};

const goodAnswer = (url: URL) => `${url.searchParams.get('redirect_uri')}?code=code-1&state=${url.searchParams.get('state')}`;

const ctx = (flags: Record<string, unknown>): Ctx => ({ args: [], flags, passthrough: [], err: () => {} }) as unknown as Ctx;
const install = makeFastsimCommands(pair.publicKey)[0]!;

test('login runs the whole flow with PKCE, saves the sign-in with private modes and never prints the tokens', async () => {
  isolate();
  const cloud = await fakeCloud();
  const told: string[] = [];
  const saved = await login({ cloud: cloud.url, open: browser(cloud, goodAnswer), tell: (l) => told.push(l) });
  assert.equal(saved.accessToken, 'lka_one');
  assert.equal(saved.clientId, 'client-1');
  assert.ok(cloud.seen.every((s) => !s.url?.includes('lka_')));
  const file = credentialsPath();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(savedLogin(cloud.url)?.refreshToken, 'lkr_one');
  assert.ok(!told.join('\n').includes('lka_'));

  cloud.close();
});

test('login refuses a callback whose state is not ours', async () => {
  isolate();
  const cloud = await fakeCloud();
  await assert.rejects(
    login({ cloud: cloud.url, open: browser(cloud, (url) => `${url.searchParams.get('redirect_uri')}?code=code-1&state=forged`) }),
    /state that is not ours/,
  );
  assert.equal(savedLogin(cloud.url), undefined);
  assert.ok(!cloud.seen.some((s) => s.url === '/token'));
  cloud.close();
});

test('login with no browser prints the address, and a callback that never comes times out', async () => {
  isolate();
  const cloud = await fakeCloud();
  const told: string[] = [];
  await assert.rejects(login({ cloud: cloud.url, open: () => false, tell: (l) => told.push(l), timeoutMs: 50 }), /timed out/);
  assert.match(told.join('\n'), /\/authorize\?response_type=code&client_id=client-1/);
  cloud.close();
});

test('logout removes only that cloud entry', async () => {
  isolate();
  const entry = (cloud: string) => ({ cloud, clientId: 'c', accessToken: 'lka_x', expiresAt: Date.now() + 1e6, scope: 'fastsim:download' });
  saveLogin(entry('https://one.example'));
  saveLogin(entry('https://two.example'));
  const out = await loginCommands[1]!.run(ctx({ cloud: 'https://one.example' }));
  assert.match(String((out as { text: string }).text), /signed out/);
  assert.equal(savedLogin('https://one.example'), undefined);
  assert.ok(savedLogin('https://two.example'));
});

test('fastsim install with a saved sign-in sends its bearer', async () => {
  isolate();
  const cloud = await fakeCloud();
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  process.env.LYNKEUS_REPORTS_URL = cloud.url;
  const result = await install.run(ctx({ cloud: cloud.url, version: 'latest', platform: 'ios', variant: 'linux-x64-ios' }));
  assert.equal((result as { code?: number }).code, undefined, JSON.stringify(result));
  const asked = cloud.seen.filter((s) => s.url?.startsWith('/v1/fastsim/'));
  assert.ok(asked.length >= 2 && asked.every((s) => s.auth === 'Bearer lka_one'));
  delete process.env.LYNKEUS_REPORTS_URL;
  cloud.close();
});

test('a sign-in that expires within a minute is refreshed first, and the new tokens are saved', async () => {
  isolate();
  const cloud = await fakeCloud({ expiresIn: 30 });
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  const token = await signedInToken(cloud.url);
  assert.equal(token, 'lka_refreshed1');
  assert.equal(savedLogin(cloud.url)?.accessToken, 'lka_refreshed1');
  assert.ok((savedLogin(cloud.url)?.expiresAt ?? 0) > Date.now() + 3_000_000);
  const refresh = cloud.seen.find((s) => s.body.includes('grant_type=refresh_token'));
  assert.match(refresh?.body ?? '', /client_id=client-1/);
  assert.equal(await signedInToken(cloud.url), 'lka_refreshed1');
  assert.equal(cloud.issued.refreshes, 1);
  cloud.close();
});

const expireSaved = (cloudUrl: string) => {
  const file = credentialsPath();
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
  all[cloudUrl] = { ...all[cloudUrl], expiresAt: 0 };
  fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
};

const cliDir = fileURLToPath(new URL('../..', import.meta.url));
const loginModule = new URL('../commands/login.ts', import.meta.url).href;

// A separate lynkeus process that renews once a go file appears, so two of them ask at the same moment.
const renewInChild = (cloudUrl: string, go: string) => {
  const script = `
    import fs from 'node:fs';
    const { signedInToken } = await import(${JSON.stringify(loginModule)});
    process.stdout.write('ready\\n');
    while (!fs.existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 5));
    try {
      process.stdout.write(JSON.stringify({ token: await signedInToken(${JSON.stringify(cloudUrl)}) }));
    } catch (error) {
      process.stdout.write(JSON.stringify({ error: error.message }));
    }`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: cliDir, env: process.env });
  let out = '';
  let err = '';
  const ready = new Promise<void>((resolve) =>
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      if (out.startsWith('ready\n')) resolve();
    }),
  );
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
  const done = new Promise<{ token?: string; error?: string }>((resolve, reject) =>
    child.on('exit', () => {
      try {
        resolve(JSON.parse(out.replace(/^ready\n/, '')) as { token?: string; error?: string });
      } catch {
        reject(new Error(`child printed ${JSON.stringify(out)}; stderr ${err}`));
      }
    }),
  );
  return { ready, done };
};

test('two processes renewing at the same moment make one renewal and both get the new token', async (t) => {
  const home = isolate();
  const cloud = await fakeCloud({ rotate: true, refreshDelayMs: 300 });
  t.after(cloud.close);
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  expireSaved(cloud.url);
  const go = path.join(home, 'go');
  const children = [renewInChild(cloud.url, go), renewInChild(cloud.url, go)];
  await Promise.all(children.map((c) => c.ready));
  fs.writeFileSync(go, '');
  const results = await Promise.all(children.map((c) => c.done));
  assert.deepEqual(results, [{ token: 'lka_refreshed1' }, { token: 'lka_refreshed1' }]);
  assert.equal(cloud.issued.refreshes, 1);
  assert.equal(cloud.issued.reused, 0);
  assert.equal(savedLogin(cloud.url)?.refreshToken, 'lkr_rotated1');
  assert.ok(!fs.existsSync(`${credentialsPath()}.lock`));
});

test('a lock left by a process that died, or one past its age, is taken over', async (t) => {
  isolate();
  const cloud = await fakeCloud({ rotate: true });
  t.after(cloud.close);
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  const lock = `${credentialsPath()}.lock`;
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(lock, JSON.stringify({ pid: dead, host: os.hostname(), nonce: 'dead' }));
  expireSaved(cloud.url);
  const started = Date.now();
  assert.equal(await signedInToken(cloud.url), 'lka_refreshed1');
  assert.ok(Date.now() - started < 5_000);
  assert.ok(!fs.existsSync(lock));

  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), nonce: 'old' }));
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(lock, old, old);
  expireSaved(cloud.url);
  assert.equal(await signedInToken(cloud.url), 'lka_refreshed2');
  assert.ok(!fs.existsSync(lock));
});

test('a renewal waits for a live lock and then uses what its holder saved', async (t) => {
  isolate();
  const cloud = await fakeCloud({ rotate: true });
  t.after(cloud.close);
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  expireSaved(cloud.url);
  let release = () => {};
  const held = withCredentialsLock(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const waiting = signedInToken(cloud.url);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(cloud.issued.refreshes, 0);
  saveLogin({ ...savedLogin(cloud.url)!, accessToken: 'lka_from_holder', refreshToken: 'lkr_from_holder', expiresAt: Date.now() + 3_600_000 });
  release();
  await held;
  assert.equal(await waiting, 'lka_from_holder');
  assert.equal(cloud.issued.refreshes, 0);
});

test('invalid_grant after a process that skips the lock renewed first uses the tokens it saved', async (t) => {
  isolate();
  const cloud = await fakeCloud({ rotate: true });
  t.after(cloud.close);
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  expireSaved(cloud.url);
  let raced = false;
  const racing: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/token') && !raced) {
      raced = true;
      const won = (await (await fetch(input, init)).json()) as { access_token: string; refresh_token: string };
      saveLogin({ ...savedLogin(cloud.url)!, accessToken: won.access_token, refreshToken: won.refresh_token, expiresAt: Date.now() + 3_600_000 });
    }
    return fetch(input, init);
  };
  assert.equal(await signedInToken(cloud.url, racing), 'lka_refreshed1');
  assert.equal(cloud.issued.reused, 1);
  assert.equal(savedLogin(cloud.url)?.refreshToken, 'lkr_rotated1');
});

test('fastsim install with no key and no sign-in exits 2 naming both ways', async () => {
  isolate();
  const result = (await install.run(ctx({ cloud: 'https://lynkeus.io', version: 'latest', platform: 'ios', variant: 'linux-x64-ios' }))) as {
    text: string;
    code: number;
  };
  assert.equal(result.code, 2);
  assert.match(result.text, /^A step only the person can do: run `lynkeus login`/);
  assert.match(result.text, /no way to sign in to \S+/);
  assert.match(result.text, /in CI, set LYNKEUS_CLOUD_KEY.*May download Lynkeus FastSim/);
});

test('a 401 with a sign-in says to sign in again', async () => {
  isolate();
  const cloud = await fakeCloud();
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  cloud.issued.access = 'lka_revoked';
  const result = (await install.run(ctx({ cloud: cloud.url, version: 'latest', platform: 'ios', variant: 'linux-x64-ios' }))) as { text: string; code: number };
  assert.equal(result.code, 2);
  assert.match(result.text, /sign in again with lynkeus login/);
  cloud.close();
});

test('a redirect from the service is not followed with the bearer', async () => {
  isolate();
  let elsewhereHit = false;
  const elsewhere = createServer((_req, res) => {
    elsewhereHit = true;
    res.end('{}');
  });
  await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/steal`;
  const cloud = await fakeCloud({ redirectReleasesTo: target });
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  const result = (await install.run(ctx({ cloud: cloud.url, version: 'latest', platform: 'ios', variant: 'linux-x64-ios' }))) as { text: string; code: number };
  assert.equal(result.code, 1);
  assert.equal(elsewhereHit, false);
  cloud.close();
  elsewhere.close();
});

const flagsFor = (cloud: string, extra: Record<string, unknown> = {}) => ({ cloud, version: 'latest', platform: 'ios', variant: 'linux-x64-ios', ...extra });
type Out = { text: string; code?: number };

const withTty = (cloud: Awaited<ReturnType<typeof fakeCloud>>, o: { tty?: boolean; answer?: (url: URL) => void } = {}) => {
  const opened: string[] = [];
  const open = browser(cloud, goodAnswer);
  const command = makeFastsimCommands(pair.publicKey, {
    tty: () => o.tty ?? true,
    open: async (url) => {
      opened.push(url);
      o.answer?.(new URL(url));
      return open(url);
    },
  });
  return { opened, install: command[0]!, grant: command[1]! };
};

const attempts = (cloud: Awaited<ReturnType<typeof fakeCloud>>) => cloud.seen.filter((s) => s.url === '/v1/fastsim/releases').map((s) => s.auth);

test('fastsim install with nothing saved signs in at a terminal, then installs with the new bearer', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  const { opened, install: cmd } = withTty(cloud);
  const messages: string[] = [];
  const result = (await cmd.run({ ...ctx(flagsFor(cloud.url)), err: (l: string) => messages.push(l) } as Ctx)) as Out;
  assert.equal(result.code, undefined, JSON.stringify(result));
  assert.equal(opened.length, 1);
  assert.ok(messages.includes(`No key or sign-in for ${cloud.url}: opening the browser to sign in (lynkeus login)…`));
  assert.deepEqual(new Set(attempts(cloud)), new Set(['Bearer lka_one']));
  assert.equal(savedLogin(cloud.url)?.accessToken, 'lka_one');
  cloud.close();
});

test('fastsim install --no-browser prints the sign-in address instead of opening it', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  const { opened, install: cmd } = withTty(cloud);
  const messages: string[] = [];
  const pending = cmd.run({ ...ctx(flagsFor(cloud.url, { 'no-browser': true })), err: (l: string) => messages.push(l) } as Ctx);
  const address = async () => {
    for (let i = 0; i < 200; i++) {
      const line = messages.find((m) => m.includes('/authorize'));
      if (line) return new URL(line.slice(line.indexOf('http')));
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('no address printed');
  };
  const url = await address();
  cloud.issued.challenge = url.searchParams.get('code_challenge') ?? '';
  await fetch(goodAnswer(url));
  assert.equal(((await pending) as Out).code, undefined);
  assert.equal(opened.length, 0);
  cloud.close();
});

test('fastsim install without a terminal, in CI or over MCP keeps exit 2 and opens nothing', async () => {
  isolate();
  const cloud = await fakeCloud();
  const cases: [string, ReturnType<typeof withTty>, Record<string, unknown>][] = [
    ['no tty', withTty(cloud, { tty: false }), {}],
    ['CI', withTty(cloud), { CI: '1' }],
    ['mcp', withTty(cloud), { attached: true }],
  ];
  for (const [name, { opened, install: cmd }, extra] of cases) {
    if ('CI' in extra) process.env.CI = '1';
    else delete process.env.CI;
    const result = (await cmd.run({ ...ctx(flagsFor(cloud.url)), attached: 'attached' in extra } as Ctx)) as Out;
    assert.equal(result.code, 2, name);
    assert.match(result.text, /May download Lynkeus FastSim/, name);
    assert.equal(opened.length, 0, name);
  }
  delete process.env.CI;
  assert.equal(cloud.seen.length, 0);
  assert.equal(savedLogin(cloud.url), undefined);
  cloud.close();
});

test('fastsim grant exits 2 without a terminal and signs in at one', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  const quiet = withTty(cloud, { tty: false });
  const refused = (await quiet.grant.run(ctx(flagsFor(cloud.url)))) as Out;
  assert.equal(refused.code, 2);
  assert.equal(quiet.opened.length, 0);
  const person = withTty(cloud);
  await person.grant.run(ctx(flagsFor(cloud.url)));
  assert.equal(person.opened.length, 1);
  assert.equal(savedLogin(cloud.url)?.accessToken, 'lka_one');
  cloud.close();
});

test('a refused saved sign-in at a terminal signs in once and retries once', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  cloud.issued.access = 'lka_revoked';
  const { opened, install: cmd } = withTty(cloud, {
    answer: () => {
      cloud.issued.access = 'lka_two';
    },
  });
  cloud.seen.length = 0;
  const messages: string[] = [];
  const result = (await cmd.run({ ...ctx(flagsFor(cloud.url)), err: (l: string) => messages.push(l) } as Ctx)) as Out;
  assert.equal(result.code, undefined, JSON.stringify(result));
  assert.equal(opened.length, 1);
  assert.ok(messages.some((m) => /was refused \(ended or revoked\)/.test(m)));
  assert.deepEqual(attempts(cloud), ['Bearer lka_one', 'Bearer lka_two']);
  cloud.close();
});

test('a refused saved sign-in without a terminal says first that only the person can sign in, and opens nothing', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  cloud.issued.access = 'lka_revoked';
  const { opened, install: cmd } = withTty(cloud, { tty: false });
  const result = (await cmd.run(ctx(flagsFor(cloud.url)))) as Out;
  assert.equal(result.code, 2);
  assert.match(result.text.split('\n')[0] ?? '', /^A step only the person can do: run `lynkeus login` in a terminal/);
  assert.match(result.text, /sign in again with lynkeus login/);
  assert.equal(opened.length, 0);
  cloud.close();
});

test('a sign-in whose refresh the service no longer takes, without a terminal, says first that only the person can sign in', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  const file = credentialsPath();
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
  all[cloud.url] = { ...all[cloud.url], expiresAt: 0, refreshToken: 'lkr_used' };
  fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  const { opened, install: cmd } = withTty(cloud, { tty: false });
  const result = (await cmd.run(ctx(flagsFor(cloud.url)))) as Out;
  assert.equal(result.code, 2);
  assert.match(result.text.split('\n')[0] ?? '', /^A step only the person can do/);
  assert.match(result.text, /could not be renewed.*invalid_grant/);
  assert.equal(opened.length, 0);
  cloud.close();
});

test('a renewal the network cut is not an ended sign-in: it says to try again, and keeps what was saved', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  const file = credentialsPath();
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
  all[cloud.url] = { ...all[cloud.url], expiresAt: 0 };
  fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  const { opened, install: cmd } = withTty(cloud);
  cloud.close();
  const said = await Promise.resolve(cmd.run(ctx(flagsFor(cloud.url)))).then(
    (r) => (r as Out).text,
    (e: Error) => e.message,
  );
  assert.match(said, /cannot renew the saved sign-in .* try again in a moment/);
  assert.doesNotMatch(said, /only the person/);
  assert.equal(opened.length, 0);
  assert.equal(savedLogin(cloud.url)?.refreshToken, all[cloud.url]!.refreshToken);
});

test('a check with a short limit does not cut the renewal it needs: that would lose the new sign-in', async () => {
  isolate();
  delete process.env.LYNKEUS_CLOUD_KEY;
  delete process.env.LYNKEUS_REPORTS_KEY;
  const cacheBefore = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-cache-'));
  const cloud = 'https://cloud.example.com';
  fs.mkdirSync(path.dirname(credentialsPath()), { recursive: true });
  fs.writeFileSync(credentialsPath(), JSON.stringify({ [cloud]: { cloud, clientId: 'c', accessToken: 'old', refreshToken: 'r1', expiresAt: 0, scope: 's' } }));
  const { fastsimEntitlement } = await import('../commands/fastsim.js');
  const short = AbortSignal.timeout;
  const limits = new Map<AbortSignal, number>();
  AbortSignal.timeout = (ms: number) => {
    const signal = short.call(AbortSignal, ms);
    limits.set(signal, ms);
    return signal;
  };
  const given: Record<string, number | undefined> = {};
  try {
    await fastsimEntitlement({
      cloud,
      fetchImpl: async (input, init) => {
        const at = new URL(String(input)).pathname;
        given[at] = limits.get(init!.signal!);
        if (at.startsWith('/.well-known'))
          return Response.json({ authorization_endpoint: `${cloud}/a`, token_endpoint: `${cloud}/t`, registration_endpoint: `${cloud}/r` });
        if (at === '/t') return Response.json({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 });
        return Response.json({ releases: [] });
      },
    });
  } finally {
    AbortSignal.timeout = short;
    if (cacheBefore === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = cacheBefore;
  }
  assert.equal(given['/t'], 15_000);
  assert.equal(given['/v1/fastsim/releases'], 4000);
  assert.equal(savedLogin(cloud)?.refreshToken, 'r2');
});

test('status says that the saved sign-in has ended, and nothing when the service cannot be reached', async () => {
  isolate();
  delete process.env.LYNKEUS_CLOUD_KEY;
  delete process.env.LYNKEUS_REPORTS_KEY;
  const cloud = 'https://cloud.example.com';
  fs.mkdirSync(path.dirname(credentialsPath()), { recursive: true });
  fs.writeFileSync(
    credentialsPath(),
    JSON.stringify({ [cloud]: { cloud, clientId: 'c', accessToken: 'old', refreshToken: 'used', expiresAt: 0, scope: 's' } }),
  );
  const kit = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-kit-'));
  fs.mkdirSync(path.join(kit, 'share'));
  fs.writeFileSync(path.join(kit, 'share', 'licensed'), 'darwin-arm64-ios\n');
  const { fastsimRefusal } = await import('../commands/fastsim.js');
  const service: typeof fetch = async (input) =>
    String(input).includes('/.well-known')
      ? Response.json({ authorization_endpoint: `${cloud}/a`, token_endpoint: `${cloud}/t`, registration_endpoint: `${cloud}/r` })
      : Response.json({ error: 'invalid_grant' }, { status: 400 });
  assert.match((await fastsimRefusal([kit], { cloud, fetchImpl: service })) ?? '', /sign-in has ended .*lynkeus login/);
  assert.equal(await fastsimRefusal([kit], { cloud, fetchImpl: () => Promise.reject(new Error('offline')) }), undefined);
});

test('an ended saved sign-in at a terminal signs in again, then installs', async () => {
  isolate();
  delete process.env.CI;
  const cloud = await fakeCloud();
  await login({ cloud: cloud.url, open: browser(cloud, goodAnswer) });
  const file = credentialsPath();
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
  all[cloud.url] = { ...all[cloud.url], expiresAt: 0, refreshToken: undefined };
  fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  const { opened, install: cmd } = withTty(cloud, {
    answer: () => {
      cloud.issued.access = 'lka_two';
    },
  });
  cloud.seen.length = 0;
  const messages: string[] = [];
  const result = (await cmd.run({ ...ctx(flagsFor(cloud.url)), err: (l: string) => messages.push(l) } as Ctx)) as Out;
  assert.equal(result.code, undefined, JSON.stringify(result));
  assert.equal(opened.length, 1);
  assert.ok(messages.some((m) => /has ended/.test(m)));
  assert.deepEqual(attempts(cloud), ['Bearer lka_two']);
  cloud.close();
});

// Like `browser`, but keeps what the loopback answered so the page can be read.
const browserPage = (cloud: Awaited<ReturnType<typeof fakeCloud>>, answer: (url: URL) => string) => {
  const page: { response?: Response; html: string } = { html: '' };
  const open = async (authorizeUrl: string) => {
    const url = new URL(authorizeUrl);
    cloud.issued.challenge = url.searchParams.get('code_challenge') ?? '';
    setTimeout(
      () =>
        void fetch(answer(url))
          .then(async (r) => {
            page.response = r;
            page.html = await r.text();
          })
          .catch(() => {}),
      10,
    );
    return true;
  };
  return { page, open };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const who = { organization: { id: 'org-1', name: 'Acme' }, account: { email: 'ana@example.test' } };

test('the success page names the organization and the account, with the command and the security headers', async () => {
  isolate();
  const cloud = await fakeCloud({ who });
  const b = browserPage(cloud, goodAnswer);
  const saved = await login({ cloud: cloud.url, open: b.open, command: 'lynkeus fastsim install --platform android' });
  await settle();
  assert.equal(saved.organization?.name, 'Acme');
  assert.equal(savedLogin(cloud.url)?.account?.email, 'ana@example.test');
  assert.equal(savedLogin(cloud.url)?.organization?.id, 'org-1');
  assert.match(b.page.html, /You're signed in/);
  assert.match(b.page.html, /signed in to <b>Acme<\/b> as <b>ana@example\.test<\/b>\. Go back to your terminal: it carries on from here\./);
  assert.match(b.page.html, /<code>lynkeus fastsim install --platform android<\/code>/);
  assert.ok(b.page.html.includes(`<a href="${cloud.url}/#members">Members</a> on 127.0.0.1:`));
  const h = b.page.response!.headers;
  assert.equal(h.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(h.get('cache-control'), 'no-store');
  assert.equal(h.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  assert.equal(h.get('referrer-policy'), 'no-referrer');
  assert.ok(!/<script|<link|src="http|url\(http/i.test(b.page.html));
  cloud.close();
});

test('the success page escapes the names the service sent', async () => {
  isolate();
  const cloud = await fakeCloud({ who: { organization: { id: 'o', name: '<script>alert(1)</script>' }, account: { email: 'a"<b>@x.test' } } });
  const b = browserPage(cloud, goodAnswer);
  await login({ cloud: cloud.url, open: b.open });
  await settle();
  assert.ok(!b.page.html.includes('<script>'));
  assert.ok(b.page.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(b.page.html.includes('a&quot;&lt;b&gt;@x.test'));
  cloud.close();
});

test('an older service that names nobody gets the short success page and the old printed line', async () => {
  isolate();
  const cloud = await fakeCloud();
  const b = browserPage(cloud, goodAnswer);
  const saved = await login({ cloud: cloud.url, open: b.open });
  await settle();
  assert.match(b.page.html, /The Lynkeus CLI is signed in\. Go back to your terminal: it carries on from here\./);
  assert.match(b.page.html, /<code>lynkeus login<\/code>/);
  assert.equal(saved.organization, undefined);
  assert.equal(savedLogin(cloud.url)?.account, undefined);
  cloud.close();
});

// Runs `lynkeus login --no-browser`, plays the browser from the address it prints, and returns its answer.
const runLogin = async (cloud: Awaited<ReturnType<typeof fakeCloud>>) => {
  const told: string[] = [];
  const run = loginCommands[0]!.run({ ...ctx({ cloud: cloud.url, 'no-browser': true }), err: (l: string) => told.push(l) } as Ctx) as Promise<{
    text: string;
    json: Record<string, unknown>;
  }>;
  for (let i = 0; i < 100 && !told.some((l) => l.includes('/authorize?')); i++) await settle();
  const url = new URL(told.join('\n').match(/https?:\/\/\S+\/authorize\?\S+/)![0]);
  cloud.issued.challenge = url.searchParams.get('code_challenge') ?? '';
  await fetch(goodAnswer(url));
  return run;
};

test('lynkeus login prints who it signed in as and never a token', async () => {
  isolate();
  const cloud = await fakeCloud({ who });
  const result = await runLogin(cloud);
  assert.equal(result.text, `signed in to ${cloud.url} as ana@example.test in Acme (fastsim:download); saved in ${credentialsPath()}`);
  assert.ok(!JSON.stringify(result).includes('lka_') && !JSON.stringify(result).includes('lkr_'));
  cloud.close();
});

test("lynkeus login prints today's line when the service names nobody", async () => {
  isolate();
  const cloud = await fakeCloud();
  const result = await runLogin(cloud);
  assert.equal(result.text, `signed in to ${cloud.url} (fastsim:download); saved in ${credentialsPath()}`);
  cloud.close();
});

const failure = async (opts: Parameters<typeof fakeCloud>[0], answer: (url: URL) => string) => {
  isolate();
  const cloud = await fakeCloud(opts);
  const b = browserPage(cloud, answer);
  const outcome = await login({ cloud: cloud.url, open: b.open }).then(
    () => undefined,
    (e: Error) => e,
  );
  await settle();
  cloud.close();
  return { page: b.page, outcome, cloud };
};

const redirectWith = (query: (url: URL) => string) => (url: URL) => `${url.searchParams.get('redirect_uri')}?${query(url)}`;

test('the failure page for Deny says nothing was shared, and the command to try again', async () => {
  const f = await failure(
    {},
    redirectWith((u) => `error=access_denied&state=${u.searchParams.get('state')}`),
  );
  assert.equal(f.outcome?.message, `You chose Deny on ${new URL(f.cloud.url).host}: not signed in. To try again: lynkeus login`);
  assert.match(f.page.html, /The sign-in did not finish/);
  assert.match(f.page.html, /You chose <b>Deny<\/b>, so the Lynkeus CLI is not signed in\. Nothing was shared with it\./);
  assert.match(f.page.html, /To try again, run this in your terminal:/);
  assert.match(f.page.html, /<code>npx lynkeus login<\/code>/);
  assert.match(f.page.html, /You can close this tab\./);
  assert.equal(f.page.response?.headers.get('cache-control'), 'no-store');
  assert.equal(savedLogin(f.cloud.url), undefined);
});

test('the failure page for a state that is not ours says it was ignored', async () => {
  const f = await failure(
    {},
    redirectWith(() => 'code=code-1&state=forged'),
  );
  assert.match(f.page.html, /This answer was not for the sign-in this terminal started, so it was ignored\./);
  assert.ok(!f.page.html.includes("You're signed in"));
});

test('the failure page shows the service error, escaped', async () => {
  const f = await failure(
    {},
    redirectWith((u) => `error=server_error&error_description=${encodeURIComponent('<b>access denied</b>')}&state=${u.searchParams.get('state')}`),
  );
  assert.match(f.page.html, /&lt;b&gt;access denied&lt;\/b&gt;/);
  assert.ok(!f.page.html.includes('<b>access denied'));
  const g = await failure(
    {},
    redirectWith((u) => `error=temporarily_unavailable&state=${u.searchParams.get('state')}`),
  );
  assert.match(g.page.html, /temporarily_unavailable/);
});

test('a failed token exchange shows the failure page, not "signed in", and saves nothing', async () => {
  const f = await failure({ rejectCode: true }, goodAnswer);
  assert.match(f.outcome?.message ?? '', /cannot finish the sign-in/);
  assert.match(f.page.html, /did not accept the sign-in: invalid_grant: the code is unknown, used or expired\./);
  assert.ok(!f.page.html.includes("You're signed in"));
  assert.equal(savedLogin(f.cloud.url), undefined);
});

test('the loopback answers only one callback', async () => {
  isolate();
  const cloud = await fakeCloud({ who });
  let second = 0;
  const open = async (authorizeUrl: string) => {
    const url = new URL(authorizeUrl);
    cloud.issued.challenge = url.searchParams.get('code_challenge') ?? '';
    setTimeout(() => {
      void fetch(goodAnswer(url)).catch(() => {});
      void fetch(goodAnswer(url))
        .then((r) => (second = r.status))
        .catch(() => {});
    }, 10);
    return true;
  };
  try {
    await login({ cloud: cloud.url, open });
    await settle();
    // On a busy machine the sign-in may end, and close its server, before the second one arrives: refused as well.
    assert.ok(second === 404 || second === 0, `the second callback was answered ${second}`);
  } finally {
    cloud.close();
  }
});
