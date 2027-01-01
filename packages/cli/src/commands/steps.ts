import { parse } from 'yaml';

import { type Step, stepOf } from '../cases/format.js';
import { Fixtures } from '../cases/fixtures.js';
import { type Prepared, runCase } from '../cases/runner.js';
import { describeScreen } from '../device/driver.js';
import { define } from '../registry.js';

type Left = Pick<Prepared, 'scope' | 'latest' | 'ran'>;

/** What earlier calls of this process named (`as: u`), for the next call's steps to use. */
let left: Left | undefined;
/** The fixtures server of those calls, kept running: one that remembers the names itself would forget them with a new one. */
let server: { fixtures: Fixtures; command: string } | undefined;
/** Ends what the calls so far left: their names and their fixtures server. */
export const forgetSteps = () => {
  left = undefined;
  server?.fixtures.close();
  server = undefined;
};

export const stepsCommands = [
  define({
    name: 'steps',
    group: 'runs',
    summary: 'Run steps on the attached app as a case would, without a case: test data, a sign-in macro, presses',
    details:
      'Takes a YAML list of steps, each one a case could hold: a fixtures command (`create_user: { as: u }`), a macro of `cases.macros` (`app.login: { as: u }`) or an app step. They run in order on the attached app, which stays as they leave it: no teardown, and its mocks stay in force. What a step names with `as` is kept for later calls of the same session (`--fresh` forgets it). It stops at the first step that fails and says the screen. Nothing is written and no report is made: for something to keep, write a case.',
    mcpDetails:
      'Runs a YAML list of steps on the attached app (after fastsim_start, the FastSim one) and leaves the app there: fixtures commands, macros and app steps, as in a case, e.g. "- create_user: { as: u }\\n- app.login: { as: u }". This is how to put the app in a state a person asked for ("open the app signed in as a user with a balance") without writing a case; `fixtures_describe` lists the data commands. Names given with `as` last across calls (`fresh` forgets them). Stops at the first failed step and answers the screen.',
    positionals: [{ name: 'steps', help: 'the steps, a YAML list', required: true }],
    flags: {
      fresh: { type: 'boolean', help: 'forget what earlier calls named' },
      pace: { type: 'number', help: 'wait this long after each step of the app, to follow them by eye (default: none)', value: 'ms' },
    },
    needs: 'app',
    session: true,
    mcp: 'core',
    run: async (ctx) => {
      let list: unknown;
      try {
        list = parse(ctx.args[0]!);
      } catch (e) {
        return { text: `the steps are not YAML: ${(e as Error).message.split('\n')[0]}`, code: 2 };
      }
      if (!Array.isArray(list) || list.length === 0) return { text: 'steps takes a YAML list, as `- create_user: { as: u }`', code: 2 };
      let steps: Step[];
      try {
        steps = list.map((item, n) => stepOf(item, `step ${n + 1}`));
      } catch (e) {
        return { text: (e as Error).message, code: 2 };
      }
      const pace = ctx.flags.pace === undefined ? undefined : Number(ctx.flags.pace);
      if (pace !== undefined && !(pace >= 0)) return { text: `--pace is a number of milliseconds, not ${String(ctx.flags.pace)}`, code: 2 };
      const config = ctx.config.cases ?? {};
      if (ctx.flags.fresh || server?.command !== config.fixtures?.command) forgetSteps();
      if (config.fixtures && !server) {
        server = { fixtures: new Fixtures(config.fixtures, config.base ?? ctx.root), command: config.fixtures.command };
        process.once('exit', forgetSteps);
      }
      const fixtures = server?.fixtures;
      const lines: string[] = [];
      {
        const report = await runCase(
          { file: 'steps', id: 'steps', meta: {}, setup: [], steps, teardown: [] },
          {
            base: ctx,
            config,
            fixtures,
            signal: ctx.signal,
            log: (line) => lines.push(line),
            leaveOpen: true,
            ...(pace ? { pace } : {}),
            ...(left ? { prepared: { ...left, steps: [], covered: 0 } } : {}),
            goOn: { keep: (now) => (left = now) },
          },
        );
        const failed = report.result !== 'passed';
        const names = Object.keys(left?.scope ?? {}).filter((name) => !name.startsWith('~') && name !== 'param');
        // From a shell this process ends here, and the server with it.
        if (!ctx.attached) forgetSteps();
        const d = failed ? await ctx.device().catch(() => undefined) : undefined;
        return {
          text: [...lines, names.length ? `named so far: ${names.join(', ')}` : '', d?.server.connected ? describeScreen(await d.screen()) : '']
            .filter(Boolean)
            .join('\n'),
          json: {
            result: report.result,
            steps: report.steps.map((s) => ({ step: s.step, status: s.status, ...(s.error ? { error: s.error } : {}) })),
            named: names,
          },
          code: failed ? 1 : 0,
        };
      }
    },
  }),
];
