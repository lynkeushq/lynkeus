/**
 * Fixtures are how a case prepares and reads the backend, and lynkeus knows
 * nothing about them: a project declares one long-lived command and lynkeus
 * speaks JSON lines to it. One line in per step —
 *
 *   {"command": "create_user", "params": {"plan": "pro"}, "env": {"PLAN": "pro"}}
 *
 * — and one line out, the step's answer: any JSON object, `"ok": false` and an
 * `error` when it failed. `params` is the step as written; `env` is the same
 * flattened to upper-case strings, for a server that hands them to a script.
 * A step of a case also says which (`"case": "<case id>"`): one connection
 * serves case after case, and a server that derives values from what it was
 * asked before can start each case afresh, as a connection opened per case would.
 * Every request also carries `"request": "lk-<n>"`: a server that repeats it in its answer lets lynkeus tell an answer
 * to another request apart. Without it answers are paired by order, so a connection that let one go by is not used again.
 *
 * Before the first case lynkeus asks what the server can do —
 *
 *   {"command": "lynkeus.describe", "params": {}, "env": {}}
 *
 * — and a server that knows answers `{"commands": ["create_user", …]}`, each entry a name or a description
 * (`FixtureCommand` in lynkeus-protocol: summary, params, example). The contract is docs/FIXTURES.md. With
 * that, a case naming a fixture nobody answers is refused before anything
 * runs. A server that answers `"ok": false`, as one written before this did,
 * is taken to describe nothing, and its cases run unchecked. A server that is
 * running but cannot serve (its database is down) adds `"down": "<why>"`, and
 * no case starts: every one would fail at its first fixture.
 *
 * A connection that makes cases' setups ahead of time (`case prepare`) says so
 * first, with `lynkeus.ahead`, so a server may give its work a lower priority
 * than the cases running meanwhile. A server that does not know it is free to
 * answer anything.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

import type { FixtureCatalogEntry, FixtureCommand } from 'lynkeus-protocol';

export type FixturesConfig = { command: string; cwd?: string; env?: Record<string, string>; timeoutMs?: number };

export type Answer = Record<string, unknown>;

/** The one command that is lynkeus's own and not the project's. */
export const DESCRIBE = 'lynkeus.describe';

/** What the server answers: the names, with each command's description where it gave one. */
export type Description = { commands: string[]; details: FixtureCommand[]; down?: string; protocol?: number };

/** A command as a catalog or `commands` wrote it, params as one-line descriptions made `FixtureParam`s; undefined if it is no command. */
const commandOf = (c: unknown): FixtureCommand | undefined => {
  if (typeof c === 'string') return c ? { name: c } : undefined;
  if (!c || typeof c !== 'object') return undefined;
  const entry = c as FixtureCatalogEntry;
  if (typeof entry.name !== 'string' || !entry.name) return undefined;
  const params = entry.params && typeof entry.params === 'object' ? entry.params : undefined;
  const produces = Array.isArray(entry.produces) ? entry.produces.filter((p): p is string => typeof p === 'string' && !!p) : undefined;
  return {
    ...entry,
    ...(params
      ? { params: Object.fromEntries(Object.entries(params).map(([k, p]) => [k, typeof p === 'string' ? { summary: p } : (p ?? {})])) }
      : { params: undefined }),
    ...(produces ? { produces } : { produces: undefined }),
  };
};

/**
 * A description as the server sent it made one shape: `commands` (names, descriptions or both), each described by its
 * `catalog` entry when there is one, and catalog entries `commands` did not name added. Anything else is no description.
 */
export const readDescription = (answer: Record<string, unknown> | undefined): Description | undefined => {
  const list = answer?.commands;
  if (!Array.isArray(list)) return undefined;
  const details: FixtureCommand[] = [];
  for (const c of list) {
    const command = commandOf(c);
    if (!command) return undefined;
    details.push(command);
  }
  const catalog = Array.isArray(answer?.catalog) ? answer.catalog.map(commandOf).filter((c): c is FixtureCommand => !!c) : [];
  for (const entry of catalog) {
    const at = details.findIndex((d) => d.name === entry.name);
    if (at === -1) details.push(entry);
    else details[at] = { ...details[at], ...entry };
  }
  const clean = details.map((d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) as FixtureCommand);
  const down = typeof answer?.down === 'string' && answer.down ? answer.down : undefined;
  const protocol = typeof answer?.protocol === 'number' ? answer.protocol : undefined;
  return { commands: clean.map((d) => d.name), details: clean, ...(down ? { down } : {}), ...(protocol !== undefined ? { protocol } : {}) };
};

/** lynkeus's second own command: this connection works ahead of the cases. */
export const AHEAD = 'lynkeus.ahead';

const envOf = (params: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase(), typeof v === 'object' ? JSON.stringify(v) : String(v)]),
  );

const describedFile = (root: string) => path.join(root, '.lynkeus', 'fixtures-described.json');

/** What the server last said it answers, and how long ago; undefined when it never did for this command. */
export const lastDescription = (root: string, command: string): { at: number; description: Description } | undefined => {
  try {
    const kept = JSON.parse(fs.readFileSync(describedFile(root), 'utf8')) as { at: number; command: string; description: Description };
    return kept.command === command ? { at: kept.at, description: kept.description } : undefined;
  } catch {
    return undefined;
  }
};

const REQUEST = 'lk-';

/** Whether a line repeats the `request` of another request than this one; one that repeats none is taken by its order. */
const isForAnother = (line: string, request: string): boolean => {
  if (!line.includes(REQUEST)) return false;
  try {
    const said = (JSON.parse(line) as Answer).request;
    return typeof said === 'string' && said.startsWith(REQUEST) && said !== request;
  } catch {
    return false;
  }
};

/** A fixture that failed without saying why. */
class Blank extends Error {}

/** What the server was sent, for its refusal: a param Lynkeus filled in (the latest user) is not in the step to be read. */
const askedWith = (params: Record<string, unknown>, implied: string[]): string => {
  const said = Object.entries(params).map(([k, v]) => `${k} ${JSON.stringify(v)}${implied.includes(k) ? ' (the latest, added by cases.refs)' : ''}`);
  const text = said.join(', ');
  return said.length ? ` (asked with ${text.length > 300 ? `${text.slice(0, 299)}…` : text})` : '';
};
export class Fixtures {
  #config: FixturesConfig;
  #root: string;
  #child: ChildProcessWithoutNullStreams | null = null;
  #asked = 0;
  // One request at a time: answers carry no name of their own unless the server repeats `request`.
  #last: Promise<unknown> = Promise.resolve();
  #waiting: ((line: string | null) => void) | null = null;
  #stderr = '';
  // Ends in a row without one answer. A command that cannot start (a wrong path, a backend that is not
  // there) would otherwise be started again for every case, and each case would wait out its own start.
  #silentEnds = 0;
  #broken: string | null = null;

  constructor(config: FixturesConfig, root: string) {
    this.#config = config;
    this.#root = root;
  }

  #start(): ChildProcessWithoutNullStreams {
    if (this.#child) return this.#child;
    const child = spawn(this.#config.command, {
      shell: true,
      // Its own process group, so closing takes the shell and what it started.
      detached: true,
      cwd: path.resolve(this.#root, this.#config.cwd ?? '.'),
      env: { ...process.env, ...this.#config.env },
    });
    // Writing to a command that already ended fails here; its close says so to whoever waits.
    child.stdin.on('error', () => undefined);
    child.stderr.on('data', (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString()).slice(-4000);
    });
    const reader = readline.createInterface({ input: child.stdout });
    reader.on('line', (line) => {
      if (this.#child !== child || !line.trim().startsWith('{')) return;
      this.#silentEnds = 0;
      // A line nobody waits for answers no request: kept, it would be taken for the answer to the next one.
      this.#waiting?.(line);
    });
    child.on('close', () => {
      if (this.#child !== child) return;
      this.#silentEnds += 1;
      this.#child = null;
      this.#waiting?.(null);
      this.#waiting = null;
    });
    this.#child = child;
    return child;
  }

  /**
   * `implied`: the params Lynkeus added that the step did not name (the latest user, by `cases.refs`). An answer that
   * failed without saying why (`"ok": false` with no error, or one that ends before its reason, as `no output from
   * create_user: `) is the server's, not a lost connection: under load a command can die before it prints. Asked once
   * more, and `retried` hears how that went.
   * `longestMs` caps the wait below `timeoutMs`, for an answer the case can do without.
   */
  async call(
    command: string,
    params: Record<string, unknown>,
    caseId?: string,
    implied: string[] = [],
    retried?: (note: string) => void,
    longestMs = Number.POSITIVE_INFINITY,
  ): Promise<Answer> {
    try {
      return await this.#call(command, params, caseId, implied, longestMs);
    } catch (error) {
      if (!(error instanceof Blank) || !retried) throw error;
      const again = await this.#call(command, params, caseId, implied, longestMs).catch((second: unknown) => second as Error);
      const said = `${command} failed without a reason the first time (${error.message}): the fixtures server answered, so it was neither slow nor gone, and its command most likely died before it printed (a machine under load); it was asked once more`;
      if (again instanceof Error) {
        retried(`${said}, and failed again`);
        throw again;
      }
      retried(`${said}, and answered`);
      return again;
    }
  }

  #call(command: string, params: Record<string, unknown>, caseId: string | undefined, implied: string[], longestMs: number): Promise<Answer> {
    const answer = this.#last.then(() => this.#ask(command, params, caseId, implied, longestMs));
    this.#last = answer.catch(() => undefined);
    return answer;
  }

  async #ask(command: string, params: Record<string, unknown>, caseId: string | undefined, implied: string[], longestMs: number): Promise<Answer> {
    if (this.#broken) throw new Error(`${command}: ${this.#broken}`);
    const child = this.#start();
    this.#asked += 1;
    const request = `${REQUEST}${this.#asked}`;
    child.stdin.write(
      `${JSON.stringify({ command, params, env: envOf(params), request, ...(caseId ? { case: caseId } : {}), ...(implied.length ? { implied } : {}) })}\n`,
    );
    const timeoutMs = Math.min(this.#config.timeoutMs ?? 120_000, longestMs);
    const line = await new Promise<string | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting = null;
        // The late answer would reach the next request as its own, and so would every one after it.
        this.close();
        reject(
          new Error(
            `${command}: the fixtures command did not answer within ${timeoutMs} ms (cases.fixtures.timeoutMs); the next fixture asks on a new connection, so a late answer is never taken for another step's`,
          ),
        );
      }, timeoutMs);
      this.#waiting = (said) => {
        if (said !== null && isForAnother(said, request)) return;
        this.#waiting = null;
        clearTimeout(timer);
        resolve(said);
      };
    });
    if (line === null) {
      const ended = `the fixtures command ended${this.#stderr ? `: ${this.#stderr.trim().split('\n').slice(-3).join(' · ')}` : ''}`;
      if (this.#silentEnds >= 2) this.#broken = `${ended} (it ended twice without answering, so it is not started again in this run)`;
      throw new Error(`${command}: ${ended}`);
    }
    const answer = JSON.parse(line) as Answer;
    if (answer.ok === false) {
      const why = String(answer.error ?? answer.message ?? '').trim();
      if (!why || why.endsWith(':')) throw new Blank(`${command}: ${why || 'ok=false, with no error'}`);
      throw new Error(`${command}: ${why}${askedWith(params, implied)}`);
    }
    return answer;
  }

  /** What the server says it answers, or nothing when it does not say. */
  async describe(): Promise<Description | undefined> {
    const d = readDescription(await this.call(DESCRIBE, {}).catch(() => undefined));
    // Kept for `fixtures describe`: a server that boots a backend's framework takes longer to start than an MCP
    // client waits, and what it answers changes only with its code.
    if (d && !d.down)
      try {
        fs.mkdirSync(path.dirname(describedFile(this.#root)), { recursive: true });
        fs.writeFileSync(describedFile(this.#root), JSON.stringify({ at: Date.now(), command: this.#config.command, description: d }));
      } catch {}
    return d;
  }

  /** Says this connection works ahead of the cases being run. Whatever the server answers, it goes on. */
  async ahead(): Promise<void> {
    await this.call(AHEAD, {}).catch(() => undefined);
  }

  close(): void {
    const child = this.#child;
    this.#child = null;
    if (!child) return;
    this.#waiting?.(null);
    child.stdin.end();
    try {
      if (child.pid) process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}
