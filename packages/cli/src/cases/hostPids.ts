import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Where a case run lists the hosts it started and that have not exited yet, by its progress file. */
export const hostsFileOf = (progressFile: string): string => `${progressFile}.hosts`;

/**
 * The hosts a case run started, kept in a file as they come and go. Each host is the leader of its own process
 * group, so a run that dies without stopping them (out of memory, killed) leaves them running with nothing to
 * stop them: whoever started that run (`lynkeus ci`) reads the file and stops what is left.
 */
export class HostPids {
  readonly #file: string | undefined;
  readonly #pids = new Set<number>();

  constructor(file: string | undefined) {
    this.#file = file;
    // A list left by an earlier run names processes long gone, whose pids may be someone else's by now.
    if (file) fs.rmSync(file, { force: true });
  }

  add(host: ChildProcess): void {
    const pid = host.pid;
    if (!pid) return;
    this.#pids.add(pid);
    this.#write();
    host.once('exit', () => {
      if (this.#pids.delete(pid)) this.#write();
    });
  }

  /** A host the run hands over to the person (`--leave-open`): no longer one to stop when the run is gone. */
  forget(host: ChildProcess): void {
    if (host.pid && this.#pids.delete(host.pid)) this.#write();
  }

  #write(): void {
    if (!this.#file) return;
    try {
      if (this.#pids.size === 0) fs.rmSync(this.#file, { force: true });
      else {
        fs.mkdirSync(path.dirname(this.#file), { recursive: true });
        fs.writeFileSync(this.#file, `${[...this.#pids].join('\n')}\n`);
      }
    } catch {
      // The run directory was removed under the run: there is nothing left to tell.
    }
  }
}

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const signalGroup = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pid, signal);
  } catch {
    // Gone meanwhile.
  }
};

/**
 * Stops the process groups of the hosts a case run listed in `file` and did not see exit: SIGTERM, then SIGKILL for
 * any still there after `graceMs`. Answers how many there were; the file is removed.
 */
export const stopLeftHosts = async (file: string, graceMs = 2000): Promise<number> => {
  let pids: number[];
  try {
    pids = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 1);
  } catch {
    return 0;
  }
  fs.rmSync(file, { force: true });
  const left = pids.filter(groupAlive);
  for (const pid of left) signalGroup(pid, 'SIGTERM');
  const until = Date.now() + graceMs;
  while (left.some(groupAlive) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  for (const pid of left.filter(groupAlive)) signalGroup(pid, 'SIGKILL');
  return left.length;
};

/** The app a case run left open for a person: its host's process group, the driver port it dials and the case it ended on. */
export type LeftOpen = { pid: number; port: number; case: string; at: string; log?: string; shot?: string };

const leftOpenFile = (root: string): string => path.join(root, '.lynkeus', 'left-open.json');
const portClaim = (dir: string, port: number): string => path.join(dir, `lynkeus-port-${port}.pid`);

const forgetLeftOpen = (root: string, left: LeftOpen, dir: string): void => {
  fs.rmSync(leftOpenFile(root), { force: true });
  fs.rmSync(path.join(root, '.lynkeus', 'left-open.stdin'), { force: true });
  try {
    // The claim is its own only while it still names it: a run may have taken the port since.
    if (fs.readFileSync(portClaim(dir, left.port), 'utf8').trim() === String(left.pid)) fs.rmSync(portClaim(dir, left.port), { force: true });
  } catch {
    // No claim left.
  }
};

/** The app left open in this project, while its host still runs; one that ended (its window closed) is forgotten. */
export const leftOpen = (root: string, dir: string): LeftOpen | undefined => {
  let left: LeftOpen;
  try {
    left = JSON.parse(fs.readFileSync(leftOpenFile(root), 'utf8')) as LeftOpen;
  } catch {
    return undefined;
  }
  if (!Number.isInteger(left.pid) || left.pid <= 1 || !Number.isInteger(left.port)) return undefined;
  if (groupAlive(left.pid)) return left;
  forgetLeftOpen(root, left, dir);
  return undefined;
};

/**
 * Notes the host a run leaves open, and claims its driver port in its name for as long as it runs: its app goes on
 * dialing that port, so a later run given the same one would be answered by this app instead of its own.
 */
export const keepLeftOpen = (root: string, left: LeftOpen, dir: string): void => {
  fs.mkdirSync(path.dirname(leftOpenFile(root)), { recursive: true });
  fs.writeFileSync(leftOpenFile(root), `${JSON.stringify(left, null, 2)}\n`);
  fs.writeFileSync(portClaim(dir, left.port), String(left.pid));
};

/** Closes the app left open in this project, if one is: its host's group is stopped and its port let go. */
export const closeLeftOpen = async (root: string, dir: string, graceMs = 2000): Promise<LeftOpen | undefined> => {
  const left = leftOpen(root, dir);
  if (!left) return undefined;
  signalGroup(left.pid, 'SIGTERM');
  const until = Date.now() + graceMs;
  while (groupAlive(left.pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  if (groupAlive(left.pid)) signalGroup(left.pid, 'SIGKILL');
  forgetLeftOpen(root, left, dir);
  return left;
};
