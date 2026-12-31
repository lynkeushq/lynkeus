import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import type { Screen, TraceEvent } from 'lynkeus-protocol';

import { pairs, splitLine } from '../args.js';
import { anyOf, edgesFile, frontierFile, loadGraph, lynkeusDir, runsDir } from '../config.js';
import { describeScreen } from '../device/driver.js';
import { readJson, stamp, writeJson } from '../files.js';
import { describeDiff, diffScreens } from '../flow/artifacts.js';
import { runFlow } from '../flow/runner.js';
import type { Flow } from '../flow/types.js';
import * as edges from '../knowledge/edges.js';
import { describeEvents, eventsFiles, normalizeEvents, readEvents, resolveEventsFile } from '../knowledge/events.js';
import * as frontier from '../knowledge/frontier.js';
import { checkFunnel, describeEventsDiff, describeFunnel, diffEvents, funnelCoverage, listFunnels, loadFunnel } from '../knowledge/funnels.js';
import { plan } from '../knowledge/plan.js';
import { describeTreeDiff, diffTrees, screenTree } from '../knowledge/tree.js';
import { type Ctx, define, type Result } from '../registry.js';
import { recordedCase, Recorder } from '../flow/recorder.js';
import { execute, onPhone } from '../runtime.js';
import { wayHere, writeCase } from './coverage.js';
import { runtimeAt } from '../runtimes/index.js';
import { parseTarget } from '../targets.js';
import { stepOf } from '../cases/format.js';
import { Fixtures } from '../cases/fixtures.js';
import { type CasesConfig, runCase } from '../cases/runner.js';
import { isRoute, routeOf } from '../targets.js';
import { crawl, describeCrawl, describeGate, rememberScreens } from './crawl.js';
import { fastsimCapabilities } from './fastsim.js';
import { describeFlake, summarizeRuns } from './flake.js';
import type { Overlay } from './overlay.js';
import { describeEvent, draftFlow } from './record.js';
import { exploringCrash, restartExploring } from './fastsim.js';
import { blockWrites, letWrite, routesNeedingParams, smoke } from './smoke.js';
import { baselinePath, describeSnapshot, snapshot } from './snapshot.js';

const VAR_FLAG = { var: { type: 'list' as const, help: 'a flow variable (repeatable)', value: 'k=v' } };

/**
 * The sign-in `crawl.login` declares, run as a one-step case (a macro's name, or its own steps), and the screen it
 * begins on (its first wait for, or look at, a route); a sentence when it names no macro the project has.
 */
type CrawlLogin = { signIn: () => Promise<string | undefined>; from?: string; shows?: Record<string, unknown> };

/**
 * The project's fixtures server, for a sign-in or an interruption that prepares the backend (`create_user` in a
 * crawl.login macro), started on first use; `close` ends it with the command.
 */
export const fixturesOf = (ctx: Ctx): { get: () => Fixtures | undefined; close: () => void } => {
  let open: Fixtures | undefined;
  const declared = ctx.config.cases?.fixtures;
  return {
    get: () => (open ??= declared ? new Fixtures(declared, ctx.config.cases?.base ?? ctx.root) : undefined),
    close: () => open?.close(),
  };
};

export const crawlLogin = (ctx: Ctx, fixtures?: () => Fixtures | undefined): CrawlLogin | string | undefined => {
  const login = ctx.config.crawl?.login;
  if (login === undefined) return undefined;
  const macros = ctx.config.cases?.macros ?? {};
  if (typeof login === 'string' && !macros[login])
    return `crawl.login names ${login}, which is not a macro in cases.macros (${Object.keys(macros).join(', ') || 'none'})`;
  const steps = typeof login === 'string' ? [login] : login;
  const expanded = (typeof login === 'string' ? macros[login]! : login).map((s) => stepOf(s, 'crawl.login'));
  const first = expanded.find((s) => s.verb === 'app.wait' || s.verb === 'app.see');
  const value = first?.value;
  const named =
    typeof value === 'string' ? value : value && typeof value === 'object' && 'route' in value ? String((value as { route: unknown }).route) : undefined;
  const from = named && (isRoute(named) || named.startsWith('route:')) ? routeOf(named) : undefined;
  // Waits for a control (`#login-button`): the sign-in is up while that is on screen.
  const sought = value && typeof value === 'object' && 'target' in value ? (value as { target: unknown }).target : value;
  const shows = !from && typeof sought === 'string' ? (parseTarget(sought) as Record<string, unknown>) : undefined;
  const signIn = async () => {
    const c = { file: 'crawl.login', id: 'crawl-login', meta: {}, setup: [], steps: steps.map((s) => stepOf(s, 'crawl.login')), teardown: [] };
    const report = await runCase(c, { base: ctx, config: ctx.config.cases ?? {}, fixtures: fixtures?.() });
    if (report.result === 'passed') return undefined;
    const broke = report.steps.find((s) => s.status !== 'passed' && s.status !== 'skipped');
    return `${broke?.step ?? 'a step'}: ${(broke?.error ?? 'failed').split('\n')[0]}`;
  };
  return { signIn, ...(from ? { from } : {}), ...(shows ? { shows } : {}) };
};

/**
 * What a crawl runs after it starts the app again: each of `cases.interruptions` whose `see` is on screen (a lock
 * screen, a passcode the app raises on launch), its `do` run as a case would, then `crawl.login` when its first screen
 * or control is up. Without it, such a screen reads as a press that signed out.
 */
const afterRelaunchOf = (
  ctx: Ctx,
  device: Awaited<ReturnType<Ctx['device']>>,
  login: ReturnType<typeof crawlLogin>,
  fixtures?: () => Fixtures | undefined,
): (() => Promise<void>) | undefined => {
  const interruptions = ctx.config.cases?.interruptions ?? [];
  const signIn = typeof login === 'object' ? login : undefined;
  if (!interruptions.length && !signIn) return undefined;
  return async () => {
    await device.idle({ quietMs: 300, timeoutMs: 3000 }).catch(() => undefined);
    for (const [n, one] of interruptions.entries()) {
      const see = one.see;
      const part = typeof see === 'object' && 'text' in see && see.contains === true ? see.text.toLowerCase() : undefined;
      const found = part
        ? (await device.screen()).elements.some((e) => !e.hidden && (e.text ?? '').toLowerCase().includes(part))
        : !!(await device.server.call('find', typeof see === 'string' ? parseTarget(see) : see).catch(() => null));
      if (!found) continue;
      const c = {
        file: 'cases.interruptions',
        id: `interruption-${n + 1}`,
        meta: {},
        setup: [],
        steps: one.do.map((s) => stepOf(s, 'cases.interruptions')),
        teardown: [],
      };
      await runCase(c, { base: ctx, config: { ...(ctx.config.cases ?? {}), interruptions: [] }, fixtures: fixtures?.() });
    }
    if (!signIn) return;
    const shown = signIn.from
      ? (await device.screen()).route === signIn.from
      : signIn.shows
        ? !!(await device.server.call('find', signIn.shows).catch(() => null))
        : false;
    if (shown) await signIn.signIn();
  };
};

/** Whether one of `cases.interruptions` is up on this screen: its `see` names an element there. */
export const interruptionShown = (interruptions: NonNullable<CasesConfig['interruptions']>, screen: Screen): boolean =>
  interruptions.some(({ see }) => {
    const part = typeof see === 'object' && 'text' in see && see.contains === true ? see.text.toLowerCase() : undefined;
    const target = typeof see === 'string' ? (parseTarget(see) as { testId?: string; text?: string }) : (see as { testId?: string; text?: string });
    return screen.elements.some(
      (e) =>
        !e.hidden &&
        (part !== undefined
          ? (e.text ?? '').toLowerCase().includes(part)
          : (target.testId !== undefined && e.testId === target.testId) ||
            (target.text !== undefined && (e.text === target.text || e.accessibilityLabel === target.text))),
    );
  });

const OVERLAY_FLAGS = {
  'overlay-when': { type: 'string' as const, help: 'a target the app raises on its own (a lock screen, a rating prompt)', value: 'target' },
  'overlay-flow': { type: 'string' as const, help: 'the flow that clears it', value: 'flow.json' },
};

const overlayOf = (flags: Ctx['flags']): Overlay | undefined =>
  flags['overlay-when'] && flags['overlay-flow']
    ? { when: parseTarget(flags['overlay-when'] as string), flow: readJson<Flow>(flags['overlay-flow'] as string) }
    : undefined;

const varsOf = (flags: Ctx['flags']) => pairs(flags.var as string[] | undefined);

const seconds = (since: number) => Math.round((performance.now() - since) / 1000);

const indent = (text: string, by: string) =>
  text
    .split('\n')
    .map((l) => `${by}${l}`)
    .join('\n');

const SMOKE_SHOWN = 15;

/** The recording going in this process (an MCP server or a session), between `record start` and `record stop`. */
let recording: { recorder: Recorder; root: string; lane: string } | undefined;

const startRecording = async (ctx: Ctx): Promise<Result> => {
  if (!ctx.attached)
    return {
      text: '`record start` keeps watching between calls: use it over MCP or in `lynkeus session`; in a terminal, `lynkeus record` and Ctrl-C',
      code: 2,
    };
  if (recording) return { text: `already recording on ${recording.lane}: \`record stop\` ends it`, code: 1 };
  const device = await ctx.device();
  // A FastSim that traces touches in the Recorder's shape says so (`touch-trace`); an older one, and headless, trace none.
  const traced = device.server.hello?.native && fastsimCapabilities(device.server.port, device.server.hello.platform, ctx.root).includes('touch-trace');
  if (!onPhone(device.server) && !traced) {
    const host = device.server.hello?.native ? 'Lynkeus FastSim' : 'the headless host';
    return {
      text: `${host} traces no touches, so nothing a person does there can be recorded. Record on a Simulator or emulator development build mounted with auto() (\`lynkeus init\` does that), or drive with press and type and draft with case_here.`,
      code: 1,
    };
  }
  const recorder = new Recorder(device, async (screen) => {
    const words = screen.elements.filter((e) => e.system);
    const notNow = words.find((e) => e.kind === 'button' && /^(not now|ahora no|nicht jetzt|plus tard|agora não|non ora)$/i.test(e.text ?? ''));
    if (notNow) {
      await device.press({ text: notNow.text! });
      return 'answered';
    }
    // A view with no words is drawn by another process: only relaunching the app takes it away, on a Simulator.
    if (words.length || device.server.hello?.platform !== 'ios') return undefined;
    await device.relaunch();
    await device.idle({ quietMs: 300, timeoutMs: 8000 }).catch(() => undefined);
    return 'relaunched';
  });
  await recorder.start();
  const lane = ctx.lane?.() ?? String(device.server.hello?.platform ?? 'the app');
  recording = { recorder, root: ctx.root, lane };
  return {
    text: `recording on ${lane}, from ${recorder.startRoute ?? 'the screen shown'}. Ask the person to use the app now; \`record stop\` drafts the case. Presses made with other tools meanwhile are recorded too.`,
    json: { recording: true, from: recorder.startRoute },
  };
};

const stopRecording = async (ctx: Ctx, id: string | undefined): Promise<Result> => {
  if (!recording || recording.root !== ctx.root) return { text: 'nothing is being recorded: `record start` first', code: 1 };
  const { recorder } = recording;
  recording = undefined;
  await recorder.stop();
  if (!recorder.touches)
    return {
      text: 'no touch was traced. Touches are traced in development builds mounted with auto() (`lynkeus init` mounts it): check that, and that the person used the app this session drives.',
      code: 1,
    };
  const name =
    id ??
    `recorded-${stamp()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')}`;
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) return { text: `${name}: an id is lower case letters, digits, dots, dashes and underscores`, code: 2 };
  const text = recordedCase({
    id: name,
    title: ctx.flags.title as string | undefined,
    startRoute: recorder.startRoute,
    recorded: recorder.recorded,
    end: recorder.last,
    setup: wayHere(ctx, recorder.startRoute),
  });
  const blocked = recorder.blocked ? `the recording could not go on: ${recorder.blocked}` : undefined;
  const switched = recorder.switched
    ? `the recorded app left the port and another one (${recorder.switched}) took it: the draft stops where the first one went; \`record start\` again on the app to record, with only that one attached`
    : undefined;
  const kept = path.join(runsDir(ctx.root), 'record', `${name}.md`);
  fs.mkdirSync(path.dirname(kept), { recursive: true });
  fs.writeFileSync(kept, text);
  const saved = ctx.flags.write ? writeCase(ctx, name, text) : undefined;
  const where = saved ? saved.text : `draft kept in ${kept}; write: true saves it in the cases folder`;
  return {
    text: `${text}\n${switched ? `⚠ ${switched}\n` : ''}${blocked ? `⚠ ${blocked}\n` : ''}${where}. Run it with case_run to verify it before relying on it, and fill its TODOs.`,
    json: { id: name, draft: kept, touches: recorder.touches, case: text, ...(switched ? { switched: recorder.switched } : {}) },
    ...(saved && 'code' in saved ? { code: saved.code } : {}),
  };
};

export const runsCommands = [
  define({
    name: 'run',
    group: 'runs',
    summary: 'Replay a flow with variables; per-step timing, route and errors',
    positionals: [{ name: 'flow.json', help: 'the flow file', required: true }],
    flags: {
      ...VAR_FLAG,
      screenshots: { type: 'boolean', help: 'one capture per step' },
      diff: { type: 'boolean', help: 'print what changed on screen after each step' },
      events: { type: 'boolean', help: "keep the app's analytics events per step (runs/…/events.jsonl); empties its buffer" },
    },
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const flow = readJson<Flow>(ctx.args[0]!);
      ctx.err(`\n${flow.name}\n`);
      let previous: Screen | undefined;
      const report = await runFlow(flow, {
        device,
        vars: varsOf(ctx.flags),
        artifactsRoot: runsDir(ctx.root),
        screenshots: !!ctx.flags.screenshots,
        events: !!ctx.flags.events,
        onStep: (r, i) => {
          const [label, value] = Object.entries(r.step)[0]!;
          ctx.err(
            `  ${r.ok ? '✓' : '✗'} ${String(i + 1).padStart(2)} ${String(r.ms).padStart(6)}ms  ${label} ${JSON.stringify(value).slice(0, 70)}${r.route ? `  → ${r.route}` : ''}${r.error ? `\n       ${r.error}` : ''}`,
          );
          for (const e of r.events ?? []) ctx.err(`       event ${e.name}${e.props ? ` ${JSON.stringify(e.props)}` : ''}`);
          if (ctx.flags.diff && r.screen && previous) {
            const lines = describeDiff(diffScreens(previous, r.screen));
            if (lines !== '(no structural change)') ctx.err(indent(lines, '         '));
          }
          if (r.screen) previous = r.screen;
        },
      });
      const setup = report.steps.filter((r) => 'launch' in r.step).reduce((n, r) => n + r.ms, 0);
      ctx.err(
        `\n  ${report.ok ? 'PASSED' : 'FAILED'} in ${report.totalMs}ms (${report.steps.length}/${flow.steps.length} steps): launch ${setup}ms, driving the app ${report.totalMs - setup}ms${report.dir ? `\n  artifacts: ${report.dir}` : ''}\n`,
      );
      if (!report.ok && device.server.connected) ctx.err(describeScreen(await device.screen()));
      // The step that failed, named as a macro's is: a case running the flow says which of its steps broke.
      const at = report.steps.findIndex((r) => !r.ok);
      const failed =
        at === -1
          ? undefined
          : {
              step: at + 1,
              of: flow.steps.length,
              label: `${Object.keys(report.steps[at]!.step)[0]} ${JSON.stringify(Object.values(report.steps[at]!.step)[0]).slice(0, 70)}`,
              error: report.steps[at]!.error ?? 'failed',
            };
      return {
        text: failed ? `${flow.name} step ${failed.step}/${failed.of} ${failed.label}: ${failed.error}` : '',
        json: { ok: report.ok, steps: report.steps.length, ms: report.totalMs, dir: report.dir, ...(failed ? { failed } : {}) },
        code: report.ok ? 0 : 1,
      };
    },
  }),
  define({
    name: 'events',
    group: 'runs',
    summary: 'What the app told its analytics: live, or step by step in a run',
    details:
      'Without `--run`, what the app has recorded so far (its `events` command, left as it is). With `--run <dir>` or `--run last`, the events a `run --events` kept, each with the step and route it happened on.',
    flags: {
      run: { type: 'string', help: 'a run folder, or `last`', value: 'dir' },
      name: { type: 'string', help: 'only events whose name matches', value: 'regex' },
    },
    needs: 'nothing',
    run: async (ctx) => {
      const match = typeof ctx.flags.name === 'string' ? new RegExp(ctx.flags.name) : undefined;
      const wanted = <T extends { name: string }>(list: T[]) => list.filter((e) => !match || match.test(e.name));
      if (ctx.flags.run) {
        const file = resolveEventsFile(runsDir(ctx.root), ctx.flags.run as string);
        if (!file || !fs.existsSync(file)) return { text: 'no events recorded for that run (run a flow with --events)', code: 1 };
        const list = wanted(readEvents(file));
        return { text: describeEvents(list) || '(none)', json: list };
      }
      const list = wanted(normalizeEvents(await (await ctx.device()).command('events')));
      return { text: list.map((e) => `${e.name}${e.props ? ` ${JSON.stringify(e.props)}` : ''}`).join('\n') || '(none)', json: list };
    },
  }),
  define({
    name: 'events diff',
    group: 'runs',
    summary: 'The same flow on two builds: events that appeared, disappeared or changed shape',
    positionals: [
      { name: 'before', help: 'a run folder (main)', required: true },
      { name: 'after', help: 'a run folder (the branch), or `last`', required: true },
    ],
    needs: 'nothing',
    run: async (ctx) => {
      const [a, b] = ctx.args.map((ref) => resolveEventsFile(runsDir(ctx.root), ref));
      if (!a || !b || !fs.existsSync(a) || !fs.existsSync(b)) return { text: 'both runs need events (run the flow with --events)', code: 1 };
      const diff = diffEvents(readEvents(a), readEvents(b));
      return { text: describeEventsDiff(diff), json: diff, code: diff.lost.length || diff.changed.length ? 1 : 0 };
    },
  }),
  define({
    name: 'funnel check',
    group: 'runs',
    summary: 'Did a run produce a funnel: every step, in order, with the properties it needs',
    details:
      'A funnel is `.lynkeus/funnels/<name>.json`: `{ "steps": [{ "event": "signup_started", "props": { "source": "string", "step": "number" } }, { "event": "signup_completed" }] }`. A property names a type the dashboard needs, or a value it filters on. Exit 1 when a step is missing, out of order, or has the wrong shape.',
    positionals: [{ name: 'name', help: 'the funnel', required: true }],
    flags: { run: { type: 'string', help: 'a run folder, or `last`', default: 'last', value: 'dir' } },
    needs: 'nothing',
    run: async (ctx) => {
      const funnel = loadFunnel(lynkeusDir(ctx.root), ctx.args[0]!);
      const file = resolveEventsFile(runsDir(ctx.root), ctx.flags.run as string);
      if (!file || !fs.existsSync(file)) return { text: 'no events recorded for that run (run the flow with --events)', code: 1 };
      const result = checkFunnel(funnel, readEvents(file));
      return { text: describeFunnel(result), json: result, code: result.ok ? 0 : 1 };
    },
  }),
  define({
    name: 'funnel report',
    group: 'runs',
    summary: 'Across the recorded runs: which funnel steps some run produces, and which none does',
    flags: { last: { type: 'number', help: 'how many recent runs', default: 50, value: 'n' } },
    needs: 'nothing',
    run: async (ctx) => {
      const funnels = listFunnels(lynkeusDir(ctx.root));
      if (funnels.length === 0) return { text: 'no funnels under .lynkeus/funnels/', code: 1 };
      const runs = eventsFiles(runsDir(ctx.root))
        .slice(0, ctx.flags.last as number)
        .map((file) => ({ run: path.relative(runsDir(ctx.root), path.dirname(file)), events: readEvents(file) }));
      const coverage = funnelCoverage(funnels, runs);
      const text = coverage
        .map((f) =>
          [
            f.funnel,
            ...f.steps.map((s) => `  ${s.runs.length ? '✓' : '✗'} ${s.event}  ${s.runs.length ? `${s.runs.length} run(s)` : 'no run produces it'}`),
          ].join('\n'),
        )
        .join('\n\n');
      return { text, json: coverage };
    },
  }),
  define({
    name: 'flake',
    group: 'runs',
    summary: 'The same flow n times: how often it passes, and the step and error it dies on',
    positionals: [{ name: 'flow.json', help: 'the flow file', required: true }],
    flags: {
      times: { type: 'number', help: 'how many runs', default: 5, value: 'n' },
      ...VAR_FLAG,
    },
    needs: 'app',
    session: false,
    run: async (ctx) => {
      const device = await ctx.device();
      const flow = readJson<Flow>(ctx.args[0]!);
      const times = ctx.flags.times as number;
      const reports = [];
      for (let i = 1; i <= times; i++) {
        const report = await runFlow(flow, { device, vars: varsOf(ctx.flags) });
        reports.push(report);
        const failed = report.steps.findIndex((r) => !r.ok);
        ctx.err(
          `  ${i}/${times} ${report.ok ? '✓' : '✗'} ${Math.round(report.totalMs)}ms${failed === -1 ? '' : `  step ${failed + 1}: ${report.steps[failed]!.error}`}`,
        );
      }
      const summary = summarizeRuns(reports);
      return { text: describeFlake(flow.name, summary), json: summary, code: summary.passed === summary.runs ? 0 : 1 };
    },
  }),
  define({
    name: 'smoke',
    group: 'runs',
    summary: 'Open every route that needs no params (or the prefixes given) and record what renders',
    details:
      'Jumps to each route not known to require params (`app.nav`, so it works where the route is mounted: sign in first for the screens behind it), waits for it to go quiet and records what is wrong: it landed elsewhere, a failed request, error copy, an error screen, nothing to touch. A route needs params when the app’s param list types say so, or when its screen reads route.params with no default (`route.params.id`, `const { id } = route.params`); one that threw a TypeError when opened without them is counted with those, named with the error, and later runs leave it out too until it is named exactly. Any other render error is its problem. A screen inside a tab or stack not open yet is opened through its parent navigator, from the route graph’s nesting, else through each navigator route in turn. A route that crashes the app when opened without params is counted with those too, and the app is started again. A system alert or permission prompt a screen raises (the camera’s, say) is its problem, named with what it asks for, and closed before the next route (its deny button, in English or the device’s language, else a relaunch); one it cannot close stops the run there, saying how to grant it beforehand. A route that is a navigator (it declares other routes) is not opened, its screens are, unless named whole. After a render error smoke restarts the app (what it stored stays): a Simulator, emulator or phone by its app id, FastSim and the headless host through the agent, with no app id (a FastSim host `fastsim start` started is started again on the same bundle when a crash took the agent with it, and the route’s line names the JavaScript error from the host’s log), runs cases.interruptions and crawl.login as crawl does, and goes back to the route it started on; it stops early, saying why and which routes it did not try, when the app comes back without its navigation or three routes in a row fail the same way. "logbox": "dismiss" keeps LogBox closed throughout, each error it closed a problem of its route. Each screen and its requests are written under .lynkeus/runs/smoke/<time>, with summary.json. The answer counts them and lists the ones with problems. Side effects: jumping to a route mounts its screen, and a screen runs its own requests, writes included (one that POSTs on mount creates a resource for the signed-in user); the answer says how many non-GET requests the screens sent. `--read-only` answers every POST, PUT, PATCH and DELETE with a 403 through the network layer (`netmock`: headless, a device with the agent, Lynkeus FastSim) before the first route, puts the rule back after each relaunch (the sign-in macro runs without it) and clears it at the end, and the answer says how many writes it blocked; a host that has no netmock refuses the run instead of sending writes.',
    mcp: 'core',
    mcpOmit: ['params', ...Object.keys(OVERLAY_FLAGS)],
    mcpDetails:
      'Opens every route not known to require params, read from the app’s param list types and its screens’ reads of route.params (or the prefixes given), and answers how many render clean, the ones with problems (a permission prompt a screen raised is one, and smoke closes it or stops there), the routes that threw or crashed the app opened without params, why it stopped early if it did, and where the files are. It jumps, so sign in first to reach the screens behind it. Reach for it when the question is whether each screen opens: one run instead of a case per screen. It writes no case, so case_coverage does not count it. Side effects: a screen runs its own requests when it mounts, writes included (a POST on mount creates a resource for the signed-in user), and the answer says how many non-GET requests were sent; read_only: true answers every POST, PUT, PATCH and DELETE with a 403 instead (and says how many it blocked), so run it that way against an account whose data matters.',
    positionals: [{ name: 'Route.Prefix', help: 'only routes under these prefixes', rest: true }],
    flags: {
      params: { type: 'string', help: 'route params type map, relative to the app', value: 'file' },
      screenshots: { type: 'boolean', help: 'one capture per screen' },
      'read-only': { type: 'boolean', help: 'answer every POST, PUT, PATCH and DELETE with a 403, so no screen writes' },
      ...OVERLAY_FLAGS,
    },
    needs: 'app',
    readsGraph: true,
    session: false,
    run: async (ctx) => {
      const graph = ctx.graph();
      const device = await ctx.device();
      const outDir = path.join(runsDir(ctx.root), 'smoke', stamp());
      const started = performance.now();
      const fixtures = fixturesOf(ctx);
      const { results, skipped, navigators, stopped } = await smoke({
        device,
        graph,
        appRoot: ctx.root,
        paramsFile: ctx.flags.params as string | undefined,
        outDir,
        only: ctx.args.length ? ctx.args : undefined,
        screenshots: !!ctx.flags.screenshots,
        readOnly: !!ctx.flags['read-only'],
        overlay: overlayOf(ctx.flags),
        appId: (ctx.flags.app as string | undefined) ?? device.appId ?? undefined,
        errorCopy: anyOf(ctx.config.errorCopy),
        allowHosts: ctx.config.network?.allow,
        routeParams: (await runtimeAt(ctx.root)).routeParams(ctx.root, ctx.flags.params as string | undefined, graph),
        afterRelaunch: afterRelaunchOf(ctx, device, crawlLogin(ctx, fixtures.get), fixtures.get),
        crashReason: () => exploringCrash(device.server.port),
        restartHost: () => restartExploring(device.server.port),
        ...(ctx.config.logbox ? { logbox: ctx.config.logbox } : {}),
        onResult: (r) =>
          ctx.err(
            `  ${r.ok ? '✓' : '✗'} ${String(r.ms).padStart(5)}ms ${r.route.padEnd(36)} ${String(r.elements).padStart(3)} el${r.problems.length ? `  ${r.problems.join('; ')}` : ''}`,
          ),
        onSkip: (s) => ctx.err(`  – ${''.padStart(7)} ${s.route.padEnd(36)} needs params: ${s.why}`),
      }).finally(fixtures.close);
      const bad = results.filter((r) => !r.ok);
      // Asked by an agent, the answer carries what failed: it saw none of the progress lines.
      // Cut between words, and only past a whole message: half a sentence lost what to do.
      const fit = (t: string) => (t.length > 600 ? `${t.slice(0, t.lastIndexOf(' ', 600))} …` : t);
      const shown = ctx.attached ? bad.slice(0, SMOKE_SHOWN).map((r) => `  ✗ ${r.route}: ${fit(r.problems.join('; '))}`) : [];
      const threw = skipped.filter((s) => s.by === 'threw' || s.by === 'crashed');
      const crashed = skipped.filter((s) => s.by === 'crashed').length;
      const fromSource = skipped.filter((s) => s.by === 'read' && s.why.startsWith('its screen reads')).length;
      const writes = results.reduce((n, r) => n + (r.writes ?? 0), 0);
      const blocked = results.reduce((n, r) => n + (r.blocked ?? 0), 0);
      const sideEffects = ctx.flags['read-only']
        ? `read-only: ${blocked} write request(s) (POST, PUT, PATCH, DELETE) blocked with a 403${writes > blocked ? `; ${writes - blocked} not blocked` : ''}`
        : `screens ran their own requests: ${writes} non-GET request(s) sent${writes ? ' (a screen that writes on mount changes the signed-in user\u2019s data); --read-only blocks them' : ''}`;
      const why = [
        ...(fromSource ? [`${fromSource} read route.params with no default`] : []),
        ...(threw.length - crashed ? [`${threw.length - crashed} threw when opened without params`] : []),
        ...(crashed ? [`${crashed} crashed the app when opened without params`] : []),
      ];
      return {
        text: [
          '',
          `  ${results.length - bad.length}/${results.length} screens clean in ${seconds(started)}s${skipped.length ? `; ${skipped.length} route(s) need params and were not opened${why.length ? ` (${why.join(', ')})` : ''}` : ''}`,
          `  ${sideEffects}`,
          ...(navigators?.length ? [`  not opened, navigators whose screens are opened instead: ${navigators.join(', ')}`] : []),
          ...threw.slice(0, SMOKE_SHOWN).map((s) => `  – ${s.route}: ${fit(s.why)}; open it from a case that passes its params`),
          ...shown,
          ...(ctx.attached && bad.length > SMOKE_SHOWN ? [`  … ${bad.length - SMOKE_SHOWN} more in summary.json`] : []),
          ...(stopped
            ? [
                `  stopped early: ${fit(stopped.why)}; ${stopped.untried.length} route(s) not tried, listed in summary.json. Fix that, then run smoke again on those routes or their prefixes`,
              ]
            : []),
          `  artifacts: ${outDir}`,
          '',
        ].join('\n'),
        json: ctx.attached
          ? {
              clean: results.length - bad.length,
              opened: results.length,
              skipped: skipped.length,
              writes: { sent: writes, ...(ctx.flags['read-only'] ? { blocked } : {}), readOnly: !!ctx.flags['read-only'] },
              ...(navigators?.length ? { navigators } : {}),
              ...(threw.length ? { threw: threw.map((s) => ({ route: s.route, why: s.why })) } : {}),
              problems: bad.map((r) => ({ route: r.route, problems: r.problems })),
              ...(stopped ? { stopped: { why: stopped.why, untried: stopped.untried.length } } : {}),
              dir: outDir,
            }
          : { results, skipped, ...(navigators?.length ? { navigators } : {}), ...(stopped ? { stopped } : {}) },
        code: bad.length || stopped ? 1 : 0,
      };
    },
  }),
  define({
    name: 'crawl',
    group: 'runs',
    summary: 'Press every control it finds, learn where each leads (feeds map paths and plan)',
    details:
      'Finishes a screen before it goes anywhere, so the controls that matter are not lost to whatever the first one opened, and remembers in .lynkeus/frontier.jsonl what it did not get to — a second run continues instead of repeating. Every screen it stood on counts as read for `map show` and `map screens`. `--to` walks towards a route instead of exploring everything. Careful by default: every press happens, but the moment one makes the app write (a POST, PUT, PATCH or DELETE) the crawl reports it and stops exploring past it, and never presses that control again. That first press did write; --read-only answers every write with a 403 before it leaves the app. Controls that must not be pressed at all go in lynkeus.config.json under crawl.never — Lynkeus ships no list of its own, because which controls are irreversible depends on the app. A press that sends the app to the background (a link opened in the browser, another app) leads outside the app: the crawl reports what it opened, never presses that control again, brings the app back to the front the way it launches it (relaunching it only if that fails) and goes on. A press that puts a view the app did not draw over it (an in-app browser such as SFSafariViewController, a native SDK’s screen), which Lynkeus can neither read nor press through, leaves the app the same way: reported, never pressed again, closed by relaunching the app, and the crawl walks back to where it was. React Native’s LogBox coming up after a press (a development build) is a problem of that press, with the error it shows; the crawl closes it and goes on, and "logbox": "dismiss" in lynkeus.config.json keeps it closed throughout. Switches, checkboxes and other toggles are not pressed by default (a control with a switch, checkbox, radio or togglebutton role or a checked state, one inside a component named as one such as `Checkbox` or `ThemeToggle`, or one whose testID or label says toggle, switch, checkbox or radio as a word): what they change (a privacy setting, a preference, a debug overlay) can stay changed on the device and break later runs; the answer lists them, and --toggles (or crawl.toggles: true in lynkeus.config.json) presses each and flips it back right after. A plain button whose press changes only words or values in place (an eye that hides a balance) is pressed again to put it back and listed, as a toggle is. A press that signs out leaves the way back behind the sign-in: with crawl.login in lynkeus.config.json (a macro that signs in, such as app.signIn) the crawl signs in again there and goes on, and signs in first when it starts on the screen that macro waits for; without it, it stops there and says so. After every relaunch it runs cases.interruptions whose see is on screen (a lock screen or passcode shown on launch), then crawl.login when its first screen is up; presses on a screen cases.interruptions handles are not learned as edges. Over MCP it stops after 12 presses unless max says otherwise.',
    mcp: 'core',
    mcpOmit: ['overlay-when', 'overlay-flow', 'var-cmd', 'verbose'],
    // One call stays short and its answer small; a longer walk is asked for by name, and the next call continues it.
    mcpDefaults: { depth: 1, max: 12 },
    mcpDetails:
      'Presses every control on the screen the app is on (or Route), one level deep, and records where each leads: map_plan, case_coverage and case_new then know the way without driving by hand. A press that makes the app write is reported, not explored past and never repeated, but that first press did write: read_only: true answers every write with a 403 instead, for a user or a backend that must stay as it is; one that opens another app (a link in the browser) or an in-app browser over it is reported, never repeated, and the app is brought back. LogBox coming up is a problem of the press that raised it, with its error; the crawl closes it. Switches, checkboxes and controls named as toggles (a Checkbox component the app defines, a testID such as toggle-debug-button) are left alone and listed (their setting can persist); toggles: true presses each and flips it back. A button that changed the screen only in place is pressed again to put it back, and listed. Presses on a screen cases.interruptions handles (a lock keypad) are not learned. Answers with the screens found, the new edges and the problems, never a line per press. It remembers what it pressed: call it again to continue, or pass max and depth for a longer walk. to walks towards a route and stops there. Behind a sign-in, crawl.login in lynkeus.config.json (a macro such as app.signIn) lets it sign in first and again after a press signs out; without it, it stops at the sign-in and says so.',
    positionals: [{ name: 'Route', help: 'where to start (default: the current screen)' }],
    flags: {
      depth: { type: 'number', help: 'how many screens deep', default: 1, value: 'n' },
      max: { type: 'number', help: 'at most this many presses', default: 80, value: 'n' },
      to: { type: 'string', help: 'walk towards this route and stop on arrival', value: 'Route' },
      fresh: { type: 'boolean', help: 'ignore what earlier runs already pressed' },
      ...OVERLAY_FLAGS,
      'login-flow': { type: 'string', help: 'flows that log in again after a reset, comma-separated', value: 'a.json,b.json' },
      ...VAR_FLAG,
      'var-cmd': { type: 'list', help: 'a variable produced by a shell command when needed (repeatable)', value: "name='cmd'" },
      'read-only': {
        type: 'boolean',
        help: 'answer every POST, PUT, PATCH and DELETE with a 403, so no press changes anything on the backend (crawl.login still signs in)',
      },
      'press-anything': { type: 'boolean', help: 'keep exploring past a press that wrote (a disposable environment only)' },
      toggles: { type: 'boolean', help: 'press switches and checkboxes too, each flipped back right after' },
      verbose: { type: 'boolean', help: 'print every recovery and decision' },
    },
    needs: 'app',
    session: false,
    run: async (ctx) => {
      const device = await ctx.device();
      const outDir = path.join(runsDir(ctx.root), 'crawl', stamp());
      const fixtures = fixturesOf(ctx);
      const login = crawlLogin(ctx, fixtures.get);
      if (typeof login === 'string') return { text: login, code: 2 };
      const readOnly = !!ctx.flags['read-only'];
      const mayWrite = <T>(run: () => Promise<T>): Promise<T> => (readOnly ? letWrite(device, run) : run());
      const opened = afterRelaunchOf(ctx, device, login, fixtures.get);
      // A relaunched app has none of the rules, whether or not there is something to do once it is up.
      const afterRelaunch = opened || readOnly ? () => mayWrite(async () => opened?.()) : undefined;
      const started = performance.now();
      const learned = { added: 0, reinforced: 0 };
      const newEdges: string[] = [];
      const loginFlow = ctx.flags['login-flow'] as string | undefined;
      const known = edges.open(edgesFile(ctx.root));
      const memory = ctx.flags.fresh ? undefined : frontier.open(frontierFile(ctx.root));
      const graph = loadGraph(ctx.root);
      const rules = ctx.config.crawl;
      const needsParams = routesNeedingParams(
        graph ? (await runtimeAt(ctx.root)).routeParams(ctx.root, undefined, graph) : [],
        path.join(runsDir(ctx.root), 'smoke'),
      );
      // One app for the whole walk: with two dialing the port, the other's screens would be recorded as where a press
      // led (an Android crawl would go on, on iOS, after a press opened the browser).
      const unpin = device.server.pin?.();
      try {
        if (readOnly) await blockWrites(device);
        // The crawl records its own transitions, from screens it reads itself; the connection learning too would count each twice.
        const { transitions, states, gate, signedOutOnly, nested, toggles, inPlace } = await device.unlearned(() =>
          crawl({
            device,
            outDir,
            depth: ctx.flags.depth as number,
            maxActions: ctx.flags.max as number,
            neverPress: anyOf(rules?.never),
            closers: anyOf(rules?.close),
            backs: anyOf(rules?.back),
            errorCopy: anyOf(ctx.config.errorCopy),
            safety: ctx.flags['press-anything'] ? 'anything' : 'read-only',
            appId: (ctx.flags.app as string | undefined) ?? device.appId ?? undefined,
            ...(ctx.args[0] ? { from: ctx.args[0] } : {}),
            ...(login
              ? {
                  signIn: () => mayWrite(login.signIn),
                  ...(login.from ? { signInFrom: login.from } : {}),
                  ...(login.shows ? { signInShows: login.shows } : {}),
                }
              : {}),
            ...(afterRelaunch ? { afterRelaunch } : {}),
            ...(ctx.config.cases?.interruptions?.length
              ? { interruption: (screen: Screen) => interruptionShown(ctx.config.cases?.interruptions ?? [], screen) }
              : {}),
            // Through the navigators that hold a route, as nav goes: a screen in a navigator not open yet is no sign-in.
            nav: async (route: string) => {
              const r = await execute(['nav', route], ctx);
              if (r.error) throw new Error(r.error);
            },
            ...(needsParams.size ? { needsParams: (route: string) => needsParams.get(route) } : {}),
            overlay: overlayOf(ctx.flags),
            ...(ctx.config.logbox ? { logbox: ctx.config.logbox } : {}),
            ...(ctx.flags.toggles || rules?.toggles ? { toggles: true } : {}),
            login: loginFlow
              ? {
                  flows: loginFlow.split(',').map((f) => readJson<Flow>(f.trim())),
                  vars: varsOf(ctx.flags),
                  varCommands: pairs(ctx.flags['var-cmd'] as string[] | undefined),
                }
              : undefined,
            goal: ctx.flags.to as string | undefined,
            signal: ctx.signal,
            memory,
            directions: graph ? (from, to) => plan(graph, from, to, known.all()) : undefined,
            log: (line) => ctx.flags.verbose && ctx.err(`    · ${line}`),
            onTransition: (t) => {
              const b = t.button.testId ? `#${t.button.testId}` : JSON.stringify(t.button.text ?? '');
              const to = t.outside ? `outside the app: ${t.outside.opened ?? 'another app'}` : (t.toRoute ?? '?');
              ctx.err(
                `  ${t.problems.length ? '✗' : '✓'} ${String(t.ms).padStart(5)}ms ${(t.fromRoute ?? '?').padEnd(28)} ${b.padEnd(44)} → ${to}${t.problems.length ? `  ${t.problems.join('; ')}` : ''}`,
              );
              // A press that opened a sheet went somewhere even though the route did not change: the layer is the destination.
              if (t.fromRoute && t.toRoute && !t.interruption && (t.fromRoute !== t.toRoute || t.fromLayer !== t.toLayer)) {
                const added = known.record({
                  from: t.fromRoute,
                  to: t.toRoute,
                  via: t.button.testId ?? `text:${t.button.text ?? ''}`,
                  fromLayer: t.fromLayer,
                  toLayer: t.toLayer,
                });
                learned[added ? 'added' : 'reinforced'] += 1;
                if (added) newEdges.push(`${t.fromRoute}${t.fromLayer ? `#${t.fromLayer}` : ''} ${b} → ${t.toRoute}${t.toLayer ? `#${t.toLayer}` : ''}`);
              }
            },
          }),
        );
        rememberScreens(lynkeusDir(ctx.root), states);
        const bad = transitions.filter((t) => t.problems.length);
        const screens = Object.keys(states).length;
        const text = describeCrawl({
          transitions,
          learned: newEdges,
          reinforced: learned.reinforced,
          seconds: seconds(started),
          spent: transitions.length >= (ctx.flags.max as number),
          outDir,
          ...(gate ? { gate: describeGate(gate, !!login) } : {}),
          ...(signedOutOnly ? { signedOutOnly } : {}),
          ...(nested ? { nested } : {}),
          ...(toggles ? { toggles } : {}),
          ...(inPlace ? { inPlace } : {}),
          stoodOn: [...new Set(Object.values(states).map((s) => s.route ?? 'a screen with no route'))],
        });
        return {
          text: `\n${text}\n`,
          json: {
            transitions: transitions.length,
            screens,
            problems: bad.length,
            outside: transitions.filter((t) => t.outside).length,
            learned,
            outDir,
            ...(gate ? { gate } : {}),
          },
          code: bad.length ? 1 : 0,
        };
      } catch (error) {
        // The app left mid-crawl: what its host logged says why, where the connection only says it is gone.
        const crash = exploringCrash(device.server.port);
        if (!crash || !(error instanceof Error)) throw error;
        throw new Error(`${error.message}\n${crash}`);
      } finally {
        if (readOnly) await device.command('netmock', { action: 'clear' }).catch(() => undefined);
        unpin?.();
        fixtures.close();
        known.compact();
        memory?.compact();
      }
    },
  }),
  define({
    name: 'record',
    group: 'runs',
    summary: 'Watch what a person does in the app; Ctrl-C writes a flow with what each step caused',
    details:
      'Touches are traced on Simulator and emulator development builds mounted with auto(). In a terminal, `record` watches until Ctrl-C and writes a flow (a host records routes and requests only); lines typed on stdin run as commands meanwhile. Over MCP or in `lynkeus session`, `record start` begins watching and returns at once, and `record stop` drafts a case from it: each touch as a step on its testID or text (with nth when several match), resolved to the control the touch reached on the topmost layer (an open sheet, not the screen under it), a touch whose finger moved past a few points left as a commented-out drag, a swipe a tool made of a target as `app.swipe`, a press made just before `record start` included, what was typed into a field, the screens it led to and the writes it sent, the way to where it began (only through controls a case can press), and checks of where it ended to keep or drop. Hosts that trace no touches (headless, Lynkeus FastSim) refuse to start.',
    positionals: [
      { name: 'action', help: 'start or stop (MCP and session)', choices: ['start', 'stop'] },
      { name: 'id', help: 'stop: the case id (default recorded-<time>)' },
    ],
    flags: {
      write: { type: 'boolean', help: 'stop: save the drafted case in the cases folder' },
      title: { type: 'string', help: 'stop: what the case shows', value: 'text' },
      out: { type: 'string', help: 'where to write the flow', value: 'flow.json' },
      'so-far': { type: 'boolean', help: 'draft from the trace as it stands and stop' },
      screenshots: { type: 'boolean', help: 'one capture per touch, listed in <out>.strip.md' },
    },
    needs: 'app',
    session: true,
    mcp: 'core',
    mcpOmit: ['out', 'so-far', 'screenshots'],
    mcpDetails:
      'When the person wants to show the agent what to test: action start, then ask them to use the app on the Simulator or emulator, then action stop (write: true saves the case). Run the drafted case with case_run to verify it, and fill its TODOs. Your own presses and target swipes meanwhile are recorded too, and a press made right before start is its first step: around a flow you drive, start and stop draft its case in one call instead of writing it step by step.',
    run: async (ctx) => {
      const [action, id] = ctx.args;
      if (action === 'start') return startRecording(ctx);
      if (action === 'stop') return stopRecording(ctx, id);
      if (ctx.attached) return { text: 'record takes an action here: start, then stop', code: 2 };
      const device = await ctx.device();
      const out = (ctx.flags.out as string | undefined) ?? path.join(runsDir(ctx.root), 'record', `${stamp()}.json`);
      const events: TraceEvent[] = [];
      const soFar = !!ctx.flags['so-far'];
      let since = soFar ? 0 : (await device.trace()).last;
      const shots: { step: number; label: string; file: string }[] = [];
      const shotDir = path.join(path.dirname(out), `${path.basename(out, '.json')}-shots`);
      let touches = 0;
      let busy = Promise.resolve();
      const tick = async () => {
        const { events: fresh, last } = await device.trace(since);
        since = last;
        for (const e of fresh) {
          events.push(e);
          const line = describeEvent(e);
          if (line) ctx.err(`  ${line}`);
          if (e.kind !== 'touch' || !ctx.flags.screenshots) continue;
          const n = ++touches;
          const label = e.testId ?? e.text?.slice(0, 24).replace(/[^\w-]+/g, '_') ?? `${e.x}x${e.y}`;
          busy = busy.then(async () => {
            fs.mkdirSync(shotDir, { recursive: true });
            await device.idle({ quietMs: 300, timeoutMs: 2000 }).catch(() => undefined);
            const file = path.join(shotDir, `${String(n).padStart(2, '0')}-${label}.png`);
            await device.screenshot(file);
            shots.push({ step: n, label, file });
          });
        }
      };
      if (!soFar) {
        ctx.err(`recording; use the app, then Ctrl-C to write ${out}`);
        const timer = setInterval(() => void tick().catch(() => undefined), 300);
        const rl = readline.createInterface({ input: process.stdin });
        rl.on('line', (line) => {
          if (!line.trim()) return;
          busy = busy.then(async () => {
            const av = line.trim().startsWith('[') ? (JSON.parse(line) as string[]) : splitLine(line);
            const r = await execute(av, { ...ctx, attached: true });
            ctx.err(r.text ?? (r.code ? `  ✗ ${r.error ?? 'failed'}` : ''));
          });
        });
        await new Promise<void>((resolve) => {
          process.once('SIGINT', () => resolve());
          rl.once('close', () => resolve());
        });
        clearInterval(timer);
      }
      await tick().catch(() => undefined);
      await busy;
      const flow = draftFlow(events, path.basename(out, '.json'));
      writeJson(out, flow);
      const lines: string[] = [];
      if (shots.length) {
        const strip = `${out.replace(/\.json$/, '')}.strip.md`;
        fs.writeFileSync(
          strip,
          [`# ${flow.name}`, '', ...shots.map((s) => `${s.step}. \`${s.label}\`\n\n![${s.label}](${path.relative(path.dirname(strip), s.file)})\n`)].join('\n'),
        );
        lines.push(`${shots.length} screenshots → ${strip}`);
      }
      lines.push(`${flow.steps.length} steps → ${out}`);
      if (!events.some((e) => e.kind === 'touch'))
        lines.push('(no touches were traced: touches are recorded on device builds mounted with auto(); a host records routes and requests only)');
      return { text: lines.join('\n'), json: { out, steps: flow.steps.length, screenshots: shots.length } };
    },
  }),
  define({
    name: 'snapshot',
    group: 'runs',
    summary: 'A baseline for a screen: its tree (diffed like code) and, on a simulator, its pixels',
    details:
      'The tree is the screen as nested lines of meaning: kinds, labels, testIDs, values, states, no geometry. A renamed heading or a lost button is a changed line; a font hint is nothing. `--pixels` adds a screenshot compared with a red-on-grey diff. Baselines live under .lynkeus/snapshots/; what differs goes under runs/.',
    positionals: [{ name: 'name', help: 'the baseline name, e.g. onboarding-hero', required: true }],
    flags: {
      update: { type: 'boolean', help: 'the change is intended: overwrite the baseline' },
      pixels: { type: 'boolean', help: 'also compare a screenshot (simulator)' },
      tolerance: { type: 'number', help: 'pixels allowed to differ, as a fraction', default: 0.001, value: 'ratio' },
      'no-freeze': { type: 'boolean', help: 'do not pin the status bar before the screenshot' },
    },
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const name = ctx.args[0]!;
      await device.idle({ quietMs: 300, timeoutMs: 3000 }).catch(() => undefined);
      const lines: string[] = [];
      let code = 0;
      const tree = screenTree(await device.screen());
      const treeFile = baselinePath(lynkeusDir(ctx.root), name).replace(/\.png$/, '.tree.txt');
      if (ctx.flags.update || !fs.existsSync(treeFile)) {
        fs.mkdirSync(path.dirname(treeFile), { recursive: true });
        fs.writeFileSync(treeFile, tree);
        lines.push(`${name}: tree baseline written → ${treeFile}`);
      } else {
        const d = diffTrees(fs.readFileSync(treeFile, 'utf8'), tree);
        if (d.added.length || d.removed.length) {
          const dir = path.join(runsDir(ctx.root), 'snapshots', stamp());
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, `${path.basename(treeFile, '.tree.txt')}.actual.tree.txt`), tree);
          lines.push(
            `${name}: the tree differs from the baseline (${d.removed.length} line(s) gone, ${d.added.length} new):`,
            describeTreeDiff(d),
            `  actual: ${dir}`,
            '  accept with --update if the change is intended',
          );
          code = 1;
        } else lines.push(`${name}: tree matches the baseline (${d.same} lines)`);
      }
      if (ctx.flags.pixels) {
        if (!ctx.flags['no-freeze']) await device.freezeChrome().catch(() => undefined);
        const tmp = path.join(os.tmpdir(), `lynkeus-snapshot-${Date.now()}.png`);
        await device.screenshot(tmp);
        const result = snapshot(lynkeusDir(ctx.root), name, fs.readFileSync(tmp), {
          update: !!ctx.flags.update,
          tolerance: ctx.flags.tolerance as number,
          runsDir: runsDir(ctx.root),
        });
        fs.rmSync(tmp, { force: true });
        lines.push(describeSnapshot(name, result));
        if (result.status === 'mismatch') code = 1;
      }
      return { text: lines.join('\n'), json: { name, code }, code };
    },
  }),
];
