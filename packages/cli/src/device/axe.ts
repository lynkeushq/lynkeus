/**
 * Pressing a button of a prompt the OS draws over an app on the iOS Simulator (a permission request), which no tree
 * the agent reads holds. AXe (github.com/cameroncooke/AXe, GPL-3.0) reads the Simulator's whole accessibility tree,
 * SpringBoard's alerts included, and taps through its HID: Lynkeus runs the person's own `axe` when it is on PATH,
 * and ships nothing of it. Trial run 35 answered the notifications prompt with `axe tap --label Permitir`.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const AXE_INSTALL = 'brew install cameroncooke/axe/axe';

/** The `axe` executable on PATH; undefined when there is none. */
export const findAxe = (pathVariable = process.env.PATH ?? ''): string | undefined => {
  for (const dir of pathVariable.split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, 'axe');
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {}
  }
  return undefined;
};

/** Taps the element of the Simulator `udid` labeled `label`, with the person's `axe`; why it could not, when it could not. */
export const axeTap = (axe: string, label: string, udid: string, timeoutMs = 15_000): Promise<{ ok: true } | { ok: false; why: string }> =>
  new Promise((resolve) => {
    execFile(axe, ['tap', '--label', label, '--udid', udid], { timeout: timeoutMs, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) return resolve({ ok: true });
      const said = `${stderr}\n${stdout}`
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean);
      resolve({ ok: false, why: said ?? error.message });
    });
  });
