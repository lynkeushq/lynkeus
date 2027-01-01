import { spawn } from 'node:child_process';

import type { BackendConfig, LynkeusConfig } from '../config.js';

/** The backend a CI job brings up: its own, else the project's. */
export const ciBackend = (config: LynkeusConfig): BackendConfig | undefined => config.ci?.backend ?? config.backend;

const answers = async (url: string): Promise<boolean> => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
};

const run = (command: string, cwd: string, signal?: AbortSignal): Promise<{ code: number; said: string }> =>
  new Promise((resolve) => {
    // Its output is kept for a failure and never inherited: over MCP, stdout is the protocol's.
    const child = spawn('/bin/sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let said = '';
    const keep = (chunk: Buffer) => {
      said = (said + chunk.toString()).slice(-2000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (error) => resolve({ code: 1, said: error.message }));
    child.on('exit', (code) => resolve({ code: code ?? 1, said }));
  });

/**
 * Brings the project's backend up when `backend.ready` does not answer, with `backend.up`, and waits for it. Nothing
 * is started when it answers already, or when the project names no `ready` address to tell by. It is left up: the
 * person goes on using the app. Answers what it did for the run to say, or why the backend did not come.
 */
export const ensureBackend = async (
  config: LynkeusConfig,
  cwd: string,
  o: { log?: (line: string) => void; signal?: AbortSignal; every?: number } = {},
): Promise<{ started?: string } | { failed: string }> => {
  const backend = config.backend;
  if (!backend?.up || !backend.ready) return {};
  if (await answers(backend.ready)) return {};
  o.log?.(`the backend does not answer at ${backend.ready}: starting it with \`${backend.up}\` (backend.up)`);
  const up = await run(backend.up, cwd, o.signal);
  const last = up.said.trim().split('\n').slice(-3).join(' | ');
  if (up.code !== 0) return { failed: `the backend did not come up: \`${backend.up}\` (backend.up) exited ${up.code}${last ? `: ${last}` : ''}` };
  const until = Date.now() + (backend.timeoutMs ?? 300_000);
  while (Date.now() < until && !o.signal?.aborted) {
    if (await answers(backend.ready)) {
      const stop = backend.down ? `; stop it with \`${backend.down}\` (backend.down)` : '';
      return { started: `started the backend with \`${backend.up}\` and left it up${stop}` };
    }
    await new Promise((r) => setTimeout(r, o.every ?? 1000));
  }
  return { failed: `the backend was started with \`${backend.up}\` (backend.up) and ${backend.ready} (backend.ready) never answered` };
};
