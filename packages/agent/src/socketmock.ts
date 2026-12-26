// `socketmock`: messages a WebSocket brings the app are held, dropped or changed before the app reads them (`lynkeus
// mock --socket`, a case's `app.mock` with `socket`). Here on every host, as patches are: the app's own WebSocket is
// the one place every host has. What the app sends is left alone.
import { patchText } from './netpatch';
import type { PatchRule } from './netpatch';
import { addDefault } from './registry';

type SocketRule = {
  /** A part of the socket's URL, or `^regex`. */
  socket: string;
  /** A part of the message's text, or `^regex`; every message without it. */
  message?: string;
  does: 'hold' | 'drop' | 'patch';
  times?: number;
  /** Messages the rule matched. */
  hits: number;
  /** Messages that came on a socket it names, matched or not. */
  arrived: number;
  patch?: PatchRule['patch'];
  remove?: string[];
  patched?: number;
  unchanged?: string;
};
type HeldMessage = { socket: string; text?: string; since: number; go: () => void };
type AnySocket = { url?: string; readyState?: number };
type Emitting = AnySocket & { emit: (type: string, ...args: unknown[]) => boolean };
type Dispatching = AnySocket & { dispatchEvent: (event: { type: string; data?: unknown }) => boolean };

const CLOSED = 3;

let rules: SocketRule[] = [];
let held: HeldMessage[] = [];
// Words of the routes a case mocks (`cashback_campaigns`), and the messages the app read that name one: a push that
// brings what a mocked answer left out undoes it, and nothing over HTTP shows it.
let watched = new Map<string, RegExp>();
let named: { word: string; socket: string; messages: number }[] = [];
const own = new WeakSet<object>();
const wrapped = new WeakSet<object>();

/** The agent's own link to the driver is no socket of the app's. */
export const leaveSocket = (socket: object): void => {
  own.add(socket);
};

const fits = (pattern: string, text: string) => (pattern.startsWith('^') ? new RegExp(pattern).test(text) : text.includes(pattern));
const names = (rule: Pick<SocketRule, 'socket' | 'message'>, url: string, text: string | undefined) =>
  fits(rule.socket, url) && (rule.message === undefined || (text !== undefined && fits(rule.message, text)));

const noteNamed = (url: string, text: string | undefined): void => {
  if (text === undefined) return;
  for (const [word, pattern] of watched) {
    if (!pattern.test(text)) continue;
    const socket = url.replace(/^\w+:\/\/[^/]*/, '').split('?')[0] || url;
    const seen = named.find((n) => n.word === word && n.socket === socket);
    if (seen) seen.messages += 1;
    else named.push({ word, socket, messages: 1 });
  }
};

/** Takes a message from the app or changes it; `deliver` gives it the text to read, or the message as it came. */
const receive = (socket: AnySocket, text: string | undefined, hand: (changed?: string) => boolean): boolean => {
  if ((rules.length === 0 && watched.size === 0) || own.has(socket)) return hand();
  const url = socket.url ?? '';
  const deliver = (changed?: string): boolean => {
    noteNamed(url, changed ?? text);
    return hand(changed);
  };
  for (const rule of rules) if (fits(rule.socket, url)) rule.arrived += 1;
  const ruleFor = (hold: boolean) => rules.find((r) => (r.does === 'hold') === hold && (r.times === undefined || r.hits < r.times) && names(r, url, text));
  const settle = (): boolean => {
    const rule = ruleFor(false);
    if (!rule) return deliver();
    rule.hits += 1;
    if (rule.does === 'drop') return true;
    if (text === undefined) {
      rule.unchanged = 'the message was binary';
      return deliver();
    }
    const change: PatchRule = { method: '*', path: '', patch: rule.patch ?? {}, remove: rule.remove, hits: 0, patched: 0 };
    const changed = patchText(change, text);
    if (changed === null) rule.unchanged = change.unchanged?.replace('the answer', 'the message');
    else rule.patched = (rule.patched ?? 0) + 1;
    return deliver(changed ?? undefined);
  };
  const gate = ruleFor(true);
  if (!gate) return settle();
  gate.hits += 1;
  held.push({
    socket: url,
    text,
    since: Date.now(),
    go: () => {
      if (socket.readyState !== CLOSED) settle();
    },
  });
  return true;
};

const release = (route?: Pick<SocketRule, 'socket' | 'message'>): number => {
  const released = held.filter((h) => !route || names(route, h.socket, h.text));
  held = held.filter((h) => !released.includes(h));
  for (const h of released) h.go();
  return released.length;
};

/** React Native's WebSocket hands its listeners and `onmessage` every message through `dispatchEvent`. */
const wrapDispatch = (target: Dispatching): void => {
  if (wrapped.has(target)) return;
  wrapped.add(target);
  const dispatch = target.dispatchEvent;
  target.dispatchEvent = function (this: Dispatching, event) {
    if (event?.type !== 'message') return dispatch.call(this, event);
    return receive(this, typeof event.data === 'string' ? event.data : undefined, (changed) => {
      if (changed !== undefined) Object.defineProperty(event, 'data', { value: changed, configurable: true, enumerable: true });
      return dispatch.call(this, event);
    });
  };
};

/** The same for one socket of Node's `ws`, which a host gives the app as its WebSocket and which emits its messages. */
export const mockSocketMessages = (socket: unknown): void => {
  const target = socket as Emitting;
  const emit = target.emit;
  if (typeof emit !== 'function') return;
  target.emit = function (this: Emitting, type, ...args) {
    if (type !== 'message') return emit.call(this, type, ...args);
    const [data, binary] = args;
    // `ws` 8 gives a text message as its bytes and says it is not binary; older ones give the string.
    const text = typeof data === 'string' ? data : binary === false ? String(data) : undefined;
    return receive(this, text, (changed) => {
      if (changed === undefined) return emit.call(this, type, ...args);
      const same = typeof data === 'string' ? changed : (data as { constructor: { from: (text: string) => unknown } }).constructor.from(changed);
      return emit.call(this, type, same, ...args.slice(1));
    });
  };
};

// Wrapped where the class sends, not where it is subclassed: a library that extended WebSocket shares its prototype.
const installOnGlobal = (): void => {
  let proto = (globalThis as { WebSocket?: { prototype?: object } }).WebSocket?.prototype;
  while (proto && 'send' in (Object.getPrototypeOf(proto) ?? {})) proto = Object.getPrototypeOf(proto) as object;
  if (proto && typeof (proto as Partial<Dispatching>).dispatchEvent === 'function') wrapDispatch(proto as Dispatching);
};

const objectOf = (value: unknown): PatchRule['patch'] => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('socketmock: patch is a JSON object, merged into the message');
  return value as PatchRule['patch'];
};

export const installSocketmock = (): void => {
  addDefault('socketmock', (params) => {
    const p = (params ?? {}) as Partial<SocketRule> & { action?: string };
    switch (p.action ?? 'add') {
      case 'add': {
        if (!p.socket) throw new Error('socketmock: add needs a socket (a part of its URL, or ^regex)');
        const does = p.does;
        if (does !== 'hold' && does !== 'drop' && does !== 'patch') throw new Error('socketmock: a rule does one of hold, drop, patch');
        installOnGlobal();
        rules.unshift({
          socket: p.socket,
          ...(p.message ? { message: p.message } : {}),
          does,
          times: p.times,
          hits: 0,
          arrived: 0,
          ...(does === 'patch' ? { patch: p.patch === undefined ? {} : objectOf(p.patch), remove: p.remove, patched: 0 } : {}),
        });
        return { sockets: rules.length };
      }
      case 'watch':
        installOnGlobal();
        for (const word of (p as { words?: string[] }).words ?? []) watched.set(word, new RegExp(`(?<![\\w-])${word.replace(/[^\w-]/g, '')}(?![\\w-])`));
        return { watched: watched.size };
      case 'release':
        return { released: release(p.socket ? { socket: p.socket, message: p.message } : undefined), held: held.length };
      case 'clear':
        rules = [];
        watched = new Map();
        named = [];
        release();
        return { sockets: 0 };
      case 'list':
        return { sockets: rules, named, heldMessages: held.map((h) => ({ socket: h.socket.split('?')[0], heldMs: Date.now() - h.since })) };
      default:
        throw new Error(`socketmock: "${p.action}" is not an action; add, watch, release, clear and list are`);
    }
  });
};
