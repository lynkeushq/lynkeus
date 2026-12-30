/**
 * Reasons `why` and a run's failures repeat while nothing about them changes (a third-party host the host cannot
 * reach, a native HTTP client the app depends on, a native constant left unanswered) bury the one that explains the
 * failure. `cases.knownNoise` names those a project has accepted; any other reason that reached the caller in full
 * once in this process (one MCP session, one CLI session) is said again in one line.
 */
import { steady } from './eventChanges.js';

const said = new Set<string>();
// Reasons folded in full since the last answer, by key and first line. Only those whose line is in the answer that
// reached the caller count as said: a run inside another (a target of `on`, the run under evidence) folds reasons
// into a text its caller cuts to one line per case.
const pending = new Map<string, string>();

/** The reasons that reached the caller in full in this process, by their words with ids and numbers left out. */
export const saidThisSession = (): Set<string> => said;

/**
 * Whether a notice was said in an answer that reached the caller in this process (its words, ids and numbers aside):
 * one said under every failure, run after run, buries what is new. Asked of one not said yet, it counts as said once an
 * answer holding `line` (the notice, or its first line) reaches the caller.
 */
export const saidInSession = (notice: string, line: string = notice): boolean => {
  const key = reasonKey(notice);
  if (said.has(key)) return true;
  pending.set(key, line.trim());
  return false;
};

/** An answer reached the caller: the reasons it holds in full count as said from now on. */
export const notePrinted = (answer: string): void => {
  for (const [key, line] of pending) if (answer.includes(line)) said.add(key);
  pending.clear();
};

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

// What the failing step looked for, or that the case was edited: about this failure alone, whatever was said before.
const OWN = /^\s*•\s*(?:#\S|"|this case changed since)/;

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
 * A why text with the reasons `noise` names left out, and those already said in full put in one line after the rest;
 * `verbose` keeps the noise, never the repeats: an author reads verbose for the whole screen, run after run, and a
 * reason said under every failure buries the one that explains this one. `session` (one answer's own, holding what
 * earlier answers said) counts the reasons kept as said at once; the session's own record waits until the answer
 * holding them reaches the caller ({@link notePrinted}).
 */
export const foldWhy = (text: string, o: { noise?: readonly string[]; verbose?: boolean; session?: Set<string> } = {}): string => {
  const { head, reasons, tail } = reasonsOf(text);
  const remember = (r: string[]) => {
    const key = reasonKey(r.join('\n'));
    o.session?.add(key);
    pending.set(key, r[0]!.trim());
  };
  if (!reasons.length) return text;
  const session = o.session ?? said;
  const quiet = o.verbose ? [] : reasons.filter((r) => noisy(r.map((l) => l.replace(/^\s*•\s*/, '').trim()).join(' '), o.noise));
  const loud = reasons.filter((r) => !quiet.includes(r));
  const again = loud.filter((r) => !OWN.test(r[0]!) && (session.has(reasonKey(r.join('\n'))) || said.has(reasonKey(r.join('\n')))));
  const fresh = loud.filter((r) => !again.includes(r));
  fresh.forEach(remember);
  const indent = /^\s*/.exec(reasons[0]![0]!)?.[0] ?? '  ';
  const gist = (r: string[]) => {
    const words = r[0]!.replace(/^\s*•\s*/, '');
    const cut = words.indexOf(': ');
    return cut > 0 && cut < 60 ? words.slice(0, cut) : `${words.slice(0, 60).replace(/\s+\S*$/, '')}…`;
  };
  return [
    ...head,
    ...fresh.flat(),
    ...(again.length ? [`${indent}· said earlier in this session, left out: ${again.map(gist).join('; ')}`] : []),
    ...(quiet.length ? [`${indent}· ${quiet.length} reason(s) cases.knownNoise names left out`] : []),
    ...tail,
  ].join('\n');
};
