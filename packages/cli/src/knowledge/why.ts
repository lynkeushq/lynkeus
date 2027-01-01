/**
 * The screen, the last requests and the trace after a failure, read the way a
 * person would: a dead navigator, a gone session, a 5xx, a covered target, a
 * wording difference, a screen still loading. Each rule names what to do next.
 */
import { allowedUrl } from './allowedHosts.js';
import type { Element, RequestRecord, Screen, TraceEvent } from 'lynkeus-protocol';

import { failureKey } from './eventChanges.js';
import { pathOf } from './problems.js';

export type Evidence = {
  screen: Screen;
  /** The app sends requests from a native HTTP client too: what was not seen may still have been sent. */
  nativeHttp?: string;
  requests: RequestRecord[];
  inFlight: number;
  /** The unanswered requests themselves, which may have started before the failed command (and so be missing from `requests`). */
  pending?: RequestRecord[];
  /** When the evidence was read, on the clock of the requests' startedAt. */
  now?: number;
  trace?: TraceEvent[];
  /** What the failed command was looking for. */
  target?: { testId?: string; text?: string; route?: string; contains?: boolean };
  /** Whether the app made any request before `requests` begins: `requests` may be only those of the failed command. */
  fetchedBefore?: boolean;
  /** The app's uncommitted source changes as `git diff -U0` prints them, to find where a sought text was rewritten. */
  sourceDiff?: string;
  /** `sourceDiff` is against the branch's base (CI), not the working tree alone. */
  sinceBase?: boolean;
  /** `sourceDiff` is against the commit the case last passed on. */
  sincePass?: boolean;
  /** What the app wrote to its console while the command ran (warnings and errors are read), oldest first. */
  /** `at` on the requests' clock: what was logged before an answer is not about it. */
  logs?: { level: string; text: string; at?: number }[];
  /**
   * The host has no network beyond this machine (a FastSim host reaches only localhost and 10.0.2.2): a request to any
   * other host failed there by design, not because a server or the connection broke.
   */
  noNetwork?: boolean;
  /** The hosts it may reach all the same (`network.allow`). */
  allowHosts?: string[];
  /** The names of what the app's SDKs were told while the command ran (`error: …` when its error tracker caught one). */
  sdkEvents?: string[];
  /**
   * Whether a file of the app's source holds the sought text's longest word (`git grep`): false says the text is not the
   * app's own copy now (it was renamed, or it comes from the backend). Undefined when it could not be told.
   */
  textInSource?: boolean;
  /**
   * The failure is a case's step (a case run, or `why` about the last case): a command that failed on an earlier screen
   * is one of its optional steps on the way, no reason for this one, whatever the step looked for.
   */
  inCase?: boolean;
  /** Failed requests most passing cases on this target met too ({@link failureKey}): they explain no failure. */
  usual?: ReadonlySet<string>;
  /** The targets, as JSON, that the case's optional steps looked for and did not find: a wait for one is no reason. */
  skipped?: string[];
  /** The route's screen as Lynkeus last kept it (before this failure), where a text that is gone used to stand. */
  lastSeen?: { elements: Element[]; frames: Record<string, { x: number; y: number; w: number; h: number }> };
};

/**
 * Commands Lynkeus itself sends the app between steps (to read its memory, console, events, frames…). An app without
 * one answers `Unknown method`, which is no reason a step failed.
 */
const OWN_PROBES = new Set([
  'memory',
  'logs',
  'analytics',
  'networkBodies',
  'events',
  'traceContext',
  'nativeValues',
  'nativeMocks',
  'still',
  'screenshot',
  'record',
  'clock',
]);

/** What a touch at a covered element's centre reaches instead, named as a step would: a testId, a text, else its kind and place. */
export const coverName = (elements: Element[], el: Element): string => {
  const by = el.coveredBy === undefined ? undefined : elements.find((e) => e.i === el.coveredBy);
  if (!by) {
    // Nothing the app drew is over it, and a field has the focus: the software keyboard, a native view outside the tree.
    const field = elements.find((e) => e.focused && e.i !== el.i);
    if (!field) return 'covered: something is over it';
    const named = field.testId ? `#${field.testId}` : 'a field';
    return `covered: the software keyboard is up (${named} has the focus) and is over it. Close it first with \`app.call: { command: dismissKeyboard }\` (or app.press on something outside the field), then look again`;
  }
  const f = by.frame;
  const named = by.testId
    ? `#${by.testId}`
    : (by.text ?? by.value ?? by.accessibilityLabel ?? '')
      ? JSON.stringify((by.text ?? by.value ?? by.accessibilityLabel ?? '').slice(0, 40))
      : `a ${by.kind}`;
  return `covered by ${named} at ${Math.round(f.x)},${Math.round(f.y)} ${Math.round(f.w)}×${Math.round(f.h)}`;
};

export type Finding = { rule: string; message: string };

// React's test renderer warns about updates outside act() on the headless host: the host's doing, never why a step failed.
const ACT_WARNING = /not wrapped in act\(|wrapped into act\(|not configured to support act\(|environment is not configured to support act/;

const fold = (t: string): string =>
  t
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const distance = (a: string, b: string): number => {
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n]!;
};
const words = (t: string) => new Set(t.split(/[^\p{L}\p{N}]+/u).filter(Boolean));

/**
 * How close a text on screen is to the one sought, 0 when not close enough to name: a few edits away (a typo, an
 * accent), one inside the other (a title that grew words), or sharing most of their words (a title reworded).
 */
// How close a testID on screen must be to the one sought to read as that control renamed.
const RENAMED_ID = 0.75;

const closeness = (a: string, b: string): number => {
  const short = a.length <= b.length ? a : b;
  const long = short === a ? b : a;
  const edits = a.length > 200 || b.length > 200 ? Infinity : distance(a, b);
  // Two edits turn most short words into others ("ok" into "book"): a short text gets one.
  const allowed = long.length <= 4 ? 1 : Math.max(2, Math.floor(long.length * 0.25));
  const byEdits = edits <= allowed ? 1 - edits / Math.max(long.length, 1) : 0;
  const inside = short.length >= 3 && long.includes(short) ? 0.5 + short.length / long.length / 2 : 0;
  const wa = words(a);
  const wb = words(b);
  const shared = [...wa].filter((w) => wb.has(w)).length;
  const union = new Set([...wa, ...wb]).size;
  const byWords = shared >= 2 && shared / union >= 0.5 ? shared / union : 0;
  return Math.max(byEdits, inside, byWords);
};

/** A text's shape: its words folded, numbers as one kind ("order # shipped today"). */
const shapeOf = (t: string): string[] => [...words(fold(t))].map((w) => (/\d/.test(w) ? '#' : w));

/**
 * Texts on screen of the same kind as the one sought, when it is not there: an item of the same list (a product
 * card, a row) that is another one. Its shape shares most of the sought one's words, or a leading word and its count.
 * The data came, and the case is pointing at another item than the screen shows (a wrong nth, a filter).
 */
const sameKind = (sought: string, texts: string[]): string[] => {
  const want = shapeOf(sought);
  // Two words say too little: "Log Out" is not of a kind with "Log In".
  if (want.length < 3) return [];
  return [...new Set(texts)].filter((t) => {
    if (t === sought) return false;
    const have = shapeOf(t);
    const shared = want.filter((w) => have.includes(w)).length;
    const leading = want[0] === have[0] && Math.abs(want.length - have.length) <= 1;
    return shared >= 2 && (shared / Math.max(want.length, have.length) >= 0.5 || leading);
  });
};

/**
 * When nothing closer says what happened, the controls on screen that come nearest to the sought one (shared words,
 * edits), or the first few when none does, so the reader need not ask for the screen.
 */
// Words that say what kind of control an id names, not which: `#card-limits-button` is nearer `#limits-item` than
// `#header-back-button`.
const CONTROL_WORDS = new Set([
  'button',
  'btn',
  'item',
  'input',
  'field',
  'icon',
  'view',
  'container',
  'row',
  'cell',
  'label',
  'link',
  'wrapper',
  'touchable',
  'pressable',
]);
const telling = (all: Set<string>): Set<string> => {
  const kept = new Set([...all].filter((w) => !CONTROL_WORDS.has(w)));
  return kept.size ? kept : all;
};

const SLOW_ANSWER_MS = 5000;

const nearestControls = (sought: string, els: Element[]): { near: boolean; renamed: boolean; named: string[] } => {
  const want = fold(sought);
  const wanted = telling(words(want));
  const controls = els.filter((el) => (!el.hidden || el.hidden === 'inert') && el.kind !== 'scroll' && (el.text ?? el.accessibilityLabel ?? el.testId));
  const named = (el: Element) =>
    `${el.testId ? `#${el.testId}` : JSON.stringify(clip(el.text ?? el.accessibilityLabel!))}${el.kind === 'text' ? '' : ` (${el.kind})`}`;
  const wordsOf = (el: Element) => [el.text, el.accessibilityLabel, el.testId].map((t) => (t ? telling(words(fold(t))) : undefined));
  // A shared word many controls hold (`card` on a card screen) says less than one only a single control holds.
  const holders = new Map([...wanted].map((w) => [w, controls.filter((el) => wordsOf(el).some((h) => h?.has(w))).length]));
  const score = (el: Element) =>
    Math.max(
      ...[el.text, el.accessibilityLabel, el.testId].flatMap((t, i) => {
        if (!t) return [0];
        const have = wordsOf(el)[i]!;
        const shared = [...wanted].filter((x) => have.has(x)).reduce((n, x) => n + 1 / Math.max(1, holders.get(x) ?? 1), 0);
        return [closeness(fold(t), want), shared ? shared / Math.max(wanted.size, have.size) : 0];
      }),
    );
  const close = controls
    .map((el) => ({ el, s: score(el) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 3)
    .map((x) => x.el);
  const shown = close.length ? close : controls.filter((el) => el.kind === 'button' || el.kind === 'input').slice(0, 5);
  // A testID a few edits from the one sought (`#activity-button` for `#activities-button`) is the control renamed.
  const renamed = close.some((el) => !!el.testId && closeness(fold(el.testId), want) >= RENAMED_ID);
  return { near: close.length > 0, renamed, named: [...new Set(shown.map(named))] };
};

/** A testId's words: `preference-security-settings-item` and `securitySettingsItem` both hold "security" and "settings". */
const idWords = (id: string): Set<string> => words(fold(id.replace(/([a-z\d])([A-Z])/g, '$1 $2')));

/**
 * The text on screen closest to the one sought, when one is close enough, with the testId of the element that shows it.
 * Texts as close as each other ("Security" and "Settings" for "Security settings") are told apart by the element's
 * testId holding the sought words (`#preference-security-settings-item`), then by being a control rather than a label
 * (a header), then by fewer edits.
 */
const closestText = (sought: string, els: Element[]): { text: string; testId?: string } | undefined => {
  const want = fold(sought);
  const wanted = [...words(want)];
  const ranked = els
    .filter((el) => !el.hidden || el.hidden === 'inert')
    .flatMap((el) => {
      const text = el.text ?? el.accessibilityLabel;
      if (!text || text === sought) return [];
      const score = Math.round(closeness(fold(text), want) * 1000);
      if (score <= 0) return [];
      const ids = el.testId ? idWords(el.testId) : undefined;
      const named = ids && wanted.length ? wanted.filter((w) => ids.has(w)).length / wanted.length : 0;
      return [{ text, testId: el.testId, score, named, control: el.kind === 'text' ? 0 : 1, edits: distance(fold(text), want) }];
    })
    .sort((a, b) => b.score - a.score || b.named - a.named || b.control - a.control || a.edits - b.edits);
  const best = ranked[0];
  return best && { text: best.text, ...(best.testId ? { testId: best.testId } : {}) };
};

/**
 * Texts the screen draws that could stand where the sought one did, for a text no file of the app holds: of its word
 * count, letters alike, nearest in ending or beginning first ("Enviando" for "Procesando"). Texts merged into a row's
 * label for accessibility are drawn too, so they count.
 */
const inItsPlace = (sought: string, els: Element[]): string[] => {
  const want = fold(sought);
  const count = words(want).size;
  const digits = /\d/.test(want);
  const shared = (a: string, b: string, from: 'start' | 'end') => {
    let n = 0;
    while (n < Math.min(a.length, b.length) && (from === 'start' ? a[n] === b[n] : a[a.length - 1 - n] === b[b.length - 1 - n])) n++;
    return n;
  };
  return [
    ...new Map(
      els
        .filter((el) => (!el.hidden || el.hidden === 'inert' || el.hidden === 'a11y') && el.kind === 'text' && el.text)
        .map((el) => el.text!.trim())
        .filter((t) => t !== sought && words(fold(t)).size === count && /\d/.test(t) === digits && t.length <= sought.length * 2)
        .map((t) => [t, Math.max(shared(fold(t), want, 'end'), shared(fold(t), want, 'start'))] as const),
    ),
  ]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([t]) => t);
};

// An amount as a text shows it: a sign or currency before or after, digits with their separators.
const AMOUNT = /^([^\d\s-]*)\s*(-?\d[\d.,]*)\s*([^\d\s]*)$/;
const amountOf = (t: string): { unit: string; value: number } | undefined => {
  const m = AMOUNT.exec(t.trim());
  if (!m) return undefined;
  const value = Number(m[2]!.replace(/,/g, ''));
  return Number.isFinite(value) ? { unit: `${m[1]}|${m[3]}`, value } : undefined;
};

/**
 * For a sought amount ("$500"), the amount on screen in the same unit nearest to it in value ("$50.00001729"): two
 * amounts are too many edits apart to read as a reworded text, yet a balance that changed is exactly that.
 */
const closestAmount = (sought: string, els: Element[]): { text: string; testId?: string } | undefined => {
  const want = amountOf(sought);
  if (!want) return undefined;
  const best = els
    .filter((el) => !el.hidden || el.hidden === 'inert')
    .flatMap((el) => {
      const text = el.text ?? el.accessibilityLabel;
      const have = text ? amountOf(text) : undefined;
      if (!text || !have || have.unit !== want.unit || text === sought) return [];
      return [{ text, testId: el.testId, off: Math.abs(Math.log10(Math.abs(have.value) + 1) - Math.log10(Math.abs(want.value) + 1)) }];
    })
    .sort((a, b) => a.off - b.off)[0];
  return best && { text: best.text, ...(best.testId ? { testId: best.testId } : {}) };
};

const clip = (line: string) => {
  const t = line.trim();
  return t.length > 80 ? `${t.slice(0, 77)}…` : t;
};

/**
 * Where a diff took a text out: the file and line it was on, and the line that replaced it. Read from `git diff -U0`,
 * so each hunk's removed lines are followed by the lines put in their place.
 */
const whereOff = (el: Element, window: Screen['window'] | undefined): string | undefined => {
  if (!window) return el.offscreen ? 'outside' : undefined;
  const x = el.frame.x + el.frame.w / 2;
  const y = el.frame.y + el.frame.h / 2;
  if (y > window.h) return 'below';
  if (y < 0) return 'above';
  if (x < 0 || x > window.w) return 'beside';
  return el.offscreen ? 'outside' : undefined;
};

export const textChangeIn = (diff: string, text: string): TextChange | undefined => {
  if (!text.trim()) return undefined;
  // As written first: "Community" replaced by "Meet the community" is a change, which ignoring case would hide. Then
  // ignoring it, as text checks do.
  const wanted = text.toLowerCase();
  return changeIn(diff, (l) => l.includes(text)) ?? changeIn(diff, (l) => l.toLowerCase().includes(wanted));
};

type TextChange = { file: string; line: number; before: string; after?: string };

const changeIn = (diff: string, holds: (line: string) => boolean): TextChange | undefined => {
  let file = '';
  let removed: string[] = [];
  let added: string[] = [];
  let at = 0;
  const found = () => {
    const i = removed.findIndex(holds);
    if (i < 0 || added.some(holds)) return undefined;
    const after = added[i] ?? added[0];
    return { file, line: at + Math.min(i, Math.max(added.length - 1, 0)), before: clip(removed[i]!), ...(after !== undefined ? { after: clip(after) } : {}) };
  };
  for (const line of diff.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (line.startsWith('+++ ') || hunk || line.startsWith('diff --git')) {
      const hit = found();
      if (hit) return hit;
      removed = [];
      added = [];
      if (line.startsWith('+++ ')) file = line.slice(4).replace(/^b\//, '');
      if (hunk) at = Number(hunk[1]);
      continue;
    }
    if (line.startsWith('-') && !line.startsWith('---')) removed.push(line.slice(1));
    else if (line.startsWith('+')) added.push(line.slice(1));
  }
  return found();
};

const SAME_PLACE = 40;

/**
 * A text that is gone and has no look-alike: the controls of the same kind that are on screen now and were not before,
 * nearest first to where the old one stood when its frame was kept.
 */
const replacements = (text: string, els: Element[], seen: NonNullable<Evidence['lastSeen']>): string[] => {
  const want = fold(text);
  const old = seen.elements.find((el) => [el.text, el.accessibilityLabel].some((t) => t && fold(t) === want));
  if (!old) return [];
  const before = new Set(
    seen.elements
      .flatMap((el) => [el.text, el.accessibilityLabel])
      .filter((t): t is string => !!t)
      .map(fold),
  );
  const at = old.testId ? seen.frames[old.testId] : undefined;
  const centre = (f: { x: number; y: number; w: number; h: number }) => ({ x: f.x + f.w / 2, y: f.y + f.h / 2 });
  return els
    .filter((el) => el.kind === old.kind && (!el.hidden || el.hidden === 'inert') && el.text && !before.has(fold(el.text)))
    .map((el) => {
      const gap = at && el.frame ? Math.hypot(centre(el.frame).x - centre(at).x, centre(el.frame).y - centre(at).y) : undefined;
      return { el, gap };
    })
    .sort((a, b) => (a.gap ?? Infinity) - (b.gap ?? Infinity))
    .slice(0, 2)
    .map(({ el, gap }) => `maybe it is now: ${JSON.stringify(el.text)} (${el.kind}${gap !== undefined && gap <= SAME_PLACE ? ', same place' : ''})`);
};

const isTarget = (el: Element, { testId, text, contains }: NonNullable<Evidence['target']>): boolean => {
  const says = (t: string | undefined) => (contains ? !!t?.toLowerCase().includes(text!.toLowerCase()) : t === text);
  return !!((testId && el.testId === testId) || (text && (says(el.text) || says(el.accessibilityLabel))));
};

const refusedByHost = (r: RequestRecord) => r.status === 0 && !!r.error && /networkHosts|is off/.test(r.error);

/** Whether a request of a host with no network never left it: aimed off this machine, at a host the project does not let it reach. */
export const neverSent = (r: RequestRecord, allowHosts: string[] | undefined): boolean =>
  !r.mocked && !r.status && !!r.error && !refusedByHost(r) && !isLocal(r.url) && !allowedUrl(allowHosts, r.url);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '10.0.2.2']);
export const isLocal = (url: string): boolean => {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
};

// What an error body is quoted up to: an API's own message is a sentence or two, and the rest of a long body is data.
const SAID_CHARS = 300;
// The fields an error body says what went wrong in, whatever their case (`Message`, `error_description`).
const MESSAGE_KEYS = ['message', 'error_description', 'detail', 'details', 'error', 'errors', 'title', 'reason', 'description', 'msg'];

const cut = (text: string, max = SAID_CHARS): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** The messages a parsed error body carries in its usual fields, nested ones (`error.message`, `errors[].detail`) included. */
const messagesIn = (value: unknown, depth = 0): string[] => {
  if (depth > 3 || value === null || value === undefined) return [];
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (typeof value === 'number' || typeof value === 'boolean') return [];
  if (Array.isArray(value)) return value.flatMap((v) => messagesIn(v, depth + 1));
  const entries = Object.entries(value as Record<string, unknown>);
  const named = MESSAGE_KEYS.flatMap((key) => entries.filter(([k]) => k.toLowerCase() === key).flatMap(([, v]) => messagesIn(v, depth + 1)));
  if (named.length) return named;
  // `{ "errors": { "amount": ["is too large"] } }`: each field with what it says of it.
  return depth > 0 ? entries.flatMap(([k, v]) => messagesIn(v, depth + 1).map((m) => `${k} ${m}`)) : [];
};

/**
 * What an error body says went wrong, quoted: its message fields first (`message`, `error`, `errors`, `detail`…), else
 * the body itself up to a cap. Undefined for an empty body or an HTML page, which says nothing a step can use.
 */
export const bodySays = (body: string | undefined): string | undefined => {
  const text = body?.trim();
  if (!text || /^<(!doctype|html|\?xml)/i.test(text)) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    const said = [...new Set(messagesIn(parsed))];
    if (said.length) return cut(said.slice(0, 4).join('; '));
  } catch {
    // Not JSON: plain text is quoted as it is.
  }
  return cut(text);
};

/** The error body a line the app logged quotes (`Error 400 returned by the server. {"message":…}`), read as {@link bodySays} reads one. */
const loggedBodySays = (line: string): string | undefined => {
  // A tag such as `[Tracking]` opens many lines: the body is the first bracket the rest of the line parses from.
  const opens = [...line.matchAll(/[[{]/g)].map((m) => m.index);
  for (const open of opens) {
    try {
      JSON.parse(line.slice(open));
      return bodySays(line.slice(open));
    } catch {
      // Not the body yet.
    }
  }
  // A body cut short, or a line that goes on after it: quoted from its first brace.
  const brace = line.indexOf('{');
  return brace < 0 ? undefined : cut(line.slice(brace));
};

const describeRequest = (r: RequestRecord) =>
  `${r.method} ${pathOf(r.url)} ${r.status ? r.status : (r.error ?? 'failed')}${r.mocked ? ' (mocked)' : ''}${r.via ? ` (via ${r.via})` : ''}`;

const routeOfRequest = (r: RequestRecord) => `${r.method} ${pathOf(r.url)}`;
const isBad = (r: RequestRecord) => (r.status ?? 0) >= 400 || !!r.error;

/** ` with N item(s)`, where the run kept the answer's body and it is a list, or holds one. */
const itemsIn = (r: RequestRecord): string => {
  try {
    const body: unknown = JSON.parse(r.response?.body ?? '');
    const lists = Array.isArray(body) ? [body] : Object.values(body ?? {}).filter(Array.isArray);
    return lists.length === 1 ? ` with ${lists[0]!.length} item(s)` : '';
  } catch {
    return '';
  }
};

// Connectivity checks: no screen reads their body.
const PROBE = /\/(generate_204|ping|health|healthz|status)(\?|$)|\/system\/ping/i;
// What a body the app could not use makes it say.
const BODY_TROUBLE = /error|exception|fail|invalid|unexpected|undefined|null is not|cannot read|is not a function|is not iterable|json|parse/i;
// Logged for other reasons than data: a missing translation, a deprecation.
const NOT_ABOUT_DATA = /translation|MISSING_TRANSLATION|i18n|intl|deprecat/i;

// An error the app threw or logged as one, not a warning about its own setup.
const THROWN =
  /\b(TypeError|ReferenceError|RangeError|SyntaxError|Uncaught|Unhandled( promise)? rejection|is not a function|cannot read propert(y|ies)|undefined is not an object|null is not an object)\b/i;
// What a thrown error says when the code read a field an answer did not have.
const READS_MISSING = /cannot read propert(y|ies)|undefined is not an object|null is not an object|of undefined|of null/i;
// The name an SDK event gets when an error tracker (Sentry, Datadog, Crashlytics…) captured an error: `error: …`.
const TRACKED_ERROR = /^(error|exception|captureException)\b[:\s]*/i;

/**
 * The errors the app itself reported while the command ran: an error its tracker captured (an SDK event named
 * `error: …`), and an error it logged that reads as thrown (a TypeError, an unhandled rejection). Each once, oldest first.
 */
const reportedErrors = (e: Evidence): string[] => {
  const tracked = [...(e.trace ?? []).flatMap((t) => (t.kind === 'event' ? [t.name] : [])), ...(e.sdkEvents ?? [])]
    .filter((name) => TRACKED_ERROR.test(name))
    .map((name) => clip(name.replace(TRACKED_ERROR, '').trim()));
  const logged = (e.logs ?? []).filter((l) => l.level === 'error' && !ACT_WARNING.test(l.text) && THROWN.test(l.text)).map((l) => clip(l.text.split('\n')[0]!));
  const all = [...tracked, ...logged].filter(Boolean);
  // The tracker and the console often say the same error: the console line holds the tracker's words.
  return all.filter((t, i) => all.indexOf(t) === i && !all.some((o, j) => j !== i && o.length > t.length && o.includes(t) && tracked.includes(t)));
};

/**
 * When the app's current screen began, on the requests' clock: the last press before it reached the route it is on,
 * or its arrival there without one. Undefined when the trace says neither.
 */
const screenSince = (trace: TraceEvent[] | undefined): number | undefined => {
  const arrived = trace?.findLast((t) => t.kind === 'route')?.t;
  if (arrived === undefined) return undefined;
  return trace!.findLast((t) => t.kind === 'touch' && t.t <= arrived)?.t ?? arrived;
};

const FAILED_OUTCOME = /^(failed|failure|cancell?ed|rejected|declined|denied|reversed|expired|error|errored)$/i;

/** What a 2xx body says when what was asked failed: its own `status` or `state`, not one of a record inside it. */
const failedOutcome = (body: unknown): string | undefined => {
  if (typeof body !== 'string') return undefined;
  const said = (key: string, value: unknown) => (typeof value === 'string' && FAILED_OUTCOME.test(value) ? `"${key}": "${value}"` : undefined);
  try {
    const parsed = JSON.parse(body) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return undefined;
    return said('status', parsed.status) ?? said('state', parsed.state);
  } catch {
    // Kept cut short: only what comes before the first record inside it is the body's own.
    const own = /^\s*\{[^{[]*/.exec(body)?.[0] ?? '';
    const found = /"(status|state)"\s*:\s*"([^"]*)"/.exec(own);
    return found ? said(found[1]!, found[2]) : undefined;
  }
};

export const explain = (e: Evidence): Finding[] => {
  const out: Finding[] = [];
  // Said after the rest: what the app reported meanwhile, when something on screen explains the failure better.
  const asides: Finding[] = [];
  const els = e.screen.elements;
  const replied = e.requests.filter((r) => r.status !== undefined || r.error);
  // A route is judged by its latest answer alone, whatever that answer is: what came before it says nothing about the
  // screen now (an offline request must not lead the reasons after the case's own mocked 500 replaced it).
  const latest = new Map([...replied].sort((a, b) => a.startedAt - b.startedAt).map((r) => [routeOfRequest(r), r]));
  const recovered = replied.filter((r) => isBad(r) && !isBad(latest.get(routeOfRequest(r))!));
  const done = [...latest.values()].sort((a, b) => a.startedAt - b.startedAt);
  // An answer the case mocked (`app.mock`) is the case's doing: only what the server answered speaks for the backend.
  const served = done.filter((r) => !r.mocked);
  const status = (n: number) => served.filter((r) => r.status === n);
  const appErrors = reportedErrors(e);
  // What a refused or failed request's own body says, else what the app logged of it once it was answered: the backend
  // (or a service it passes the request to) says why, and that beats any guess made from the screen.
  const saidOf = (r: RequestRecord): string | undefined => {
    const own = r.mocked ? undefined : bodySays(r.response?.body);
    if (own) return own;
    const answeredAt = r.startedAt + (r.ms ?? 0);
    const logged = (e.logs ?? []).find(
      (l) => l.level === 'error' && !ACT_WARNING.test(l.text) && (l.at === undefined || l.at >= answeredAt - 50) && /[[{]/.test(l.text),
    );
    return logged ? loggedBodySays(logged.text.split('\n')[0]!) : undefined;
  };
  // The last request the server refused (4xx) since the screen began: a refusal that says why is the reason, and an
  // error the app logs after it is about that refusal, not about the shape of an earlier answer.
  const screenBegan = screenSince(e.trace);
  const refusal = done.findLast(
    (r) => !r.mocked && (r.status ?? 0) >= 400 && (r.status ?? 0) < 500 && r.status !== 401 && (screenBegan === undefined || r.startedAt >= screenBegan),
  );
  const refusalSaid = refusal ? saidOf(refusal) : undefined;
  // As the agent kept it, with its secrets already masked.
  const sentBy = (r: RequestRecord) => (r.mocked || !r.request?.body ? undefined : cut(r.request.body));
  const describeSaying = (r: RequestRecord) => {
    const bad = (r.status ?? 0) >= 400;
    const said = bad ? saidOf(r) : undefined;
    const sent = bad ? sentBy(r) : undefined;
    const more = [...(sent ? [`it sent ${sent}`] : []), ...(said ? [`it said ${JSON.stringify(said)}`] : [])];
    return `${describeRequest(r)}${more.length ? ` (${more.join('; ')})` : ''}`;
  };

  if (!e.screen.route && els.length === 0) {
    const crash = e.trace
      ?.slice()
      .reverse()
      .find((t) => t.kind === 'crash');
    out.push(
      crash && crash.kind === 'crash'
        ? {
            rule: 'dead-navigator',
            message: `the screen is empty and has no route: a component threw and took the tree with it — ${crash.message}${crash.stack ? `\n    ${crash.stack.split('\n').slice(1, 4).join('\n    ')}` : ''}`,
          }
        : {
            rule: 'dead-navigator',
            message: 'the screen is empty and has no route: a component threw while rendering. Reset the app and look for the render error in the host log.',
          },
    );
  }

  if (served.length && served.every((r) => r.status === 401))
    out.push({
      rule: 'session-gone',
      message: 'every request answered 401: the session is gone (a logout, a reset, or a key revoked elsewhere). Log in again.',
    });

  const forbidden = status(403);
  if (forbidden.length >= 2)
    out.push({
      rule: 'forbidden',
      message: `the backend refuses ${[...new Set(forbidden.map((r) => pathOf(r.url)))].slice(0, 3).join(', ')} with 403: an account state or a permission, not the screen. Check what the case expects of this user.`,
    });

  const five = served.find((r) => (r.status ?? 0) >= 500);
  if (five)
    out.push({
      rule: 'backend-error',
      message: `the backend answered ${five.status} on ${five.method} ${pathOf(five.url)}${saidOf(five) ? ` and said: ${JSON.stringify(saidOf(five))}` : ''}: a server error, not the app. Reproduce it with curl before touching the case.`,
    });

  const limited = status(429)[0];
  if (limited)
    out.push({
      rule: 'rate-limited',
      message: `${limited.method} ${pathOf(limited.url)} answered 429${saidOf(limited) ? ` and said: ${JSON.stringify(saidOf(limited))}` : ''}: the backend is rate limiting it. If a fixture of the case just asked for the same thing (a code already sent to that phone), leave one of the two out; else space the runs out or raise the limit locally.`,
    });

  const stall = e.trace
    ?.slice()
    .reverse()
    .find((t) => t.kind === 'stall');
  if (stall && stall.kind === 'stall')
    out.push({
      rule: 'render-loop',
      message: `the host broke a render loop${stall.component ? ` in ${stall.component}` : ''} (${stall.renders} updates in ${stall.windowMs}ms): the screen is dead until a reset. A component whose effect and store feed each other.`,
    });

  // On a host with no network the app's error ("network error or aborted") says nothing: the request never left.
  const offline = e.noNetwork ? done.filter((r) => neverSent(r, e.allowHosts)) : [];
  if (offline.length) {
    const first = offline.at(-1)!;
    // With the app's own backend on this machine answering, an off-machine host is a third-party SDK's, which the
    // screen does not wait on: an aside. An app whose backend is off the machine has its data there.
    const backendAnswered = done.some((r) => isLocal(r.url) && !!r.status && r.status < 400);
    (backendAnswered ? asides : out).push({
      rule: 'host-offline',
      message: `this host has no network: ${[...new Set(offline.map((r) => `${r.method} ${pathOf(r.url)}`))]
        .slice(-3)
        .join(
          ', ',
        )} never left it (it reaches only this machine); mock the request (app.mock: { route: "${first.method} ${pathOf(first.url)}", body: … }) or, when it is the app's own test backend, name its host in network.allow in lynkeus.config.json`,
    });
  }

  // Of several with that testID or text, the one a person sees: the others sit on a screen or behind a sheet not in use.
  const named = e.target ? els.filter((el) => isTarget(el, e.target!)) : [];
  const sought = named.find((el) => !el.hidden && !el.covered) ?? named.find((el) => !el.hidden) ?? named[0];
  const missing = !sought || (sought.hidden !== undefined && sought.hidden !== 'inert');
  const target = e.target?.testId ? `#${e.target.testId}` : e.target?.text !== undefined ? JSON.stringify(e.target.text) : undefined;

  if (e.target) {
    const { testId, text, route } = e.target;
    if (sought?.hidden) {
      out.push({
        rule: 'hidden',
        message: `${testId ? `#${testId}` : JSON.stringify(text)} is in the tree but not presented (${sought.hidden}): something hides it, such as a screen the app is not showing, a closed drawer or a sheet over it. Open what holds it, or close what is over it.`,
      });
    }
    const away = sought && !sought.hidden ? whereOff(sought, e.screen.window) : undefined;
    if (away)
      out.push({
        rule: 'off-window',
        message: `${testId ? `#${testId}` : JSON.stringify(text)} is in the tree but ${away} the window: it is on screen only after scrolling there (app.see scrolls on its own; \`scroll: false\` looks only at what is in view)`,
      });
    if (sought?.covered)
      out.push({
        rule: 'covered',
        message: `${testId ? `#${testId}` : JSON.stringify(text)} is on the screen but ${sought.coveredBy === undefined && !els.some((x) => x.focused && x.i !== sought.i) ? 'covered: a sheet or overlay is over it' : coverName(els, sought)}. Close it, or press what covers it.`,
      });
    if (sought && !sought.enabled)
      out.push({
        rule: 'disabled',
        message: `${testId ? `#${testId}` : JSON.stringify(text)} is on the screen but disabled: a form is not valid yet, or a request it depends on is in flight.`,
      });
    // An amount that differs may well be the refused request's doing; other words are not.
    let reworded = false;
    if (!sought && text) {
      const want = fold(text);
      const near = closestText(text, els);
      const change = e.sourceDiff ? textChangeIn(e.sourceDiff, text) : undefined;
      const where =
        change &&
        `${change.file}:${change.line} changed it ${e.sinceBase ? 'on this branch' : e.sincePass ? 'since this case last passed' : 'in the working tree'}: ${change.before}${change.after ? ` → ${change.after}` : ''}`;
      // Several of its kind on screen is a list showing other items: no text changed, the case picked another one.
      const kin = where
        ? []
        : sameKind(
            text,
            els.map((el) => el.text ?? el.accessibilityLabel).filter((t): t is string => !!t),
          );
      // Only a list is of items to pick among: one text of its kind is the same one reworded.
      const alike = kin.length >= 2 ? kin : [];
      const amount = near || kin.length ? undefined : closestAmount(text, els);
      const nearest = near ?? (kin.length === 1 ? { text: kin[0]! } : amount);
      reworded = !!nearest && !amount && !alike.length;
      if (nearest && !alike.length)
        out.push({
          rule: 'near-match',
          message: `${JSON.stringify(text)} is not on screen; ${JSON.stringify(nearest.text)}${nearest.testId ? ` (#${nearest.testId})` : ''} is (the ${amount ? 'amount' : 'text'} may have changed)${where ? `\n    ${where}` : ''}`,
        });
      else if (where) out.push({ rule: 'text-changed', message: `${JSON.stringify(text)} is not on screen; ${where}` });
      else if (alike.length)
        out.push({
          rule: 'same-kind',
          message: `${JSON.stringify(text)} is not on screen, but ${alike.length === 1 ? 'another' : 'others'} of its kind ${alike.length === 1 ? 'is' : 'are'} (${alike
            .slice(0, 2)
            .map((t) => JSON.stringify(t))
            .join(
              ', ',
            )}${alike.length > 2 ? `, ${alike.length - 2} more` : ''}): the data came and the screen shows it; the case points at another item than the one there (which one it picks: nth, within, a filter, the order)`,
        });
      else if (e.lastSeen && replacements(text, els, e.lastSeen).length)
        out.push({ rule: 'renamed', message: `${JSON.stringify(text)} is not on screen; ${replacements(text, els, e.lastSeen).join('; ')}` });
      else if (e.textInSource === false) {
        // No file of the app says it: the copy changed (or comes from the backend). That outranks anything the app
        // logged meanwhile, which a screen that shows its rows did not die of.
        const there = inItsPlace(text, els);
        out.push({
          rule: 'text-absent',
          message: `${JSON.stringify(text)} is not on screen, and no file of the app's source holds it: the text was likely renamed (or comes from the backend)${there.length ? `; the screen shows ${there.map((t) => JSON.stringify(t)).join(', ')} where it may have stood` : ''}. Check the case's text against the app's copy`,
        });
      }
      const listed = els.filter((el) => el.testId && /-\d+-item$/.test(el.testId));
      const prefix = want.slice(0, 4);
      if (listed.length >= 10 && prefix && listed.filter((el) => fold(el.text ?? '').includes(prefix)).length >= listed.length / 2)
        out.push({
          rule: 'capped-list',
          message: `the list shows ${listed.length} near matches and yours is not among them: the data has accumulated look-alikes and the list is capped. Search by something unique, or reset the data.`,
        });
    }
    if (
      !sought &&
      (text ?? testId) &&
      !out.some((f) => ['near-match', 'text-changed', 'renamed', 'same-kind', 'capped-list', 'text-absent'].includes(f.rule))
    ) {
      // `#row-` written for `#row-42`: a testID is matched whole.
      const begun = testId && /[-_.:]$/.test(testId) ? els.filter((el) => el.testId?.startsWith(testId) && !el.hidden).map((el) => el.testId!) : [];
      const near = nearestControls(text ?? testId!, els);
      if (begun.length)
        out.push({
          rule: 'on-screen',
          message: `${target} is not on screen: a testID is matched whole, not by how it begins; ${[...new Set(begun)]
            .slice(0, 3)
            .map((id) => `#${id}`)
            .join(
              ', ',
            )}${begun.length > 3 ? ` and ${begun.length - 3} more are` : begun.length > 1 ? ' are' : ' is'} there. Name one of them, or match part of it: { testId: ${testId}, contains: true }`,
        });
      else if (near.named.length)
        out.push({
          rule: near.renamed ? 'renamed-id' : 'on-screen',
          message: `${target} is not on screen; ${near.near ? 'nearest there' : 'its controls are'}: ${near.named.join(', ')}${near.renamed ? ' (the testID may have been renamed)' : ''}`,
        });
    }
    // What the app itself reported going wrong while this ran (it threw, its error tracker caught something) beats any
    // request: a screen that gave up on a response field it expected says so here, and a 4xx it ignores says nothing.
    // A screen that shows the sought text's look-alike (a balance with another amount) did not give up: its data came.
    // A text the branch changed, or a testID renamed, explains the miss too: an error the app logs on every load is noise beside it.
    const shown = out.some((f) => ['near-match', 'same-kind', 'renamed', 'text-absent', 'text-changed', 'renamed-id'].includes(f.rule));
    const blamed = missing && target && appErrors.length > 0 && !shown;
    if (blamed)
      out.push({
        rule: 'app-error',
        message: `${target} is not on screen, and the app reported ${appErrors
          .slice(-2)
          .map((t) => JSON.stringify(t))
          .join(
            ', ',
          )} while this ran: the screen likely gave up and shows its error state, a toast, or went back.${READS_MISSING.test(appErrors.join(' ')) ? ' A field it reads was missing: compare the answers just before it with what the code reads.' : ''}`,
      });
    else if (missing && target && appErrors.length > 0 && out.some((f) => ['text-absent', 'renamed', 'text-changed', 'renamed-id'].includes(f.rule)))
      asides.push({
        rule: 'app-error-aside',
        message: `the app also reported ${appErrors
          .slice(-2)
          .map((t) => JSON.stringify(t))
          .join(', ')} while this ran: likely background noise, as the screen shows its content`,
      });
    // A screen shows its empty or error state when its data did not come: a missing row next to a failed request is
    // that request's doing, whoever answered it.
    if (missing && target) {
      // A write answered 2xx with an outcome that failed (a payment no provider takes on a local backend) reads as a
      // success in a list of requests, and the error the app then rightly shows as a bug of the app.
      const undone = done.findLast(
        (r) =>
          !/^(GET|HEAD)$/i.test(r.method) &&
          (r.status ?? 0) >= 200 &&
          (r.status ?? 0) < 300 &&
          (screenBegan === undefined || r.startedAt >= screenBegan) &&
          !!failedOutcome(r.response?.body),
      );
      if (undone)
        out.push({
          rule: 'answered-failed',
          message: `${undone.method} ${pathOf(undone.url)} answered ${undone.status}${undone.mocked ? ' (mocked)' : ''}, and its body says ${failedOutcome(undone.response?.body)}: accepted and not done, so an error the app shows after it is no bug of the app. Find out why ${undone.mocked ? 'the mock says so' : 'the backend says so (a provider with no sandbox here?)'}.`,
        });
      const usual = (r: RequestRecord) => !r.mocked && !!e.usual?.has(failureKey(r) ?? '');
      const failing = done.filter((r) => ((r.status ?? 0) >= 400 || (r.error && !refusedByHost(r))) && !offline.includes(r) && !usual(r));
      // A request is this screen's when it started after the action that brought the app here (or, without one, after
      // the app got here); one an earlier screen sent says nothing about what this one lacks.
      const since = screenSince(e.trace);
      const failed = since === undefined ? failing : failing.filter((r) => r.startedAt >= since);
      const elsewhere = failing.filter((r) => !failed.includes(r));
      const again = [...new Set(recovered.map(routeOfRequest))].slice(-3).map((route) => latest.get(route)!);
      if (!failed.length && !offline.length && again.length)
        out.push({
          rule: 'request-recovered',
          message: `${target} is not on screen; ${again
            .map((r) => `${routeOfRequest(r)} failed earlier and was then answered${r.mocked ? ' (mocked)' : ''} ${r.status}${itemsIn(r)}`)
            .join(', ')}: what the screen shows comes from that answer, not from the failure`,
        });
      // Beside an error the app reported, a refusal (4xx) is one it may well ignore: said as such, after the error.
      const refusals = (blamed || shown) && failed.length > 0 && failed.every((r) => (r.status ?? 0) >= 400 && (r.status ?? 0) < 500);
      // A testID or text the case names that the app no longer has (renamed, changed on the branch) explains the miss on
      // its own: a refusal beside it is noise the reader chases.
      const stale = reworded || out.some((f) => ['renamed-id', 'renamed', 'text-changed', 'text-absent'].includes(f.rule));
      if (refusals) {
        if (!stale || blamed)
          out.push({
            rule: 'request-refused',
            message: `${failed.slice(-3).map(describeSaying).join(', ')} answered with a refusal${blamed ? ' too' : ''}: it explains ${target} only if this screen sends that request${blamed ? "; the app's own error above is the likelier cause" : ''}`,
          });
      } else if (failed.length)
        out.push({
          rule: 'request-failed',
          message: `${target} is not on screen and ${failed.slice(-3).map(describeSaying).join(', ')} failed: ${
            // A server error or a dead connection leaves a screen without its data; a refusal may be one it handles or never needed.
            failed.every((r) => !r.mocked && (r.status ?? 0) >= 400 && (r.status ?? 0) < 500)
              ? `if this screen needs ${failed.length > 1 ? 'one of those answers' : 'that answer'}, it is showing its empty or error state; if not, the cause is elsewhere.`
              : 'the screen is likely showing its empty or error state instead.'
          }${failed.some((r) => r.mocked) ? ' A mocked answer is the case’s own (app.mock): check the case wants it here.' : ''}`,
        });
      else if (elsewhere.length)
        out.push({
          rule: 'request-unrelated',
          message: `${elsewhere.slice(-3).map(describeRequest).join(', ')} failed before the app reached this screen: likely unrelated to ${target} missing`,
        });
    }
    if (route && e.screen.route && e.screen.route !== route) {
      const recent =
        e.trace
          ?.filter((t) => t.kind === 'route')
          .slice(-3)
          .map((t) => (t.kind === 'route' ? t.route : undefined))
          .filter(Boolean) ?? [];
      if (recent.includes(route))
        out.push({
          rule: 'route-left',
          message: `the app was on ${route} and moved to ${e.screen.route}: something navigated after the step (a redirect, a gate, a modal). The trace shows the order.`,
        });
    }
  }

  // A request this host cannot send to its address gets no answer however long the wait.
  const stranded = e.noNetwork ? (e.pending ?? []).filter((r) => !r.mocked && !isLocal(r.url) && !allowedUrl(e.allowHosts, r.url)) : [];
  if (stranded.length)
    out.push({
      rule: 'host-offline-pending',
      message: `${[...new Set(stranded.map((r) => `${r.method} ${pathOf(r.url)}`))].slice(-3).join(', ')} still waits for a host off this machine, which this host does not reach: a longer timeout does not bring the answer. Mock it (app.mock: { route: "${stranded.at(-1)!.method} ${pathOf(stranded.at(-1)!.url)}", body: … }) or, when it is the app's own test backend, name its host in network.allow in lynkeus.config.json`,
    });
  const waiting = e.inFlight - stranded.length;
  if (waiting > 0) {
    // Named, so a request that never comes back (a backend thread stuck, a dropped connection) is told from a slow screen.
    const named = (e.pending ?? [])
      .filter((r) => !stranded.includes(r))
      .slice(-3)
      .map((r) => {
        // A host on a clock of its own (fastsim's virtual time) stamps requests on that clock: no age then.
        const age = e.now === undefined ? undefined : e.now - r.startedAt;
        const open = age !== undefined && age >= 0 && age < 86_400_000 ? ` (open ${(age / 1000).toFixed(1)} s)` : '';
        return `${r.method} ${pathOf(r.url)}${open}`;
      });
    out.push({
      rule: 'in-flight',
      message: `${waiting} request(s) still in flight when the command gave up${named.length ? ` (${named.join(', ')})` : ''}: the screen had not finished loading. A longer timeout, or wait for the request it needs.`,
    });
  }

  // Many answers late at once are a busy backend, which a short timeout reads as a screen that never came.
  const slow = done.filter((r) => !r.mocked && !!r.status && (r.ms ?? 0) >= SLOW_ANSWER_MS).sort((x, y) => y.ms! - x.ms!);
  if (missing && slow.length >= 3)
    out.push({
      rule: 'slow-backend',
      message: `the backend was slow: ${slow.length} requests took ${SLOW_ANSWER_MS / 1000} s or more (${slow
        .slice(0, 2)
        .map((r) => `${r.method} ${pathOf(r.url)} ${(r.ms! / 1000).toFixed(1)} s`)
        .join(', ')}): the wait may have ended before the data came. Run it again with fewer jobs, or when the machine is less busy, before changing the case`,
    });

  if (done.length === 0 && e.inFlight === 0 && e.target?.route && !e.fetchedBefore)
    out.push({
      rule: 'no-requests',
      message: e.nativeHttp
        ? `no request was seen while this ran, and ${e.nativeHttp}: the app may have fetched through it`
        : 'no request left the app while this ran: nothing was fetched. Is the user logged in, and is the app talking to the backend it should?',
    });

  // Hosts the sandbox refuses are usually third parties nobody needs: named only when nothing else explains it.
  const refused = done.filter(refusedByHost);
  if (refused.length && e.target && out.length === 0)
    out.push({
      rule: 'host-refused',
      message: `${refused.length} request(s) were refused by the host (${[...new Set(refused.map((r) => r.url.replace(/^https?:\/\//, '').split('/')[0]))].slice(0, 3).join(', ')}): if the screen needs one of them, allow the host in networkHosts or mock it.`,
    });

  // A 2xx whose body the app could not use: it logs the parse or type error, and shows its empty state. Only an answer
  // with a body counts, and only a complaint that reads as an error: a HEAD /generate_204 and a missing translation
  // must not be named as a body of the wrong shape.
  const answered = done.filter(
    (r) => r.status !== undefined && r.status >= 200 && r.status < 300 && r.status !== 204 && r.method.toUpperCase() !== 'HEAD' && !PROBE.test(r.url),
  );
  // An error logged before the first of these answers came is about an earlier one (a 503's, not
  // the 200 that replaced it).
  const since = Math.min(...answered.slice(-3).map((r) => r.startedAt + (r.ms ?? 0)));
  const complaints = (e.logs ?? [])
    .filter((l) => (l.level === 'error' || l.level === 'warn') && !ACT_WARNING.test(l.text) && !(answered.length && l.at !== undefined && l.at < since - 50))
    .map((l) => clip(l.text.split('\n')[0]!));
  const aboutBody = complaints.filter((t) => !NOT_ABOUT_DATA.test(t) && BODY_TROUBLE.test(t));
  // A refusal the target rules above already quoted is not said twice.
  const refusalNamed = refusal && out.some((f) => f.message.includes(`${refusal.method} ${pathOf(refusal.url)} ${refusal.status}`));
  const refusalSent = refusal ? sentBy(refusal) : undefined;
  const refusedLast = !!refusal && answered.every((r) => r.startedAt <= refusal.startedAt);
  if (refusal && refusedLast && !refusalNamed && (refusalSaid || aboutBody.length))
    out.push({
      rule: 'refused-said',
      message: `${
        refusalSaid
          ? `${refusal.method} ${pathOf(refusal.url)} answered ${refusal.status} and said: ${JSON.stringify(refusalSaid)}. That is the backend's own reason (or a service's it passed on): check it against what the case set up and the request sent, before the screen or the case's steps`
          : `${refusal.method} ${pathOf(refusal.url)} answered ${refusal.status}, and then the app logged ${aboutBody
              .slice(-1)
              .map((t) => JSON.stringify(t))
              .join('')}: the error is about that refusal. Its body likely says why: a run with out keeps the bodies, and why quotes them`
      }${refusalSent ? `. The request sent ${refusalSent}` : ''}`,
    });
  if (
    missing &&
    aboutBody.length &&
    answered.length &&
    // An error logged after a refusal is that refusal's, not a 2xx body's.
    !refusedLast &&
    // Others of the sought item's kind on screen: the body was read, whatever the app logged.
    !out.some((f) => ['request-failed', 'backend-error', 'host-offline', 'host-offline-pending', 'same-kind', 'near-match', 'app-error'].includes(f.rule))
  ) {
    const mocked = answered.some((r) => r.mocked);
    out.push({
      rule: 'bad-body',
      message: `${target ? `${target} is not on screen; ` : ''}${answered
        .slice(-3)
        .map(describeRequest)
        .join(', ')} answered, and then the app logged ${aboutBody
        .slice(-2)
        .map((t) => JSON.stringify(t))
        .join(
          ', ',
        )}: the body is likely not the shape the app reads (a parse or type error), so the screen shows its empty or error state. ${mocked ? 'The mocked body is the case’s own (app.mock): give it the fields the app reads.' : 'Compare the body with what the app expects.'}`,
    });
  } else if (complaints.length && out.length === 0)
    out.push({
      rule: 'app-logged',
      message: `the app logged ${complaints
        .slice(-2)
        .map((t) => JSON.stringify(t))
        .join(', ')} while this ran`,
    });

  // For a failed lookup or a case's step, a command that failed earlier says something only about this screen (one an
  // optional step tried on the way is no reason), and only when it is not the failure itself restated (the wait that
  // timed out for the same target). A bare `why` after a command names the last one that failed, wherever it was.
  const sinceScreen = screenSince(e.trace);
  const failedFor = [e.target?.route, e.target?.text, e.target?.testId].filter((s): s is string => !!s);
  const lastCommand = e.trace
    ?.slice()
    .reverse()
    .find(
      (t) =>
        t.kind === 'command' &&
        t.error &&
        !OWN_PROBES.has(t.method) &&
        (sinceScreen === undefined || (failedFor.length === 0 && !e.inCase) || t.t >= sinceScreen) &&
        !failedFor.some((s) => t.error!.includes(s)) &&
        !e.skipped?.some((s) => t.error!.includes(s)),
    );
  if (lastCommand && lastCommand.kind === 'command' && out.length === 0)
    out.push({ rule: 'last-error', message: `the last command that failed was ${lastCommand.method}: ${lastCommand.error}` });

  // Said only when nothing else is: that the data came is worth knowing, and no reason by itself.
  const came = done.filter((r) => r.status !== undefined && r.status >= 200 && r.status < 400);
  if (out.length === 0 && target && missing && came.length && e.inFlight === 0)
    out.push({
      rule: 'requests-ok',
      message: `${target} is not on screen, though the screen's requests answered (${came
        .slice(-3)
        .map(describeRequest)
        .join(
          ', ',
        )}${came.length > 3 ? `, ${came.length - 3} more` : ''}): the data came, so look at what the screen made of it (an empty list, a body of another shape than the app reads, a filter, a wording).${came.some((r) => r.mocked) ? ' A mocked body is the case’s own (app.mock): check it has the fields the app reads.' : ''}`,
    });

  out.push(...asides);
  // Said whatever else is found, but for a text the app's source no longer holds: every request reasoning above rests
  // on requests it may not see, and a renamed text owes nothing to requests.
  if (e.nativeHttp && !out.some((f) => f.rule === 'no-requests' || f.rule === 'text-absent' || f.rule === 'renamed'))
    out.push({ rule: 'native-http', message: `${e.nativeHttp}; what is said of requests here covers only those` });
  // A text no file of the app holds is the likeliest reason of all: said first, whatever else came up.
  const absent = out.filter((f) => f.rule === 'text-absent');
  return absent.length ? [...absent, ...out.filter((f) => f.rule !== 'text-absent')] : out;
};

export const describeWhy = (findings: Finding[]): string =>
  findings.length
    ? findings.map((f) => `  • ${f.message}`).join('\n')
    : '  (nothing in the evidence explains it: the screen, requests and trace look ordinary)';
