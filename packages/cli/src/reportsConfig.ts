/**
 * Whether this project's runs are pushed to the reports service (`report` in lynkeus.config.json) and the key that
 * pushes them: LYNKEUS_REPORTS_KEY, else the line in `.lynkeus/reports.env`, which only the person writes. The key is
 * read here and sent to the service; nothing prints it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { configFile, ensureLynkeusIgnore, type LynkeusConfig, lynkeusDir } from './config.js';
import { readJson, writeJson } from './files.js';

export const KEY_VAR = 'LYNKEUS_REPORTS_KEY';
export const DEFAULT_SERVICE = 'https://lynkeus.io';
const KEY_NAME = 'reports.env';
const KEY_LINE = new RegExp(`^\\s*(?:export\\s+)?${KEY_VAR}\\s*=(.*)$`, 'm');

export const keyFile = (root?: string) => path.join(lynkeusDir(root), KEY_NAME);

export const reportsUrl = () => process.env.LYNKEUS_REPORTS_URL || DEFAULT_SERVICE;

/** Where a person makes a key: the organization's page, signed in. */
export const keysPage = () => `${reportsUrl().replace(/\/+$/, '')}/#keys`;

export type Service = { url: string; key: string; from: string; fetch?: typeof fetch };

const keyInFile = (root?: string): string | undefined => {
  try {
    const value = KEY_LINE.exec(fs.readFileSync(keyFile(root), 'utf8'))?.[1]?.trim();
    return value?.replace(/^(['"])(.*)\1$/, '$2').trim() || undefined;
  } catch {
    return undefined;
  }
};

/** The service and the key to send it, or what is missing in a sentence that holds no key. */
export const service = (root?: string): Service | string => {
  const env = process.env[KEY_VAR]?.trim();
  const key = env || keyInFile(root);
  const from = env ? `${KEY_VAR} in the environment` : path.relative(root ?? process.cwd(), keyFile(root));
  if (!key)
    return fs.existsSync(keyFile(root))
      ? `no reports key: set ${KEY_VAR}, or the person pastes one after ${KEY_VAR}= in ${keyFile(root)} (made at ${keysPage()})`
      : `set ${KEY_VAR} to an API key of your organization (lynkeus.io, API keys), or run \`lynkeus reports setup\` for a key file; LYNKEUS_REPORTS_URL names another service`;
  // A pasted line break or quote would make the request library quote the whole header, key included, in its error.
  if (!/^[\x21-\x7e]+$/.test(key)) return `the reports key in ${from} has spaces or characters a key never has: paste it again`;
  return { url: reportsUrl(), key, from };
};

export const redact = (message: string, key: string): string => (key.length > 3 ? message.split(key).join('[key]') : message);

export type RunKind = 'caseRun' | 'evidence' | 'ci';

/** Whether this kind of run pushes without being asked. `ci.push`, where the CI job is described, wins for ci. */
export const pushes = (config: LynkeusConfig, kind: RunKind): boolean =>
  kind === 'ci' ? (config.ci?.push ?? config.report?.push?.ci ?? false) : !!config.report?.push?.[kind];

export const reportProject = (root: string, config: LynkeusConfig, given?: unknown): string =>
  typeof given === 'string' && given ? given : config.report?.project || path.basename(root);

const KINDS: [RunKind, string][] = [
  ['caseRun', 'case-run'],
  ['evidence', 'evidence'],
  ['ci', 'ci'],
];

export const pushesSaid = (config: LynkeusConfig): string => {
  const on = KINDS.filter(([kind]) => pushes(config, kind)).map(([, name]) => name);
  return on.length ? `pushed by themselves: ${on.join(', ')}` : 'no run is pushed by itself';
};

const parseKinds = (given: string): NonNullable<NonNullable<LynkeusConfig['report']>['push']> | string => {
  const names = given
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);
  const out = { caseRun: false, evidence: false, ci: false };
  if (names.length === 1 && names[0] === 'none') return out;
  for (const name of names) {
    const kind = KINDS.find(([k, said]) => name === k || name.replace('_', '-') === said)?.[0];
    if (!kind) return `${name} is not a kind of run: case-run, evidence, ci, or none`;
    out[kind] = true;
  }
  return names.length ? out : 'name the runs to push: case-run, evidence, ci, or none';
};

const git = (root: string, args: string[]): number => {
  try {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? 128;
  }
};

/** The empty key file, kept out of git; one that is there is never written over. */
const ensureKeyFile = (root: string): { made: boolean } | string => {
  const file = keyFile(root);
  const rel = path.relative(root, file);
  if (git(root, ['ls-files', '--error-unmatch', rel]) === 0)
    return `${rel} is tracked by git, so a key in it would be committed: \`git rm --cached ${rel}\`, commit, revoke any key it held, then run this again`;
  ensureLynkeusIgnore(root);
  const ignore = path.join(lynkeusDir(root), '.gitignore');
  const lines = fs.readFileSync(ignore, 'utf8').split('\n');
  if (!lines.some((l) => ['*', '/*', KEY_NAME, `/${KEY_NAME}`].includes(l.trim()))) fs.appendFileSync(ignore, `\n${KEY_NAME}\n`);
  // 1: git sees the file as one it would add; 128: not a git checkout, so nothing commits it.
  if (git(root, ['check-ignore', '-q', '--no-index', rel]) === 1)
    return `git does not ignore ${rel} (a \`!\` rule in a .gitignore takes it back): fix that rule, then run this again`;
  if (fs.existsSync(file)) return { made: false };
  const head = `# The API key that pushes this project's runs (${keysPage()}). Paste it after the = and save.\n# Not committed. ${KEY_VAR} in the environment wins over this line (CI secrets).\n`;
  fs.writeFileSync(file, `${head}${KEY_VAR}=\n`, { mode: 0o600, flag: 'wx' });
  return { made: true };
};

/** Writes `report` in lynkeus.config.json and the key file, and says what is left for the person to do. */
export const setupReports = (root: string, o: { project?: string; pushOn?: string } = {}): { ok: boolean; lines: string[] } => {
  const file = configFile(root);
  let current: LynkeusConfig;
  try {
    current = fs.existsSync(file) ? readJson<LynkeusConfig>(file) : {};
  } catch {
    return { ok: false, lines: [`${path.basename(file)} is not JSON Lynkeus can read: fix it, then run this again`] };
  }
  const given = o.pushOn === undefined ? undefined : parseKinds(o.pushOn);
  if (typeof given === 'string') return { ok: false, lines: [given] };
  // A case run is the loop of writing a case: pushing each try would fill the organization's daily runs.
  const push = given ?? current.report?.push ?? { caseRun: false, evidence: true, ci: true };
  const project = reportProject(root, current, o.project);
  const made = ensureKeyFile(root);
  if (typeof made === 'string') return { ok: false, lines: [made] };
  const config: LynkeusConfig = { ...current, report: { ...current.report, project, push } };
  writeJson(file, config);
  const onOff = KINDS.map(([kind, name]) => `${name} ${push[kind] ? 'on' : 'off'}`).join(', ');
  const target = keyFile(root);
  return {
    ok: true,
    lines: [
      `wrote "report" in ${path.basename(file)}: project ${JSON.stringify(project)}; pushed by themselves: ${onOff} (--push and --no-push override one run)`,
      ...(current.ci?.push !== undefined && current.ci.push !== !!push.ci
        ? [`ci.push is ${current.ci.push} in the ci block and wins over report.push.ci`]
        : []),
      ...(process.env[KEY_VAR]?.trim() ? [`${KEY_VAR} is set in this environment and is the key used`] : []),
      keyInFile(root) ? `${target} already holds a key; kept as it is` : `${made.made ? 'made' : 'kept'} ${target} (git ignores it) with an empty ${KEY_VAR}=`,
      ...(keyInFile(root) || process.env[KEY_VAR]?.trim()
        ? []
        : [
            `for the person: make an API key at ${keysPage()} (sign in; an owner of the organization makes keys, shown once) and paste it after ${KEY_VAR}= in ${target}`,
          ]),
      'agents: never read, print or ask for that key, and do not open that file; `lynkeus status` says whether it works',
      `in CI, set ${KEY_VAR} as a secret`,
    ],
  };
};
