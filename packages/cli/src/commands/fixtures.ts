import { FIXTURES_PROTOCOL, type FixtureCommand } from 'lynkeus-protocol';

import { DESCRIBE, type Description, Fixtures, lastDescription, readDescription } from '../cases/fixtures.js';
import { wordsOf } from '../cases/stateHints.js';
import { define } from '../registry.js';

const paramsOf = (c: FixtureCommand) =>
  Object.entries(c.params ?? {})
    .map(([k, p]) => `${k}${p.required ? '' : '?'}${p.values ? `=${p.values.join('|')}` : p.type ? `:${p.type}` : ''}`)
    .join(' ');

/** A command as lines: the name and params, then its summary, each param's description, what it produces and an example. */
export const describeCommand = (c: FixtureCommand): string => {
  const described = Object.entries(c.params ?? {}).filter(([, p]) => p.summary);
  return [
    `${c.name}${c.params ? ` ${paramsOf(c)}` : ''}`,
    ...(c.summary ? [`    ${c.summary}`] : []),
    ...described.map(([k, p]) => `    ${k}: ${p.summary}`),
    ...(c.produces?.length ? [`    produces: ${c.produces.join(', ')}`] : []),
    ...(c.example ? [`    example: ${JSON.stringify(c.example)}`] : []),
  ].join('\n');
};

/**
 * The commands `search` finds, best first: a term that is a command's name (`create_user`) finds that command whole,
 * and every other word (singular or plural alike) the commands holding it in their name, summary, params or produces.
 * A word most commands hold (`user`, a param nearly every one takes) tells none apart, so it only counts when the
 * search has nothing rarer.
 */
export const searchCommands = (commands: FixtureCommand[], search: string): FixtureCommand[] => {
  const terms = search.split(/[\s,]+/).filter(Boolean);
  const named = new Set(terms.filter((t) => commands.some((c) => c.name === t)));
  const wanted = [...new Set(wordsOf(terms.filter((t) => !named.has(t)).join(' '), true))];
  if (!wanted.length && !named.size) return commands;
  const held = commands.map((c) => ({
    c,
    words: new Set(
      wordsOf([c.name, c.summary ?? '', ...(c.produces ?? []), ...Object.entries(c.params ?? {}).flatMap(([k, p]) => [k, p.summary ?? ''])].join(' '), true),
    ),
  }));
  const df = new Map(wanted.map((w) => [w, held.filter((h) => h.words.has(w)).length]));
  const common = (w: string) => commands.length > 3 && df.get(w)! > commands.length / 2;
  const rare = wanted.filter((w) => df.get(w)! > 0 && !common(w));
  const counted = rare.length || named.size ? rare : wanted;
  return held
    .map(({ c, words }) => ({ c, score: (named.has(c.name) ? 100 : 0) + counted.reduce((n, w) => n + (words.has(w) ? 1 / df.get(w)! : 0), 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c);
};

/** What a server keeps of the contract and what it leaves out, as lines a person can act on. */
export const checkDescription = (d: Description | undefined): { ok: boolean; lines: string[] } => {
  if (!d) return { ok: false, lines: ['✗ `lynkeus.describe` got no list of commands: answer {"commands": [...]} (docs/FIXTURES.md)'] };
  const lines: string[] = [];
  let ok = true;
  if (d.down) {
    ok = false;
    lines.push(`✗ the server runs but cannot serve: ${d.down}`);
  }
  if (d.protocol !== undefined && d.protocol > FIXTURES_PROTOCOL) {
    ok = false;
    lines.push(`✗ it speaks fixtures protocol ${d.protocol}; this Lynkeus knows ${FIXTURES_PROTOCOL}`);
  }
  const names = new Set<string>();
  for (const c of d.details) {
    if (names.has(c.name)) {
      ok = false;
      lines.push(`✗ ${c.name} is listed twice`);
    }
    names.add(c.name);
  }
  const bare = d.details.filter((c) => !c.summary);
  lines.push(`✓ ${d.commands.length} command${d.commands.length === 1 ? '' : 's'}`);
  if (bare.length)
    lines.push(
      `· ${bare.length} without a summary (${bare
        .slice(0, 6)
        .map((c) => c.name)
        .join(
          ', ',
        )}${bare.length > 6 ? ', …' : ''}): describe each in a \`catalog\` (summary, params, produces, example) so authors and models can pick a setup`,
    );
  return { ok, lines };
};

export const fixturesCommands = [
  define({
    name: 'fixtures describe',
    group: 'runs',
    summary: 'List what the project’s fixtures server can do: each command, what it makes or reads, its parameters',
    details:
      'Starts the command `cases.fixtures` names, asks `lynkeus.describe`, and prints each command with its summary, parameters, the states it produces and an example, for whoever writes a case. A server that answers names only shows names (its `catalog` describes each command: docs/FIXTURES.md). --search keeps the commands whose name, summary, params or produces share a word with it (`--search loan`), best first: the name of a command finds that command, and a word most commands hold (a param nearly all take) counts only when nothing rarer is asked for. What it answered last (here or before a run) is kept in .lynkeus and shown for a day without starting it; --fresh asks again.',
    flags: {
      fresh: { type: 'boolean', help: 'ask the server even when it described itself in the last day' },
      search: { type: 'string', help: 'only the commands whose name, summary, params or produces have these words', value: 'words' },
    },
    needs: 'nothing',
    session: false,
    mcp: 'core',
    run: async (ctx) => {
      const config = ctx.config.cases ?? {};
      if (!config.fixtures) return { text: 'the project declares no fixtures (cases.fixtures in lynkeus.config.json)', code: 1 };
      const root = config.base ?? ctx.root;
      const kept = ctx.flags.fresh ? undefined : lastDescription(root, config.fixtures.command);
      const recent = kept && Date.now() - kept.at < 24 * 3600_000 ? kept : undefined;
      let d = recent?.description;
      if (!d) {
        const server = new Fixtures(config.fixtures, root);
        d = await server.describe().finally(() => server.close());
      }
      if (!d) return { text: 'the fixtures server did not describe itself (it answers `lynkeus.describe` with {"commands": [...]})', code: 1 };
      const search = typeof ctx.flags.search === 'string' ? ctx.flags.search : undefined;
      const shown = search ? searchCommands(d.details, search) : d.details;
      if (search && !shown.length)
        return {
          text: `no fixture command matches "${search}" in its name, summary, params or produces (${d.details.length} listed without --search)`,
          json: { ...d, details: [], search },
        };
      const text = shown.map(describeCommand).join('\n');
      const age = recent ? `\n(as the server described itself ${Math.round((Date.now() - recent.at) / 60_000)} min ago; --fresh asks it again)` : '';
      const bare = shown.filter((c) => !c.summary).length;
      const nudge =
        bare === shown.length && shown.length > 1 ? '\n(names only: the server can describe each command in a `catalog`, see docs/FIXTURES.md)' : '';
      return {
        text: d.down ? `${text}\n(the server cannot serve now: ${d.down})` : `${text}${age}${nudge}`,
        json: search ? { ...d, details: shown, commands: shown.map((c) => c.name), search } : d,
      };
    },
  }),
  define({
    name: 'fixtures check',
    group: 'runs',
    summary: 'Tell whether the project’s fixtures server keeps the fixtures protocol',
    details:
      'Starts the server, asks `lynkeus.describe`, and checks the answer against the contract in docs/FIXTURES.md: a list of commands, no name twice, a protocol version this Lynkeus knows, and whether it is up. It changes nothing in the backend.',
    needs: 'nothing',
    session: false,
    mcp: 'core',
    run: async (ctx) => {
      const config = ctx.config.cases ?? {};
      if (!config.fixtures) return { text: 'the project declares no fixtures (cases.fixtures in lynkeus.config.json)', code: 1 };
      const server = new Fixtures(config.fixtures, config.base ?? ctx.root);
      // Its own call, not describe(): a server that never answers is told apart from one that answers wrong.
      const answered = await server.call(DESCRIBE, {}).then(
        (answer) => ({ answer }),
        (error: Error) => ({ error: error.message }),
      );
      server.close();
      if ('error' in answered)
        return {
          text: `✗ the fixtures server gave no answer to lynkeus.describe: ${answered.error}\n  (is its backend up? the command is \`${config.fixtures.command}\`)`,
          json: { ok: false, error: answered.error },
          code: 1,
        };
      const d = readDescription(answered.answer);
      const { ok, lines } = checkDescription(d);
      return { text: lines.join('\n'), json: { ok, description: d }, code: ok ? 0 : 1 };
    },
  }),
];
