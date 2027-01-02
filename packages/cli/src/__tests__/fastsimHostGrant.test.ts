import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { hostGrantEnv, licensedFastsimVariant, runGrants } from '../commands/fastsim.js';
import type { Ctx } from '../registry.js';

const isolate = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-host-grant-'));
  process.env.XDG_CONFIG_HOME = path.join(home, 'config');
  process.env.XDG_CACHE_HOME = path.join(home, 'cache');
  delete process.env.LYNKEUS_CLOUD_KEY;
  delete process.env.LYNKEUS_REPORTS_KEY;
  delete process.env.LYNKEUS_REPORTS_URL;
  delete process.env.CI;
  return home;
};

const kit = (home: string, licensed: string | undefined) => {
  const dir = path.join(home, 'kit');
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'share'), { recursive: true });
  if (licensed) fs.writeFileSync(path.join(dir, 'share', 'licensed'), `${licensed}\n`);
  return `${dir}/bin/fastsim-run /app/bundle {port}`;
};

const ctxFor = (root: string, config: Ctx['config'] = {}) => {
  const messages: string[] = [];
  return { ctx: { args: [], flags: {}, passthrough: [], root, config, attached: true, err: (l: string) => messages.push(l) } as unknown as Ctx, messages };
};

const grantFetch = (status = 201, ticket?: string) => {
  const calls: { url: string; auth: string | null; body: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), body: String(init.body) });
    return new Response(
      JSON.stringify(
        status === 201
          ? { grant: 'v1.payload.sig', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), ...(ticket ? { ticket } : {}) }
          : { error: 'this organization has no Lynkeus FastSim entitlement' },
      ),
      { status, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
};

test('a FastSim host command gets a grant bound to its own nonce, never cached', async () => {
  const home = isolate();
  process.env.LYNKEUS_CLOUD_KEY = 'lk_abc';
  const command = kit(home, 'darwin-arm64-ios');
  const { ctx } = ctxFor(home);
  const { calls, fetchImpl } = grantFetch();
  const first = await hostGrantEnv(ctx, command, { fetchImpl, env: { PATH: '/bin' } });
  assert.ok('env' in first);
  const nonce = first.env.FASTSIM_GRANT_NONCE!;
  assert.match(nonce, /^[0-9a-f]{32}$/);
  assert.deepEqual(first.env, { PATH: '/bin', FASTSIM_GRANT: 'v1.payload.sig', FASTSIM_GRANT_NONCE: nonce });
  assert.ok(first.expiresAt && Date.parse(first.expiresAt) > Date.now());
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.auth, 'Bearer lk_abc');
  assert.deepEqual(JSON.parse(calls[0]!.body), { variant: 'darwin-arm64-ios', nonce });
  // A second host start asks again, with another nonce: a grant is for one host.
  const second = await hostGrantEnv(ctx, command, { fetchImpl, env: {} });
  assert.ok('env' in second);
  assert.equal(calls.length, 2);
  assert.notEqual(second.env.FASTSIM_GRANT_NONCE, nonce);
  assert.deepEqual(JSON.parse(calls[1]!.body), { variant: 'darwin-arm64-ios', nonce: second.env.FASTSIM_GRANT_NONCE });
  const { grantCacheFile } = await import('../commands/fastsim.js');
  assert.equal(fs.existsSync(grantCacheFile('https://lynkeus.io', 'darwin-arm64-ios')), false);
});

test("a host start gets the grant's first check-in ticket as FASTSIM_TICKET when the service sends one", async () => {
  const home = isolate();
  process.env.LYNKEUS_CLOUD_KEY = 'lk_abc';
  const { fetchImpl } = grantFetch(201, 'c1.dGlja2V0.c2ln');
  const result = await hostGrantEnv(ctxFor(home).ctx, kit(home, 'darwin-arm64-ios'), { fetchImpl, env: {} });
  assert.ok('env' in result);
  assert.equal(result.env.FASTSIM_TICKET, 'c1.dGlja2V0.c2ln');
  assert.equal(result.env.FASTSIM_GRANT, 'v1.payload.sig');
  assert.match(result.env.FASTSIM_GRANT_NONCE ?? '', /^[0-9a-f]{32}$/);
});

test('an existing FASTSIM_GRANT is kept and nothing is fetched', async () => {
  const home = isolate();
  const { calls, fetchImpl } = grantFetch();
  const result = await hostGrantEnv(ctxFor(home).ctx, kit(home, 'darwin-arm64-ios'), { fetchImpl, env: { FASTSIM_GRANT: 'v1.mine.sig' } });
  assert.deepEqual(result, { env: { FASTSIM_GRANT: 'v1.mine.sig' } });
  assert.equal(calls.length, 0);
});

test('a host command that is not a FastSim release needing a grant gets nothing extra', async () => {
  const home = isolate();
  const { calls, fetchImpl } = grantFetch();
  const env = { PATH: '/bin' };
  for (const command of ['node host.js {port}', 'LYNKEUS_PORT={port} lynkeus headless start', kit(home, undefined)]) {
    assert.deepEqual(await hostGrantEnv(ctxFor(home).ctx, command, { fetchImpl, env }), { env });
  }
  assert.equal(calls.length, 0);
});

test('the hosts the project allows go to a FastSim that takes them, and an older one is refused with what to do', async () => {
  const home = isolate();
  const { fetchImpl } = grantFetch();
  const command = kit(home, 'darwin-arm64-ios');
  const { ctx } = ctxFor(home, { network: { allow: ['api.staging.shop.com', '*.cdn.shop.com'] } });
  const env = { FASTSIM_GRANT: 'v1.mine.sig' };
  const old = await hostGrantEnv(ctx, command, { fetchImpl, env });
  assert.ok('failed' in old);
  assert.equal(old.failed.code, 2);
  assert.match(String(old.failed.text), /network\.allow.*api\.staging\.shop\.com.*fastsim install/s);
  fs.writeFileSync(path.join(home, 'kit', 'share', 'capabilities'), 'host-token allow-hosts\n');
  assert.deepEqual(await hostGrantEnv(ctx, command, { fetchImpl, env }), { env: { ...env, FASTSIM_ALLOW_HOSTS: 'api.staging.shop.com,*.cdn.shop.com' } });
  const given = { ...env, FASTSIM_ALLOW_HOSTS: 'mine.example.com' };
  assert.deepEqual(await hostGrantEnv(ctx, command, { fetchImpl, env: given }), { env: given });
});

test('the kit is found from a quoted or relative path', () => {
  const home = isolate();
  const abs = kit(home, 'linux-x64-android').split(' ')[0]!;
  assert.equal(licensedFastsimVariant(`"${abs}" b {port}`, '/'), 'linux-x64-android');
  assert.equal(licensedFastsimVariant('kit/bin/fastsim-run b {port}', home), 'linux-x64-android');
});

test('without credentials the run fails with exit code 2 and the grant message', async () => {
  const home = isolate();
  const { fetchImpl, calls } = grantFetch();
  const result = await hostGrantEnv(ctxFor(home).ctx, kit(home, 'darwin-arm64-ios'), { fetchImpl });
  assert.ok('failed' in result);
  assert.equal(result.failed.code, 2);
  assert.match(String(result.failed.text), /lynkeus login.*LYNKEUS_CLOUD_KEY/s);
  assert.equal(calls.length, 0);
});

test('a refused grant fails the run with exit code 1, the plans hint and without the token', async () => {
  const home = isolate();
  process.env.LYNKEUS_CLOUD_KEY = 'lk_abc';
  const { fetchImpl } = grantFetch(403);
  const result = await hostGrantEnv(ctxFor(home).ctx, kit(home, 'darwin-arm64-ios'), { fetchImpl });
  assert.ok('failed' in result);
  assert.equal(result.failed.code, 1);
  assert.match(
    String(result.failed.text),
    /no Lynkeus FastSim entitlement\nUsed LYNKEUS_CLOUD_KEY, an API key\.\nYour organization does not have Lynkeus FastSim enabled/,
  );
  assert.doesNotMatch(String(result.failed.text), /lk_abc|v1\./);
});

test('every host of a run starts with a grant of its own, each bound to a new nonce', async () => {
  const home = isolate();
  process.env.LYNKEUS_CLOUD_KEY = 'lk_abc';
  const clock = Date.parse('2026-11-27T22:00:00Z');
  let issued = 0;
  const nonces: unknown[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    issued++;
    nonces.push((JSON.parse(String(init.body)) as { nonce?: unknown }).nonce);
    return new Response(JSON.stringify({ grant: `v1.grant${issued}.sig`, expiresAt: new Date(clock + 600_000).toISOString() }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  const kept = await runGrants(ctxFor(home).ctx, kit(home, 'darwin-arm64-android'), { fetchImpl, env: {}, now: () => clock });
  assert.ok('env' in kept);
  const at = async () => {
    const got = await kept.env();
    assert.ok('env' in got);
    return got.env;
  };
  const first = await at();
  assert.equal(first.FASTSIM_GRANT, 'v1.grant1.sig');
  assert.equal(first.FASTSIM_GRANT_NONCE, nonces[0]);
  const second = await at();
  assert.equal(second.FASTSIM_GRANT, 'v1.grant2.sig');
  assert.equal(second.FASTSIM_GRANT_NONCE, nonces[1]);
  assert.notEqual(nonces[1], nonces[0]);
  assert.equal(issued, 2);
});

test('a grant the person set is used for the whole run and never renewed', async () => {
  const home = isolate();
  const { calls, fetchImpl } = grantFetch();
  const kept = await runGrants(ctxFor(home).ctx, kit(home, 'darwin-arm64-ios'), {
    fetchImpl,
    env: { FASTSIM_GRANT: 'v1.mine.sig' },
    now: () => Date.now() + 10 * 3_600_000,
  });
  assert.ok('env' in kept);
  const got = await kept.env();
  assert.ok('env' in got);
  assert.equal(got.env.FASTSIM_GRANT, 'v1.mine.sig');
  assert.equal(calls.length, 0);
});
