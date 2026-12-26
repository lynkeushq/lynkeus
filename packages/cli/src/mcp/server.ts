import { createRequire } from 'node:module';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import type { FlagSpec } from '../args.js';
import { type ProgressEvent, RunState, statusLine } from '../cases/progress.js';
import type { Session } from '../cli.js';
import { type Command, commands, overMcp } from '../registry.js';
import { execute, fromLane } from '../runtime.js';
import { notePrinted } from '../knowledge/whyNoise.js';
import { TARGET_HELP } from '../targets.js';

const text = (body: string) => ({ content: [{ type: 'text' as const, text: body }] });

type Property = { type: string; items?: { type: string }; enum?: string[]; description: string };

const propertyFor = (f: FlagSpec, mcpDefault?: number | string | boolean): Property => {
  const fallback = mcpDefault ?? f.default;
  return {
    type: f.type === 'list' ? 'array' : f.type,
    ...(f.type === 'list' ? { items: { type: 'string' } } : {}),
    description: f.help + (fallback !== undefined ? ` (default ${fallback})` : ''),
  };
};

const describe = (c: Command) => {
  const details = c.mcpDetails ?? c.details;
  return details ? `${c.summary}\n\n${details}` : c.summary;
};

const identifier = (name: string) => name.replace(/[^a-z0-9]+/gi, '_');

type Progress = { progress: number; total?: number; message?: string };

const MARK: Record<string, string> = { passed: '✅', failed: '❌', skipped: '⏭️', unsupported: '🚫' };
const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const clipStep = (step: string) => {
  const text = step.trim();
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
};

/**
 * What one event of a run says in the client's progress line, headed by its lane on a run on several targets: a case
 * starting (its attempt, the lane's count), each step starting and ending (`step N/M`, its text, the time), a case
 * ending (result, duration, the lane's count). It shows in the client and never in the model's context.
 */
export const progressLine = () => {
  const totals = new Map<string, number>();
  const done = new Map<string, number>();
  const cases = new Map<string, { attempt: number; startedAt: number }>();
  const laneOf = (lane: string | undefined) => lane ?? '';
  const head = (lane: string | undefined) => (lane ? `[${lane}] ` : '');
  // Beside its lane the id carries it too (`login (fastsim:ios)`); the head already says it.
  const bare = (id: string, lane: string | undefined) => (lane && id.endsWith(` (${lane})`) ? id.slice(0, -lane.length - 3) : id);
  const count = (lane: string | undefined) => `${done.get(laneOf(lane)) ?? 0}/${totals.get(laneOf(lane)) ?? '?'} done`;
  return (e: ProgressEvent): string | undefined => {
    switch (e.type) {
      case 'run-start': {
        for (const c of e.cases) totals.set(laneOf(c.lane), (totals.get(laneOf(c.lane)) ?? 0) + 1);
        const lanes = [...totals.keys()].filter(Boolean);
        return `▶ ${e.total} case(s)${lanes.length ? ` on ${lanes.join(', ')}` : ''}, ${e.jobs} at a time`;
      }
      case 'report':
        return `report: ${e.url}`;
      case 'case-start': {
        cases.set(`${e.lane}\0${e.id}`, { attempt: e.attempt, startedAt: Date.parse(e.at) });
        return `${head(e.lane)}▶ ${bare(e.id, e.lane)}${e.attempt > 1 ? ` (attempt ${e.attempt})` : ''} · ${count(e.lane)}`;
      }
      case 'step': {
        const c = cases.get(`${e.lane}\0${e.id}`);
        const where = `${head(e.lane)}${bare(e.id, e.lane)}${c && c.attempt > 1 ? ` (attempt ${c.attempt})` : ''} · step ${e.index + 1}/${e.steps}`;
        if (e.status === undefined) return `${where} ${clipStep(e.step)}${c ? ` · +${seconds(Date.parse(e.at) - c.startedAt)}` : ''}`;
        return `${where} ${MARK[e.status] ?? e.status} ${clipStep(e.step)} · ${seconds(e.ms ?? 0)}`;
      }
      case 'case-end': {
        if (!e.retrying) done.set(laneOf(e.lane), (done.get(laneOf(e.lane)) ?? 0) + 1);
        return `${head(e.lane)}${MARK[e.result] ?? ''} ${bare(e.id, e.lane)} ${e.result} in ${seconds(e.ms)}${e.retrying ? ', retrying once' : ''} · ${count(e.lane)}`;
      }
      case 'run-end':
        return `■ ${e.passed} passed, ${e.failed} failed${e.unsupported ? `, ${e.unsupported} unsupported` : ''} in ${seconds(e.ms)}${e.stopped ? ` (stopped: ${e.stopped})` : ''}`;
    }
  };
};

/**
 * A run's events as MCP progress notifications, for a client that asked with a progress token: one for every event
 * (each case's start and end, each step's start and end), with `progressLine`'s text as the message. The value is the
 * cases done plus how far the running ones are through their steps, out of the cases in the run; it only ever grows,
 * as MCP asks, a hair at a time when an event does not move it. `beat` says the run's live line again, so a step that
 * runs long still shows the run is alive (false before the run started).
 */
export const progressNotifier = (send: (params: Progress) => void) => {
  const state = new RunState();
  const line = progressLine();
  let last = -1;
  let started = false;
  const post = (message: string) => {
    const s = state.status();
    const partial = s.running.reduce((sum, r) => sum + (r.step ? (r.step.index + 1) / Math.max(1, r.steps) : 0), 0);
    const reached = Math.round((s.done + Math.min(partial, s.running.length * 0.99)) * 100) / 100;
    last = reached > last ? reached : Math.round((Math.max(last, 0) + 0.001) * 1000) / 1000;
    send({ progress: last, ...(s.total ? { total: s.total } : {}), message });
  };
  const notify = (event: ProgressEvent) => {
    state.apply(event);
    if (event.type === 'run-start') started = true;
    const message = line(event);
    if (message) post(message);
  };
  const beat = (): boolean => {
    if (!started) return false;
    post(statusLine(state.status()));
    return true;
  };
  return Object.assign(notify, { beat });
};

/**
 * A job's lines as MCP progress notifications: no total to count against, so the value counts the lines, and only
 * grows. `beat` repeats the last line with how long the job has run.
 */
export const jobNotifier = (send: (params: { progress: number; message: string }) => void, startedAt = Date.now()) => {
  let n = 0;
  let said: string | undefined;
  const notify = (message: string) => {
    said = message;
    send({ progress: ++n, message });
  };
  const beat = (name: string) => send({ progress: ++n, message: `${said ?? name}: still running, ${Math.round((Date.now() - startedAt) / 1000)} s in` });
  return Object.assign(notify, { beat });
};

/** MCP wants each notification of a call to carry a larger value than the one before, whoever sends it. */
export const growing = (send: (params: Progress) => void) => {
  let last = -Infinity;
  return (params: Progress) => {
    const progress = params.progress > last ? params.progress : Math.round((last + 0.001) * 1000) / 1000;
    last = progress;
    send({ ...params, progress });
  };
};

// Some clients give up on a call that says nothing for a long while: a long command says it is alive at least this often.
export const HEARTBEAT_MS = 20_000;

// Written by hand: a schema library adds fields to every tool that a model pays for on every turn.
export const schemaFor = (c: Command) => {
  const properties: Record<string, Property> = {};
  const required: string[] = [];
  for (const p of c.positionals ?? []) {
    const key = identifier(p.name);
    properties[key] = p.rest
      ? { type: 'array', items: { type: 'string' }, description: p.help }
      : { type: 'string', ...(p.choices ? { enum: p.choices } : {}), description: p.help };
    if (p.required) required.push(key);
  }
  for (const [name, f] of Object.entries(c.flags ?? {})) if (!c.mcpOmit?.includes(name)) properties[identifier(name)] = propertyFor(f, c.mcpDefaults?.[name]);
  if (c.mcpJson) properties.json = { type: 'boolean', description: 'answer the whole result as JSON (the lists in full) instead of the text' };
  return { type: 'object' as const, properties, ...(required.length ? { required } : {}) };
};

/**
 * A tool's arguments as a case step spells them, read as the tool's own: `timeoutMs` for `timeout`, `target` (or a
 * `testId`) for the target the tool calls `what`. A model that writes cases calls the tools with the step's words.
 */
export const stepSpelling = (c: Command, given: Record<string, unknown>): Record<string, unknown> => {
  const known = Object.keys(schemaFor(c).properties);
  const input = { ...given };
  if ('timeoutMs' in input && !known.includes('timeoutMs') && known.includes('timeout') && !('timeout' in input)) {
    input.timeout = input.timeoutMs;
    delete input.timeoutMs;
  }
  const first = c.positionals?.[0] ? identifier(c.positionals[0].name) : undefined;
  if (first && first !== 'target' && c.positionals![0]!.help.includes('#testId') && !(first in input)) {
    if (typeof input.target === 'string' && !known.includes('target')) {
      input[first] = input.target;
      delete input.target;
    } else if (typeof input.testId === 'string' && !known.includes('testId')) {
      input[first] = `#${input.testId}`;
      delete input.testId;
    }
  }
  return input;
};

/** Back to an argv, so the same runtime serves both surfaces. */
export const argvFor = (c: Command, given: Record<string, unknown>): string[] => {
  const defaults = Object.entries(c.mcpDefaults ?? {}).map(([name, value]) => [identifier(name), value]);
  const input: Record<string, unknown> = { ...Object.fromEntries(defaults), ...given };
  const av = c.name.split(' ');
  for (const p of c.positionals ?? []) {
    const v = input[identifier(p.name)];
    if (v === undefined) continue;
    if (Array.isArray(v)) av.push(...v.map(String));
    else av.push(String(v));
  }
  for (const [name, f] of Object.entries(c.flags ?? {})) {
    const v = input[identifier(name)];
    if (v === undefined) continue;
    if (f.type === 'boolean') {
      if (v) av.push(`--${name}`);
    } else if (f.type === 'list') for (const item of v as string[]) av.push(`--${name}`, item);
    else av.push(`--${name}`, String(v));
  }
  return av;
};

// What a model is told once, when it connects: the order things are done in, so "set Lynkeus up" and "write me
// a test for this" need nothing more from the person asking.
export const INSTRUCTIONS = `Lynkeus drives a React Native app (bare or Expo) by what is on its screen, through lynkeus-agent inside it, and runs cases: markdown files of readable steps.

Prefer the one-call jobs to driving builds and devices through your shell: setup connects an app from scratch (init, device, Metro, development build, launch, attach, status; safe to re-run), case_run with on: targets and brief runs a suite on the project's targets, evidence runs it with frames, film and report.html. Each answers a few lines and keeps its logs in files: open one only when pointed at it. If your client can run a task in a separate context, give it the one-call jobs and keep only their summaries. In a project you do not know, call status first. With no device: headless_init, headless_doctor, then case_run with host (the backend must be local: apiUrl in lynkeus.config.json).

To write cases, spend tokens in this order and stop as soon as you know enough:
1. case_coverage: the app's screens, which no case reaches yet and, when coverage is low, the cheapest to cover next.
2. case_new with the screen: a draft with the way there (an existing case's steps when one reaches it), the backend setup to pick from and the checks left to write. Keep the way it offers; steps several cases open with belong in a macro (case_coverage names it). On the screen already, case_here drafts from what is shown; map_plan answers the way between two screens; map_show lists the testIDs of several screens and where each leads.
3. No known way to the screen: crawl from the nearest one.
4. Only then drive the app (press, type, wait; press with settle: true answers with the settled screen) and call screen to fill what the draft could not know. Prefer testIDs (#id) over texts. Read the app's source only for what these cannot tell.
Each turn reads the conversation again: send independent calls in one turn, and write and run an area's cases together.
5. Write the case as a markdown file in the cases folder (case_init writes it once, with a README.md of the format) and run it with case_run. A failed step returns its error and screen; why explains it. To see a screen mid-case, add an app.dump step, not a failing check. Fix the case or report the app's bug, never weaken the check.
6. A case is done when one case_run with on: targets passes it on the project's targets (cases.targets in lynkeus.config.json; a case's own targets: frontmatter overrides them). Run nowhere else. If the project declares none, ask the person which targets matter (status proposes a value). Write it where it is cheapest among them.
Asked to cover an app, repeat case_coverage and write cases until only screens needing data or backend state you cannot produce remain (guide coverage: how to produce it); name those. Named flows are a start, not the end. smoke checks every screen opens in one run; record start/stop turns a flow you drive into a case.

After changing the app's code, or to review a branch: case_impact with base lists the cases the changes reach; run those and fix what broke.

Lynkeus boots only a device the project names (setup says when it does) and never closes one: when done, shut down the Simulators and emulators you or setup booted (xcrun simctl shutdown <udid>, adb -s <serial> emu kill), never one that was already running.

Test reports (lynkeus.io) are optional: reports with action setup writes the config and an empty key file, and the person pastes the key there; status says whether it works. Never ask for that key, read it or print it (.lynkeus/reports.env).

A native module or value the app reads that nobody provides is answered empty (headless) or guessed (FastSim), and each run lists it: tell the person; when that changes what the app shows, giving it a real answer in cases.nativeMocks is their decision.

React Native's LogBox over the app (a development build) is named in the failure with the error it shows: that error is the app's own, so tell the person. "logbox": "dismiss" in lynkeus.config.json keeps it off the screen; its errors are still reported.

Lynkeus FastSim is optional and enabled by Lynkeus for specific organizations: use it only when the person asks or their organization already has it. When the service refuses (not enabled for the organization, no key), tell the person what it said (to ask for FastSim, they write to admin@lynkeus.io) and carry on with headless or a device; never retry with other credentials.

Asked what Lynkeus can do, answer from guide capabilities. Everything else is in the guide tool too: a topic lists its sections, topic and section answer one. Read a section when the task reaches it. Topics: capabilities, cases (format, text matching, steps, app commands, macros, on: blocks, interruptions, mocks, app.relaunch), coverage, targets (cases.targets, on: targets, headless, FastSim, jobs), evidence (out, film, report.html, sharing, reading a failure), ci, determinism, troubleshooting. Clients that load Agent Skills have the same text as the Lynkeus skill.`;

export const serve = async (session: Session, options: { full?: boolean } = {}) => {
  const { version } = createRequire(import.meta.url)('../../package.json') as { version: string };
  const server = new Server({ name: 'lynkeus', version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  const served = commands().filter((c) => overMcp(c, !!options.full));
  const byName = new Map(served.map((c) => [identifier(c.name), c]));
  // So a model reading the app's screens knows their language before it starts guessing.
  const { config } = session.ctx;
  const locale = config.language || config.locale ? JSON.stringify({ language: config.language, ...config.locale }, null, 2) : undefined;

  // The grammar of a target is spelled where a model meets it first; after that it is a word.
  let spelled = false;
  const once = (help: string) => {
    if (!help.includes(TARGET_HELP)) return help;
    const out = spelled ? help.replace(TARGET_HELP, 'target') : help;
    spelled = true;
    return out;
  };
  const tools = served.map((c) => {
    const schema = schemaFor(c);
    for (const property of Object.values(schema.properties)) property.description = once(property.description);
    return { name: identifier(c.name), description: describe(c), inputSchema: schema };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      ...(locale
        ? [
            {
              name: 'app_locale',
              description: 'The language and region this app is built for, as its own configuration declares them.',
              inputSchema: { type: 'object' as const, properties: {} },
            },
          ]
        : []),
      ...tools,
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    if (request.params.name === 'app_locale' && locale) return text(locale);
    const c = byName.get(request.params.name);
    if (!c) return { ...text(`✗ no tool ${request.params.name}`), isError: true };
    const input = stepSpelling(c, (request.params.arguments ?? {}) as Record<string, unknown>);
    // An argument the tool does not take is dropped by argvFor; a run would then go on without it (every case
    // instead of the one named), so it is refused, with what the tool does take.
    const known = Object.keys(schemaFor(c).properties);
    const unknown = Object.keys(input).filter((key) => !known.includes(key));
    if (unknown.length)
      return { ...text(`✗ ${request.params.name} takes no ${unknown.join(', ')}; it takes ${known.join(', ') || 'no arguments'}`), isError: true };
    // A client that passed a progress token hears how a long command (a case run) goes while it runs.
    const token = request.params._meta?.progressToken;
    // A client that cancels the call (notifications/cancelled) stops a long command with it: a case run ends its
    // case, stops its hosts and lets go of its port instead of running on unseen.
    const send = growing((params) => {
      void extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token!, ...params } }).catch(() => undefined);
    });
    const progress = token === undefined ? undefined : progressNotifier(send);
    const notify = token === undefined ? undefined : jobNotifier(send);
    const ctx = { ...session.ctx, signal: extra.signal, ...(progress && notify ? { progress, notify } : {}) };
    // Between a run's events (a step that waits a long time) and a job's lines (a build), the call still says it is alive.
    const heartbeat = progress && notify ? setInterval(() => progress.beat() || notify.beat(c.name), HEARTBEAT_MS) : undefined;
    heartbeat?.unref();
    const r = await execute(argvFor(c, input), ctx).finally(() => clearInterval(heartbeat));
    // Several apps can be attached at once (a Simulator's, an emulator's, a FastSim host's): an answer about the app says whose.
    const lane = r.lane ?? (c.needs === 'app' ? ctx.lane?.() : undefined);
    // The app it drives changed since the last answer, or another app on the port is turned away: said once.
    const note = c.needs === 'app' && !r.lane ? ctx.appNote?.() : undefined;
    const noted = (said: string) => (note ? `(${note})\n${said}` : said);
    const structured = c.mcpJson && input.json === true && r.json !== undefined;
    const answer = r.error
      ? `✗ ${fromLane(lane, noted(r.error))}${r.why ? `\n\nwhy:\n${r.why}` : ''}`
      : structured
        ? JSON.stringify(r.json, null, 2)
        : fromLane(lane, noted(r.text || (r.json !== undefined ? JSON.stringify(r.json, null, 2) : 'ok')));
    notePrinted(answer);
    if (r.error) return { ...text(answer), isError: true };
    const body = text(answer);
    // A command that ended with a non-zero code (a failed case, a server that does not keep the contract) is
    // reported as such, with everything it said, so a model does not read it as success.
    return r.code === 0 ? body : { ...body, isError: true };
  });
  // The client going away ends the server: the session holds the driver's port open, and a server left behind
  // keeps the next one (or a case run) from binding it.
  const transport = new StdioServerTransport();
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void session
      .stop()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.stdin.once('end', stop);
  process.stdin.once('close', stop);
  transport.onclose = stop;
  await server.connect(transport);
};
