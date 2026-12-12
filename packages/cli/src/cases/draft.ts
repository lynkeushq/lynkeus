import type { FixtureCommand, Screen } from 'lynkeus-protocol';

import type { PlanStep } from '../knowledge/plan.js';
import { routeOf } from './coverage.js';
import { stepLine, type Way } from './reuse.js';

export type DraftInput = {
  id: string;
  title?: string;
  from: string;
  to: string;
  /** The way from `from` to `to`, as `map plan` finds it; undefined when no path is known. */
  path: PlanStep[] | undefined;
  /** The way an existing case takes there, offered before the route map's plan. */
  way?: Way;
  /** A project macro that sets the app on its way: its step, then `path` from the route it lands on. */
  macroStart?: { macro: string; lands: string };
  /** What the project's fixtures server says it can do, offered as the setup to pick from. */
  fixtures?: FixtureCommand[];
  /** The project's macros (`app.login`…), offered too. */
  macros?: string[];
  /** The project declares a fixtures server that did not describe itself. */
  fixturesSilent?: boolean;
  /** The fixture commands whose words match the screen's (`fixturesFor`), offered first with what they do. */
  fixturesLikely?: FixtureCommand[];
  /** What the last runs' requests say the screen needs (`describeNeed`), when they show it. */
  stateNote?: string;
  /** Where `from` came from when neither the author nor `cases.start` named it (the screen the app shows now…). */
  fromNote?: string;
  /**
   * What is known to be on `to` when no case goes there: testIDs in its source (`from` the file), what runs saw on it,
   * and the presses that lead on from it. Offered as checks to keep, commented out.
   */
  known?: { ids: { id: string; from?: string }[]; texts: string[]; leadsTo: { press: string; to: string }[] };
};

const MAX_KNOWN = 6;

const quote = (s: string) => JSON.stringify(s);

/**
 * A case to finish: its frontmatter with the questions a reader needs answered, the backend's setup offered (never
 * chosen: what state the case needs is the author's call), the way to the screen, and the checks left to write.
 */
export const draftCase = (d: DraftInput): string => {
  const lines = [
    '---',
    `id: ${d.id}`,
    `title: ${quote(d.title ?? `[What a person can do on ${d.to}]`)}`,
    'description: >',
    '  [What this case proves, in a sentence or two.]',
    'why: >',
    '  [What breaks for a person if it fails.]',
    'given: >',
    `  [Who the user is and what is true when it starts, on ${d.from}.]`,
    '---',
    'setup:',
  ];
  // Names only: what each takes is one `lynkeus fixtures describe` away, and a list of every fixture's example is noise
  // in a case that needs one or none of them.
  if (d.stateNote) lines.push(`  # The last runs: ${d.stateNote}`);
  if (d.fixtures?.length) {
    lines.push(`  # The state the case needs, from the backend's fixtures (lynkeus fixtures describe): ${d.fixtures.map((c) => c.name).join(', ')}`);
    // A guess from shared words, so it says what each does: the author picks, or none.
    for (const c of d.fixturesLikely ?? [])
      lines.push(
        `  #   ${c.name} may fit this screen${c.summary ? `: ${c.summary}` : ''}${c.produces?.length ? ` (produces ${c.produces.join(', ')})` : ''}${
          c.example ? `; e.g. - ${c.name}: ${JSON.stringify(c.example)}` : ''
        }`,
      );
  } else if (d.fixturesSilent)
    lines.push('  # The fixtures server did not answer lynkeus.describe (lynkeus fixtures check says why): the setup options are not listed.');
  else lines.push('  # The state the case needs, through the project’s fixtures (cases.fixtures).');
  const way = d.way;
  if (way?.setup.length) lines.push(`  # What ${way.source} sets up on its way to ${d.to}:`, ...way.setup.map((s) => `  ${stepLine(s)}`));
  lines.push('', 'steps:');
  if (d.fromNote) lines.push(`  # Begins on ${d.from}: ${d.fromNote}; cases.start in lynkeus.config.json sets where drafts begin.`);
  if (d.macros?.length) lines.push(`  # The project's own steps: ${d.macros.join(', ')}`);
  const last = way ? [...way.setup, ...way.steps].at(-1) : undefined;

  lines.push(...wayLines(d));
  if (!last || last.verb === 'app.nav' || routeOf(last) !== d.to) lines.push(`  - app.see: { route: ${d.to} }`);
  const k = d.known;
  if (!way && k && (k.ids.length || k.texts.length || k.leadsTo.length)) {
    const sources = [...new Set(k.ids.flatMap((i) => (i.from ? [i.from] : [])))];
    const said = [sources.length ? `its source (${sources.join(', ')})` : undefined, k.texts.length ? 'runs that saw it' : undefined].filter(Boolean);
    lines.push(`  # What is on ${d.to}, from ${said.length ? said.join(' and ') : 'the route map'}: uncomment what the case is about.`);
    for (const i of k.ids.slice(0, MAX_KNOWN)) lines.push(`  # - app.see: ${quote(`#${i.id}`)}`);
    for (const t of k.texts.slice(0, MAX_KNOWN)) lines.push(`  # - app.see: ${quote(t)}`);
    for (const l of k.leadsTo.slice(0, MAX_KNOWN)) lines.push(`  # - app.press: ${quote(`#${l.press}`)}    # leads to ${l.to}`);
  }
  lines.push(
    '  # [What the person does here, and what must be on screen after.]',
    '',
    'expected: |',
    '  [What must be true when it ends, on screen and in the backend.]',
    '',
  );
  return lines.join('\n');
};

/**
 * The steps to a screen, indented as a case's: an existing case's way there (its steps after its setup), else the
 * route map's presses from `from`, else `app.nav` with how to learn a way (a jump works only where the route is mounted).
 */
export const wayLines = (d: Pick<DraftInput, 'from' | 'to' | 'way' | 'path' | 'macroStart'>, o: { setupToo?: boolean } = {}): string[] => {
  const way = d.way;
  if (way) {
    const known = way.how === 'ran' ? `its last passing run was on ${d.to} after these steps` : `its steps reach ${d.to} here`;
    const macros = way.macros.length ? `; it calls ${way.macros.join(', ')}` : '';
    return [
      `  # The way to ${d.to} from case ${way.source} (${known}${macros}):`,
      ...(o.setupToo ? [...way.setup, ...way.steps] : way.steps).map((s) => `  ${stepLine(s)}`),
    ];
  }
  const macro = d.macroStart ? [`  # ${d.macroStart.macro} gets to ${d.macroStart.lands}:`, `  - ${d.macroStart.macro}`] : [];
  if (!d.path)
    return [
      `  # No known way from ${d.from} to ${d.to}: \`lynkeus crawl --to ${d.to}\` learns one; app.nav works only where ${d.to} is mounted (signed in, say).`,
      `  - app.nav: ${d.to}`,
    ];
  return [
    ...macro,
    ...d.path.flatMap((s) => [
      s.press
        ? `  - app.press: ${quote(`#${s.press}`)}${s.source === 'static' ? '    # from the source: confirm it on screen' : ''}`
        : `  # ${s.from} → ${s.to}: ${s.hint ?? 'find the control that leads here'}`,
      // The documented shapes: a route or a target under `target`; a layer that opened, `app.see: { layer: true }`.
      s.opens ? '  - app.see: { layer: true, timeoutMs: 10000 }' : `  - app.wait: { target: ${s.to}, timeoutMs: 10000 }`,
    ]),
  ];
};

// A label or a heading; a paragraph is copy that is rewritten, translated and wrapped, and breaks a check on any change.
const MAX_SIGHT_TEXT = 60;

/** What a case can check on a screen at once: up to three of what is on it, testIDs first, then short texts. */
const sightsOf = (screen: Screen): string[] => {
  const shown = screen.elements.filter((e) => !e.hidden && !e.covered && !e.system);
  const byId = shown.flatMap((e) => (e.testId ? [`#${e.testId}`] : []));
  const byText = shown.flatMap((e) => {
    const text = e.text?.trim();
    return !e.testId && text && text.length > 1 && text.length <= MAX_SIGHT_TEXT ? [text] : [];
  });
  return [...new Set([...byId, ...byText])].slice(0, 3);
};

const languageOf = (tag: string | undefined) => tag?.split(/[-_]/)[0]?.toLowerCase() || undefined;

/**
 * A case that passes as it is, from the screen the app shows: it goes to that route when there is one and sees what
 * is there. A project's first case, or the start of one for a screen, without a template to fill first. `locale` is
 * the device's, `language` the app's own (lynkeus.config.json): texts read in another language than the app's fail
 * wherever the app runs in its own.
 */
export const hereCase = (
  id: string,
  screen: Screen,
  title?: string,
  languages: { locale?: string; language?: string } = {},
  /** The steps to the screen (`wayLines`), as `case new` drafts them; without them, `app.nav` to its route. */
  way?: string[],
): string => {
  const sights = sightsOf(screen);
  const device = languageOf(languages.locale);
  const app = languageOf(languages.language);
  const foreign = device && app && device !== app && sights.some((s) => !s.startsWith('#'));
  return [
    '---',
    `id: ${id}`,
    `title: ${quote(title ?? (screen.route ? `${screen.route} shows what it should` : 'The app opens on its first screen'))}`,
    '---',
    ...(way?.length ? ['setup:', ...way, ''] : screen.route ? ['setup:', `  - app.nav: ${screen.route}`, ''] : []),
    'steps:',
    ...(foreign
      ? [`  # The device reads ${languages.locale}, the app's language is ${languages.language}: these texts are as ${device} shows them. Prefer testIDs.`]
      : []),
    ...(sights.length ? sights.map((s) => `  - app.see: ${quote(s)}`) : ['  # Nothing on this screen has a testID or a short text to check yet.']),
    '',
  ].join('\n');
};
