import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Runs started side by side (an MCP server's agents, two terminals) each plan their jobs as if the machine were theirs.
 * Every case on a host of its own takes one of the machine's places first, so all runs together keep to them. A place
 * is a file holding its process's id: one whose process is gone is taken over.
 */
const placesDir = () => path.join(os.tmpdir(), `lynkeus-hosts-${process.getuid?.() ?? 'user'}`);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const claim = (file: string): boolean => {
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  }
};

const abandoned = (file: string): boolean => {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8'));
    // Empty: its process is writing it now, unless it has been so for a while.
    return pid > 0 ? !alive(pid) : Date.now() - fs.statSync(file).mtimeMs > 5000;
  } catch {
    return false;
  }
};

/**
 * Waits for one of `most` places and returns how to leave it, with how long it waited; undefined when `signal` ends the
 * wait. A machine whose temporary folder cannot be written keeps no places: the case starts at once.
 */
export const takeHostPlace = async (
  most: number,
  o: { signal?: AbortSignal; dir?: string; everyMs?: number } = {},
): Promise<{ leave: () => void; waitedMs: number } | undefined> => {
  const dir = o.dir ?? placesDir();
  const from = Date.now();
  while (!o.signal?.aborted) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 0; i < most; i += 1) {
        const file = path.join(dir, String(i));
        if (abandoned(file)) fs.rmSync(file, { force: true });
        if (claim(file)) return { leave: () => fs.rmSync(file, { force: true }), waitedMs: Date.now() - from };
      }
    } catch {
      return { leave: () => undefined, waitedMs: 0 };
    }
    await new Promise((resolve) => setTimeout(resolve, o.everyMs ?? 100));
  }
  return undefined;
};
