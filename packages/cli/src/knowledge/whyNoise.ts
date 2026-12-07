/**
 * Reasons `why` and a run's failures repeat while nothing about them changes (a third-party host the host cannot
 * reach, a native HTTP client the app depends on, a native constant left unanswered) bury the one that explains the
 * failure. `cases.knownNoise` names those a project has accepted; any other reason said in full once in this process
 * (one MCP session, one CLI command) is said again in one line.
 */
import { steady } from './eventChanges.js';

const said = new Set<string>();

/** The reasons this process already said in full, by their words with ids and numbers left out. */
export const saidThisSession = (): Set<string> => said;

// Ids that are neither numbers nor hex (cuids, slugs with digits) change from one failure to the next as well.
export const reasonKey = (reason: string): string =>
  reason
    .split('\n')
    .map((l) => steady(l.trim().replace(/\b(?=[a-z_-]*\d)[a-z0-9_-]{16,}\b/gi, '*')))
    .join('\n');

/** `/regex/` or words, letter case aside; a regex that does not compile is taken as words. */
export const noisy = (text: string, noise: readonly string[] | undefined): boolean =>
  !!noise?.some((n) => {
    if (n.length > 2 && n.startsWith('/') && n.endsWith('/')) {
      try {
        return new RegExp(n.slice(1, -1), 'i').test(text);
      } catch {
        // Taken as words below.
      }
    }
    return text.toLowerCase().includes(n.toLowerCase());
  });

/** What is wrong with `cases.knownNoise`; nothing when it is a list of words or `/regex/`. */
export const knownNoiseProblem = (value: unknown): string | undefined =>
  value === undefined || (Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() !== ''))
    ? undefined
    : `cases.knownNoise is a list of words or "/regex/" that a reason to leave out holds, not ${JSON.stringify(value)}`;

/** A why text's reasons: each `•` line with the lines under it; what comes before the first stays as it is. */
const reasonsOf = (text: string): { head: string[]; reasons: string[][]; tail: string[] } => {
  const head: string[] = [];
  const reasons: string[][] = [];
  const tail: string[] = [];
  for (const line of text.split('\n')) {
    if (/^\s*•/.test(line)) reasons.push([line]);
    else if (!reasons.length) head.push(line);
    else if (/^\s{4,}\S/.test(line) && !tail.length) reasons.at(-1)!.push(line);
    else tail.push(line);
  }
  return { head, reasons, tail };
};

/**
 * A why text with the reasons `noise` names left out, and those this session already said in full put in one line
 * after the rest; `verbose` keeps them all. The reasons kept are counted as said.
 */
export const foldWhy = (text: string, o: { noise?: readonly string[]; verbose?: boolean; session?: Set<string> } = {}): string => {
  if (o.verbose) return text;
  const { head, reasons, tail } = reasonsOf(text);
  if (!reasons.length) return text;
  const session = o.session ?? said;
  const quiet = reasons.filter((r) => noisy(r.map((l) => l.replace(/^\s*•\s*/, '').trim()).join(' '), o.noise));
  const loud = reasons.filter((r) => !quiet.includes(r));
  const again = loud.filter((r) => session.has(reasonKey(r.join('\n'))));
  const fresh = loud.filter((r) => !again.includes(r));
  for (const r of fresh) session.add(reasonKey(r.join('\n')));
  const indent = /^\s*/.exec(reasons[0]![0]!)?.[0] ?? '  ';
  const gist = (r: string[]) => {
    const words = r[0]!.replace(/^\s*•\s*/, '');
    const cut = words.indexOf(': ');
    return cut > 0 && cut < 60 ? words.slice(0, cut) : `${words.slice(0, 60).replace(/\s+\S*$/, '')}…`;
  };
  return [
    ...head,
    ...fresh.flat(),
    ...(again.length ? [`${indent}· said earlier in this session, left out (verbose repeats them): ${again.map(gist).join('; ')}`] : []),
    ...(quiet.length ? [`${indent}· ${quiet.length} reason(s) cases.knownNoise names left out`] : []),
    ...tail,
  ].join('\n');
};
