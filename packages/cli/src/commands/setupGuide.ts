/**
 * `setup guide`: what is left to set up in a project, one step at a time, for the AI that sits between this list and
 * the person. Each step says what the project's files already show, what to ask, the options with what each costs, what
 * to do for each and what proves it works. A step is done by what is there (an address that answers, a case that
 * passed), never by being said; `--choose` keeps the person's answer in lynkeus.config.json, so whoever comes next,
 * a teammate or another AI, goes on from there. Lynkeus names no tool of any project and picks nothing by itself.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Ledger } from '../cases/flakes.js';
import { lastDescription } from '../cases/fixtures.js';
import { configFile, type LynkeusConfig, lynkeusDir } from '../config.js';
import { readJson, writeJson } from '../files.js';
import { allowedHost } from '../knowledge/allowedHosts.js';
import { define } from '../registry.js';
import { service } from '../reportsConfig.js';
import { runtimeAt } from '../runtimes/index.js';
import { appBuildEnv, detectApiEnv } from './appEnv.js';
import { casesIn } from './cases.js';
import { ciCheck } from './ciSetup.js';
import { isTemplateServer } from './coverage.js';

export const STEPS = ['app', 'backend', 'data', 'sign-in', 'targets', 'case', 'reports', 'ci'] as const;
export type StepId = (typeof STEPS)[number];

type Option = { id: string; when: string; gives: string; costs: string; do: string };

type Step = { title: string; ask?: string; options?: Option[]; do?: string; prove: string; optional?: boolean };

const STEP: Record<StepId, Step> = {
  app: {
    title: 'the app runs with Lynkeus in it',
    do: 'Call `setup`: it installs the agent, picks the device, builds, launches and waits for the app. With no device, `headless init`. Ask the person only what it cannot find (which scheme or flavor, which device).',
    prove: 'the app attached once, or a case ran',
  },
  backend: {
    title: 'which backend the app talks to while it is tested',
    ask: 'When you try the app while developing, where does its backend run: on your computer, in a shared test environment, or nowhere yet?',
    options: [
      {
        id: 'local',
        when: 'it can run on this machine (its own command, Docker, an emulator suite)',
        gives: 'repeatable runs, data nobody else touches, the same setup in CI, and every target reaches it',
        costs: 'someone must be able to start it',
        do: 'Start it the way the project does. Put its address in `apiUrl` (and the variable the app reads it from in `apiEnv`), and how it starts in `backend`: { up, down, ready }, where `up` returns once it is started and `ready` is an address that answers once it can serve. `case run` then starts it for whoever runs a case while it is down, and CI starts it the same way. Ask the person for the command if the project does not show one; run it once and see `ready` answer.',
      },
      {
        id: 'staging',
        when: 'there is a shared test environment and no way to run the backend here',
        gives: 'nothing to start; the backend as deployed',
        costs: 'the network and other people’s changes can fail a run, and what a case creates stays there',
        do: 'Have the person confirm that address is a test environment and that cases may create users in it; never use production. Put it in `apiUrl`. FastSim reaches only this machine until its host is named: `"network": { "allow": ["api.staging.example.com"] }`. Each case makes a user of its own.',
      },
      {
        id: 'mocked',
        when: 'there is no backend to use, or only the screens matter',
        gives: 'runs with nothing else up; any answer, errors included',
        costs: 'it proves the app and not the backend, and the answers have to be kept in step with the real ones',
        do: 'Answer the app’s requests with `app.mock` (guide cases mocks); the ones every case needs go in a macro.',
      },
    ],
    prove: 'the address answers from here, and a local backend has its start command in `backend`',
  },
  data: {
    title: 'how a case gets the user and the data it needs',
    ask: 'How do you get a test user in the state you want today (with a balance, with an order, blocked): a tool or script, by hand, or do you always use the same accounts?',
    options: [
      {
        id: 'tool',
        when: 'the team already has a tool, scripts or an internal API that creates users and states',
        gives: 'cases ask for any state in one line, and the team’s own tool stays the one that knows how',
        costs: 'a small bridge, if the tool does not speak JSON lines',
        do: 'Name it in `cases.fixtures.command`. It reads one JSON object per line ({"command","params"}) and answers one; when the tool is something else, write a small script that translates. Have it answer `lynkeus.describe` with, for each command, what it makes (summary), its params and an example: that list is what a person, or their AI, asks a state from without knowing the backend.',
      },
      {
        id: 'build',
        when: 'there is a backend and nothing that prepares data in it',
        gives: 'the same, made from what is there: the sign-up API, seeds, factories, an admin endpoint',
        costs: 'writing it: start with one command that creates a user and one that puts it in a state the first case needs',
        do: '`case init` writes a fixtures server to start from; replace its examples with calls to this backend. Use the project’s own way in (its API, seeds, factories) before writing to the database. Add `inspect`, which `assert` reads. Describe each command as it is added (summary, params, an example).',
      },
      {
        id: 'accounts',
        when: 'only existing accounts can be used',
        gives: 'the first case today',
        costs: 'cases change each other’s data, so they cannot run side by side, and a state is used up once',
        do: 'Keep each account’s credentials in environment variables (`{{env.TEST_USER}}`), never in a case or the config. The person sets them; do not ask for the values.',
      },
      {
        id: 'mocked',
        when: 'no backend is used',
        gives: 'any state, at once',
        costs: 'as mocked backends: the app is proved, the backend is not',
        do: 'One `app.mock` per answer that sets the state (guide coverage data).',
      },
    ],
    prove: '`fixtures check` answers, every command says what it makes, and a case that asks for its own data passed',
  },
  'sign-in': {
    title: 'how a test user signs in',
    ask: 'How does a user sign in, and is there a shortcut for tests (a fixed code, a password that always works, a way to open the app already signed in)?',
    options: [
      {
        id: 'session',
        when: 'the backend can hand out a session for a test user',
        gives: 'the fastest and steadiest: no form in every case',
        costs: 'a command in the app that takes the session, registered only in development builds',
        do: 'A fixture answers the session; the app registers a command that stores it (guide cases commands); a macro calls both. Keep one case that signs in through the form.',
      },
      {
        id: 'form',
        when: 'a user can sign in with a password, or with a code that is fixed or readable in the test backend',
        gives: 'nothing to add to the app; the sign-in itself is tested each time',
        costs: 'some seconds in every case',
        do: 'Write the steps once as a macro. A code sent by message: have the test backend use a fixed one, or a fixture read the last one.',
      },
      {
        id: 'provider',
        when: 'only Google, Apple or another company’s page signs a user in',
        gives: 'a way past a page that no test should drive',
        costs: 'a change in the test backend or the app: that provider’s test mode, or a session as above',
        do: 'Tell the person which of the two the project would need, and do it once they agree. Never type a real account’s password.',
      },
      { id: 'none', when: 'the app has no sign-in', gives: 'nothing to do', costs: 'nothing', do: 'Nothing: this step is done.' },
    ],
    prove: 'a macro signs in, `crawl.login` names it, and a case that uses it passed',
  },
  targets: {
    title: 'where a case must pass',
    ask: 'Where should a test count as passed: iOS, Android or both? And do pictures and film matter, or is it enough that it works?',
    do: '`status` proposes the targets this machine can run and says what each needs. Tell the person what they get: a device or emulator is the real app and the slowest; headless is the fastest and draws nothing; FastSim draws the screens without a device, where the organization has it. Write what they pick: `setup` with `targets`.',
    prove: '`cases.targets` in lynkeus.config.json',
  },
  case: {
    title: 'a first case passes, with a user of its own',
    ask: 'Which flow would hurt most if it broke? We start with that one.',
    do: 'Write it with `case new`: it makes its user, signs in, does the flow as a person would, and checks the result in the app and in the backend. Then `evidence` on that case and show the person the report: it is the first thing they see of all this.',
    prove: 'one case passed',
  },
  reports: {
    title: 'where the team sees the results',
    ask: 'Should runs be shared on a page the team can open, or is a report on this computer enough?',
    options: [
      {
        id: 'cloud',
        when: 'others will look at the runs',
        gives: 'a link per run with film, requests and events, and the history of each case',
        costs: 'an account on lynkeus.io, and what a run records leaves this machine: use test data only',
        do: '`reports setup` writes the config and an empty key file; the person pastes the key there. Never ask for it, read it or print it.',
      },
      {
        id: 'local',
        when: 'one person, for now',
        gives: '`report.html` in the run’s folder',
        costs: 'nobody else sees it, and there is no history',
        do: 'Nothing: `evidence` writes it.',
      },
    ],
    prove: 'a key that works, or the choice of local reports',
    optional: true,
  },
  ci: {
    title: 'pull requests run the cases',
    ask: 'Should each pull request run the tests that its changes touch?',
    options: [
      {
        id: 'pull-requests',
        when: 'the backend can start in CI, or the cases mock it',
        gives: 'a comment on each pull request with what broke and which change did it',
        costs: 'CI minutes',
        do: '`ci setup` shows the plan, with how long it would take and the secrets it needs. Write it only after the person agrees.',
      },
      { id: 'later', when: 'the first cases are not steady yet', gives: 'time to get them steady', costs: 'nothing runs by itself', do: 'Nothing now.' },
    ],
    prove: 'a workflow that runs them, or the choice to leave it for later',
    optional: true,
  },
};

type State = 'done' | 'unproven' | 'open';
type Where = { state: State; note: string };

const readText = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const LOCAL = /^(localhost|127\.0\.0\.1|10\.0\.2\.2|\[?::1\]?|0\.0\.0\.0|.*\.local(host)?|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)$/i;

const hostIn = (address: string | undefined): string | undefined => {
  try {
    return address ? new URL(address).hostname || undefined : undefined;
  } catch {
    return undefined;
  }
};

/** The backend's address as the app gets it on every target: from the config, or from this process's environment. */
export const backendAddress = (root: string, config: LynkeusConfig): string | undefined => {
  const { apiEnv, env } = appBuildEnv(config, root);
  return (apiEnv ? (env[apiEnv] ?? process.env[apiEnv]) : undefined) ?? config.apiUrl;
};

/** The app's folder and those above it up to the repository's top: a monorepo keeps its backend beside the app. */
const foldersUp = (root: string): string[] => {
  const out: string[] = [];
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    out.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return out;
    // Outside a repository, what lies above the app is somebody else's.
    if (path.dirname(dir) === dir) return [path.resolve(root)];
  }
};

const SERVES = /(^|[:_-])(server|backend|api|db|docker|emulators?|stubs?|mocks?|msw)([:_-]|$)/i;
const SEEDS = /(^|[:_-])(seeds?|fixtures?|factory|factories|qa|testdata|test-data|create-user|reset-db)([:_-]|$)/i;
const COMPOSE = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const SIGN_IN = /(log|sign)-?_?in/i;
const SEED_PLACES = [
  'db/seeds.rb',
  'prisma/seed.ts',
  'prisma/seed.js',
  'supabase/seed.sql',
  'database/seeders',
  'seeds',
  'fixtures',
  'test/factories',
  'spec/factories',
];
const AUTH: [RegExp, string][] = [
  [/^@?clerk/, 'Clerk'],
  [/auth0/, 'Auth0'],
  [/^@react-native-firebase\/auth$|^firebase$/, 'Firebase'],
  [/^@supabase\//, 'Supabase'],
  [/amplify|cognito/, 'AWS Cognito'],
  [/google-signin/, 'Google sign-in'],
  [/apple-authentication/, 'Apple sign-in'],
];

/** What the project's files already say about a step: file and name only, since values can be secrets; of an address, its host. */
export const findings = (root: string, step: StepId): string[] => {
  const out: string[] = [];
  const dirs = foldersUp(root);
  const said = (dir: string, file: string) => path.relative(root, path.join(dir, file)) || file;
  const pkg = (dir: string) => {
    try {
      return readJson<{ scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>(
        path.join(dir, 'package.json'),
      );
    } catch {
      return {};
    }
  };
  const scripts = (match: RegExp) => {
    for (const dir of dirs) {
      const names = Object.keys(pkg(dir).scripts ?? {}).filter((name) => match.test(name));
      if (names.length) out.push(`${said(dir, 'package.json')} has the scripts ${names.slice(0, 8).join(', ')}`);
    }
  };
  if (step === 'backend') {
    const api = detectApiEnv(root);
    if (api) out.push(`the app reads its backend's address from ${api}`);
    for (const dir of dirs) {
      for (const file of COMPOSE) if (fs.existsSync(path.join(dir, file))) out.push(`${said(dir, file)} starts services with Docker`);
      for (const file of ['Procfile', 'Procfile.dev', 'firebase.json', 'supabase/config.toml'])
        if (fs.existsSync(path.join(dir, file))) out.push(`${said(dir, file)} is there`);
    }
    const envs = fs.existsSync(root) ? fs.readdirSync(root).filter((f) => /^\.env/.test(f)) : [];
    for (const file of [...envs.sort(), 'eas.json'])
      for (const [, name, address] of readText(path.join(root, file)).matchAll(/["']?([A-Z][A-Z0-9_]*)["']?\s*[=:]\s*["']?((?:https?|wss?):\/\/[^\s"',]+)/g)) {
        const host = hostIn(address);
        if (host && !/SENTRY|DSN|ANALYTICS|SEGMENT|MIXPANEL/.test(name!))
          out.push(`${file} points ${name} at ${host}${LOCAL.test(host) ? ' (this machine or its network)' : ''}`);
      }
    scripts(SERVES);
  }
  if (step === 'data') {
    scripts(SEEDS);
    for (const dir of dirs) for (const file of SEED_PLACES) if (fs.existsSync(path.join(dir, file))) out.push(`${said(dir, file)} is there`);
  }
  if (step === 'sign-in') {
    const { dependencies, devDependencies } = pkg(root);
    const names = Object.keys({ ...dependencies, ...devDependencies });
    const providers = AUTH.filter(([match]) => names.some((n) => match.test(n))).map(([, name]) => name);
    if (providers.length) out.push(`the app depends on ${providers.join(', ')}`);
  }
  return [...new Set(out)].slice(0, 12);
};

type Passed = { ids: Set<string>; texts: string[] };

/** The cases whose last kept outcome is a pass, with what each says now. */
const passedCases = (root: string, config: LynkeusConfig): Passed => {
  const ids = new Set<string>();
  let files: string[] = [];
  try {
    files = fs.readdirSync(lynkeusDir(root)).filter((f) => /^flakes(\..+)?\.json$/.test(f));
  } catch {
    // No run yet.
  }
  for (const file of files)
    try {
      for (const [id, kept] of Object.entries(readJson<Ledger>(path.join(lynkeusDir(root), file)))) if (kept.last?.at(-1)?.result === 'passed') ids.add(id);
    } catch {
      // Half written by a run going on now.
    }
  const dir = path.resolve(config.cases?.base ?? root, config.cases?.dir ?? 'cases');
  const texts = (fs.existsSync(dir) ? casesIn(dir) : []).map(readText).filter((text) => ids.has(/^id:\s*["']?([^\s"']+)/m.exec(text)?.[1] ?? ''));
  return { ids, texts };
};

const usesStep = (passed: Passed, names: string[]): boolean =>
  passed.texts.some((text) => names.some((name) => new RegExp(`^\\s*-\\s+["']?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*(:|$)`, 'm').test(text)));

const answers = async (address: string): Promise<boolean> => {
  try {
    // Any status is an answer; a redirect is not followed, so only the address the person gave is asked.
    await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
    return true;
  } catch {
    return false;
  }
};

const done = (note: string): Where => ({ state: 'done', note });
const unproven = (note: string): Where => ({ state: 'unproven', note });
const open: Where = { state: 'open', note: '' };

/** Where each step stands, by what the project has and what has run. */
export const standing = async (root: string, config: LynkeusConfig, o: { offline?: boolean; app: { ready: boolean } }): Promise<Record<StepId, Where>> => {
  const chose = config.setup ?? {};
  const passed = passedCases(root, config);
  const fixtures = config.cases?.fixtures;
  const described = fixtures ? (lastDescription(config.cases?.base ?? root, fixtures.command) ?? lastDescription(root, fixtures.command)) : undefined;
  const template = !!fixtures && isTemplateServer(fixtures.command, config.cases?.base ?? root);
  const commands = template ? [] : (described?.description.commands ?? []);
  // A command that does not say what it makes can be called only by who wrote it.
  const bare = commands.filter((name) => !described?.description.details.find((d) => d.name === name)?.summary);
  const undescribed = bare.length
    ? `${bare.length} of ${commands.length} commands do not say what they make (${bare.slice(0, 4).join(', ')}${bare.length > 4 ? '…' : ''}): have \`lynkeus.describe\` answer a summary, params and an example for each`
    : undefined;
  const startable = !!(config.backend?.up && config.backend.ready);
  const noStart = 'the config does not say how to start it: put { up, ready } in `backend`, and a case starts it for whoever runs one';
  const ownData = usesStep(passed, commands);
  const mocks = usesStep(passed, ['app.mock']);

  const app = (): Where => {
    // A case that passed is proof, however the project mounts the agent.
    if (passed.ids.size) return done('it has run');
    if (!o.app.ready) return open;
    let attached = false;
    try {
      attached = readJson<{ ok?: boolean }>(path.join(lynkeusDir(root), 'runs', 'setup', 'summary.json')).ok === true;
    } catch {
      // Set up without `setup`.
    }
    return attached ? done('it has run') : unproven('the agent is in; nothing has run yet');
  };

  const backend = async (): Promise<Where> => {
    const address = backendAddress(root, config);
    const host = hostIn(address);
    const choice = chose.backend ?? (host && LOCAL.test(host) ? 'local' : undefined);
    if (ownData)
      return choice === 'local' && !startable
        ? unproven(`a case that prepares data in it passed, but ${noStart}`)
        : done('a case that prepares data in it passed');
    if (!choice) return host ? unproven(`the config points at ${host}: ask whether it is a test environment, then choose`) : open;
    if (choice === 'mocked') return mocks ? done('mocked; a case that mocks passed') : unproven('mocked; no case that mocks has passed');
    if (!address || !host) return unproven(`${choice}; \`apiUrl\` has no address yet`);
    if (o.offline) return unproven(`${choice}: ${host}, not asked now`);
    if (!(await answers(address))) return unproven(`${choice}: ${host} does not answer now`);
    const fastsim = (config.cases?.targets ?? []).some((t) => String(t).startsWith('fastsim'));
    if (fastsim && !LOCAL.test(host) && !allowedHost(config.network?.allow, host))
      return unproven(`${host} answers, but FastSim may not reach it: name it in \`network.allow\``);
    if (choice === 'local' && !startable) return unproven(`local: ${host} answers, but ${noStart}`);
    return done(`${choice}: ${host} answers`);
  };

  const data = (): Where => {
    if (ownData)
      return undescribed ? unproven(`a case that uses them passed, but ${undescribed}`) : done(`${commands.length} commands; a case that uses them passed`);
    const choice = chose.data;
    if (choice === 'mocked') return mocks ? done('mocked; a case that mocks passed') : unproven('mocked; no case that mocks has passed');
    if (choice === 'accounts') return passed.ids.size ? done('existing accounts; a case passed') : unproven('existing accounts; no case has passed');
    if (template) return unproven('the fixtures server is still the example `case init` writes');
    if (commands.length) return unproven(`${commands.length} commands; no case that uses one has passed`);
    if (fixtures) return unproven('`cases.fixtures` is set and has not answered: `fixtures check`');
    return choice ? unproven(`${choice}; \`cases.fixtures\` names no command yet`) : open;
  };

  const signIn = (): Where => {
    if (chose['sign-in'] === 'none') return done('the app has none');
    const macros = config.cases?.macros ?? {};
    const signsIn = Object.keys(macros).filter((name) => SIGN_IN.test(name));
    if (usesStep(passed, signsIn)) return done(`${signsIn.join(', ')}; a case that uses it passed`);
    const login = config.crawl?.login;
    if (!login) return chose['sign-in'] ? unproven(`${chose['sign-in']}; \`crawl.login\` names no macro yet`) : open;
    if (typeof login !== 'string')
      return passed.ids.size ? done('its steps are in `crawl.login`') : unproven('its steps are in `crawl.login`; no case has passed');
    if (!macros[login]) return unproven(`\`crawl.login\` names ${login}, which \`cases.macros\` lacks`);
    // Another macro may open with it, and cases then write that one.
    const through = Object.entries(macros).flatMap(([name, steps]) => (JSON.stringify(steps).includes(`"${login}"`) ? [name] : []));
    return usesStep(passed, [login, ...through]) ? done(`${login}; a case that uses it passed`) : unproven(`${login}; no case that uses it has passed`);
  };

  const reports = (): Where => {
    if (typeof service(root) !== 'string') return done('a key is set (`status` says whether it works)');
    if (chose.reports === 'local') return done('on this computer');
    return chose.reports ? unproven('lynkeus.io; no key yet') : open;
  };

  const ci = (): Where => {
    if (ciCheck(root, { offline: true, config }).ok) return done('a workflow runs them');
    if (chose.ci === 'later') return done('left for later');
    return chose.ci ? unproven('no workflow yet') : open;
  };

  const targets = (config.cases?.targets ?? []).map(String);
  return {
    app: app(),
    backend: await backend(),
    data: data(),
    'sign-in': signIn(),
    targets: targets.length ? done(targets.join(', ')) : open,
    case: passed.ids.size ? done(`${passed.ids.size} passed`) : open,
    reports: reports(),
    ci: ci(),
  };
};

/** The steps that take someone who can run the project's backend, once: with them done, anyone else only uses it. */
export const ENGINEERING: StepId[] = ['app', 'backend', 'data', 'sign-in'];

/** The engineering steps not done yet; none when the project is prepared for whoever opens it. */
export const unprepared = (at: Record<StepId, Where>): StepId[] => ENGINEERING.filter((id) => at[id].state !== 'done');

const preparedLine = (at: Record<StepId, Where>): string => {
  const left = unprepared(at);
  return left.length
    ? `Not prepared yet: ${left.join(', ')} ${left.length === 1 ? 'is' : 'are'} left, a one-time job for someone who can run the project’s backend (an engineer of the project). If the person you are talking to is not that person, do not walk them through it: tell them what is missing, in a sentence, and who to ask.`
    : 'Prepared: the app, its backend, its data and its sign-in are set up, so anyone who opens this project runs a case or asks for a state with nothing to set up.';
};

/** The first step still to do: those a person may leave out come last by their place in the list. */
export const nextStep = (at: Record<StepId, Where>): StepId | undefined => STEPS.find((id) => at[id].state !== 'done');

const MARK: Record<State, string> = { done: '✓', unproven: '●', open: '✗' };

const listText = (at: Record<StepId, Where>): string[] =>
  STEPS.map((id) => {
    const { state, note } = at[id];
    const mark = state === 'open' && STEP[id].optional ? '○' : MARK[state];
    return `${mark} ${id}: ${STEP[id].title}${note ? ` — ${note}` : ''}`;
  });

const stepText = (root: string, id: StepId, at: Where, chosen: string | undefined): string[] => {
  const step = STEP[id];
  const found = findings(root, id);
  const picked = step.options?.find((o) => o.id === chosen);
  const lines = [`${id}: ${step.title}${step.optional ? ' (optional)' : ''}`];
  if (at.note) lines.push(`now: ${at.note}`);
  if (found.length) lines.push('what the project shows:', ...found.map((f) => `  - ${f}`));
  if (picked) {
    const others = step.options!.filter((o) => o !== picked).map((o) => o.id);
    lines.push(`chosen: ${picked.id} (to change it, choose ${others.join(', ')})`, `do: ${picked.do}`);
  } else {
    if (step.ask)
      lines.push(found.length ? `ask, starting from what you found instead of from nothing ("I see …, do I use that?"): ${step.ask}` : `ask: ${step.ask}`);
    if (step.options) {
      lines.push('options (offer the ones that fit, in the person’s words, and say which you would pick and why):');
      for (const o of step.options) lines.push(`  ${o.id}: when ${o.when}. Gives: ${o.gives}. Costs: ${o.costs}.`);
      lines.push(
        `then: setup_guide with step ${id} and choose <option> (CLI: \`lynkeus setup guide ${id} --choose <option>\`) keeps the answer and says what to do.`,
      );
    }
    if (step.do) lines.push(`do: ${step.do}`);
  }
  lines.push(`done when: ${step.prove}.`);
  return lines;
};

const RULES =
  'You are the bridge between this list and the person. Look before you ask, ask one thing at a time in their words, do the work yourself, prove the step, then call this again. The person decides what is theirs to decide; never ask for a secret’s value.';

/** Keeps the answer in the project's config, beside what is there. */
const keepChoice = (root: string, id: StepId, option: string): void => {
  const file = configFile(root);
  const config = fs.existsSync(file) ? readJson<LynkeusConfig>(file) : {};
  writeJson(file, { ...config, setup: { ...config.setup, [id]: option } });
};

/** What the guide’s line in `status` starts with: `setup` passes that line on. */
export const GUIDE_MARK = '➜';

/** One line for `status` and `setup`: the step that comes next, while a case cannot yet make its own user and sign in. */
export const guideLine = (at: Record<StepId, Where>): string | undefined => {
  const next = nextStep(at);
  if (!next || STEP[next].optional) return undefined;
  const { note } = at[next];
  const whose = ENGINEERING.includes(next) ? ' It is a one-time job for an engineer of the project: anyone else only needs to know it is missing.' : '';
  return `setup is not finished: next is ${next} (${STEP[next].title}${note ? `; ${note}` : ''}). \`lynkeus setup guide\` (setup_guide) says what to look at, what to ask the person and the options.${whose}`;
};

/** Where setup stands, for a caller that already read the app's own checks. */
export const guideStanding = async (root: string, config: LynkeusConfig, o: { offline?: boolean } = {}) => {
  const runtime = await runtimeAt(root);
  return standing(root, config, { ...o, app: { ready: runtime.setupChecks(root).every((c) => c.ok || c.optional) } });
};

export const setupGuideCommands = [
  define({
    name: 'setup guide',
    group: 'drive',
    summary: 'What is left to set up, one step at a time: what the project shows, what to ask the person, the options and what proves each',
    details:
      'Eight steps: the app, the backend it talks to, test data, sign-in, where cases must pass, a first case, reports, CI (the last two are optional). Without a step, the list and the first one not done, in full. A step is done by what is there (an address that answers, a case that passed), never by being said: a local backend with its start command in `backend`, fixtures whose every command says what it makes. The first four are a one-time job for someone who can run the backend; the list says whether the project is prepared for whoever opens it next, and what is missing when it is not. `--choose` keeps the person’s answer under `setup` in lynkeus.config.json, so a teammate goes on from there, and answers what to do for it. It reads the project’s files for what they already say (scripts, Docker files, the names in `.env` files and the hosts they point at, never a value) and changes nothing else.',
    positionals: [{ name: 'step', help: 'one step in full (default: the first not done)', choices: [...STEPS] }],
    flags: {
      choose: { type: 'string', help: "keep the person's answer for the step: one of its options", value: 'option' },
      offline: { type: 'boolean', help: 'do not ask whether the backend answers' },
    },
    needs: 'nothing',
    mcp: 'core',
    mcpDetails:
      'The way from a connected app to a first case with its own user: app, backend, data, sign-in, targets, case, reports, ci. Answers where each stands and the next one in full: what the project’s files show, what to ask the person, the options with what each costs, and what proves it. `choose` keeps their answer and says what to do. You ask and do the work; call it again after each step.',
    run: async (ctx) => {
      const [asked] = ctx.args;
      if (asked !== undefined && !(STEPS as readonly string[]).includes(asked)) return { text: `no step ${asked}: ${STEPS.join(', ')}`, code: 2 };
      const choose = typeof ctx.flags.choose === 'string' ? ctx.flags.choose : undefined;
      let config = ctx.config;
      if (choose !== undefined) {
        const options = asked ? STEP[asked as StepId].options : undefined;
        if (!asked) return { text: `choose goes with a step: ${STEPS.filter((s) => STEP[s].options).join(', ')}`, code: 2 };
        if (!options) return { text: `${asked} has no options to keep. ${STEP[asked as StepId].do ?? ''}`.trimEnd(), code: 2 };
        if (!options.some((o) => o.id === choose)) return { text: `${asked} has no option ${choose}: ${options.map((o) => o.id).join(', ')}`, code: 2 };
        keepChoice(ctx.root, asked as StepId, choose);
        config = { ...config, setup: { ...config.setup, [asked]: choose } };
      }
      const at = await guideStanding(ctx.root, config, { offline: !!ctx.flags.offline });
      const id = (asked as StepId | undefined) ?? nextStep(at);
      const json = {
        steps: STEPS.map((s) => ({ id: s, ...at[s], ...(config.setup?.[s] ? { chosen: config.setup[s] } : {}) })),
        next: nextStep(at),
        prepared: unprepared(at).length === 0,
        engineering: unprepared(at),
      };
      const step = id ? stepText(ctx.root, id, at[id], config.setup?.[id]) : ['Everything is set up. `case coverage` says what to test next.'];
      return { text: asked ? step.join('\n') : [...listText(at), preparedLine(at), '', ...step, '', RULES].join('\n'), json };
    },
  }),
];
