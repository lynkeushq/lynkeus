import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  accessRefusal,
  ensureHostLine,
  type FastsimRelease,
  fastsimVariant,
  installedFastsim,
  installFastsim,
  installHostLine,
  kitHostLines,
  lineOfHost,
  newestFirst,
  nativeValueNotes,
} from '../commands/fastsim.js';

const archive = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-src-'));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  const file = path.join(dir, '..', `${path.basename(dir)}.tar.gz`);
  assert.equal(spawnSync('tar', ['-czf', file, '-C', dir, '.']).status, 0);
  return fs.readFileSync(file);
};

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const pair = crypto.generateKeyPairSync('ed25519');
const sign = (b: Buffer) => crypto.sign(null, b, pair.privateKey).toString('base64');

type Asked = { url: string; auth: string | null; redirect: RequestInit['redirect'] };

const service = (releases: FastsimRelease[], bodies: Record<string, Buffer>, status = 200) => {
  const asked: Asked[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, auth: new Headers(init?.headers).get('authorization'), redirect: init?.redirect });
    if (status !== 200) return new Response(JSON.stringify({ error: 'this organization has no Lynkeus FastSim entitlement' }), { status });
    if (url.endsWith('/v1/fastsim/releases')) return Response.json({ releases });
    const key = url.split('/v1/fastsim/releases/')[1];
    const body = key ? bodies[key] : undefined;
    return body ? new Response(body) : new Response(JSON.stringify({ error: 'no such fastsim release' }), { status: 404 });
  }) as typeof fetch;
  return { asked, fetchImpl };
};

const options = (fetchImpl: typeof fetch, dir: string) => ({
  cloud: 'https://lynkeus.io',
  key: 'lk_abc',
  version: 'latest',
  variant: 'darwin-arm64',
  dir,
  fetchImpl,
  releaseKey: pair.publicKey,
});

test('fastsim install takes the newest release for the variant, checks its digest and unpacks it', async () => {
  const newer = archive({ 'README.md': 'how to run', 'bin/fastsim-host': 'host' });
  const older = archive({ 'README.md': 'old' });
  const releases = [
    { version: '2026.11.3', variant: 'darwin-arm64', sha256: sha(older), bytes: older.length, signature: sign(older) },
    { version: '2026.11.17', variant: 'darwin-arm64', sha256: sha(newer), bytes: newer.length, signature: sign(newer) },
  ];
  const { asked, fetchImpl } = service(releases, { '2026.11.17/darwin-arm64': newer, '2026.11.3/darwin-arm64': older });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));
  const result = await installFastsim(options(fetchImpl, dir));
  assert.equal(result.release.version, '2026.11.17');
  assert.equal(result.installed, true);
  assert.equal(fs.readFileSync(path.join(dir, '2026.11.17', 'darwin-arm64', 'bin/fastsim-host'), 'utf8'), 'host');
  assert.ok(asked.every((a) => a.auth === 'Bearer lk_abc' && a.redirect === 'manual'));

  // The same release again is kept, not downloaded.
  const again = await installFastsim(options(fetchImpl, dir));
  assert.equal(again.installed, false);
  assert.equal(asked.filter((a) => a.url.includes('/2026.11.17/')).length, 1);
});

test('fastsim install refuses an archive whose digest is not the release', async () => {
  const body = archive({ 'README.md': 'x' });
  const releases = [{ version: '2026.11.17', variant: 'darwin-arm64', sha256: '0'.repeat(64), bytes: body.length, signature: sign(body) }];
  const { fetchImpl } = service(releases, { '2026.11.17/darwin-arm64': body });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));
  await assert.rejects(installFastsim(options(fetchImpl, dir)), /arrived damaged/);
  assert.equal(fs.existsSync(path.join(dir, '2026.11.17', 'darwin-arm64')), false);
});

test('fastsim install refuses a release with no signature, a tampered archive and a key that is not lynkeus', async () => {
  const body = archive({ 'README.md': 'x' });
  const release = { version: '2026.11.17', variant: 'darwin-arm64', sha256: sha(body), bytes: body.length };
  const refused = /Lynkeus FastSim 2026\.11\.17 is not signed by Lynkeus: not installed/;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));

  const unsigned = service([release], { '2026.11.17/darwin-arm64': body });
  await assert.rejects(installFastsim(options(unsigned.fetchImpl, dir)), refused);

  // One byte changed after signing, with the digest of the changed bytes: only the signature can catch it.
  const tampered = Buffer.from(body);
  tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
  const swapped = service([{ ...release, sha256: sha(tampered), signature: sign(body) }], { '2026.11.17/darwin-arm64': tampered });
  await assert.rejects(installFastsim(options(swapped.fetchImpl, dir)), refused);

  const other = crypto.generateKeyPairSync('ed25519');
  const wrongKey = service([{ ...release, signature: crypto.sign(null, body, other.privateKey).toString('base64') }], { '2026.11.17/darwin-arm64': body });
  await assert.rejects(installFastsim(options(wrongKey.fetchImpl, dir)), refused);

  const garbage = service([{ ...release, signature: '!!not base64!!' }], { '2026.11.17/darwin-arm64': body });
  await assert.rejects(installFastsim(options(garbage.fetchImpl, dir)), refused);

  assert.deepEqual(fs.readdirSync(dir), []);
  // The built-in key is lynkeus's, so a test key's signature does not pass without releaseKey.
  const signed = service([{ ...release, signature: sign(body) }], { '2026.11.17/darwin-arm64': body });
  await assert.rejects(installFastsim({ ...options(signed.fetchImpl, dir), releaseKey: undefined }), refused);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('fastsim install says what the organization may install when the version is not offered', async () => {
  const body = archive({ 'README.md': 'x' });
  const releases = [{ version: '2026.11.17', variant: 'darwin-arm64', sha256: sha(body), bytes: body.length }];
  const { fetchImpl } = service(releases, {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));
  await assert.rejects(installFastsim({ ...options(fetchImpl, dir), version: '2026.1.1' }), /can install: 2026\.11\.17 darwin-arm64/);
});

test('fastsim install passes on the service refusal and refuses a release name that could leave the cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));
  const refused = service([], {}, 403);
  await assert.rejects(installFastsim(options(refused.fetchImpl, dir)), /no Lynkeus FastSim entitlement/);
  const sly = service([{ version: '../../etc', variant: 'darwin-arm64', sha256: 'a'.repeat(64), bytes: 1 }], {});
  await assert.rejects(installFastsim({ ...options(sly.fetchImpl, dir), version: '../../etc' }), /not well formed/);
  await assert.rejects(installFastsim({ ...options(sly.fetchImpl, dir), cloud: 'http://lynkeus.io' }), /HTTPS/);
});

test('newestFirst orders date versions by number, not as text', () => {
  const order = newestFirst([
    { version: '2026.9.30', variant: 'v', sha256: '', bytes: 0 },
    { version: '2026.11.3', variant: 'v', sha256: '', bytes: 0 },
    { version: '2026.11.17', variant: 'v', sha256: '', bytes: 0 },
  ]).map((r) => r.version);
  assert.deepEqual(order, ['2026.11.17', '2026.11.3', '2026.9.30']);
});

test('the build is chosen by the machine and the platform; Windows goes through WSL2', () => {
  assert.equal(fastsimVariant('ios', 'darwin', 'arm64'), 'darwin-arm64-ios');
  assert.equal(fastsimVariant('android', 'darwin', 'arm64'), 'darwin-arm64-android');
  assert.equal(fastsimVariant('android', 'linux', 'x64'), 'linux-x64-android');
  assert.equal(fastsimVariant('ios', 'linux', 'arm64'), 'linux-arm64-ios');
  assert.throws(() => fastsimVariant('ios', 'darwin', 'x64'), /Apple Silicon/);
  assert.throws(() => fastsimVariant('ios', 'win32', 'x64'), /WSL2/);
  assert.throws(() => fastsimVariant('web', 'darwin', 'arm64'), /ios or android/);
});

test('a refusal because FastSim is not enabled says whom to write to; a refused key and other errors add nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));
  const refusedWith = (error: string) => installFastsim(options((async () => new Response(JSON.stringify({ error }), { status: 403 })) as typeof fetch, dir));
  const notEnabled = /\nYour organization does not have Lynkeus FastSim enabled\. .*write to admin@lynkeus\.io\.$/;
  await assert.rejects(refusedWith('this organization has no Lynkeus FastSim entitlement'), notEnabled);
  await assert.rejects(refusedWith("this organization's Lynkeus FastSim entitlement has expired"), notEnabled);
  await assert.rejects(refusedWith('you have no Lynkeus FastSim seat: an owner of the organization gives you one'), notEnabled);
  await assert.rejects(
    refusedWith('this key may not download Lynkeus FastSim: an owner makes a key that may'),
    (e: Error) => !/admin@lynkeus\.io/.test(e.message),
  );
});

test('a refusal from a newer service names the organization signed in for and the others that have FastSim', () => {
  const what = 'cannot get a Lynkeus FastSim grant';
  const hint = 'You also belong to Company, which has Lynkeus FastSim: run `lynkeus login` and choose that organization.';
  const withOther = accessRefusal(
    what,
    { error: `Personal has no Lynkeus FastSim entitlement. ${hint}`, org: { id: 'p', name: 'Personal' }, other_orgs_with_fastsim: ['Company'], hint },
    { login: true },
  );
  assert.equal(
    withOther,
    [
      'cannot get a Lynkeus FastSim grant: Personal has no Lynkeus FastSim entitlement',
      'Signed in for Personal, which does not have Lynkeus FastSim.',
      'You also belong to Company, which has it: run `lynkeus login` and choose it.',
    ].join('\n'),
  );
  const alone = accessRefusal(
    what,
    { error: 'Personal has no Lynkeus FastSim entitlement', org: { id: 'p', name: 'Personal' }, other_orgs_with_fastsim: [] },
    { login: true },
  );
  assert.equal(
    alone,
    [
      'cannot get a Lynkeus FastSim grant: Personal has no Lynkeus FastSim entitlement',
      'Signed in for Personal, which does not have Lynkeus FastSim.',
      'Lynkeus enables FastSim for specific organizations: to ask for it, write to admin@lynkeus.io.',
    ].join('\n'),
  );
  const two = accessRefusal(
    what,
    { error: 'the Lynkeus FastSim entitlement of P has expired', org: { id: 'p', name: 'P' }, other_orgs_with_fastsim: ['A', 'B'] },
    { login: true },
  );
  assert.match(two, /\nYou also belong to A and B, which have it: run `lynkeus login` and choose one of them\.$/);
  assert.doesNotMatch(two, /admin@lynkeus\.io/);
});

test('a refusal from an older service falls back to the saved sign-in organization and the old advice', () => {
  const what = 'cannot list Lynkeus FastSim releases';
  assert.equal(
    accessRefusal(what, { error: 'this organization has no Lynkeus FastSim entitlement' }, { login: true }, { organization: { id: 'p', name: 'Personal' } }),
    [
      'cannot list Lynkeus FastSim releases: this organization has no Lynkeus FastSim entitlement',
      'Signed in for Personal, which does not have Lynkeus FastSim.',
      'Your organization does not have Lynkeus FastSim enabled. Lynkeus enables it for specific organizations: to ask for it, write to admin@lynkeus.io.',
    ].join('\n'),
  );
  assert.equal(
    accessRefusal(what, { error: 'this organization has no Lynkeus FastSim entitlement' }, { login: true }),
    'cannot list Lynkeus FastSim releases: this organization has no Lynkeus FastSim entitlement\nYour organization does not have Lynkeus FastSim enabled. Lynkeus enables it for specific organizations: to ask for it, write to admin@lynkeus.io.',
  );
  assert.equal(accessRefusal(what, { error: 'something else' }, { login: true }), 'cannot list Lynkeus FastSim releases: something else');
});

test('a refusal says which key from the environment was used, and when it won over a sign-in for another organization', () => {
  const what = 'cannot get a Lynkeus FastSim grant';
  const keyed = accessRefusal(
    what,
    { error: 'Personal has no Lynkeus FastSim entitlement', org: { id: 'p', name: 'Personal' } },
    { login: false, variable: 'LYNKEUS_REPORTS_KEY' },
    { organization: { id: 'c', name: 'Company' } },
  );
  assert.equal(
    keyed,
    [
      'cannot get a Lynkeus FastSim grant: Personal has no Lynkeus FastSim entitlement',
      'Used LYNKEUS_REPORTS_KEY, a key of Personal.',
      'LYNKEUS_REPORTS_KEY wins over your lynkeus login, signed in for Company. To use the login, run this command with LYNKEUS_REPORTS_KEY unset (env -u LYNKEUS_REPORTS_KEY lynkeus …), or set LYNKEUS_CLOUD_KEY to a key of Company made with "May download Lynkeus FastSim".',
      'Lynkeus enables FastSim for specific organizations: to ask for it, write to admin@lynkeus.io.',
    ].join('\n'),
  );
  const sameOrg = accessRefusal(
    what,
    { error: 'this key may not download Lynkeus FastSim: an owner of Company makes a key that may', org: { id: 'c', name: 'Company' } },
    { login: false, variable: 'LYNKEUS_CLOUD_KEY' },
    { organization: { id: 'c', name: 'Company' } },
  );
  assert.equal(
    sameOrg,
    'cannot get a Lynkeus FastSim grant: this key may not download Lynkeus FastSim: an owner of Company makes a key that may\nUsed LYNKEUS_CLOUD_KEY, a key of Company.',
  );
  const noLogin = accessRefusal(
    what,
    { error: 'Personal has no Lynkeus FastSim entitlement', org: { id: 'p', name: 'Personal' } },
    { login: false, variable: 'LYNKEUS_CLOUD_KEY' },
  );
  assert.doesNotMatch(noLogin, /wins over/);
});

test('install prints the organization a newer service names', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));
  const body = { error: 'Personal has no Lynkeus FastSim entitlement', org: { id: 'p', name: 'Personal' }, other_orgs_with_fastsim: ['Company'] };
  const refused = installFastsim({
    ...options((async () => new Response(JSON.stringify(body), { status: 403 })) as typeof fetch, dir),
    signedIn: true,
  });
  await assert.rejects(
    refused,
    /: Personal has no Lynkeus FastSim entitlement\nSigned in for Personal, which does not have Lynkeus FastSim\.\nYou also belong to Company, which has it/,
  );
});

test('installedFastsim lists the installed releases without calling anyone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-'));
  assert.deepEqual(installedFastsim(path.join(dir, 'missing')), []);
  fs.mkdirSync(path.join(dir, '2026.11.17', 'darwin-arm64-ios'), { recursive: true });
  fs.writeFileSync(path.join(dir, '2026.11.17', 'darwin-arm64-ios', '.sha256'), 'x');
  fs.mkdirSync(path.join(dir, 'grants'));
  fs.mkdirSync(path.join(dir, '2026.11.3', 'half-unpacked'), { recursive: true });
  assert.deepEqual(installedFastsim(dir), [{ version: '2026.11.17', variant: 'darwin-arm64-ios' }]);
});

test('fastsim start finds the newest installed FastSim that draws the bundle’s platform', async () => {
  const { installedKit, newerInstalled } = await import('../commands/fastsim.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fastsim-kits-'));
  const kit = (version: string, variant: string, platform: string) => {
    const at = path.join(dir, version, variant);
    fs.mkdirSync(path.join(at, 'share'), { recursive: true });
    fs.mkdirSync(path.join(at, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(at, 'share', 'platform'), `${platform}\n`);
    fs.writeFileSync(path.join(at, 'bin', 'fastsim-run'), '');
    fs.writeFileSync(path.join(at, '.sha256'), 'x');
    return at;
  };
  kit('2026.9.30', 'darwin-arm64-ios', 'ios');
  const newest = kit('2026.11.17', 'darwin-arm64-ios', 'ios');
  const android = kit('2026.11.17', 'darwin-arm64-android', 'android');
  assert.equal(installedKit('ios', dir), newest);
  assert.equal(installedKit('android', dir), android);
  assert.equal(installedKit('ios', path.join(dir, 'none')), undefined);
  // The service offering an older release than the one installed: runs use the installed one, and install says so.
  assert.equal(newerInstalled({ version: '2026.11.3', variant: 'darwin-arm64-ios' }, dir), newest);
  assert.equal(newerInstalled({ version: '2026.11.17', variant: 'darwin-arm64-ios' }, dir), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the FastSim folder in use is said with the variable that moved it, so a shell and an MCP server reading different installs show it', async () => {
  const { fastsimCacheNote } = await import('../commands/fastsim.js');
  const saved = { dir: process.env.LYNKEUS_FASTSIM_DIR, xdg: process.env.XDG_CACHE_HOME };
  try {
    delete process.env.LYNKEUS_FASTSIM_DIR;
    process.env.XDG_CACHE_HOME = '/tmp/xdg/cache';
    assert.equal(fastsimCacheNote(), '/tmp/xdg/cache/lynkeus/fastsim (from XDG_CACHE_HOME)');
    process.env.LYNKEUS_FASTSIM_DIR = '/kits';
    assert.equal(fastsimCacheNote(), '/kits (from LYNKEUS_FASTSIM_DIR)');
    delete process.env.LYNKEUS_FASTSIM_DIR;
    delete process.env.XDG_CACHE_HOME;
    assert.equal(fastsimCacheNote(), path.join(os.homedir(), '.cache', 'lynkeus', 'fastsim'));
  } finally {
    for (const [key, value] of [
      ['LYNKEUS_FASTSIM_DIR', saved.dir],
      ['XDG_CACHE_HOME', saved.xdg],
    ] as const)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});

// A host line is downloaded apart from the base install and only adds files to it.
const lineKit = async () => {
  const base = archive({
    'bin/fastsim-host': 'host',
    'lib/libhermes.dylib': 'kit lib',
    'share/licensed': 'darwin-arm64-ios\n',
    'share/host-lines.tsv': '# host\tworklets\nfastsim-host-x1\t0.8.x\n',
  });
  const line = archive({ 'bin/fastsim-host-x1': 'x1 host', 'lib/libhermes.dylib': 'not the kit lib' });
  const releases = [
    { version: '2026.11.29.5', variant: 'darwin-arm64-ios', sha256: sha(base), bytes: base.length, signature: sign(base) },
    { version: '2026.11.29.5', variant: 'darwin-arm64-ios-x1', sha256: sha(line), bytes: line.length, signature: sign(line) },
  ];
  const served = service(releases, { '2026.11.29.5/darwin-arm64-ios': base, '2026.11.29.5/darwin-arm64-ios-x1': line });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-lines-'));
  const { dir: kit } = await installFastsim({ ...options(served.fetchImpl, dir), variant: 'darwin-arm64-ios' });
  return { ...served, kit, line, releases };
};

test('a host line is fetched from the service as the kit is, checked, and added to the kit without replacing a file of it', async () => {
  const { asked, fetchImpl, kit } = await lineKit();
  assert.deepEqual(kitHostLines(kit), ['fastsim-host-x1']);
  assert.equal(lineOfHost('fastsim-host-x1'), 'x1');
  assert.equal(lineOfHost('fastsim-host'), undefined);
  const got = await installHostLine({ cloud: 'https://lynkeus.io', key: 'lk_abc', kit, line: 'x1', fetchImpl, releaseKey: pair.publicKey });
  assert.equal(got.installed, true);
  assert.equal(fs.readFileSync(path.join(kit, 'bin', 'fastsim-host-x1'), 'utf8'), 'x1 host');
  assert.equal(fs.readFileSync(path.join(kit, 'lib', 'libhermes.dylib'), 'utf8'), 'kit lib');
  assert.equal(fs.readFileSync(path.join(kit, '.lines', 'x1.sha256'), 'utf8').trim(), got.release.sha256);
  assert.ok(
    asked.some((a) => a.url.endsWith('/v1/fastsim/releases/2026.11.29.5/darwin-arm64-ios-x1') && a.auth === 'Bearer lk_abc' && a.redirect === 'manual'),
  );
  // Once per kit version: asked again, it is kept.
  const again = await installHostLine({ cloud: 'https://lynkeus.io', key: 'lk_abc', kit, line: 'x1', fetchImpl, releaseKey: pair.publicKey });
  assert.equal(again.installed, false);
  assert.equal(asked.filter((a) => a.url.endsWith('-x1')).length, 1);
});

test('a host line that is damaged, unsigned or not on the service is refused, and nothing is added', async () => {
  const { kit, line, releases } = await lineKit();
  const tampered = releases.map((r) => (r.variant.endsWith('-x1') ? { ...r, sha256: '0'.repeat(64) } : r));
  const damaged = service(tampered, { '2026.11.29.5/darwin-arm64-ios-x1': line });
  await assert.rejects(
    installHostLine({ cloud: 'https://lynkeus.io', key: 'k', kit, line: 'x1', fetchImpl: damaged.fetchImpl, releaseKey: pair.publicKey }),
    /fastsim-host-x1 of Lynkeus FastSim 2026\.11\.29\.5 arrived damaged/,
  );
  const other = crypto.generateKeyPairSync('ed25519');
  const forged = releases.map((r) => (r.variant.endsWith('-x1') ? { ...r, signature: crypto.sign(null, line, other.privateKey).toString('base64') } : r));
  const unsigned = service(forged, { '2026.11.29.5/darwin-arm64-ios-x1': line });
  await assert.rejects(
    installHostLine({ cloud: 'https://lynkeus.io', key: 'k', kit, line: 'x1', fetchImpl: unsigned.fetchImpl, releaseKey: pair.publicKey }),
    /is not signed by Lynkeus: not installed/,
  );
  const none = service(
    releases.filter((r) => !r.variant.endsWith('-x1')),
    {},
  );
  await assert.rejects(
    installHostLine({ cloud: 'https://lynkeus.io', key: 'k', kit, line: 'x1', fetchImpl: none.fetchImpl, releaseKey: pair.publicKey }),
    /no fastsim-host-x1 for Lynkeus FastSim 2026\.11\.29\.5 \(darwin-arm64-ios\) on the service \(fastsim-2026\.11\.29\.5-darwin-arm64-ios-x1\.tar\.gz\)/,
  );
  assert.ok(!fs.existsSync(path.join(kit, 'bin', 'fastsim-host-x1')));
  assert.ok(!fs.existsSync(path.join(kit, '.lines')));
});

test('a run whose bundle needs a host line the kit lacks fetches it, and offline names the archive to fetch', async () => {
  const { fetchImpl, kit } = await lineKit();
  const was = process.env.LYNKEUS_CLOUD_KEY;
  process.env.LYNKEUS_CLOUD_KEY = 'lk_abc';
  try {
    const lines: string[] = [];
    const ctx = { root: kit, attached: true, err: (l: string) => lines.push(l), flags: {} } as never;
    assert.deepEqual(await ensureHostLine(ctx, { kit, host: 'fastsim-host' }), {});
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const failed = await ensureHostLine(ctx, { kit, host: 'fastsim-host-x1', fetchImpl: offline, releaseKey: pair.publicKey });
    assert.ok('failed' in failed);
    assert.match(
      failed.failed.text ?? '',
      /the bundle runs on fastsim-host-x1, which the Lynkeus FastSim in .* lacks, and fetching it failed: fetch failed\. It comes as fastsim-2026\.11\.29\.5-darwin-arm64-ios-x1\.tar\.gz \(with \.sha256 and \.sig\) from lynkeus\.io: `lynkeus fastsim install --line x1`/,
    );
    const fetched = await ensureHostLine(ctx, { kit, host: 'fastsim-host-x1', fetchImpl, releaseKey: pair.publicKey });
    assert.match('fetched' in fetched ? (fetched.fetched ?? '') : '', /fetched it \(fastsim-2026\.11\.29\.5-darwin-arm64-ios-x1\.tar\.gz\)/);
    // Held now: nothing is asked.
    assert.deepEqual(await ensureHostLine(ctx, { kit, host: 'fastsim-host-x1', fetchImpl: offline }), {});
  } finally {
    if (was === undefined) delete process.env.LYNKEUS_CLOUD_KEY;
    else process.env.LYNKEUS_CLOUD_KEY = was;
  }
});

test('a bundle names its host in its host file, else its bundle.json, else it runs on the kit’s own', async () => {
  const { bundleHost } = await import('../commands/cases.js');
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-bundle-host-'));
  assert.equal(bundleHost(bundle), 'fastsim-host');
  fs.writeFileSync(path.join(bundle, 'bundle.json'), JSON.stringify({ platform: 'ios', host: 'fastsim-host-x1' }));
  assert.equal(bundleHost(bundle), 'fastsim-host-x1');
  fs.writeFileSync(path.join(bundle, 'host'), 'fastsim-host\n');
  assert.equal(bundleHost(bundle), 'fastsim-host');
  fs.writeFileSync(path.join(bundle, 'host'), '../../bin/sh\n');
  assert.equal(bundleHost(bundle), 'fastsim-host-x1');
});

test('an explorer host starts with the launch facts case runs start with, and says what its FastSim cannot apply', async () => {
  const { explorerLaunch } = await import('../commands/fastsim.js');
  const config = { launch: { locale: 'es-AR', timeZone: 'America/Argentina/Buenos_Aires' } } as never;
  const able = explorerLaunch(config, ['launch-locale']);
  assert.ok(typeof able !== 'string');
  assert.equal(able.env.LYNKEUS_LOCALE, 'es-AR');
  assert.equal(able.env.TZ, 'America/Argentina/Buenos_Aires');
  assert.match(able.note ?? '', /launched as case runs launch: locale es-AR, timeZone America\/Argentina\/Buenos_Aires/);
  const old = explorerLaunch(config, []);
  assert.ok(typeof old !== 'string');
  assert.match(old.note ?? '', /locale not applied/);
  assert.doesNotMatch(old.note ?? '', /launched as case runs launch: locale/);
  assert.deepEqual(explorerLaunch({} as never, []), { env: {} });
  assert.match(explorerLaunch({ launch: { timeZone: 'Mars/Base' } } as never, []) as string, /not an IANA time zone/);
});

test('fastsim start repeats what the host logged about a native constant it does not know, once and only for this start', () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-native-notes-')), '8130.err');
  const line = (url: string) =>
    `[native-values] a request to ${url} sends x-version: undefined, most likely a native constant FastSim does not know: App.VERSION\n`;
  fs.writeFileSync(log, line('http://localhost/old'));
  const mark = fs.statSync(log).size;
  fs.appendFileSync(log, `[stub] App\n${line('http://localhost/settings')}${line('http://localhost/settings')}[http] GET http://localhost/settings\n`);
  assert.deepEqual(nativeValueNotes(log, mark), [
    '⚠ a request to http://localhost/settings sends x-version: undefined, most likely a native constant FastSim does not know: App.VERSION',
  ]);
  assert.deepEqual(nativeValueNotes(`${log}.none`, 0), []);
});
