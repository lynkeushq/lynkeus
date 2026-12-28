/** JSON-RPC-shaped messages over a WebSocket the app opens towards the driver; docs/PROTOCOL.md has the prose. */
import type { NotificationEmit } from './notifications.js';

export const PROTOCOL_VERSION = 2;

export type Frame = { x: number; y: number; w: number; h: number };

export type ElementKind = 'button' | 'input' | 'text' | 'scroll' | 'switch' | 'image' | 'view';

/** Why an element is in the tree but not presented: structural, so a device and a host without layout agree. */
export type HiddenReason =
  /** Hidden from assistive technology, so it is not presented to anyone. */
  | 'a11y'
  /** `pointerEvents: 'none'` on it or an ancestor: no touch can reach it. */
  | 'inert'
  /** Outside the subtree that declared itself modal. */
  | 'behind-modal'
  /** Outside the last full-window layer the app mounted at its root. */
  | 'behind-overlay';

export type Element = {
  /** Position in tree order: later elements draw on top of earlier ones. */
  i: number;
  kind: ElementKind;
  frame: Frame;
  enabled: boolean;
  depth: number;
  testId?: string;
  /** Rendered text for `text` elements, or the label of a button/input. */
  text?: string;
  accessibilityLabel?: string;
  /** Masked (`•`) when the field is a secure entry. */
  value?: string;
  placeholder?: string;
  /** The size its text is set in, in points, and whether it is bold: what makes text "large" when its contrast is judged. */
  font?: { size: number; bold?: boolean };
  focused?: boolean;
  /** Index of the nearest listed ancestor, when there is one. */
  parent?: number;
  /** React native tag of the host view. */
  tag?: number;
  /** A touch at its centre would not reach it: something is on top. */
  covered?: boolean;
  /** When covered, the `i` of the listed element a touch at its centre reaches instead (a transparent pressable, an overlay). */
  coveredBy?: number;
  /** Where a touch reaches it when its centre does not (a floating label drawn over a field's middle): presses go there. */
  touchAt?: { x: number; y: number };
  /** Not presented at all, and why. A hidden element is not on screen. */
  hidden?: HiddenReason;
  /** Its rect lies outside the window: on screen only after scrolling. */
  offscreen?: boolean;
  /** A control's own text, each piece with its frame (a card's name next to its balance), when the control holds more than one. Not elements: `see` and `find` still match the control's `text`. */
  texts?: { text: string; frame: Frame }[];
  /**
   * A control that flips a setting rather than going somewhere: its role is switch, checkbox, radio or togglebutton,
   * or it has a checked state. What it changes often persists in the app.
   */
  toggle?: boolean;
  /**
   * The nearest container around it that scrolls sideways, and where it stands: a pager (tabs swiped sideways, one
   * page at a time) or a horizontal list (a carousel). A vertical scroll is not started on it, and a pager is never
   * swiped to reach a target: that changes the page.
   */
  across?: { frame: Frame; pager: boolean };
  /** Words of a view the app's React tree did not draw (a system alert, a native SDK's sheet), listed after the app's own: see `Screen.system`. */
  system?: boolean;
};

export type Screen = {
  route?: string;
  params?: unknown;
  /** Route names from the root navigator down to the focused screen. */
  path: string[];
  elements: Element[];
  /** React commits since the agent started; a change means the UI re-rendered. */
  commit: number;
  /** Requests in flight, plus whatever the app's `busy` command reports. */
  busy: boolean;
  window: { w: number; h: number };
  /** The layer on top, when the app is presenting one over its screen. */
  presenting?: { i: number; modal: boolean; testId?: string };
  /**
   * A view the app's React tree did not draw is in front of the app over this frame: a system alert or prompt, a
   * native SDK's sheet. Its words are the `system` elements; there are none when another process draws it (iOS's
   * Save Password prompt), and then no touch from inside the app reaches it.
   */
  system?: { frame: Frame };
  /**
   * React Native's LogBox is up in a development build: its full-screen inspector (a render error, an uncaught
   * exception, a broken bundle) or its notification bar at the bottom (console.error, console.warn). The log it shows
   * first, and how many it holds: the message is often a real bug in the app.
   */
  logbox?: LogBoxShown;
  /**
   * The last system sheet the app opened (the share sheet, an iOS action sheet) and when, by the app's clock: the OS
   * draws it over the app on a device; a host draws none, and the app's screen stays in front there.
   */
  sheet?: { kind: string; at: number };
  /** Milliseconds spent building this snapshot inside the app. */
  costMs: number;
};

export type LogBoxEntry = { level: 'warn' | 'error' | 'fatal' | 'syntax'; message: string };
export type LogBoxShown = LogBoxEntry & { shown: 'inspector' | 'notification'; logs: number };

/** Where to look for a target: the element this names, then each container up from it, nearest first. */
export type Scope = { testId: string; nth?: number } | { text: string; nth?: number };
export type Target =
  { testId: string; nth?: number; within?: Scope } | { text: string; nth?: number; within?: Scope } | { i: number } | { x: number; y: number };

export type PressOptions = {
  /** Finger-down time; a long press is ~600. Default 50. */
  holdMs?: number;
  /** `js` calls the element's onPress directly: no touch, no gesture, no animation wait. Needs a testId and an enabled, uncovered control. */
  mode?: 'native' | 'js';
};

export type SwipeParams = {
  direction?: 'up' | 'down' | 'left' | 'right';
  /** Swipe on an element (a slider, a sheet handle), from the edge the drag moves away from, rather than across the window. */
  target?: Target;
  /** How far to move, in points; default 60% of the window's extent that way. */
  distance?: number;
  from?: { x: number; y: number };
  to?: { x: number; y: number };
  durationMs?: number;
};

export type WaitForParams = {
  route?: string;
  target?: Target;
  /** Satisfied by whichever of these shows up first. */
  anyOf?: Target[];
  gone?: boolean;
  /** Require the target's enabled state, rather than only its presence (with `gone`, wait for that state to disappear). */
  enabled?: boolean;
  /** Swipe the nearest scrolling container towards the target until it is in the window. */
  scroll?: boolean;
  timeoutMs?: number;
  /**
   * A trace mark (`trace().last`): a `route` the app reached after it counts as arrived, even if the app has
   * already left it. A screen that closes itself (a success screen) can come and go while a step's frame settles.
   */
  since?: number;
};

export type TraceEvent = { seq: number; t: number } & (
  | { kind: 'route'; route?: string; path: string[] }
  /**
   * `mocked`: answered (or lost) by a rule the driver set (`netmock`, a case's `app.mock`), not by the server.
   * `patched`: answered by the server, its JSON changed by a patch the driver set (`netpatch`, `app.mock` with `patch`).
   */
  | { kind: 'request'; method: string; url: string; status?: number; ms?: number; error?: string; mocked?: boolean; patched?: boolean }
  | { kind: 'store'; store: string; changed: Record<string, { from: unknown; to: unknown }> }
  /** Something the app told its analytics, through `qa.event`. */
  | { kind: 'event'; name: string; props?: Record<string, unknown>; route?: string }
  /** `target` and `direction`: what a swipe was given, so a recording drafts it as the step it was. */
  | { kind: 'command'; method: string; ms: number; error?: string; target?: Target; direction?: 'up' | 'down' | 'left' | 'right' }
  /** The host broke a runaway render loop: `renders` updates in `windowMs`. */
  | { kind: 'stall'; renders: number; windowMs: number; component?: string }
  /** A finger on the screen (device builds mounted with `auto()`), resolved to the element under it. */
  /** `moved`: how far the finger went from where it came down, in points: a drag that scrolled, past a few. */
  | { kind: 'touch'; x: number; y: number; testId?: string; text?: string; route?: string; moved?: number }
  /** Something threw where nothing caught it, and the screen may be gone. */
  | { kind: 'crash'; message: string; stack?: string; route?: string }
);

/** One side of a request: its headers and body, sensitive values replaced by `…`, a long body cut. */
export type Exchange = { headers?: Record<string, string>; body?: string; truncated?: boolean };

export type RequestRecord = {
  id: number;
  method: string;
  url: string;
  status?: number;
  startedAt: number;
  ms?: number;
  error?: string;
  /** Answered (or lost) by a rule the driver set (`netmock`, a case's `app.mock`), not by the server. */
  mocked?: boolean;
  /** Answered by the server, its JSON body changed by a patch the driver set (`netpatch`, `app.mock` with `patch`). */
  patched?: boolean;
  /** Sent by a native HTTP client, seen through this module method (`APIClient.get`), not through fetch. */
  via?: string;
  /** Only while a driver asked for bodies (`networkBodies`). */
  request?: Exchange;
  response?: Exchange;
};

/** Every method the core answers. Apps add their own through `qa.register`. */
export type CoreMethods = {
  ping: {
    params: undefined;
    result: { pong: true; native: boolean; commands: string[]; js?: JsAge };
  };
  screen: { params: undefined; result: Screen };
  find: { params: Target; result: Element | null };
  press: {
    params: Target & PressOptions;
    /**
     * `opened`: a URL the press made the app hand the OS (`Linking.openURL`), which puts the browser or another app in
     * front. `moved`: right after the tap the target stood elsewhere, no longer under the finger (content above it was
     * still loading): the press may have landed on what was there before. `commit`: the app's commit count just before
     * the tap, so a render after it is the press's own and one before it (an earlier step's, arriving late) is not.
     */
    result: {
      x: number;
      y: number;
      element?: Element;
      mode: 'native' | 'js';
      opened?: string;
      /** A system sheet the press opened (`the system share sheet`), which only a device draws. */
      sheet?: string;
      /** When the touch went out, by the app's clock: a sheet the app opened after it (`Screen.sheet`) came from it or later. */
      at?: number;
      moved?: { from: Frame; to: Frame };
      /** Touches the app never heard, because a view that scrolled by itself took them; the press was sent again after each, three times at most. */
      taken?: number;
      commit?: number;
    };
  };
  type: {
    params: { text: string; target?: Target; clear?: boolean; paste?: boolean; submit?: boolean };
    result: { typed: string; element?: Element };
  };
  swipe: {
    params: SwipeParams;
    result: { from: { x: number; y: number }; to: { x: number; y: number } };
  };
  navigate: {
    params: { name: string; params?: object };
    result: { route: string };
  };
  /** `closed`: what it closed (an open drawer or menu) instead of popping the route. */
  back: { params: undefined; result: { route?: string; closed?: string } };
  waitFor: {
    params: WaitForParams;
    result: { route?: string; matched?: Target; waitedMs: number /** The route was reached after `since` and left again. */; passed?: boolean };
  };
  idle: {
    /** `after`: a commit count from before the awaited change; quiet only counts once the app has committed past it. */
    params: { quietMs?: number; timeoutMs?: number; after?: number } | undefined;
    result: { commit: number; idle: boolean };
  };
  deepLink: { params: { url: string }; result: { opened: string } };
  /**
   * A push notification the person opened while the app runs: each event raised where its library listens. Answers
   * the libraries that had a listener, and the link opened when there was one.
   */
  notificationOpen: {
    params: { emits: NotificationEmit[]; url?: string };
    result: { delivered: string[]; opened?: string };
  };
  requests: {
    params: { since?: number } | undefined;
    result: { inFlight: number; held?: number; requests: RequestRecord[] };
  };
  trace: {
    params: { since?: number } | undefined;
    /** `now`: the app's clock as it answered, which the events' `t` are on. */
    result: { last: number; events: TraceEvent[]; now?: number };
  };
  dismissKeyboard: { params: undefined; result: boolean };
  /** Several calls in one round trip, in order; stops at the first error. */
  batch: {
    params: { calls: { method: string; params?: unknown }[] };
    result: { results: unknown[] };
  };
};

export type Request = { id: number; method: string; params?: unknown };
/**
 * `method` repeats the request's, so a driver can refuse a reply that answers another request instead of passing a step
 * with it. Agents before 0.7.7 leave it out.
 */
export type Response = { id: number; method?: string } & ({ result: unknown } | { error: { message: string; code?: string } });

export type HelloEvent = {
  event: 'hello';
  protocolVersion: number;
  /** The lynkeus-agent release in the app; absent from agents before it was sent. */
  agentVersion?: string;
  platform: 'ios' | 'android' | string;
  native: boolean;
  /**
   * What drives the app: `fabric` on a device or FastSim, `headless` in the headless host. A `fabric` app that says
   * `native: false` runs on a device in a build without the agent's native module. Absent from older agents.
   */
  backend?: string;
  commands: string[];
  route?: string;
  app?: Record<string, unknown>;
  /** The app's own bundle id (iOS) or application id (Android), so the driver can bring it back or relaunch it without being told; absent from older agents and from hosts that have none. */
  appId?: string;
  /** The device's locale as the app's JavaScript sees it (a BCP 47 tag); absent from agents before it was sent. */
  locale?: string;
  /** The app's half of the handshake: a fresh nonce, and HMAC-SHA256 under the token of `lynkeus/app/<session>/<driver nonce>/<app nonce>`. */
  nonce?: string;
  proof?: string;
  /** React Native's AppState when the app said hello (`active`, `background`, `inactive`); absent from older agents. */
  appState?: string;
  /** How old the JavaScript the app runs is, so a driver can tell it from source changed since; absent from older agents. */
  js?: JsAge;
  /** How often the agent sends a `heartbeat` while it runs a command; absent from agents that send none. */
  heartbeatMs?: number;
};
/**
 * The age of the JavaScript an app runs, in ms before the message that carries it (ages, not instants, so a device
 * clock that differs from the computer's does not matter): `loadedMs` since the bundle loaded, `refreshedMs` since a
 * Fast Refresh last applied an edit, absent when none has.
 */
export type JsAge = { loadedMs: number; refreshedMs?: number };
export type NavigationEvent = { event: 'navigation'; route?: string };
/**
 * The app's AppState changed. A phone suspends an app in the background without closing its socket, so without this
 * the driver only sees calls that never come back.
 */
export type AppStateEvent = { event: 'appstate'; state: string };
/**
 * Sent every `heartbeatMs` while the agent runs a command (`running` of them): its JavaScript thread is free and the
 * command is still waiting on something. A call with no heartbeat for its whole timeout found that thread blocked.
 */
export type HeartbeatEvent = { event: 'heartbeat'; running: number };
/**
 * The driver's first message. `session` is random per driver process, so the app can tell a reconnect (whose resent
 * requests it may have answered) from a new driver reusing request ids; `nonce` is fresh per connection.
 * The handshake proves the token both ways without either side sending it: the driver sends `auth`, the app answers
 * `hello` with its proof, and only a driver that checked it sends `verified` with its own proof
 * (HMAC-SHA256 under the token of `lynkeus/driver/<session>/<driver nonce>/<app nonce>`). The app serves no request
 * before a `verified` that checks out, and the driver sends none before a `hello` that does.
 */
export type AuthEvent = { event: 'auth'; session: string; nonce?: string };
export type VerifiedEvent = { event: 'verified'; proof?: string };
export type AgentEvent = HelloEvent | NavigationEvent | AppStateEvent | HeartbeatEvent;

export * from './run.js';
export * from './fixtures.js';
export * from './notifications.js';
