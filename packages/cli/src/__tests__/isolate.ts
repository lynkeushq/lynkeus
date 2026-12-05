/**
 * Loaded before every test file (`--import` in the test script): unit tests never meet a real Lynkeus run on this
 * machine. Port claims go to a folder of the test run's own, free ports are picked far from the ones real runs use, and
 * listening on a port a real driver, report server or Metro uses is an error instead of a collision.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const REAL_PORTS = new Set([8123, 8765, 8081]);

// The test runner loads this first and its test files inherit what it set: one folder and one range for the whole run.
if (!process.env.LYNKEUS_LOCK_DIR) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-test-locks-'));
  process.env.LYNKEUS_LOCK_DIR = dir;
  process.env.LYNKEUS_PICK_PORTS_FROM = String(40_000 + Math.floor(Math.random() * 10_000));
  // Nor the person's sign-in: a command that asks lynkeus.io with it (status asks whether FastSim is enabled) asks nothing.
  process.env.XDG_CONFIG_HOME ??= path.join(dir, 'config');
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
}

const portOf = (args: unknown[]): number | undefined => {
  const first = args[0];
  if (typeof first === 'number') return first;
  if (typeof first === 'string' && /^\d+$/.test(first)) return Number(first);
  if (first && typeof first === 'object' && 'port' in first) return Number((first as { port: unknown }).port);
  return undefined;
};

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
  const port = portOf(args);
  if (port !== undefined && REAL_PORTS.has(port))
    throw new Error(`a unit test listened on port ${port}, which a real Lynkeus run, report server or Metro may be using: take port 0 or freePorts()`);
  return (listen as (...a: unknown[]) => net.Server).apply(this, args);
} as typeof net.Server.prototype.listen;
