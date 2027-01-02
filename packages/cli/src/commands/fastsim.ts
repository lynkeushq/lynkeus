import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { freePorts } from '../cases/portClaim.js';
import { ignoredByHost, launchEnv, resolveLaunch } from '../cases/launch.js';
import { freshBundle, kitCapabilities } from '../cases/staleBundle.js';
import { type LynkeusConfig, portFromEnv, readToken } from '../config.js';
import { define, type Ctx, type Result } from '../registry.js';
import { nativeValuesEnv } from '../cases/nativeValues.js';
import { nativeViewsEnv } from '../cases/nativeViews.js';
import { runtimeAt } from '../runtimes/index.js';
import { appBuildEnv } from './appEnv.js';
import {
  cloudUrl,
  credentialsPath,
  fastsimCloud,
  login,
  openInBrowser,
  savedLogin,
  SignInEnded,
  signedInToken,
  type Credential,
  type LoginOptions,
} from './login.js';
import { fatalJsError } from '../cases/hostCrash.js';
import { bundlePlatform, fastsimBundles, platformInName, stopHost } from './cases.js';
import { serviceBase } from './report.js';

export type FastsimRelease = { version: string; variant: string; sha256: string; bytes: number; signature?: string };

// The public key Lynkeus signs FastSim releases with.
const RELEASE_PUBLIC_KEY_HEX = '552b561f9ca6d1b1c102959b33880a3007d34adbd57783d3437953545b019309';
const SPKI_ED25519_PREFIX = '302a300506032b6570032100';

export const RELEASE_KEY = crypto.createPublicKey({
  key: Buffer.from(SPKI_ED25519_PREFIX + RELEASE_PUBLIC_KEY_HEX, 'hex'),
  format: 'der',
  type: 'spki',
});

const isSigned = (archive: Buffer, signature: unknown, key: crypto.KeyObject): boolean => {
  if (typeof signature !== 'string' || !signature) return false;
  try {
    return crypto.verify(null, archive, key, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
};

const RELEASE_PART = /^[a-z0-9.-]{1,32}$/;

export const fastsimCacheDir = (): string =>
  process.env.LYNKEUS_FASTSIM_DIR ?? path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'lynkeus', 'fastsim');

/**
 * The FastSim folder in use, said with the variable that moved it: a shell and an MCP server started with another
 * XDG_CACHE_HOME see other installs, and the answer has to show which one it read.
 */
export const fastsimCacheNote = (dir: string = fastsimCacheDir()): string => {
  const moved =
    dir === process.env.LYNKEUS_FASTSIM_DIR ? 'LYNKEUS_FASTSIM_DIR' : process.env.XDG_CACHE_HOME && dir === fastsimCacheDir() ? 'XDG_CACHE_HOME' : undefined;
  return `${dir}${moved ? ` (from ${moved})` : ''}`;
};

/**
 * A random id for this install, kept next to the sign-in (not in the cache, which CI restores onto many runners and
 * would make them one install). It identifies an install, not a person.
 */
// The hardware value the machine id comes from: the Mac's IOPlatformUUID, or Linux's DMI product UUID and machine-id.
// The host (host/src/License.cpp) and the FastSim server (internal/remote/server.go) derive the same id the same way.
const hardwareValue = (): string | undefined => {
  try {
    if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 3000 });
      return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out)?.[1];
    }
    if (process.platform === 'linux') {
      for (const candidate of ['/sys/class/dmi/id/product_uuid', '/etc/machine-id']) {
        try {
          const value = fs.readFileSync(candidate, 'utf8');
          if (value.trim()) return value;
        } catch {
          // not there or not readable: try the next
        }
      }
    }
  } catch {
    // no hardware value to read: fall back to the file
  }
  return undefined;
};

/**
 * This machine's install id: FASTSIM_MACHINE_ID when the FastSim server hands its own to the commands it starts for a
 * host (its sessions live in a home of their own), else a hash of the hardware's UUID (so copying the install-id file
 * does not move the license), else a random id kept next to the sign-in (not in the cache, which CI restores onto many
 * runners and would make them one install). It identifies an install, not a person.
 */
export const machineId = (file: string = path.join(path.dirname(credentialsPath()), 'machine-id')): string => {
  const given = process.env.FASTSIM_MACHINE_ID?.trim();
  if (given && /^[A-Za-z0-9-]{16,64}$/.test(given)) return given;
  const hardware = hardwareValue()?.trim().toLowerCase();
  if (hardware) return crypto.createHash('sha256').update(`fastsim-machine-v1:${hardware}`).digest('hex').slice(0, 32);
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (/^[A-Za-z0-9-]{16,64}$/.test(saved)) return saved;
  } catch {
    // none yet
  }
  const id = crypto.randomUUID();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${id}\n`, { mode: 0o600 });
  } catch {
    // a read-only home: the id lasts for this run only
  }
  return id;
};

const MACHINE_HEADER = 'x-lynkeus-machine';

class Refused extends Error {}

export const FASTSIM_NOT_ENABLED =
  'Your organization does not have Lynkeus FastSim enabled. Lynkeus enables it for specific organizations: to ask for it, write to admin@lynkeus.io.';
const ASK_FOR_FASTSIM = 'Lynkeus enables FastSim for specific organizations: to ask for it, write to admin@lynkeus.io.';

// The service sends no error code, only 403 and a sentence of its own; these match its wording when FastSim is not enabled.
const NOT_ENABLED = /no Lynkeus FastSim entitlement|entitlement( of .+)? has expired|entitlement( of .+)? does not include/;
const NO_SEAT = /no Lynkeus FastSim seat/;
const KEY_WITHOUT_FASTSIM = /this key may not download Lynkeus FastSim/;
const accessHint = (reason: string): string => (NOT_ENABLED.test(reason) || NO_SEAT.test(reason) ? `\n${FASTSIM_NOT_ENABLED}` : '');

/** A 403 body: newer services name the organization and, for a sign-in, the person's other organizations with FastSim. */
export type RefusalBody = { error?: unknown; org?: unknown; other_orgs_with_fastsim?: unknown; hint?: unknown };

/** Which credential was sent: the saved `lynkeus login`, or a key from the environment variable named. */
export type CredentialUsed = { login: true } | { login: false; variable?: string };

const names = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

const credentialUsed = (signedIn: boolean, cloud: string | undefined): CredentialUsed => {
  if (signedIn) return { login: true };
  if (process.env.LYNKEUS_CLOUD_KEY) return { login: false, variable: 'LYNKEUS_CLOUD_KEY' };
  if (cloud && serviceBase(cloud) === cloudUrl(undefined) && process.env.LYNKEUS_REPORTS_KEY) return { login: false, variable: 'LYNKEUS_REPORTS_KEY' };
  return { login: false };
};

/**
 * What a person reads when FastSim is refused: the service's reason, then which credential was used and for which
 * organization, since a sign-in is bound to one organization and a key in the environment wins over it.
 */
export const accessRefusal = (
  what: string,
  body: RefusalBody | undefined,
  used: CredentialUsed,
  login?: { organization?: { id: string; name: string } },
): string => {
  const raw = typeof body?.error === 'string' ? body.error : 'HTTP 403';
  const hint = typeof body?.hint === 'string' ? body.hint : '';
  const reason = hint && raw.endsWith(` ${hint}`) ? raw.slice(0, -hint.length - 1).replace(/\.$/, '') : raw;
  const notEnabled = NOT_ENABLED.test(reason);
  const access = notEnabled || NO_SEAT.test(reason) || KEY_WITHOUT_FASTSIM.test(reason);
  if (!access) return `${what}: ${raw}`;
  const named = body?.org as { id?: unknown; name?: unknown } | undefined;
  const org = typeof named?.name === 'string' ? { id: typeof named.id === 'string' ? named.id : undefined, name: named.name } : undefined;
  const others = Array.isArray(body?.other_orgs_with_fastsim) ? body.other_orgs_with_fastsim.filter((n): n is string => typeof n === 'string') : [];
  const lines = [`${what}: ${reason}`];
  if (used.login) {
    const name = org?.name ?? login?.organization?.name;
    if (name) lines.push(notEnabled ? `Signed in for ${name}, which does not have Lynkeus FastSim.` : `Used your lynkeus login, signed in for ${name}.`);
  } else {
    if (used.variable) lines.push(org ? `Used ${used.variable}, a key of ${org.name}.` : `Used ${used.variable}, an API key.`);
    else if (org) lines.push(`Used an API key of ${org.name}.`);
    const theirs = login?.organization;
    // A key in the environment wins over the saved sign-in: say so when the sign-in is for another organization.
    if (used.variable && theirs && !(org && (org.id ? org.id === theirs.id : org.name === theirs.name)))
      lines.push(
        `${used.variable} wins over your lynkeus login, signed in for ${theirs.name}. To use the login, run this command with ${used.variable} unset (env -u ${used.variable} lynkeus …), or set LYNKEUS_CLOUD_KEY to a key of ${theirs.name} made with "May download Lynkeus FastSim".`,
      );
  }
  if (used.login && others.length)
    lines.push(
      others.length === 1
        ? `You also belong to ${others[0]}, which has it: run \`lynkeus login\` and choose it.`
        : `You also belong to ${names(others)}, which have it: run \`lynkeus login\` and choose one of them.`,
    );
  else if (notEnabled || (!org && NO_SEAT.test(reason))) lines.push(org ? ASK_FOR_FASTSIM : FASTSIM_NOT_ENABLED);
  return lines.join('\n');
};

const failure = async (response: Response, what: string, signedIn = false, cloud?: string): Promise<string> => {
  const body = (await response.json().catch(() => undefined)) as RefusalBody | undefined;
  const reason = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`;
  if (response.status === 401 && signedIn) return `${what}: the sign-in was refused (${reason}); sign in again with lynkeus login`;
  if (response.status === 401)
    return `${what}: the key was refused (${reason}); LYNKEUS_CLOUD_KEY is an API key an owner of your organization made with "May download Lynkeus FastSim" on lynkeus.io`;
  if (response.status === 403) return accessRefusal(what, body, credentialUsed(signedIn, cloud), cloud ? savedLogin(cloud) : undefined);
  return `${what}: ${reason}`;
};

const refusal = async (response: Response, what: string, signedIn: boolean | undefined, cloud?: string): Promise<Error> => {
  const message = await failure(response, what, signedIn, cloud);
  return response.status === 401 ? new Refused(message) : new Error(message);
};

export const installedFastsim = (dir: string = fastsimCacheDir()): { version: string; variant: string }[] => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((v) => v.isDirectory() && RELEASE_PART.test(v.name) && v.name !== 'grants')
      .flatMap((v) =>
        fs
          .readdirSync(path.join(dir, v.name), { withFileTypes: true })
          .filter((b) => b.isDirectory() && fs.existsSync(path.join(dir, v.name, b.name, '.sha256')))
          .map((b) => ({ version: v.name, variant: b.name })),
      );
  } catch {
    return [];
  }
};

// Windows runs the Linux build in WSL2.
export const fastsimVariant = (platform: string, os: NodeJS.Platform = process.platform, arch: string = process.arch): string => {
  if (platform !== 'ios' && platform !== 'android') throw new Error(`the platform is ios or android, not ${platform}`);
  if (os === 'win32') throw new Error('Lynkeus FastSim runs on Windows inside WSL2: run lynkeus there, where it installs the Linux build');
  if (os === 'darwin') {
    if (arch !== 'arm64') throw new Error('Lynkeus FastSim runs on Apple Silicon Macs only');
    return `darwin-arm64-${platform}`;
  }
  if (os === 'linux' && (arch === 'x64' || arch === 'arm64')) return `linux-${arch}-${platform}`;
  throw new Error(`Lynkeus FastSim has no build for ${os} on ${arch}`);
};

export const pickRelease = (releases: FastsimRelease[], version: string, variant: string): FastsimRelease | undefined =>
  releases.find((r) => r.variant === variant && (version === 'latest' || r.version === version));

// The service already sends the newest first; a list it answers out of order must not install an older host.
export const newestFirst = (releases: FastsimRelease[]): FastsimRelease[] =>
  [...releases].sort((a, b) => {
    const pa = a.version.split('.').map(Number);
    const pb = b.version.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pb[i] ?? 0) !== (pa[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
    return 0;
  });

export type InstallOptions = {
  cloud: string;
  key: string;
  version: string;
  variant: string;
  dir: string;
  force?: boolean;
  /** The key is a browser sign-in's token, not an API key: only the 401 advice changes. */
  signedIn?: boolean;
  /** The key packages must be signed with; only tests pass another. */
  releaseKey?: crypto.KeyObject;
  fetchImpl?: typeof fetch;
};

export type InstallResult = { release: FastsimRelease; dir: string; installed: boolean };

/** A release's archive, checked against its SHA-256 and its signature; throws when either fails. */
const downloadVerified = async (o: Omit<InstallOptions, 'version' | 'variant' | 'dir'>, release: FastsimRelease, what: string): Promise<Buffer> => {
  const fetchImpl = o.fetchImpl ?? fetch;
  const auth = { authorization: `Bearer ${o.key}`, [MACHINE_HEADER]: machineId() };
  const download = await fetchImpl(`${serviceBase(o.cloud)}/v1/fastsim/releases/${release.version}/${release.variant}`, { headers: auth, redirect: 'manual' });
  if (!download.ok) throw new Error(await failure(download, `cannot download ${what}`, o.signedIn, o.cloud));
  const archive = Buffer.from(await download.arrayBuffer());
  const digest = crypto.createHash('sha256').update(archive).digest('hex');
  if (digest !== release.sha256) throw new Error(`${what} arrived damaged: its digest is ${digest}, the release says ${release.sha256}`);
  if (!isSigned(archive, release.signature, o.releaseKey ?? RELEASE_KEY)) throw new Error(`${what} is not signed by Lynkeus: not installed`);
  return archive;
};

export const installFastsim = async (o: InstallOptions): Promise<InstallResult> => {
  const fetchImpl = o.fetchImpl ?? fetch;
  const base = serviceBase(o.cloud);
  const auth = { authorization: `Bearer ${o.key}`, [MACHINE_HEADER]: machineId() };
  // A redirect could carry the key to another host.
  const listed = await fetchImpl(`${base}/v1/fastsim/releases`, { headers: auth, redirect: 'manual' });
  if (!listed.ok) throw await refusal(listed, 'cannot list Lynkeus FastSim releases', o.signedIn, o.cloud);
  const { releases } = (await listed.json()) as { releases: FastsimRelease[] };
  const release = pickRelease(newestFirst(releases ?? []), o.version, o.variant);
  if (!release) {
    const offered = [...new Set((releases ?? []).map((r) => `${r.version} ${r.variant}`))].join(', ') || 'none';
    throw new Error(`no Lynkeus FastSim release ${o.version} for ${o.variant}; this organization can install: ${offered}`);
  }
  if (!RELEASE_PART.test(release.version) || !RELEASE_PART.test(release.variant) || !/^[0-9a-f]{64}$/.test(release.sha256))
    throw new Error('the service answered a release that is not well formed');

  const target = path.join(o.dir, release.version, release.variant);
  const marker = path.join(target, '.sha256');
  if (!o.force && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === release.sha256) return { release, dir: target, installed: false };

  const archive = await downloadVerified(o, release, `Lynkeus FastSim ${release.version}`);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(target), `.${release.variant}-`));
  try {
    const file = path.join(staging, 'archive.tar.gz');
    fs.writeFileSync(file, archive);
    const unpacked = path.join(staging, 'unpacked');
    fs.mkdirSync(unpacked);
    // bsdtar and GNU tar both refuse absolute paths and `..` unless told otherwise.
    const tar = spawnSync('tar', ['-xzf', file, '-C', unpacked, '--no-same-owner'], { encoding: 'utf8' });
    if (tar.status !== 0) throw new Error(`cannot unpack Lynkeus FastSim ${release.version}: ${(tar.stderr || tar.error?.message || '').trim()}`);
    fs.writeFileSync(path.join(unpacked, '.sha256'), `${release.sha256}\n`);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(unpacked, target);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return { release, dir: target, installed: true };
};

/** An extra host some apps need for their react-native-worklets version, downloaded apart from the base install. */
export const HOST_PREFIX = 'fastsim-host';
const LINE = /^[a-z0-9]{1,16}$/;

/** The line a host's binary name is of; undefined for the installed folder's own `fastsim-host`. */
export const lineOfHost = (host: string): string | undefined => {
  const line = host.startsWith(`${HOST_PREFIX}-`) ? host.slice(HOST_PREFIX.length + 1) : undefined;
  return line && LINE.test(line) ? line : undefined;
};

/** The release and build name of the FastSim folder at `kit`. */
export const kitRelease = (kit: string): { version: string; variant: string } | undefined => {
  const version = path.basename(path.dirname(kit));
  let variant = '';
  try {
    variant = fs.readFileSync(path.join(kit, 'share', 'licensed'), 'utf8').trim();
  } catch {
    try {
      variant = fs.readFileSync(path.join(kit, 'share', 'variant'), 'utf8').trim();
    } catch {}
  }
  return RELEASE_PART.test(version) && RELEASE_PART.test(variant) ? { version, variant } : undefined;
};

/** The archive a line comes in, as the service names it: what to fetch by hand when offline. */
export const lineArchiveName = (kit: string, line: string): string => {
  const release = kitRelease(kit);
  return release ? `fastsim-${release.version}-${release.variant}-${line}.tar.gz` : `fastsim-<version>-<variant>-${line}.tar.gz`;
};

/** The host lines the FastSim folder at `kit` knows, by binary name; empty when it lists none. */
export const kitHostLines = (kit: string): string[] => {
  try {
    return fs
      .readFileSync(path.join(kit, 'share', 'host-lines.tsv'), 'utf8')
      .split('\n')
      .map((l) => l.split('\t')[0]!.trim())
      .filter((h) => h && !h.startsWith('#'));
  } catch {
    return [];
  }
};

export type LineOptions = Omit<InstallOptions, 'version' | 'variant' | 'dir'> & { kit: string; line: string };

/**
 * Fetches host line `line` for the FastSim folder at `kit`, checks its SHA-256 and signature, and adds it to the folder
 * without replacing any file there. Kept once per folder.
 */
export const installHostLine = async (o: LineOptions): Promise<{ release: FastsimRelease; installed: boolean; host: string }> => {
  if (!LINE.test(o.line)) throw new Error(`"${o.line}" is no FastSim host line`);
  const kit = kitRelease(o.kit);
  if (!kit) throw new Error(`${o.kit} is no Lynkeus FastSim that \`lynkeus fastsim install\` installed: its release and variant cannot be read`);
  const host = `${HOST_PREFIX}-${o.line}`;
  const binary = path.join(o.kit, 'bin', host);
  const marker = path.join(o.kit, '.lines', `${o.line}.sha256`);
  const fetchImpl = o.fetchImpl ?? fetch;
  const auth = { authorization: `Bearer ${o.key}`, [MACHINE_HEADER]: machineId() };
  const listed = await fetchImpl(`${serviceBase(o.cloud)}/v1/fastsim/releases`, { headers: auth, redirect: 'manual' });
  if (!listed.ok) throw await refusal(listed, 'cannot list Lynkeus FastSim releases', o.signedIn, o.cloud);
  const { releases } = (await listed.json()) as { releases: FastsimRelease[] };
  const release = pickRelease(releases ?? [], kit.version, `${kit.variant}-${o.line}`);
  if (!release)
    throw new Error(
      `no ${host} for Lynkeus FastSim ${kit.version} (${kit.variant}) on the service (${lineArchiveName(o.kit, o.line)}); a newer FastSim may have it: \`lynkeus fastsim install\``,
    );
  if (!RELEASE_PART.test(release.variant) || !/^[0-9a-f]{64}$/.test(release.sha256)) throw new Error('the service answered a release that is not well formed');
  if (!o.force && fs.existsSync(binary) && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === release.sha256)
    return { release, installed: false, host };
  const archive = await downloadVerified(o, release, `${host} of Lynkeus FastSim ${kit.version}`);
  const staging = fs.mkdtempSync(path.join(o.kit, '.line-'));
  try {
    const file = path.join(staging, 'archive.tar.gz');
    fs.writeFileSync(file, archive);
    const unpacked = path.join(staging, 'unpacked');
    fs.mkdirSync(unpacked);
    const tar = spawnSync('tar', ['-xzf', file, '-C', unpacked, '--no-same-owner'], { encoding: 'utf8' });
    if (tar.status !== 0) throw new Error(`cannot unpack ${host}: ${(tar.stderr || tar.error?.message || '').trim()}`);
    if (!fs.existsSync(path.join(unpacked, 'bin', host))) throw new Error(`${lineArchiveName(o.kit, o.line)} holds no bin/${host}: not installed`);
    // Adding only: the line must not change a file the install already has.
    const add = (from: string, to: string) => {
      for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        const source = path.join(from, entry.name);
        const target = path.join(to, entry.name);
        if (entry.isDirectory()) {
          fs.mkdirSync(target, { recursive: true });
          add(source, target);
        } else if (entry.isFile() && (!fs.existsSync(target) || (o.force && target === binary))) {
          fs.copyFileSync(source, target);
          fs.chmodSync(target, fs.statSync(source).mode & 0o777);
        }
      }
    };
    add(unpacked, o.kit);
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, `${release.sha256}\n`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return { release, installed: true, host };
};

/**
 * The FastSim a host command starts lacks the host its bundle asks for: fetched now with the same credentials as the
 * install, or why it could not be, naming the archive to fetch by hand. Nothing when nothing is missing.
 */
export const ensureHostLine = async (
  ctx: Ctx,
  o: { kit: string; host: string; deps?: SignInDeps; fetchImpl?: typeof fetch; releaseKey?: crypto.KeyObject },
): Promise<{ fetched?: string } | { failed: Result }> => {
  if (o.host === HOST_PREFIX || fs.existsSync(path.join(o.kit, 'bin', o.host))) return {};
  const line = lineOfHost(o.host);
  const by = `the bundle runs on ${o.host}, which the Lynkeus FastSim in ${o.kit} lacks`;
  if (!line) return { failed: { text: `${by}, and "${o.host}" names no host line`, code: 1 } };
  const named = lineArchiveName(o.kit, line);
  try {
    const cloud = fastsimCloud(undefined);
    const got = await withCredentials(ctx, o.deps ?? {}, cloud, (key, signedIn) =>
      installHostLine({ cloud, key, signedIn, kit: o.kit, line, fetchImpl: o.fetchImpl, releaseKey: o.releaseKey ?? RELEASE_KEY }),
    );
    if (!got) return { failed: { text: `${by}: ${NO_CREDENTIALS(cloud)} (it comes as ${named})`, code: 2 } };
    return { fetched: `${by}: fetched it (${named}) into ${path.join(o.kit, 'bin', o.host)}` };
  } catch (error) {
    return {
      failed: {
        text: `${by}, and fetching it failed: ${(error as Error).message.split('\n')[0]}. It comes as ${named} (with .sha256 and .sig) from lynkeus.io: \`lynkeus fastsim install --line ${line}\` once the service can be reached`,
        code: failedCode(error),
      },
    };
  }
};

const GRANT_MIN_LEFT_MS = 5 * 60_000;

export type Grant = { grant: string; expiresAt: string; warning?: string; ticket?: string };

export const grantCacheFile = (cloud: string, variant: string): string =>
  path.join(
    process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'),
    'lynkeus',
    'fastsim',
    'grants',
    crypto.createHash('sha256').update(serviceBase(cloud)).digest('hex').slice(0, 16),
    `${variant}.json`,
  );

const readCachedGrant = (file: string, now: number): Grant | undefined => {
  try {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Grant>;
    if (typeof cached.grant === 'string' && typeof cached.expiresAt === 'string' && Date.parse(cached.expiresAt) - now > GRANT_MIN_LEFT_MS)
      return { grant: cached.grant, expiresAt: cached.expiresAt };
  } catch {
    // no cache, or one that cannot be read: ask again
  }
  return undefined;
};

export type GrantOptions = {
  cloud: string;
  key: string;
  variant: string;
  /** Binds the grant to one host start: the host takes the same nonce from FASTSIM_GRANT_NONCE. Never cached. */
  nonce?: string;
  signedIn?: boolean;
  now?: number;
  fetchImpl?: typeof fetch;
};

export const GRANT_NONCE = /^[0-9a-f]{32}$/;

/** A fresh nonce for one host start: 16 random bytes in lowercase hex. */
export const grantNonce = (): string => crypto.randomBytes(16).toString('hex');

/** The cached grant while it is still good, else a new one from the service. A grant for a nonce is never kept. */
export const fetchGrant = async (o: GrantOptions): Promise<Grant & { cached: boolean }> => {
  if (!RELEASE_PART.test(o.variant)) throw new Error(`${o.variant} is not a Lynkeus FastSim build name`);
  if (o.nonce !== undefined && !GRANT_NONCE.test(o.nonce)) throw new Error('a grant nonce is 32 lowercase hex characters');
  const file = grantCacheFile(o.cloud, o.variant);
  if (o.nonce === undefined) {
    const hit = readCachedGrant(file, o.now ?? Date.now());
    if (hit) return { ...hit, cached: true };
  }
  const response = await (o.fetchImpl ?? fetch)(`${serviceBase(o.cloud)}/v1/fastsim/grants`, {
    method: 'POST',
    redirect: 'manual',
    headers: { authorization: `Bearer ${o.key}`, 'content-type': 'application/json', accept: 'application/json', [MACHINE_HEADER]: machineId() },
    body: JSON.stringify({ variant: o.variant, ...(o.nonce === undefined ? {} : { nonce: o.nonce }) }),
  });
  if (!response.ok) throw await refusal(response, 'cannot get a Lynkeus FastSim grant', o.signedIn, o.cloud);
  const body = (await response.json().catch(() => undefined)) as (Partial<Grant> & { warning?: unknown }) | undefined;
  if (typeof body?.grant !== 'string' || !body.grant.startsWith('v1.') || typeof body.expiresAt !== 'string' || Number.isNaN(Date.parse(body.expiresAt)))
    throw new Error('cannot get a Lynkeus FastSim grant: the service answered a grant that is not well formed');
  const grant = { grant: body.grant, expiresAt: body.expiresAt };
  // A grant for one host start comes with that start's first check-in ticket: the host skips its first HTTPS round trip.
  const ticket = typeof body.ticket === 'string' && body.ticket.startsWith('c1.') ? body.ticket : undefined;
  if (o.nonce === undefined) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const staging = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(staging, `${JSON.stringify(grant)}\n`, { mode: 0o600 });
    fs.chmodSync(staging, 0o600);
    fs.renameSync(staging, file);
  }
  return {
    ...grant,
    cached: false,
    ...(ticket === undefined ? {} : { ticket }),
    ...(typeof body.warning === 'string' ? { warning: body.warning } : {}),
  };
};

// An agent reads the first line and decides from it whether to retry: it must say this step is the person's.
const PERSON_ONLY = 'A step only the person can do: run `lynkeus login` in a terminal and sign in in the browser it opens (an agent cannot), then try again.';
const CI_KEY =
  'in CI, set LYNKEUS_CLOUD_KEY to an API key an owner of your organization made with "May download Lynkeus FastSim" on lynkeus.io (in your CI secrets or mise.local.toml).';

// The reports key belongs to the reports service: it is not sent to another.
const environmentKey = (cloud: string): string | undefined =>
  process.env.LYNKEUS_CLOUD_KEY ?? (serviceBase(cloud) === cloudUrl(undefined) ? process.env.LYNKEUS_REPORTS_KEY : undefined);

const NO_CREDENTIALS = (cloud: string) => `${PERSON_ONLY}\nno way to sign in to ${cloud}: no saved sign-in and no key; ${CI_KEY}`;

/** A sign-in that has ended, with nobody here to sign in again: only the person can, so the message leads with that. */
class PersonOnly extends Error {
  constructor(cloud: string, reason: string) {
    super(`${PERSON_ONLY}\nthe saved sign-in for ${cloud} has ended (${reason}); ${CI_KEY}`);
  }
}

/** Exit 2 for what needs the person (as with no sign-in at all), 1 for any other failure. */
const failedCode = (error: unknown) => (error instanceof PersonOnly ? 2 : 1);

export type SignInDeps = {
  /** Whether stdin and stderr are terminals; only tests pass another. */
  tty?: () => boolean;
  /** Whether stdout is a terminal (a person reads it, not a script); only tests pass another. */
  stdoutTty?: () => boolean;
  signIn?: (o: LoginOptions) => Promise<Credential>;
  open?: LoginOptions['open'];
};

/** The kit folder whose `bin/fastsim-run` a host command starts; undefined for any other command. */
export const fastsimKitOf = (command: string, cwd: string): string | undefined => {
  const run = /(?:^|[\s"'=])((?:[^\s"']*\/)?bin\/fastsim-run)(?=[\s"']|$)/.exec(command)?.[1];
  return run ? path.dirname(path.dirname(path.resolve(cwd, run.replace(/^~(?=\/)/, os.homedir())))) : undefined;
};

/** The build name of the installed Lynkeus FastSim whose `bin/fastsim-run` a host command starts, when it needs a grant; undefined for any other command. */
export const licensedFastsimVariant = (command: string, cwd: string): string | undefined => {
  const kit = fastsimKitOf(command, cwd);
  if (!kit) return undefined;
  try {
    const variant = fs.readFileSync(path.join(kit, 'share', 'licensed'), 'utf8').trim();
    return RELEASE_PART.test(variant) ? variant : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Why the installed Lynkeus FastSim cannot start here, as lynkeus.io answers (not enabled for the organization, a
 * refused key, nothing to sign in with); undefined when it can, when it needs no grant, or when the service cannot be
 * asked. Never opens a browser, and asks nothing while a grant is cached.
 */
export const fastsimRefusal = async (kits: string[], o: { cloud?: string; fetchImpl?: typeof fetch } = {}): Promise<string | undefined> => {
  const variant = kits.flatMap((kit) => {
    try {
      const named = fs.readFileSync(path.join(kit, 'share', 'licensed'), 'utf8').trim();
      return RELEASE_PART.test(named) ? [named] : [];
    } catch {
      return [];
    }
  })[0];
  if (!variant || process.env.FASTSIM_GRANT) return undefined;
  const cloud = o.cloud ?? fastsimCloud(undefined);
  let refused = false;
  // A renewal keeps its own longer limit: cut after the service turned the token over, it would end the sign-in.
  const asked: typeof fetch = async (input, init) => {
    const response = await (o.fetchImpl ?? fetch)(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(4000) });
    refused = response.status >= 401 && response.status <= 403;
    return response;
  };
  try {
    const key = environmentKey(cloud) ?? (await signedInToken(cloud, asked));
    if (!key) return 'no sign-in or key to start it with (the person runs `lynkeus login`; CI sets LYNKEUS_CLOUD_KEY)';
    await fetchGrant({ cloud, key, variant, fetchImpl: asked });
    return undefined;
  } catch (error) {
    if (error instanceof SignInEnded) return 'the saved sign-in has ended (the person runs `lynkeus login`; CI sets LYNKEUS_CLOUD_KEY)';
    return refused ? (error as Error).message.split('\n')[0] : undefined;
  }
};

const ENTITLEMENT_TTL_MS = 24 * 3600_000;

export type Entitlement = { enabled: boolean; at: string };

const entitlementFile = (cloud: string): string =>
  path.join(
    process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'),
    'lynkeus',
    'fastsim',
    'entitlement',
    `${crypto.createHash('sha256').update(serviceBase(cloud)).digest('hex').slice(0, 16)}.json`,
  );

/**
 * Whether the signed-in organization (or the key's) has Lynkeus FastSim, as lynkeus.io answers its release list:
 * asked once a day and kept, so `status` says it without FastSim installed. Undefined with nothing to sign in with,
 * offline, or on an answer that says neither. Never opens a browser.
 */
export const fastsimEntitlement = async (o: { cloud?: string; fetchImpl?: typeof fetch; now?: number } = {}): Promise<Entitlement | undefined> => {
  const cloud = o.cloud ?? fastsimCloud(undefined);
  const file = entitlementFile(cloud);
  const now = o.now ?? Date.now();
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Entitlement>;
    if (typeof kept.enabled === 'boolean' && typeof kept.at === 'string' && now - Date.parse(kept.at) < ENTITLEMENT_TTL_MS) return kept as Entitlement;
  } catch {
    // not asked yet, or a file this cannot read: ask
  }
  const asked: typeof fetch = (input, init) => (o.fetchImpl ?? fetch)(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(4000) });
  try {
    const key = environmentKey(cloud) ?? (await signedInToken(cloud, asked));
    if (!key) return undefined;
    const response = await asked(`${serviceBase(cloud)}/v1/fastsim/releases`, {
      headers: { authorization: `Bearer ${key}`, [MACHINE_HEADER]: machineId() },
      redirect: 'manual',
    });
    let enabled: boolean | undefined;
    if (response.ok) enabled = true;
    else if (response.status === 403) {
      const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
      if (accessHint(typeof body?.error === 'string' ? body.error : '')) enabled = false;
    }
    if (enabled === undefined) return undefined;
    const answer: Entitlement = { enabled, at: new Date(now).toISOString() };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${JSON.stringify(answer)}\n`, { mode: 0o600 });
    return answer;
  } catch {
    return undefined;
  }
};

export type HostGrantOptions = { deps?: SignInDeps; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => number };

/**
 * The environment a host started by `command` needs: a Lynkeus FastSim host gets FASTSIM_GRANT the way
 * `lynkeus fastsim grant` gets it, so it does not depend on `npx --no-install lynkeus` finding lynkeus. Any other host
 * command, or a FASTSIM_GRANT already set, adds no grant. A grant that cannot be had is a failed run. The hosts of
 * `network.allow` go with it, as FASTSIM_ALLOW_HOSTS.
 */
export const hostGrantEnv = async (
  ctx: Ctx,
  command: string,
  o: HostGrantOptions = {},
): Promise<{ env: NodeJS.ProcessEnv; expiresAt?: string } | { failed: Result }> => {
  const variant = licensedFastsimVariant(command, ctx.root);
  const allow = ctx.config.network?.allow ?? [];
  // An older FastSim ignores the list: the app's backend would read as down, with nothing saying why.
  if (allow.length && variant && !kitCapabilities(command, ctx.root).includes('allow-hosts'))
    return {
      failed: {
        text: `network.allow in lynkeus.config.json names ${allow.join(', ')}, and this FastSim reaches only this machine: \`lynkeus fastsim install\` for a newer one, or point the app at a backend here`,
        code: 2,
      },
    };
  const given = o.env ?? process.env;
  const base = allow.length && !given.FASTSIM_ALLOW_HOSTS ? { ...given, FASTSIM_ALLOW_HOSTS: allow.join(',') } : given;
  if (!variant || base.FASTSIM_GRANT) return { env: base };
  try {
    const cloud = fastsimCloud(undefined);
    // One nonce per host start: the host refuses a grant that is not for its own.
    const nonce = grantNonce();
    const got = await withCredentials(ctx, o.deps ?? {}, cloud, async (key, signedIn) => {
      const grant = await fetchGrant({ cloud, key, variant, nonce, signedIn, fetchImpl: o.fetchImpl, ...(o.now ? { now: o.now() } : {}) });
      if (grant.warning) ctx.err(`warning: ${grant.warning}`);
      return grant;
    });
    if (!got) return { failed: { text: NO_CREDENTIALS(cloud), code: 2 } };
    return {
      env: { ...base, FASTSIM_GRANT: got.grant, FASTSIM_GRANT_NONCE: nonce, ...(got.ticket ? { FASTSIM_TICKET: got.ticket } : {}) },
      expiresAt: got.expiresAt,
    };
  } catch (error) {
    return { failed: { text: (error as Error).message, code: failedCode(error) } };
  }
};

/**
 * The hosts' environment for a whole run. A run may outlast the grant it started with, and a host started after it
 * ends refuses to start, so each host started gets a new grant once the one held is about to end.
 */
export const runGrants = async (
  ctx: Ctx,
  command: string,
  o: HostGrantOptions = {},
): Promise<{ env: () => Promise<{ env: NodeJS.ProcessEnv } | { failed: Result }> } | { failed: Result }> => {
  const first = await hostGrantEnv(ctx, command, o);
  if ('failed' in first) return first;
  let held = first;
  let used = false;
  return {
    env: async () => {
      // A grant carries the nonce of one host start: the first host takes the one fetched above, each later host asks
      // for its own. A grant the person set has no expiry and serves the whole run.
      if (held.expiresAt === undefined) return { env: held.env };
      if (!used) {
        used = true;
        return { env: held.env };
      }
      const again = await hostGrantEnv(ctx, command, o);
      if ('failed' in again) return again;
      held = again;
      return { env: held.env };
    },
  };
};

// Scripts, CI and MCP servers never wait on a browser: only a person at a terminal is sent to sign in.
const bothTty = () => process.stdin.isTTY === true && process.stderr.isTTY === true;

/**
 * Runs `attempt` with a key, the saved sign-in or, for a person at a terminal, a sign-in made now (also once more when
 * the saved one is refused). Undefined when there is nothing to sign in with and nobody to ask.
 */
const withCredentials = async <T>(
  ctx: Ctx,
  deps: SignInDeps,
  cloud: string,
  attempt: (key: string, signedIn: boolean) => Promise<T>,
): Promise<T | undefined> => {
  const envKey = environmentKey(cloud);
  const mayAsk = !ctx.attached && !process.env.CI && (deps.tty ?? bothTty)();
  const signIn = async (): Promise<string> => {
    const credential = await (deps.signIn ?? login)({
      cloud,
      open: ctx.flags['no-browser'] === true ? undefined : (deps.open ?? openInBrowser),
      tell: ctx.err,
      command: `lynkeus fastsim install --platform ${typeof ctx.flags.platform === 'string' ? ctx.flags.platform : 'ios'}`,
    });
    return credential.accessToken;
  };
  if (envKey) return attempt(envKey, false);
  // A sign-in past its 30 days, or whose refresh the service no longer takes, is signed in again the same way.
  const saved = await signedInToken(cloud).catch((error: unknown) => {
    // Offline, or the service down for a moment: the sign-in is still good, and trying again is enough.
    if (!(error instanceof SignInEnded))
      throw new Error(
        `cannot renew the saved sign-in for ${cloud} (${(error as Error).message.split('\n')[0]}): the service did not answer as it should, so try again in a moment`,
      );
    if (!mayAsk) throw new PersonOnly(cloud, (error as Error).message);
    ctx.err(`The saved sign-in for ${cloud} has ended (${(error as Error).message}): signing in again (lynkeus login)…`);
    return null;
  });
  if (saved === null) return attempt(await signIn(), true);
  if (!saved && !mayAsk) return undefined;
  if (!saved) {
    ctx.err(`No key or sign-in for ${cloud}: opening the browser to sign in (lynkeus login)…`);
    return attempt(await signIn(), true);
  }
  try {
    return await attempt(saved, true);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (!mayAsk) throw new PersonOnly(cloud, error.message);
    ctx.err(`The saved sign-in for ${cloud} was refused (ended or revoked): signing in again (lynkeus login)…`);
    return attempt(await signIn(), true);
  }
};

const paint = (code: string, text: string) => (process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`);

/** What a person at a terminal sees instead of the token: the token is for fastsim-run, not for reading. */
export const grantSummary = (o: { variant: string; expiresAt: string; cached: boolean; now?: number }): string => {
  const until = new Date(o.expiresAt);
  const left = Math.max(0, Math.round((until.getTime() - (o.now ?? Date.now())) / 60_000));
  const time = until.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return [
    `${paint('32', '✔')} ${paint('1', 'Lynkeus FastSim grant ready')} for ${paint('1', o.variant)}`,
    paint('2', `  valid until ${time} (${left} min left), ${o.cached ? 'reused from the cache' : 'new from lynkeus.io'}`),
    paint('2', '  fastsim-run fetches it by itself; to see the token: lynkeus fastsim grant --print'),
  ].join('\n');
};

/** The newest installed Lynkeus FastSim that draws `platform`, as its folder; undefined when none is. */
export const installedKit = (platform: string, dir: string = fastsimCacheDir()): string | undefined => {
  const kits = installedFastsim(dir)
    .map(({ version, variant }) => ({ version, kit: path.join(dir, version, variant) }))
    .filter(({ kit }) => {
      try {
        return fs.readFileSync(path.join(kit, 'share', 'platform'), 'utf8').trim() === platform && fs.existsSync(path.join(kit, 'bin', 'fastsim-run'));
      } catch {
        return false;
      }
    });
  return kits.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0]?.kit;
};

/** A newer FastSim than the release just answered, for its platform, which is the one runs pick. */
export const newerInstalled = (release: Pick<FastsimRelease, 'version' | 'variant'>, dir: string): string | undefined => {
  const kit = installedKit(release.variant.split('-').at(-1)!, dir);
  return kit && path.basename(path.dirname(kit)).localeCompare(release.version, undefined, { numeric: true }) > 0 ? kit : undefined;
};

// The host `fastsim start` keeps for a session or an MCP server, on a driver port of its own. It reads its standard
// input from this process, so it stops when this process does.
// `spawn` starts it again on the same bundle and port; `mark` is how far its log reached when its app last attached.
let exploring:
  | { child: ChildProcess; bundle: string; port: number; command: string; release: () => Promise<void>; spawn: () => ChildProcess; mark: number }
  | undefined;

/**
 * What the FastSim on `port` says it supports: the one `fastsim start` keeps there, else the newest installed for
 * `platform` (a host a case run or a person started from it). None for an older FastSim.
 */
export const fastsimCapabilities = (port: number | undefined, platform: string | undefined, root: string): string[] => {
  if (exploring && exploring.port === port) return kitCapabilities(exploring.command, root);
  const kit = platform ? installedKit(platform) : undefined;
  if (!kit) return [];
  try {
    return fs
      .readFileSync(path.join(kit, 'share', 'capabilities'), 'utf8')
      .split(/\s+/)
      .filter(Boolean);
  } catch {
    return [];
  }
};

const exploringLog = (host: { bundle: string; port: number }) => path.join(host.bundle, 'hosts', `${host.port}.err`);

const logSize = (file: string): number => {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
};

/**
 * The fatal JavaScript error the host `fastsim start` keeps on `port` logged since its app last attached, with the log's
 * path: what an answer that only saw the app leave is missing. Undefined for another port or no such error.
 */
export const exploringCrash = (port: number | undefined): string | undefined => {
  const host = exploring;
  if (!host || host.port !== port) return undefined;
  const log = exploringLog(host);
  let said: string;
  try {
    said = fs.readFileSync(log).subarray(host.mark).toString('utf8');
  } catch {
    return undefined;
  }
  const fatal = fatalJsError(said);
  return fatal ? `the app's JavaScript crashed: ${fatal} (the host's log: ${log})` : undefined;
};

/**
 * Starts the host `fastsim start` keeps on `port` again, on the same bundle, after its app crashed: a fatal JavaScript
 * error takes the agent's connection with it, so the host's own relaunch command has nobody left to answer it. False
 * for another port. The caller waits for the app to attach.
 */
export const restartExploring = async (port: number | undefined): Promise<boolean> => {
  const host = exploring;
  if (!host || host.port !== port) return false;
  await stopHost(host.child);
  host.mark = logSize(exploringLog(host));
  host.child = host.spawn();
  return true;
};

const stopExploring = async (): Promise<string | undefined> => {
  const was = exploring;
  exploring = undefined;
  if (!was) return undefined;
  await was.release();
  await stopHost(was.child);
  return was.bundle;
};

const hostExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

export const makeFastsimCommands = (releaseKey: crypto.KeyObject = RELEASE_KEY, deps: SignInDeps = {}) => [
  define({
    name: 'fastsim install',
    group: 'runs',
    summary: 'Download Lynkeus FastSim for this machine and a platform from lynkeus.io, when your organization has it enabled',
    details:
      "Lynkeus FastSim runs the app without Xcode's Simulator or an Android emulator, faster. Lynkeus enables it for specific organizations on request (write to admin@lynkeus.io); without it, use headless or a Simulator or emulator. Asks lynkeus.io which Lynkeus FastSim releases the organization may install (with LYNKEUS_CLOUD_KEY, an API key an owner of the organization made with “May download Lynkeus FastSim”, or else the sign-in `lynkeus login` saved; other keys are refused), downloads the build for this machine and --platform (ios unless told: darwin-arm64-ios on an Apple Silicon Mac, linux-x64-android on Linux, and so on; on Windows run it inside WSL2), checks its SHA-256 and its signature (packages are signed by Lynkeus; a release with no signature or a wrong one is refused, nothing is unpacked) and unpacks it into ~/.cache/lynkeus/fastsim/<version>/<variant> (LYNKEUS_FASTSIM_DIR moves it). Install each platform you test on its own. An installed release with the same digest is kept. The package's README says how to bundle the app (bin/fastsim-bundle) and run cases on it (bin/fastsim-run with case run --host-command). With no key and no saved sign-in, a person at a terminal (stdin and stderr are TTYs, CI unset) is signed in first, as lynkeus login does, and the install goes on; so is a saved sign-in the service refuses, once. Scripts, CI and MCP never open a browser: they exit 2, the first line saying that signing in is a step only the person can do (`lynkeus login`), or need LYNKEUS_CLOUD_KEY; so does a saved sign-in that expired and could not be renewed. A refusal names the credential used (the sign-in, or LYNKEUS_CLOUD_KEY or LYNKEUS_REPORTS_KEY, which win over it) and its organization, and the other organizations you belong to that have FastSim: `lynkeus login` again and pick one there. Exit code 2 without a key or a sign-in and nobody to ask, 1 when the organization does not have FastSim enabled, the machine has no build, or the download fails.",
    mcpDetails:
      "Downloads Lynkeus FastSim (runs the app without the Simulator or an emulator, faster; Lynkeus enables it for specific organizations) for this machine and the platform asked for, and answers where it went. Needs the sign-in the person saved by running lynkeus login in a terminal (a browser step an agent cannot do: when there is none, tell the person to run it), or else, for CI, LYNKEUS_CLOUD_KEY in this server's environment (an API key an owner of the organization made with “May download Lynkeus FastSim”; other keys are refused with that message). Then read the README.md in that folder: it says how to bundle the app and run case_run with host_command on it. Call it only when the person asks for Lynkeus FastSim or their organization already has it; otherwise the headless host and the Simulator or emulator cover the same cases. When the service refuses (FastSim not enabled for the organization, a key without that permission), tell the person what it says: it names the organization and credential used and, when another organization of theirs has FastSim, that they run lynkeus login and pick it there (otherwise, to ask for FastSim, they write to admin@lynkeus.io); then carry on with headless or the Simulator; never retry with other credentials or look for a way around it.",
    flags: {
      version: { type: 'string', help: 'release to install', default: 'latest', value: 'version' },
      platform: { type: 'string', help: 'the platform it draws: ios or android', default: 'ios', value: 'ios|android' },
      variant: { type: 'string', help: "a build by name instead of this machine's (darwin-arm64-ios, linux-x64-android)", value: 'name' },
      cloud: { type: 'string', help: 'service URL (default the one signed in to, else https://lynkeus.io)', value: 'url' },
      force: { type: 'boolean', help: 'download again even when that release is installed' },
      line: { type: 'string', help: "also the extra host line the app's react-native-worklets version needs, into that release", value: 'line' },
      'no-browser': { type: 'boolean', help: 'when a sign-in is needed, print its address instead of opening it' },
    },
    needs: 'nothing',
    session: false,
    mcp: 'core',
    run: async (ctx) => {
      try {
        const cloud = fastsimCloud(ctx.flags.cloud);
        const variant =
          typeof ctx.flags.variant === 'string' ? ctx.flags.variant : fastsimVariant((await runtimeAt(ctx.root)).fastsimBuild(String(ctx.flags.platform)));
        const result = await withCredentials(ctx, deps, cloud, async (key, signedIn): Promise<Result> => {
          const { release, dir, installed } = await installFastsim({
            cloud,
            key,
            version: String(ctx.flags.version),
            variant,
            dir: fastsimCacheDir(),
            force: ctx.flags.force === true,
            signedIn,
            releaseKey,
          });
          const readme = path.join(dir, 'README.md');
          const how = fs.existsSync(readme) ? `; how to run it: ${readme}` : '';
          const newer = newerInstalled(release, fastsimCacheDir());
          const line =
            typeof ctx.flags.line === 'string'
              ? await installHostLine({ cloud, key, signedIn, kit: dir, line: ctx.flags.line, force: ctx.flags.force === true, releaseKey })
              : undefined;
          return {
            text: `${installed ? 'installed' : 'already installed:'} Lynkeus FastSim ${release.version} (${release.variant}) in ${dir}${how}${
              line ? `\n${line.installed ? 'installed' : 'already installed:'} ${line.host} in ${path.join(dir, 'bin', line.host)}` : ''
            }${newer ? `\nruns use the newer ${path.basename(path.dirname(newer))} already installed in ${newer}` : ''}`,
            json: {
              ...release,
              dir,
              installed,
              ...(line ? { line: { host: line.host, installed: line.installed, sha256: line.release.sha256 } } : {}),
              ...(newer ? { uses: newer } : {}),
            },
          };
        });
        return result ?? { text: NO_CREDENTIALS(cloud), code: 2 };
      } catch (error) {
        return { text: (error as Error).message, code: failedCode(error) };
      }
    },
  }),
  define({
    name: 'fastsim grant',
    group: 'runs',
    summary: 'Print the grant a Lynkeus FastSim host needs to start, fetched from lynkeus.io',
    details:
      "Asks lynkeus.io for a grant for the build this machine runs (--platform ios unless told, or --variant by name) with LYNKEUS_CLOUD_KEY or else the sign-in `lynkeus login` saved, and prints only the grant on stdout when a script reads it (stdout not a terminal, or --print): FastSim's bin/fastsim-run runs `npx --no-install lynkeus fastsim grant --variant <variant>` before each host. At a terminal it prints a summary instead (the variant and until when it is valid), so the token does not sit on screen; --json always carries it. A grant is short-lived; it is kept where only you can read it and reused while it is still good, except with --nonce: that grant is bound to one host start (fastsim-run asks for one before every host) and is never kept or reused. Messages go to stderr. It opens a browser to sign in only when stdin and stderr are TTYs and CI is unset; otherwise it exits 2 without a key or a sign-in. Exit code 2 without a key or a sign-in and nobody to ask, 1 when the service refuses (FastSim not enabled for the organization, a key or sign-in it does not accept) or cannot be reached.",
    flags: {
      platform: { type: 'string', help: 'the platform it draws: ios or android', default: 'ios', value: 'ios|android' },
      variant: { type: 'string', help: "a build by name instead of this machine's (darwin-arm64-ios, linux-x64-android)", value: 'name' },
      cloud: { type: 'string', help: 'service URL (default the one signed in to, else https://lynkeus.io)', value: 'url' },
      print: { type: 'boolean', help: 'print the token even at a terminal (it is printed anyway when stdout is a pipe)' },
      nonce: { type: 'string', help: 'bind the grant to one host start: 32 hex characters, which the host reads from FASTSIM_GRANT_NONCE; not cached', value: 'hex' },
      'ticket-out': { type: 'string', help: "with --nonce, write the host start's first check-in ticket to this file (fastsim-run reads it as FASTSIM_TICKET)", value: 'file' },
    },
    needs: 'nothing',
    session: false,
    mcp: false,
    run: async (ctx) => {
      try {
        const cloud = fastsimCloud(ctx.flags.cloud);
        const forPerson = ctx.flags.print !== true && !ctx.attached && (deps.stdoutTty ?? (() => process.stdout.isTTY === true))();
        const variant =
          typeof ctx.flags.variant === 'string' ? ctx.flags.variant : fastsimVariant((await runtimeAt(ctx.root)).fastsimBuild(String(ctx.flags.platform)));
        const nonce = typeof ctx.flags.nonce === 'string' ? ctx.flags.nonce : undefined;
        const result = await withCredentials(ctx, deps, cloud, async (key, signedIn): Promise<Result> => {
          const got = await fetchGrant({ cloud, key, variant, ...(nonce === undefined ? {} : { nonce }), signedIn });
          if (typeof ctx.flags['ticket-out'] === 'string' && got.ticket !== undefined) {
            fs.writeFileSync(ctx.flags['ticket-out'], `${got.ticket}\n`, { mode: 0o600 });
          }
          const json = { grant: got.grant, expiresAt: got.expiresAt, variant };
          if (got.warning) ctx.err(`warning: ${got.warning}`);
          if (forPerson) return { text: grantSummary({ variant, expiresAt: got.expiresAt, cached: got.cached }), json };
          ctx.err(`${got.cached ? 'cached' : 'new'} Lynkeus FastSim grant for ${variant}, valid until ${got.expiresAt}`);
          return { text: got.grant, json: { grant: got.grant, expiresAt: got.expiresAt, variant } };
        });
        return result ?? { text: NO_CREDENTIALS(cloud), code: 2 };
      } catch (error) {
        return { text: (error as Error).message, code: failedCode(error) };
      }
    },
  }),
  define({
    name: 'fastsim start',
    group: 'runs',
    summary: 'Start a Lynkeus FastSim host on a bundle for this session, to explore the app with screen, press and type',
    details:
      "Over MCP, or in a `lynkeus session` (which attaches to an app first): starts the installed Lynkeus FastSim's bin/fastsim-run on a bundle fastsim-bundle made (--kit names the FastSim folder; by default the newest installed one that draws the bundle's platform), on a free driver port of its own, and waits for its app to attach. Without a folder it takes the last bundle under .lynkeus for --platform (default: the platform installed, iOS when both are); a folder with no bundle in it yet (or none under .lynkeus: .lynkeus/fastsim-<platform>) is made first with FastSim's bin/fastsim-bundle, for the platform its name says (`fastsim-android`) or --platform, as case run makes one, in about 1-2 min. From then on every command of the session drives only that app, as case run drives the host it starts, and each answer about the app starts with its lane (`[FastSim iOS]`); `fastsim stop` ends it, and so does the session ending. Apps attached on the session's port (a Simulator's, an emulator's) stay attached and are not driven until then: nothing of theirs reaches an answer. The host's log is in <bundle>/hosts/<port>.err. A bundle older than the app's code, or made with another environment than lynkeus.config.json's `build.env` (and `apiUrl` under `apiEnv`), is bundled again first with FastSim's bin/fastsim-bundle (in this process's environment with those added, `build.env` winning); when that fails, the host is not started and the answer gives the command to run.",
    mcpDetails:
      "Starts a Lynkeus FastSim host on a bundle made with FastSim's bin/fastsim-bundle (pass that folder as bundle), on a port of its own, and attaches this server to it: screen, press, type, wait, screenshot and the rest then drive only the app on FastSim (each answer starts with [FastSim iOS] or [FastSim Android]), to explore it before writing a case; device apps stay attached and untouched. kit is the FastSim folder fastsim_install answered (default: the newest installed for the bundle's platform). fastsim_stop ends the host. Leave bundle out to take the last one under .lynkeus for platform. A folder with no bundle yet (or none under .lynkeus at all) is made first, about 1-2 min, and a bundle older than the app's code, or made without the config's build.env (the backend address the app inlines), is bundled again with it, both before the host starts (the answer says so); when that fails, nothing starts and the answer gives the fastsim-bundle command to run.",
    positionals: [
      {
        name: 'bundle',
        help: 'the folder fastsim-bundle made, or the one to make it in (default: the last under .lynkeus for --platform, else .lynkeus/fastsim-<platform>)',
      },
    ],
    flags: {
      platform: {
        type: 'string',
        help: 'ios or android: the bundle to take or make (default: the one its folder says, else the platform installed)',
        value: 'ios|android',
      },
      kit: { type: 'string', help: "the Lynkeus FastSim folder (default: the newest installed for the bundle's platform)", value: 'dir' },
      timeout: { type: 'number', help: 'how long to wait for the app to attach', default: 60000, value: 'ms' },
    },
    needs: 'nothing',
    session: true,
    mcp: 'core',
    run: async (ctx) => {
      if (!ctx.attached)
        return {
          text: 'fastsim start keeps its host for a session (lynkeus session) or an MCP server; from a shell, start <FastSim folder>/bin/fastsim-run <bundle> <port> yourself',
          code: 2,
        };
      const asked = ctx.flags.platform;
      if (asked !== undefined && asked !== 'ios' && asked !== 'android') return { text: `--platform is ios or android, not ${String(asked)}`, code: 2 };
      const given = ctx.args[0] ? path.resolve(ctx.root, ctx.args[0]) : undefined;
      const made = given ? bundlePlatform(given) : undefined;
      if (made && asked && made !== asked) return { text: `${given} is a ${made} bundle, not ${asked}: leave --platform out, or name another folder`, code: 2 };
      const installed = installedKit('ios') ? 'ios' : installedKit('android') ? 'android' : undefined;
      const platform = made ?? asked ?? (given ? platformInName(given) : undefined) ?? installed ?? 'ios';
      // A folder with no bundle yet is made below by freshBundle, as case run makes one.
      const bundle = given ?? fastsimBundles(ctx.root).find((b) => bundlePlatform(b) === platform) ?? path.join(ctx.root, '.lynkeus', `fastsim-${platform}`);
      const kit = typeof ctx.flags.kit === 'string' ? path.resolve(ctx.root, ctx.flags.kit) : installedKit(platform);
      if (!kit)
        return { text: `no Lynkeus FastSim for ${platform} is installed in ${fastsimCacheNote()}: run fastsim install --platform ${platform}`, code: 2 };
      const run = path.join(kit, 'bin', 'fastsim-run');
      if (!fs.existsSync(run)) return { text: `${kit} has no bin/fastsim-run: is it a Lynkeus FastSim folder?`, code: 2 };
      if (!ctx.forPort || !ctx.takeOver) return { text: 'fastsim start needs a session or an MCP server that can drive a second port', code: 2 };
      // Its own port: on the session's, the apps of a Simulator or an emulator still attached there would dial back in
      // and take turns with it, and answers would mix FastSim's screen with their system prompts.
      const [port] = await freePorts(1, (portFromEnv(ctx.config) ?? 8123) + 1);
      if (port === undefined) return { text: 'no free driver port for the FastSim host', code: 1 };
      const command = `${JSON.stringify(run)} ${JSON.stringify(bundle)} ${port}`;
      const cases = ctx.config.cases ?? {};
      const fresh = await freshBundle(command, ctx.root, {
        skip: [path.resolve(cases.base ?? ctx.root, cases.dir ?? 'cases')],
        log: ctx.err,
        token: readToken(ctx.root),
        ...appBuildEnv(ctx.config, ctx.root),
        platform,
      });
      if (!fresh.ok) return { text: fresh.text, code: 1 };
      const granted = await hostGrantEnv(ctx, command);
      if ('failed' in granted) return granted.failed;
      await stopExploring();
      // The host hands the agent the project's token when the bundle carries none.
      const token = readToken(ctx.root);
      // The config's native constants and views reach the host's environment as a case run's hosts get them: read
      // when it starts, before the bundle's first module (a value sent once the app attached comes too late for one
      // read at import).
      const nativeValues = nativeValuesEnv(cases.nativeMocks, ctx.root);
      const nativeViews = nativeViewsEnv(cases.nativeViews);
      const launched = explorerLaunch(ctx.config, kitCapabilities(command, ctx.root));
      if (typeof launched === 'string') return { text: launched, code: 2 };
      const env = {
        ...granted.env,
        ...launched.env,
        ...(token && !granted.env.LYNKEUS_TOKEN ? { LYNKEUS_TOKEN: token } : {}),
        ...(nativeValues ? { LYNKEUS_NATIVE_VALUES: nativeValues } : {}),
        ...(nativeViews ? { LYNKEUS_NATIVE_VIEWS: nativeViews } : {}),
      };
      const start = () => spawn(run, [bundle, String(port)], { cwd: ctx.root, env, stdio: ['pipe', 'ignore', 'ignore'], detached: true });
      const log = path.join(bundle, 'hosts', `${port}.err`);
      const mark = logSize(log);
      const child = start();
      const scoped = ctx.forPort(port, {
        ended: () => {
          const now = exploring?.port === port ? exploring.child : child;
          if (!hostExited(now)) return undefined;
          const crash = exploringCrash(port);
          return `the FastSim host exited (${now.exitCode ?? now.signalCode})${crash ? `: ${crash}` : ''}`;
        },
      });
      const takeOver = ctx.takeOver;
      exploring = {
        child,
        bundle,
        port,
        command,
        spawn: start,
        mark,
        release: async () => {
          takeOver(undefined);
          await scoped.stop();
        },
      };
      const until = Date.now() + Number(ctx.flags.timeout ?? 60000);
      let d: Awaited<ReturnType<Ctx['device']>> | undefined;
      // Each try waits as long as an attach does; a host still loading its bundle gets the next one.
      while (!d && !hostExited(child) && Date.now() < until) {
        const tried = Date.now();
        d = await scoped.base.device().catch(() => undefined);
        if (!d) await new Promise((r) => setTimeout(r, Math.max(0, 250 - (Date.now() - tried))));
      }
      if (!d) {
        await stopExploring();
        return {
          text: `the FastSim host on port ${port} ${child.exitCode !== null ? `exited (${child.exitCode})` : 'started, and its app did not attach'}; its log: ${log}`,
          code: 1,
        };
      }
      takeOver(scoped.base);
      // An error logged before the app last attached was answered by that start: only one after it is a crash.
      d.server.on('hello', () => {
        if (exploring?.port === port) exploring.mark = logSize(log);
      });
      if (exploring?.port === port) exploring.mark = logSize(log);
      const lane = scoped.base.lane?.() ?? `FastSim ${platform === 'android' ? 'Android' : 'iOS'}`;
      const offered = d.server.hello?.commands ?? [];
      // A native constant FastSim does not know goes out with the app's first requests, which the backend may refuse:
      // the host says so in its log, where nobody looks while the screen shows only what the app made of the refusal.
      await d.idle({ quietMs: 300, timeoutMs: 3000 }).catch(() => undefined);
      const notes = [
        ...nativeValueNotes(log, mark),
        fresh.note,
        launched.note,
        offered.includes('screenshot')
          ? undefined
          : "⚠ this bundle's app offers no screenshot, film or clock: bundle it again with a current fastsim-bundle and lynkeus-agent 0.7.6 or newer",
      ].filter((note): note is string => !!note);
      return {
        text: [
          `${lane}: a host on port ${port} of its own runs ${bundle}; this session drives only it now, until fastsim stop (apps on port ${portFromEnv(ctx.config) ?? 8123} stay attached, not driven). Its log: ${log}`,
          `FastSim: ${kit} (the FastSim folder in use: ${fastsimCacheNote()})`,
          ...notes,
        ].join('\n'),
        json: { bundle, kit, port, platform, lane, commands: offered },
      };
    },
  }),
  define({
    name: 'fastsim stop',
    group: 'runs',
    summary: 'Stop the Lynkeus FastSim host fastsim start started for this session',
    needs: 'nothing',
    session: true,
    mcp: 'core',
    run: async () => {
      const bundle = await stopExploring();
      return bundle
        ? { text: `stopped the FastSim host on ${bundle}; this session drives the apps on its own port again` }
        : { text: 'no FastSim host started by fastsim start is running' };
    },
  }),
];

/** What the host logged since `from` about requests that carry a native constant it does not know, one line for each. */
export const nativeValueNotes = (log: string, from: number): string[] => {
  let text = '';
  try {
    text = fs.readFileSync(log).subarray(from).toString('utf8');
  } catch {}
  const said = [...text.matchAll(/^\[native-values\] (a request to .+)$/gm)].map((m) => `⚠ ${m[1]}`);
  return [...new Set(said)].slice(0, 3);
};

/**
 * What an explorer host starts with of lynkeus.config.json's `launch` (locale, time zone, seed, epoch), as a case run's
 * hosts start with them: explored in another language, its texts are not the ones the cases check. The note says what
 * was applied, and what this FastSim cannot apply; a sentence when `launch` holds a value no host can use.
 */
export const explorerLaunch = (config: LynkeusConfig, capabilities: string[]): { env: Record<string, string>; note?: string } | string => {
  const launch = resolveLaunch({}, config);
  if (typeof launch === 'string') return `${launch} (launch in lynkeus.config.json)`;
  const ignored = ignoredByHost(true, capabilities).filter((fact) => launch[fact] !== undefined);
  const applied = (['locale', 'timeZone', 'epoch', 'seed'] as const).filter((fact) => launch[fact] !== undefined && !ignored.includes(fact));
  const lines = [
    applied.length ? `launched as case runs launch: ${applied.map((fact) => `${fact} ${launch[fact]}`).join(', ')} (launch in lynkeus.config.json)` : '',
    ignored.length
      ? `⚠ launch: ${ignored.join(', ')} not applied: this Lynkeus FastSim does not set the app's language, so the app shows the host's own (a newer FastSim may)`
      : '',
  ].filter(Boolean);
  return { env: launchEnv(launch), ...(lines.length ? { note: lines.join('\n') } : {}) };
};

export const fastsimCommands = makeFastsimCommands();
