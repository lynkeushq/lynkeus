/**
 * In-app browsers the app opened (SFSafariViewController, an auth session, expo-web-browser): Lynkeus FastSim draws
 * none, and says so on its host's stderr, `fastsim: browser opened <url>`. A case checks one with
 * `app.see: { browser: "example.com" }`, read from that log since the case began.
 */
import fs from 'node:fs';

const OPENED = /fastsim: browser opened (\S+)/g;

/** Where the log is now: what a case reads from on, so a browser an earlier case opened is not this one's. */
export const logMark = (file: string | undefined): number => {
  if (!file) return 0;
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
};

/** What the log holds from `mark` on, the whole of it when it was begun again since (shorter than the mark); undefined when unreadable. */
export const logSince = (file: string | undefined, mark = 0): string | undefined => {
  if (!file) return undefined;
  try {
    const size = fs.statSync(file).size;
    // A host started for this case writes a log of its own: shorter than the mark means it began again.
    const from = size < mark ? 0 : mark;
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(size - from);
      fs.readSync(fd, buffer, 0, buffer.length, from);
      return buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

/** The URLs the log says browsers opened at, from `mark` on (from the start when the log was begun again since). */
export const browsersOpened = (file: string | undefined, mark = 0): string[] => [...(logSince(file, mark) ?? '').matchAll(OPENED)].map((m) => m[1]!);

/** Whether a browser opened at `url` is the one a case names: part of the URL, case aside (`example.com`, `/login`). */
export const isBrowser = (url: string, wanted: string): boolean => wanted.length > 0 && url.toLowerCase().includes(wanted.toLowerCase());
