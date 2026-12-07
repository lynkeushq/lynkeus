import fs from 'node:fs';

import { nativeModuleOwner } from './nativeSpecs.js';

// Frames of Metro's module loader, which every error at module init passes through: they name nothing of the app's.
const LOADER_FRAMES = new Set(['anonymous', 'loadModuleImplementation', 'guardedLoadModule', 'metroRequire', 'global']);

/**
 * The fatal JavaScript error React Native's error handler logged (`[onJsError called]: ProcessedError { .message …
 * .stack … .isFatal 1 }`), as its message and the first frames that are not Metro's loader; undefined when none.
 * A library that throws at module init may leave nothing else in the log (no "has not been registered").
 */
export const fatalJsError = (said: string): string | undefined => {
  const fatal = /\.isFatal\s+(?:1|true)\b/.exec(said);
  // A host that prints the error before React Native's handler does (or without it): Hermes throws before the
  // runtime is ready, so nothing of the app runs after it.
  const early = /\[runtime not ready\]:\s*([^\n]+)/.exec(said)?.[1]?.trim();
  if (!fatal) return early ? early.slice(0, 300) : undefined;
  const start = said.lastIndexOf('ProcessedError {', fatal.index);
  if (start < 0) return undefined;
  const block = said.slice(start, fatal.index);
  const message = /\.message = "((?:[^"\\]|\\.)*)"/.exec(block)?.[1]?.replace(/^\[runtime not ready\]:\s*/, '');
  if (!message) return undefined;
  const frames: string[] = [];
  for (const [, name] of block.matchAll(/\.methodName = "([^"]*)"/g)) {
    if (!name || LOADER_FRAMES.has(name) || frames.at(-1) === name) continue;
    frames.push(name);
    if (frames.length === 3) break;
  }
  return `${message.slice(0, 300)}${frames.length ? ` (at ${frames.join(' ← ')})` : ''}`;
};

/**
 * A native call FastSim named as answering nothing (a config library's getConfig() at import), and how to answer it.
 * FastSim up to 2026.12.06 suggests `{ "value": … }` for it, which makes the method a value the app cannot call: that
 * suggestion is taken out of the line.
 */
export const unansweredCall = (said: string): { line: (text: string) => string; hint: string } => {
  const found = /\[FastSim: ([\w$]+)\.([\w$]+)\(\) answered nothing/.exec(said);
  const key = found ? `${found[1]}.${found[2]}` : '';
  // A FastSim that suggests the result form itself needs nothing added.
  if (!found || found[2] === 'getConstants' || said.includes(`"${key}": { "result"`)) return { line: (text) => text, hint: '' };
  return {
    line: (text) => text.replace(/: give its values in lynkeus\.config\.json's cases\.nativeMocks, e\.g\. "[\w$.<>]+": \{ "value": \.\.\. \}/, ''),
    hint: `; ${key}() is a call: answer it in cases.nativeMocks with "${key}": { "result": …, "sync": true } (without "sync" when it returns a Promise), not "value", which leaves nothing to call; a FastSim from 2026.12.06 on has that answer before the bundle's first module runs`,
  };
};

/**
 * Why the app left in the middle of a case, read off its host's log from `mark` on (a log begun again since is read
 * whole): the fatal JavaScript error it logged, and for a native module FastSim could not answer, what to give it in
 * cases.nativeMocks. Undefined when the log says no such thing.
 */
export const appCrashed = (log: string | undefined, root: string | undefined, mark = 0): string | undefined => {
  if (!log) return undefined;
  let said: string;
  try {
    const size = fs.statSync(log).size;
    const from = size < mark ? 0 : mark;
    const fd = fs.openSync(log, 'r');
    try {
      const buffer = Buffer.alloc(size - from);
      fs.readSync(fd, buffer, 0, buffer.length, from);
      said = buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
  const fatal = fatalJsError(said);
  const unanswered = /\[FastSim: ([\w$]+)\.([\w$]+)\(\) answered nothing[^\n]*/.exec(said);
  if (!fatal && !unanswered) return undefined;
  const call = unansweredCall(said);
  const constants = unanswered?.[2] === 'getConstants' ? unanswered[1] : undefined;
  const owner = constants && root ? nativeModuleOwner(root, constants) : undefined;
  const mock = constants
    ? `; FastSim had no constants for ${constants}${owner ? ` (${owner.pkg}'s native module, spec ${owner.spec})` : ''}: give them in cases.nativeMocks, as "${constants}.${owner?.constants[0] ?? 'NAME'}": { "value": … }`
    : unanswered
      ? `; ${call.line(unanswered[0].replace(/^\[FastSim: /, '').replace(/\]$/, '')).slice(0, 300)}${call.hint}`
      : '';
  const what = fatal ? `the app's JavaScript crashed: ${call.line(fatal)}` : 'FastSim could not answer a native call the app made';
  return `${what}${mock} (the host's log: ${log})`;
};
