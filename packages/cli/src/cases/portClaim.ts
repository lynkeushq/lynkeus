import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

// The runs of this process by port (and by the apps of it they drive, when they share it), described: an MCP server or
// a session runs case_run calls side by side in one process, so the pid in a claim file cannot tell them apart.
const ours = new Map<string, string>();
// How many runs of this process hold each port's claim file.
const files = new Map<number, number>();

// The ports freePorts gave out and when: a run claims its own only once its bundles are ready, and another run started
// meanwhile in this process (two case_run calls side by side) must not be given the same ones.
const given = new Map<number, number>();
const GIVEN_FOR_MS = 10 * 60_000;

const claimKey = (port: number, share?: string) => (share ? `${port}:${share}` : String(port));

/**
 * Where runs claim their ports: the machine's temporary folder, shared by every Lynkeus on it. LYNKEUS_LOCK_DIR moves
 * it, so processes that must not meet real runs (unit tests, a sandbox) keep their claims apart.
 */
export const lockDir = (): string => process.env.LYNKEUS_LOCK_DIR || os.tmpdir();

/** Where free driver ports are picked from at the lowest: LYNKEUS_PICK_PORTS_FROM keeps them off real runs' ports. */
const pickFrom = (after: number): number => Math.max(after + 1, Number(process.env.LYNKEUS_PICK_PORTS_FROM) || 0);

/**
 * A run lets go of its driver port between cases, and the app dials whichever driver is listening: two runs
 * on one port take turns at the app, and each reports steps the other drove. A run claims its ports for as
 * long as it lasts; what it answers is the release, or why another run holds one. `run` describes this run, for
 * the refusal another run of this process gets. `share` names the apps of the port this run drives when runs of this
 * process share it (the iOS Simulator's app and the emulator's, each on its own connection): those of other apps do
 * not keep it out, a run that drives any app there does.
 */
export const claimPorts = (ports: number[], dir = lockDir(), run = 'a case run', share?: string): { release: () => void } | { refused: string } => {
  const holder = (port: number) =>
    share ? (ours.get(claimKey(port)) ?? ours.get(claimKey(port, share))) : [...ours].find(([key]) => key === String(port) || key.startsWith(`${port}:`))?.[1];
  const busy = ports.find((port) => holder(port) !== undefined);
  if (busy !== undefined)
    return {
      refused: `port ${busy} is driving the app for another case run of this Lynkeus, still going: ${holder(busy)}. Wait for it (case status), or stop it (case stop; case_stop over MCP), then run again`,
    };
  // From here the claim itself keeps other runs off them, and its release gives them back.
  for (const port of ports) given.delete(port);
  const held: { port: number; file: string }[] = [];
  const mine: string[] = [];
  const release = () => {
    for (const key of mine.splice(0)) ours.delete(key);
    for (const { port, file } of held.splice(0)) {
      const users = (files.get(port) ?? 1) - 1;
      if (users > 0) {
        files.set(port, users);
        continue;
      }
      files.delete(port);
      try {
        if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.unlinkSync(file);
      } catch {
        // Already gone.
      }
    }
  };
  for (const port of ports) {
    const file = path.join(dir, `lynkeus-port-${port}.pid`);
    // Another run of this process sharing the port holds the file already.
    if ((files.get(port) ?? 0) > 0) {
      files.set(port, files.get(port)! + 1);
      held.push({ port, file });
      mine.push(claimKey(port, share));
      ours.set(claimKey(port, share), run);
      continue;
    }
    for (;;) {
      try {
        fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
        files.set(port, 1);
        held.push({ port, file });
        mine.push(claimKey(port, share));
        ours.set(claimKey(port, share), run);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const owner = Number(fs.readFileSync(file, 'utf8').trim());
      if (Number.isInteger(owner) && owner > 0 && owner !== process.pid && alive(owner)) {
        release();
        return {
          refused: `port ${port} is held by another lynkeus case run (pid ${owner}), which is probably still going: stop it, or give this run other --ports`,
        };
      }
      // Left by a run that ended without letting go.
      fs.rmSync(file, { force: true });
    }
  }
  return { release };
};

const free = (port: number, host: string): Promise<boolean> =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });

/** The ones of `ports` some process listens on already. */
export const listenedPorts = async (ports: number[], host = '127.0.0.1'): Promise<number[]> => {
  const taken: number[] = [];
  for (const port of ports) if (!(await free(port, host))) taken.push(port);
  return taken;
};

/**
 * `count` driver ports nobody listens on or claims, counted up from just past `after`: the port an attached app
 * dials is left to it, or its app would attach to a case's host instead.
 */
export const freePorts = async (count: number, after: number, dir = lockDir(), host = '127.0.0.1'): Promise<number[]> => {
  const found: number[] = [];
  for (let port = pickFrom(after); found.length < count && port < 65_536; port++) {
    if (fs.existsSync(path.join(dir, `lynkeus-port-${port}.pid`))) continue;
    if (Date.now() - (given.get(port) ?? Number.NEGATIVE_INFINITY) < GIVEN_FOR_MS) continue;
    given.set(port, Date.now());
    if (await free(port, host)) found.push(port);
    else given.delete(port);
  }
  return found;
};
