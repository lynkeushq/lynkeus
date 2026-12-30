/**
 * A case drafted from what a person does in the app: the touches the agent traced, each resolved to a selector on the
 * screen it landed on, what was typed (read off the focused field), the screens it led to and the writes it sent. A
 * recording polls beside whatever else drives the app and holds nothing in the meantime.
 */
import type { Element, Screen, TraceEvent } from 'lynkeus-protocol';

import { pathOf } from '../knowledge/problems.js';
import { parseTarget } from '../targets.js';

export type RecorderDevice = {
  trace: (since?: number) => Promise<{ events: TraceEvent[]; last: number; now?: number }>;
  screen: () => Promise<Screen>;
  /** The app that said hello on the port: another one (an emulator's, once the Simulator's app went) is not recorded. */
  server?: { hello?: { platform?: string; appId?: string; app?: Record<string, unknown> } | null };
};

type Hello = NonNullable<NonNullable<RecorderDevice['server']>['hello']>;
const appOf = (hello: Hello | null | undefined): string | undefined =>
  hello ? `${hello.platform ?? ''} ${hello.appId ?? String(hello.app?.name ?? '')}`.trim() : undefined;

type Selector = { target: string; nth?: number };

export type Recorded =
  | { kind: 'press'; at: Selector; route?: string; scrolled?: boolean }
  | { kind: 'type'; at: Selector; text: string; secret: boolean; replaced: boolean }
  | { kind: 'unnamed'; x: number; y: number; route?: string; dragged?: boolean }
  /** A swipe the driver made of a named target (`swipe`, `app.swipe`), drafted as the step it was. */
  | { kind: 'swipe'; at: Selector; direction?: string }
  | { kind: 'route'; route: string }
  | { kind: 'request'; method: string; path: string }
  /** A view another process drew over the app (iOS's Save Password prompt), and how the recording got past it. */
  | { kind: 'system'; how: 'answered' | 'relaunched'; route?: string };

const WRITES = /^(POST|PUT|PATCH|DELETE)$/;

/** How far a finger may move, in points, and still have pressed: past it, the touch was a drag that scrolled. */
export const SLOP = 10;

/** A touch this long before `record start` returned still counts: the press that came right before it. */
const EARLY_MS = 1000;

const labelOf = (e: Element) => e.text ?? e.accessibilityLabel;

/** A text as a target: in quotes of its own only where bare it would read as an id, an index, a point or a match number. */
const textTarget = (text: string): string => {
  const read = parseTarget(text);
  return 'text' in read && read.text === text && read.nth === undefined ? text : JSON.stringify(text);
};

const shown = (screen: Screen | undefined): Element[] => (screen?.elements ?? []).filter((e) => !e.hidden || e.hidden === 'inert');

const inside = (e: Element, x: number, y: number) => x >= e.frame.x && x <= e.frame.x + e.frame.w && y >= e.frame.y && y <= e.frame.y + e.frame.h;

/** The selector for what a touch named: its testID, else its text, with which of several it was. */
export const selectorFor = (
  screen: Screen | undefined,
  touch: { testId?: string; text?: string; x: number; y: number },
): { at?: Selector; element?: Element } => {
  const all = shown(screen);
  const same = touch.testId ? all.filter((e) => e.testId === touch.testId) : touch.text ? all.filter((e) => !e.testId && labelOf(e) === touch.text) : [];
  const target = touch.testId ? `#${touch.testId}` : touch.text ? textTarget(touch.text) : undefined;
  if (!target) return {};
  // What an open sheet covers is not what the touch reached, when one of the same name on the sheet is there too.
  const element = same.find((e) => !e.covered && inside(e, touch.x, touch.y)) ?? same.find((e) => inside(e, touch.x, touch.y)) ?? same[0];
  const nth = element && same.length > 1 ? same.indexOf(element) : undefined;
  return { at: { target, ...(nth !== undefined ? { nth } : {}) }, ...(element ? { element } : {}) };
};

const fieldKey = (route: string | undefined, e: Element) => `${route ?? ''}|${e.testId ?? e.placeholder ?? e.accessibilityLabel ?? e.i}`;

const fieldSelector = (e: Element): Selector => ({
  target: e.testId ? `#${e.testId}` : textTarget(e.accessibilityLabel ?? e.placeholder ?? ''),
});

export class Recorder {
  readonly recorded: Recorded[] = [];
  startRoute: string | undefined;
  last: Screen | undefined;
  touches = 0;
  #since = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #busy: Promise<void> = Promise.resolve();
  /** Values the fields had when first seen, and what each was typed to since. */
  #values = new Map<string, string>();
  #typed: { key: string; at: Selector; text: string; secret: boolean; replaced: boolean } | undefined;
  /** The press of a field, kept back until it is known whether something was typed into it. */
  #fieldPress: { key: string; press: Recorded } | undefined;
  #app: string | undefined;
  /** Drags recorded, with when: a swipe the driver made is its own step, and the drags it made are dropped for it. */
  #drags: { item: Recorded; t: number }[] = [];
  /** Which app took the port from the one recorded, when one did: nothing after that is in the draft. */
  switched: string | undefined;

  constructor(
    private readonly device: RecorderDevice,
    /**
     * Gets the app out from under a system view the recording found over it, as a case run does: answers a prompt with
     * words ("Not Now"), else relaunches the app. Undefined when it could not, and the recording says so.
     */
    private readonly pastSystemView?: (screen: Screen) => Promise<'answered' | 'relaunched' | undefined>,
  ) {}

  /** Why the recording cannot go on, when a system view covers the app and nothing got past it. */
  blocked: string | undefined;

  async start(intervalMs = 400): Promise<void> {
    const begun = Date.now();
    this.#app = appOf(this.device.server?.hello);
    const head = await this.device.trace();
    this.#since = head.last;
    this.last = await this.device.screen();
    this.startRoute = this.last.route;
    // A touch made while the start call ran, or just before it (the press that led here), is the recording's first:
    // the app's own clock says when, as it answered.
    if (head.now !== undefined) {
      const from = head.now - (Date.now() - begun) - EARLY_MS;
      const first = head.events.find((e) => e.kind === 'touch' && e.t >= from);
      if (first) {
        this.#since = first.seq - 1;
        if (first.kind === 'touch' && first.route) this.startRoute = first.route;
      }
    }
    this.#remember(this.last);
    if (intervalMs > 0) this.#timer = setInterval(() => void this.tick(), intervalMs);
  }

  /** One read of what happened since the last; reads do not pile up when one is slow. */
  tick(): Promise<void> {
    this.#busy = this.#busy.then(() => this.#read()).catch(() => undefined);
    return this.#busy;
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.tick();
    this.#flushTyped();
  }

  async #read(): Promise<void> {
    if (this.switched) return;
    // Two device apps share a port: when the recorded one went (relaunched), the other answered in its place, and its
    // touches and screens were stitched into the draft. A reconnect of the same app goes on.
    const now = appOf(this.device.server?.hello);
    if (now === undefined) return;
    if (this.#app !== undefined && now !== this.#app) {
      this.switched = now;
      return;
    }
    const fresh = await this.device.trace(this.#since);
    // The app started again: its trace counts from the beginning.
    if (fresh.last < this.#since) this.#since = 0;
    else this.#since = fresh.last;
    const before = this.last;
    const after = await this.device.screen().catch(() => before);
    // What was typed shows on the screen read now, if the field is still there, before any later touch moved on.
    if (before) this.#watchFields(before, after);
    for (const event of fresh.events) this.#event(event, before, after);
    // iOS raises its Save Password prompt over the app after a typed sign-in; no touch from Lynkeus reaches it, and the
    // recording stopped there. Past it the way a case run gets past it, and the draft says so.
    if (after?.system && this.pastSystemView) {
      const how = await this.pastSystemView(after).catch(() => undefined);
      if (how) {
        this.#flushTyped();
        this.recorded.push({ kind: 'system', how, ...(after.route ? { route: after.route } : {}) });
        this.blocked = undefined;
        return;
      }
      this.blocked = `a view the app did not draw covers it on ${after.route ?? 'this screen'}: answer it on the device (iOS's Save Password prompt: "Not Now"), and the recording goes on`;
    }
    this.last = after;
    if (after) this.#remember(after);
  }

  #remember(screen: Screen) {
    for (const e of shown(screen))
      if (e.kind === 'input' && !this.#values.has(fieldKey(screen.route, e))) this.#values.set(fieldKey(screen.route, e), e.value ?? '');
  }

  #watchFields(before: Screen, after: Screen | undefined) {
    if (!after || after.route !== before.route) return;
    for (const e of shown(after)) {
      if (e.kind !== 'input') continue;
      const key = fieldKey(after.route, e);
      const was = this.#values.get(key);
      const now = e.value ?? '';
      // Only the field the person is in: an app that clears or fills a field is not typing.
      const typing = e.focused === true || this.#fieldPress?.key === key || this.#typed?.key === key;
      if (was === undefined || was === now || !typing) continue;
      if (this.#typed && this.#typed.key !== key) this.#flushTyped();
      const replaced = this.#typed?.key === key ? this.#typed.replaced : was !== '';
      this.#typed = { key, at: fieldSelector(e), text: now, secret: /^•+$/.test(now), replaced };
      this.#values.set(key, now);
      if (this.#fieldPress?.key === key) this.#fieldPress = undefined;
    }
  }

  #flushTyped() {
    if (this.#typed) {
      const { key: _, ...typed } = this.#typed;
      this.recorded.push({ kind: 'type', ...typed });
    }
    this.#typed = undefined;
    if (this.#fieldPress) this.recorded.push(this.#fieldPress.press);
    this.#fieldPress = undefined;
  }

  #event(event: TraceEvent, before: Screen | undefined, after: Screen | undefined) {
    if (event.kind === 'touch') {
      this.touches += 1;
      // The screen read before may predate a sheet that opened since: what the touch named is looked for on the one after too.
      const early = selectorFor(before, event);
      const named = early.element || !after ? early : { ...early, ...selectorFor(after, event) };
      // An input with no testID or text of its own, only a placeholder or a label (Lynkeus's own `type` taps one):
      // the field the touch landed in, so what is typed there is its step, not a touch that hit nothing.
      const field = named.at || !before ? undefined : shown(before).find((e) => e.kind === 'input' && inside(e, event.x, event.y));
      const element = named.element ?? field;
      const at = named.at ?? (field && (field.testId ?? field.accessibilityLabel ?? field.placeholder) !== undefined ? fieldSelector(field) : undefined);
      const key = element?.kind === 'input' ? fieldKey(before?.route, element) : undefined;
      if (key && (this.#typed?.key === key || this.#fieldPress?.key === key)) return;
      this.#flushTyped();
      // The agent says how far the finger went (0.7.7 and later): a press unless it went past the slop. Before, the
      // control under the finger having moved between two reads stood for it, which a list updating also did.
      const dragged = event.moved !== undefined ? event.moved > SLOP : undefined;
      if (!at) {
        const item: Recorded = { kind: 'unnamed', x: event.x, y: event.y, ...(event.route ? { route: event.route } : {}), ...(dragged ? { dragged } : {}) };
        this.recorded.push(item);
        if (dragged) this.#drags.push({ item, t: event.t });
        return;
      }
      // The same one of several that look alike, before and after.
      const alike = (screen: Screen) => shown(screen).filter((e) => e.testId === element?.testId && labelOf(e) === labelOf(element!));
      const moved = element && before && after && after.route === before.route ? alike(after)[alike(before).indexOf(element)] : undefined;
      const scrolled = dragged ?? (!!moved && Math.abs(moved.frame.y - element!.frame.y) + Math.abs(moved.frame.x - element!.frame.x) > 24);
      const press: Recorded = { kind: 'press', at, ...(event.route ? { route: event.route } : {}), ...(scrolled ? { scrolled } : {}) };
      if (key && !scrolled) this.#fieldPress = { key, press };
      else this.recorded.push(press);
      if (scrolled) this.#drags.push({ item: press, t: event.t });
    } else if (event.kind === 'command' && event.method === 'swipe' && !event.error && event.target && !('x' in event.target) && !('i' in event.target)) {
      // The drags the swipe made on its way are not steps of their own.
      const started = event.t - event.ms - 300;
      const made = new Set(this.#drags.filter((d) => d.t >= started).map((d) => d.item));
      for (let i = this.recorded.length - 1; i >= 0; i--) if (made.has(this.recorded[i]!)) this.recorded.splice(i, 1);
      this.#drags = this.#drags.filter((d) => !made.has(d.item));
      this.#flushTyped();
      this.touches += 1;
      const at: Selector =
        'testId' in event.target
          ? { target: `#${event.target.testId}`, ...(event.target.nth !== undefined ? { nth: event.target.nth } : {}) }
          : { target: textTarget(event.target.text), ...(event.target.nth !== undefined ? { nth: event.target.nth } : {}) };
      this.recorded.push({ kind: 'swipe', at, ...(event.direction ? { direction: event.direction } : {}) });
    } else if (event.kind === 'route' && event.route) {
      this.#flushTyped();
      if (this.touches > 0) this.recorded.push({ kind: 'route', route: event.route });
    } else if (event.kind === 'request' && !event.mocked && WRITES.test(event.method) && (event.status ?? 0) >= 200 && (event.status ?? 0) < 300) {
      if (this.touches > 0) this.recorded.push({ kind: 'request', method: event.method, path: pathOf(event.url) });
    }
  }
}

const yaml = (s: string) => JSON.stringify(s);
const stepTarget = (at: Selector) => (at.target.startsWith('"') ? `'${at.target.replace(/'/g, "''")}'` : yaml(at.target));
// A bare capitalized word a check names is read as a route: quoted, it is the text it was.
const sight = (s: string) => (s.startsWith('#') || !/^[A-Z][\w.]*$/.test(s) ? yaml(s) : `'"${s.replace(/'/g, "''")}"'`);
const routeStep = (route: string) => (/^[A-Z][\w.]*$/.test(route) ? route : yaml(`route:${route}`));

/** The recorded actions as a case's steps, each with what it led to; unnamed and scrolled touches stay as comments. */
export const recordedSteps = (recorded: Recorded[]): string[] =>
  recorded.flatMap((r, i) => {
    if (r.kind === 'press') {
      const step = r.at.nth === undefined ? `  - app.press: ${stepTarget(r.at)}` : `  - app.press: { target: ${stepTarget(r.at)}, nth: ${r.at.nth} }`;
      return r.scrolled ? [`  # The list moved under this touch, so it was likely a scroll: delete it, or use app.swipe.`, `  #${step.slice(1)}`] : [step];
    }
    if (r.kind === 'type') {
      const clear = r.replaced ? ', clear: true' : '';
      return r.secret
        ? [`  # A masked field: put the value the case should type.`, `  - app.type: { target: ${stepTarget(r.at)}, text: "{{todo.value}}"${clear} }`]
        : [`  - app.type: { target: ${stepTarget(r.at)}, text: ${yaml(r.text)}${clear} }`];
    }
    if (r.kind === 'unnamed')
      return r.dragged
        ? [`  # A drag that ended at ${r.x},${r.y}${r.route ? ` on ${r.route}` : ''} (a scroll or a swipe): if the case needs it, app.swipe a target there.`]
        : [`  # A touch at ${r.x},${r.y}${r.route ? ` on ${r.route}` : ''} hit nothing with a testID or text: add a testID there, or drop it.`];
    if (r.kind === 'swipe') {
      const target = r.at.nth === undefined ? stepTarget(r.at) : `${stepTarget(r.at)}, nth: ${r.at.nth}`;
      return [`  - app.swipe: { target: ${target}${r.direction ? `, direction: ${r.direction}` : ''} }`];
    }
    if (r.kind === 'route') return recorded[i + 1]?.kind === 'route' ? [] : [`  - app.wait: ${routeStep(r.route)}`];
    if (r.kind === 'system')
      return r.how === 'answered'
        ? ['  # iOS\'s Save Password prompt came up here: a case run answers it "Not Now" by itself.']
        : [
            '  # iOS raised its Save Password prompt here, which no touch reaches: relaunched past it (the session is kept).',
            '  - on: ios',
            '    do:',
            '      - app.relaunch',
            ...(r.route ? [`      - app.wait: ${routeStep(r.route)}`] : []),
          ];
    return [`  - app.wait: { request: ${yaml(`${r.method} ${r.path}`)} }`];
  });

/** The case a recording drafts: the way to where it began, what was done, and checks of where it ended to keep or drop. */
export const recordedCase = (o: { id: string; title?: string; startRoute?: string; recorded: Recorded[]; end?: Screen; setup?: string[] }): string => {
  const sights = shown(o.end)
    .filter((e) => !e.covered && !e.system && e.kind !== 'input')
    .flatMap((e) => (e.testId ? [`#${e.testId}`] : e.text && e.text.trim().length > 1 && e.text.length <= 60 ? [e.text.trim()] : []));
  return [
    '---',
    `id: ${o.id}`,
    `title: ${yaml(o.title ?? '[What the person did]')}`,
    'description: >',
    '  [What this case proves, in a sentence or two.]',
    '---',
    ...(o.setup?.length ? ['setup:', ...o.setup, ''] : []),
    'steps:',
    ...(o.setup?.length || !o.startRoute ? [] : [`  # Recorded from ${o.startRoute}: add the setup that gets there.`]),
    ...recordedSteps(o.recorded),
    ...(sights.length
      ? [
          '  # On screen when the recording stopped: keep the checks the case is about.',
          ...[...new Set(sights)].slice(0, 3).map((s) => `  - app.see: ${sight(s)}`),
        ]
      : []),
    '',
    'expected: |',
    '  [What must be true when it ends, on screen and in the backend.]',
    '',
  ].join('\n');
};
