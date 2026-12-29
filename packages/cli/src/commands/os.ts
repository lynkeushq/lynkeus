/**
 * What the outside world hands the app. One vocabulary whether the app is
 * hosted in Node (lynkeus stands in for the OS) or runs on a simulator (simctl
 * and adb do it); each command's summary says which it supports.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { fullUrlRoute, manyMethodsRoute, mockTimesProblem, unanchoredRoute } from '../cases/format.js';
import { mockRuleOf, routeParts } from '../cases/netPresets.js';
import { type Ctx, define, type Result } from '../registry.js';
import { laneLabel, onPhone } from '../runtime.js';
import { startAppAgain } from '../device/driver.js';
import { launchFromNotification, openNotification, PHONE_COLD, pushOpenOf } from '../device/notifications.js';
import { appIdsOf } from '../device/devMenu.js';
import { pickAgentDevice } from '../device/devices.js';
import { simulatorCommand } from './device.js';

const deviceFlag = {
  type: 'string',
  help: 'the simulator (udid or name) or the emulator or phone (adb serial) to act on (default: the one the app is attached to)',
  value: 'udid|name|serial',
} as const;

/** `mock --remove`: the dotted paths to delete from the answer, from a comma list or a JSON list, or why it is refused. */
export const removeProblem = (given: string): { paths: string[] } | { text: string; code: number } => {
  let paths: unknown;
  try {
    paths = given.trim().startsWith('[') ? JSON.parse(given) : given.split(',').map((p) => p.trim());
  } catch (error) {
    return { text: `--remove takes dotted paths, like user,data.items.0 or ["user"]: ${(error as Error).message}`, code: 2 };
  }
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || p === '' || p.split('.').includes('')))
    return { text: `--remove takes dotted paths into the answer's JSON, like user,data.items.0, not ${given}`, code: 2 };
  return { paths: paths as string[] };
};

/**
 * `mock --patch`: the JSON object to merge, or why it is refused. A patch keeps the server's answer, so nothing that
 * answers in its place (a status, a body, a delay, a lost answer) or holds the request goes with it.
 */
export const patchProblem = (given: string, flags: Ctx['flags']): { json: Record<string, unknown> } | { text: string; code: number } => {
  const others = (['status', 'body', 'delay', 'lost', 'hold', 'release'] as const).filter(
    (f) => flags[f] !== undefined && flags[f] !== false && !(f === 'status' && flags[f] === 200),
  );
  if (others.length) {
    return {
      text: `--${flags.patch === undefined ? 'remove' : 'patch'} keeps the server's answer and changes its JSON: --${others.join(', --')} cannot go with it (a rule answers instead of the server, a hold is a mock of its own)`,
      code: 2,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(given);
  } catch (error) {
    return { text: `--patch takes a JSON object, like '{"key":"value"}': ${(error as Error).message}`, code: 2 };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { text: `--patch takes a JSON object, merged into the JSON body of the answer, not ${JSON.stringify(parsed)}`, code: 2 };
  }
  return { json: parsed as Record<string, unknown> };
};

const badPattern = (flag: string, given: unknown): string | undefined => {
  if (typeof given !== 'string') return undefined;
  if (!given) return `--${flag} is empty: give a part of what it matches, or a regular expression that starts with ^`;
  if (!given.startsWith('^')) return undefined;
  try {
    new RegExp(given);
    return undefined;
  } catch (error) {
    return `--${flag} starts with ^, so it is a regular expression, and this one does not read: ${(error as Error).message}`;
  }
};

/** `mock --socket`: what to do with the messages a WebSocket brings the app, asked of the agent on every host. */
const mockSocket = async (ctx: Ctx): Promise<Result> => {
  const { flags } = ctx;
  const refuse = (text: string) => ({ text, code: 2 });
  if (flags.socket === undefined)
    return refuse(`--${flags.drop ? 'drop' : 'message'} is about a WebSocket's messages: name the socket with --socket <part of its URL>`);
  if (ctx.args[0]) return refuse('a route names HTTP requests and --socket the messages of a WebSocket: write a mock for each');
  const http = (['status', 'body', 'delay', 'lost', 'clear', 'list'] as const).filter(
    (f) => flags[f] !== undefined && flags[f] !== false && !(f === 'status' && flags[f] === 200),
  );
  if (http.length) return refuse(`--${http.join(', --')} cannot go with --socket: it takes one of --drop, --hold, --release, or --patch and --remove`);
  const changes = flags.patch !== undefined || flags.remove !== undefined;
  const does = [flags.drop && 'drop', flags.hold && 'hold', flags.release && 'release', changes && 'patch'].filter((d) => typeof d === 'string');
  if (does.length !== 1)
    return refuse(`--socket takes one of --drop, --hold, --release, or --patch and --remove${does.length ? `, not ${does.length} of them` : ''}`);
  const bad = badPattern('socket', flags.socket) ?? badPattern('message', flags.message);
  if (bad) return refuse(bad);
  const times = mockTimesProblem(flags.times);
  if (times) return refuse(times.replace("the mock's times", '--times').replace('Leave times out', 'Leave --times out'));
  const removed = flags.remove === undefined ? undefined : removeProblem(String(flags.remove));
  if (removed && 'text' in removed) return removed;
  const patch = changes ? patchProblem(flags.patch === undefined ? '{}' : String(flags.patch), flags) : undefined;
  if (patch && 'text' in patch) return patch;
  const device = await ctx.device();
  const named = { socket: flags.socket, message: flags.message };
  const params =
    does[0] === 'release'
      ? { action: 'release', ...named }
      : { action: 'add', ...named, does: does[0], patch: patch?.json, remove: removed?.paths, times: flags.times };
  const answer = await device.command('socketmock', params).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    throw /Unknown method socketmock|no command socketmock/.test(message)
      ? new Error("this app's lynkeus-agent predates mock --socket: update lynkeus-agent")
      : error;
  });
  return { json: answer };
};

/** A command the agent answers in place of the OS, with parameters taken from the context. */
const agent =
  (name: string, params: (ctx: Ctx) => unknown = () => undefined) =>
  async (ctx: Ctx) => ({ json: await (await ctx.device()).command(name, params(ctx)) });

/**
 * The URI the image picker hands the app. A host that draws (FastSim: native, with its own clock) loads it, so a file on
 * this machine named by its path goes as a `file://` URI; headless hands the app the path as given.
 */
export const pickedUri = (given: string | undefined, hello: { native?: boolean; commands?: string[] } | null | undefined, root: string): string | undefined => {
  if (!given || /^[a-z][a-z0-9+.-]*:/i.test(given) || !hello?.native || !hello.commands?.includes('clock')) return given;
  const file = [path.resolve(given), path.resolve(root, given)].find((f) => fs.existsSync(f));
  // Handed on as written, the pick passed and the app's upload failed several steps later.
  if (!file) throw new Error(`gallery: no such file: ${given} (looked from ${process.cwd()}${path.resolve(root) === process.cwd() ? '' : ` and ${root}`})`);
  return pathToFileURL(file).href;
};

// `en` names any English; `en-US` only that one.
const sameLocale = (runs: string | undefined, wanted: string): boolean => {
  const [have, want] = [runs?.toLowerCase().replace(/_/g, '-'), wanted.toLowerCase().replace(/_/g, '-')];
  return have === want || !!have?.startsWith(`${want}-`);
};

const simulator = (sub: string) => async (ctx: Ctx) => {
  const device = await ctx.device();
  // Named on this command (MCP has no global flags) or with the global `--device`: that device, not the one the app is on.
  const wanted = ctx.flags.device as string | undefined;
  const info = wanted ? await pickAgentDevice(wanted) : await device.resolved();
  // The app is relaunched: the other device's app, dialing the same port, must not take its place meanwhile.
  if (sub === 'language' && !wanted) device.expectRelaunch?.();
  // A closed app says no id: the project's own app.json or native files do.
  const appId = (ctx.flags.app as string | undefined) ?? device.appId ?? appIdsOf(ctx.root, ctx.config.app)[info.platform];
  const lines = await simulatorCommand(info.platform, info.id, sub, ctx.args, appId);
  // Said of the device acted on, which with `device` is not the one the attached app runs on.
  return { text: lines.join('\n'), json: { ran: lines }, lane: laneLabel({ platform: info.platform, native: true }, info.type) };
};

const PUSH_DETAILS =
  'What a person’s tap on a notification hands the app, for the notification libraries apps use: @react-native-firebase/messaging (onNotificationOpenedApp, getInitialNotification), expo-notifications (addNotificationResponseReceivedListener, getLastNotificationResponse(Async)), @notifee/react-native (onForegroundEvent with EventType.PRESS, getInitialNotification) and @react-native-community/push-notification-ios (the `localNotification` event with userInteraction, getInitialNotification), in the shapes their native code builds. Without --cold the app is running: each event is raised where the library listens (React Native’s device event emitter, or an Expo module’s own emitter), by the app’s agent, on every target; it answers the libraries that heard it, and fails when none did (the app subscribes only once that code runs, after a sign-in, say). With --cold the tap launches the app: the host keeps the notification for the next launch, the app starts again, and each library’s initial-notification call answers it once, as after a real tap; a Simulator, emulator or phone opens an app from a notification only when a person taps one, so --cold is unsupported there. --url is a link the notification carries: opened as the OS hands one to the app (Linking’s `url` event), and with --cold the URL the app is launched with (Linking.getInitialURL). --data is JSON; Firebase gets each value as text, as FCM carries data.';

export const osCommands = [
  define({
    name: 'os deeplink',
    mcp: 'core',
    group: 'os',
    summary: 'Open a URL in the app, as the OS would hand it over',
    positionals: [{ name: 'url', help: 'myapp://pay/abc or https://…', required: true }],
    aliases: ['deeplink'],
    needs: 'app',
    run: async (ctx) => {
      await (await ctx.device()).openUrl(ctx.args[0]!);
      return { json: { opened: ctx.args[0] } };
    },
  }),
  define({
    name: 'os notification',
    group: 'os',
    mcp: 'core',
    summary:
      'A push notification the person opens: the app’s notification listeners hear it as the tap delivers it, or with --cold it launches the app (headless and Lynkeus FastSim)',
    details: PUSH_DETAILS,
    flags: {
      data: { type: 'string', help: 'the payload’s custom keys, the ones the app’s handler reads', value: 'json' },
      title: { type: 'string', help: 'the notification’s title', value: 'text' },
      body: { type: 'string', help: 'the notification’s text', value: 'text' },
      url: { type: 'string', help: 'a link it carries, opened as the OS hands a link to the app', value: 'url' },
      id: { type: 'string', help: 'its id (default: one made up)', value: 'id' },
      cold: { type: 'boolean', help: 'the tap launches the app: it starts again and opens from the notification' },
    },
    aliases: ['notification'],
    needs: 'app',
    run: async (ctx) => {
      const n = pushOpenOf(ctx.flags);
      const device = await ctx.device();
      if (!ctx.flags.cold) return { json: await openNotification(device, n) };
      if (onPhone(device.server)) throw new Error(`Unknown method notificationLaunch ${PHONE_COLD}`);
      await launchFromNotification(device, n);
      await startAppAgain(device, device.appId ?? undefined);
      return { json: { launched: true, ...n } };
    },
  }),
  define({
    name: 'os appstate',
    group: 'os',
    mcp: 'core',
    summary:
      'AppState listeners see the change (background, then active: what refetches or re-locks); a host answers it, a simulator or an emulator does it for real',
    positionals: [{ name: 'state', help: 'active | background | inactive (inactive: a host only)', required: true }],
    flags: {
      app: { type: 'string', help: 'the app to bring back on a simulator or emulator (default: the config’s app)', value: 'bundleId' },
      device: deviceFlag,
    },
    aliases: ['appstate'],
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      try {
        // A host answers at once; a suspended app never does, and the OS has to bring it back.
        return { json: await device.server.call('appstate', { state: ctx.args[0] }, 3000) };
      } catch (error) {
        // A host stands in for the OS; on a simulator or an emulator the OS itself moves the app.
        if ((await device.resolved()).id === 'headless') throw error;
        const done = await simulator('appstate')(ctx);
        // Back in front, the app dials in again; what comes next reads its screen.
        if (ctx.args[0] === 'active') await device.server.waitForApp(15_000);
        return done;
      }
    },
  }),
  define({
    name: 'os network',
    group: 'os',
    summary: 'Headless: airplane mode (requests fail, open sockets drop, NetInfo listeners hear it)',
    positionals: [{ name: 'state', help: 'off | on', required: true }],
    aliases: ['network'],
    needs: 'app',
    run: agent('network', (ctx) => ({ state: ctx.args[0] })),
  }),
  define({
    name: 'os clock',
    group: 'os',
    summary:
      'Headless and Lynkeus FastSim: what Date answers; --advance runs the timers that fall due; --settle runs what is pending without letting time pass',
    details:
      '`--now` and `--reset` change what `Date` answers; timers are not touched. `--advance <ms>` moves the clock forward and runs every timer and interval that falls due inside those milliseconds, in due order, each at its own due time (`Date` answers that instant inside its callback), as `jest.advanceTimersByTime` does: a 5 s `setTimeout` fires on `--advance 5000` and not on `--advance 4000`, with no real waiting. Promise work a timer sets off runs before the next timer. A timer that sets itself again forever inside the window stops the advance after 100,000 runs, with an error that names it. `--advance` answers `advancedMs` (how far the clock moved) and `nextDueMs` (milliseconds until the next timer is due, or `null`). `--settle` runs what is pending now (microtasks, timers due at this instant, queued renders) until nothing is, without waiting for work that is due later, and answers `settled`, `inFlight` (requests still out) and `nextDueMs`; on Lynkeus FastSim `advancedMs` counts what the virtual clock moved in the whole command. `settled: false` means something re-arms itself (an animation loop) and never goes quiet. A Simulator or emulator has no such command: a case step on one is `unsupported`. `idle` is the other way to wait: it lets time pass until the screen is quiet. Combined, the time moves first: `--now`, then `--advance` (firing timers), then `--settle`. A host older than this option moves `Date` and fires nothing: the command fails saying so.',
    mcpDetails:
      'Headless and Lynkeus FastSim: `now` and `reset` change what Date answers; `advance` moves the clock forward and fires the timers and intervals that fall due inside it, in order, each at its own due time, like jest.advanceTimersByTime (a 5 s setTimeout fires on advance 5000, not on 4000), and answers advancedMs and nextDueMs; `settle` runs everything pending (timers due now, microtasks, renders) to idle without letting time pass, and says what is still in flight. Use `advance` to see what a delay causes without waiting for it; use settle after a press or `advance` instead of `idle` when the clock must stay where you put it. A Simulator or emulator answers that it has no such command.',
    flags: {
      now: { type: 'string', help: 'set the time', value: 'iso' },
      advance: { type: 'number', help: 'move the clock forward, running the timers that fall due', value: 'ms' },
      reset: { type: 'boolean', help: 'back to the real clock' },
      settle: { type: 'boolean', help: 'run what is pending to idle without letting time pass (after any of the above)' },
    },
    aliases: ['clock'],
    needs: 'app',
    run: async (ctx) => {
      const answer = await (await ctx.device()).command<Record<string, unknown>>('clock', {
        now: ctx.flags.now || undefined,
        advanceMs: ctx.flags.advance,
        reset: ctx.flags.reset || undefined,
        settle: ctx.flags.settle || undefined,
      });
      // A host built before `advance` fired timers moves Date and answers without `advancedMs`.
      if (typeof ctx.flags.advance === 'number' && typeof answer.advancedMs !== 'number')
        throw new Error('this host’s clock command does not fire timers on --advance: update Lynkeus FastSim (`lynkeus fastsim install`) or lynkeus-headless');
      // A host built before `settle` takes the other parameters and answers without it.
      if (ctx.flags.settle && typeof answer.settled !== 'boolean')
        throw new Error('this host’s clock command does not settle: update Lynkeus FastSim (`lynkeus fastsim install`) or lynkeus-headless');
      return { json: answer };
    },
  }),
  define({
    name: 'os biometrics',
    group: 'os',
    summary: 'The sensor and what the next prompts answer; on a simulator, --available enrolls Face ID or Touch ID or not',
    flags: {
      available: { type: 'string', help: 'FaceID | TouchID | none', value: 'kind' },
      next: { type: 'string', help: 'outcomes of the next prompts, in order', value: 'success,fail,cancel' },
      fallback: { type: 'string', help: 'what a fallback prompt answers', value: 'outcome' },
    },
    aliases: ['biometrics'],
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const params = {
        available: ctx.flags.available || undefined,
        next: ctx.flags.next ? (ctx.flags.next as string).split(',') : undefined,
        fallback: ctx.flags.fallback || undefined,
      };
      try {
        return { json: await device.command('biometrics', params) };
      } catch (error) {
        const info = await device.resolved();
        if (info.id === 'headless') throw error;
        // A device's prompts answer the person in front of it: only a simulator's enrollment is set from outside.
        // Anything else stays the host's, and the runner says the step cannot run here.
        if (info.platform !== 'ios' || !params.available || params.next || params.fallback) throw error;
        ctx.args = [String(params.available)];
        return simulator('biometrics')(ctx);
      }
    },
  }),
  define({
    name: 'os scan',
    group: 'os',
    summary: "Headless: the open camera's code scanner receives a value",
    positionals: [{ name: 'value', help: 'what the code carries', required: true }],
    flags: { type: { type: 'string', help: 'code type', default: 'qr', value: 'qr|ean13|…' } },
    aliases: ['scan'],
    needs: 'app',
    run: agent('scan', (ctx) => ({ value: ctx.args[0], type: ctx.flags.type })),
  }),
  define({
    name: 'os gallery',
    group: 'os',
    summary: 'Headless and Lynkeus FastSim: what the next image picker answers',
    details:
      'Each call queues one answer for one pick of react-native-image-picker (`launchImageLibrary`, `launchCamera`): the file, or `--cancel`; a pick with nothing queued is a cancel. On Lynkeus FastSim, which loads the file the app is handed, a path on this machine (`./fixtures/id.jpg`) goes as its `file://` URI.',
    positionals: [{ name: 'uri', help: 'file the picker returns' }],
    flags: {
      cancel: { type: 'boolean', help: 'the user cancelled' },
      name: { type: 'string', help: 'file name reported', value: 'name' },
      mime: { type: 'string', help: 'mime type reported', value: 'type' },
    },
    aliases: ['gallery'],
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      if (ctx.flags.cancel) return { json: await device.command('gallery', { cancel: true }) };
      return {
        json: await device.command('gallery', { uri: pickedUri(ctx.args[0], device.server.hello, ctx.root), fileName: ctx.flags.name, type: ctx.flags.mime }),
      };
    },
  }),
  define({
    name: 'mock',
    group: 'os',
    summary:
      "Answer a request before the network, change the server's real answer (--patch), or hold it until you release it (--hold, --release): a host stands in for the network, on a device the agent does it in the app (--sticky survives a host reset)",
    details:
      "With a route and no other flag, the matching requests are answered by a rule (`--status`, `--body`, `--delay`, `--times`, `--lost`). `--patch <json>` lets the request reach the server instead and deep-merges the JSON object into the JSON body of its real answer before the app reads it (objects merge key by key; anything else, a list or null included, replaces what was there; `{\"$add\": [...]}` or `{\"$remove\": [...]}` in a list's place changes the server's list), and `--remove <paths>` deletes keys from it (dotted paths, with or without --patch); status and headers stay the server's, an answer that is no JSON object reaches the app unchanged, and `--list` shows each patch's hits, how many answers it changed and why the last one was left alone. `--hold` is a gate instead: matching requests wait, as far as the app can tell still in flight, so a loading state stays on screen as long as you want; `--release [route]` lets the held ones go on, to a rule or to the network, oldest first, and the gate stays for the next requests (`--times n` holds only the first n). `--clear` drops every rule, patch and gate and lets whatever is held go; so does an app reset on a host, unless the hold is `--sticky`. `--list` also shows what is held and for how long. A held request is not waited for: `idle`, a frame's `--settle` and `clock --settle` go on without it, and `requests` and `clock --settle` report it apart as `held`, outside `inFlight`. `--socket <url part>` is for the messages a WebSocket brings the app (Action Cable, Socket.IO, GraphQL subscriptions), so a server's push does not undo a mocked answer: `--drop` keeps matching messages from it, `--hold` keeps them until `--release`, `--patch` and `--remove` change the JSON of one; `--message <text>` picks them by their text, and without it every message of that socket matches. What the app sends is left alone. Works wherever `--status` does (headless, a device with the agent, Lynkeus FastSim); a host that has no netmock answers `Unknown method`.",
    mcpDetails:
      "Answer a request from a rule instead of the server (status, body, delay, times, lost), change the server's real JSON answer with `patch` (a JSON object deep-merged into it; `{ $add: [...] }` or `{ $remove: [...] }` in a list's place changes that list; status and headers stay the server's), or hold requests with `hold` and let them go with `release`: for a loading state that must stay on screen while you look at it. Held requests wait before any rule or the network sees them; `release` (optionally with a route) sends them on, `clear` drops everything, patches included, and lets them go. `list` shows what is held and each patch's hits. `socket` (a part of a WebSocket's URL) with `message` (a part of its text) and one of `drop`, `hold`, `release`, `patch` or `remove` does the same to the messages a server pushes, which would otherwise undo a mocked answer.",
    positionals: [
      {
        name: 'route',
        help: "'GET /path' (a bare path matches any method; a path and query, never a full URL, which is refused; `*` is one path segment or part of one, `**` any number, a leading `^` a regular expression)",
      },
    ],
    mcp: 'core',
    flags: {
      status: { type: 'number', help: 'HTTP status to answer', default: 200, value: 'code' },
      body: { type: 'string', help: 'JSON body', value: 'json' },
      patch: {
        type: 'string',
        help: "let the request reach the server and deep-merge this JSON object into the JSON body of its answer (status and headers stay the server's)",
        value: 'json',
      },
      remove: {
        type: 'string',
        help: 'with or without --patch: delete these keys from the JSON of the real answer, dotted paths separated by commas or a JSON list (user,data.items.0); a null in --patch sets null',
        value: 'paths',
      },
      delay: { type: 'number', help: 'answer after', value: 'ms' },
      times: { type: 'number', help: 'only this many times (1 or more; leave it out for no limit)', value: 'n' },
      sticky: { type: 'boolean', help: 'keep the rule across an app reset' },
      lost: { type: 'boolean', help: 'let the request reach the server and fail it on the way back' },
      hold: { type: 'boolean', help: 'hold matching requests where they are until --release (the route is required; --times holds only the first n)' },
      release: { type: 'boolean', help: 'let held requests go on: all of them (and every held socket message), or those matching the route' },
      socket: {
        type: 'string',
        help: 'instead of a route: messages a WebSocket brings the app, on the sockets whose URL holds this (a leading ^: a regular expression), with one of --drop, --hold, --patch, --remove or --release',
        value: 'url part',
      },
      message: {
        type: 'string',
        help: 'with --socket: only messages whose text holds this, as the server sent it (a leading ^: a regular expression)',
        value: 'text',
      },
      drop: { type: 'boolean', help: 'with --socket: the app never gets the matching messages' },
      clear: { type: 'boolean', help: 'drop every rule, patch and gate, and let held requests go' },
      list: { type: 'boolean', help: 'show the rules, the patches, the gates and what is held' },
    },
    example:
      "mock 'GET /path' [--status 500] [--body <json>] [--delay <ms>] [--times <n>] [--sticky] [--lost] | mock 'GET /path' --patch '{\"key\":\"value\"}' [--remove <paths>] [--times <n>] | mock 'GET /path' --hold [--times <n>] [--sticky] | mock --release ['GET /path'] | mock --socket /path [--message <text>] --drop|--hold|--release|--patch <json>|--remove <paths> [--times <n>] | --clear | --list",
    needs: 'app',
    run: async (ctx) => {
      if ((['socket', 'message', 'drop'] as const).some((f) => ctx.flags[f] !== undefined && ctx.flags[f] !== false)) return mockSocket(ctx);
      // A lost request never gets an answer to shape: a status, a body or a delay would be dropped without a word.
      const shaped = (['status', 'body', 'delay'] as const).filter((f) => ctx.flags[f] !== undefined && !(f === 'status' && ctx.flags[f] === 200));
      if (ctx.flags.lost && shaped.length) return { text: `--lost loses the server's answer: --${shaped.join(', --')} would have nothing to shape`, code: 2 };
      const held = (['hold', 'release'] as const).filter((f) => ctx.flags[f]);
      if (held.length === 2) return { text: '--hold and --release are two commands: hold first, release later', code: 2 };
      const alone =
        held.length === 1
          ? (['status', 'body', 'delay', 'lost'] as const).filter((f) => ctx.flags[f] !== undefined && !(f === 'status' && ctx.flags[f] === 200))
          : [];
      if (alone.length) return { text: `--${held[0]} takes no answer to shape: --${alone.join(', --')} would be dropped`, code: 2 };
      const removed = ctx.flags.remove === undefined ? undefined : removeProblem(String(ctx.flags.remove));
      if (removed && 'text' in removed) return removed;
      const patch =
        ctx.flags.patch === undefined && removed === undefined
          ? undefined
          : patchProblem(ctx.flags.patch === undefined ? '{}' : String(ctx.flags.patch), ctx.flags);
      if (patch && 'text' in patch) return patch;
      const url = fullUrlRoute(ctx.args[0]) ?? manyMethodsRoute(ctx.args[0]) ?? unanchoredRoute(ctx.args[0]);
      if (url) return { text: url, code: 2 };
      const times = mockTimesProblem(ctx.flags.times);
      if (times) return { text: times.replace("the mock's times", '--times').replace('Leave times out', 'Leave --times out'), code: 2 };
      const device = await ctx.device();
      if (ctx.flags.clear) {
        const cleared = (await device.command('netmock', { action: 'clear' })) as object;
        // An agent older than --patch has no patches to clear.
        const patches = await device.command('netpatch', { action: 'clear' }).catch(() => undefined);
        const sockets = await device.command('socketmock', { action: 'clear' }).catch(() => undefined);
        return { json: { ...cleared, ...(patches as object | undefined), ...(sockets as object | undefined) } };
      }
      const gate = (): { method: string; path: string } | undefined => {
        if (!ctx.args[0]) return undefined;
        const [method, path] = routeParts(ctx.args[0]);
        return { method, path };
      };
      if (ctx.flags.release) {
        const released = (await device.command('netmock', { action: 'release', ...gate() })) as object;
        if (ctx.args[0]) return { json: released };
        const messages = (await device.command('socketmock', { action: 'release' }).catch(() => undefined)) as { released?: number } | undefined;
        return { json: { ...released, ...(messages?.released ? { releasedMessages: messages.released } : {}) } };
      }
      if (ctx.flags.hold) {
        if (!ctx.args[0]) throw new Error("mock --hold needs 'METHOD /path' (what to hold)");
        return { json: await device.command('netmock', mockRuleOf(ctx.args, ctx.flags)) };
      }
      if (ctx.flags.list) {
        const rules = {
          ...((await device.command('netmock', { action: 'list' })) as object),
          ...((await device.command('netpatch', { action: 'list' }).catch(() => undefined)) as object | undefined),
          ...((await device.command('socketmock', { action: 'list' }).catch(() => undefined)) as object | undefined),
        };
        return { text: JSON.stringify(rules, null, 2), json: rules };
      }
      if (!ctx.args[0]) throw new Error("mock needs 'METHOD /path' (or --clear, --list)");
      const [method, route] = routeParts(ctx.args[0]);
      if (patch) {
        // Patched in the app's own agent on every host: a host's netmock answers before the network and never sees the server's answer.
        const added = await device
          .command('netpatch', { action: 'add', method, path: route, patch: patch.json, ...(removed ? { remove: removed.paths } : {}), times: ctx.flags.times })
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            throw /Unknown method netpatch|no command netpatch/.test(message)
              ? new Error("this app's lynkeus-agent predates mock --patch: update lynkeus-agent")
              : error;
          });
        // An agent that predates --remove keeps the patch and drops the paths without a word: take the rule back out.
        if (removed && (added as { removes?: unknown } | undefined)?.removes === undefined) {
          await device.command('netpatch', { action: 'clear' }).catch(() => undefined);
          throw new Error("this app's lynkeus-agent predates mock --remove: update lynkeus-agent");
        }
        return { json: added };
      }
      // The same rule a host started for a case was given (cases/netPresets.ts), so the host takes this for that one.
      return { json: await device.command('netmock', mockRuleOf(ctx.args, ctx.flags)) };
    },
  }),
  define({
    name: 'os permissions',
    group: 'os',
    summary: 'Simulator: grant, revoke or reset a permission for the app',
    positionals: [
      { name: 'action', help: 'grant | revoke | reset', required: true },
      { name: 'service', help: 'camera, photos, location, microphone, contacts, …', required: true },
    ],
    flags: { device: deviceFlag },
    needs: 'app',
    run: simulator('permissions'),
  }),
  define({
    name: 'os push',
    group: 'os',
    summary: 'Simulator: deliver a push notification to the app',
    positionals: [{ name: 'payload', help: '\'{"alert":"…"}\' or a .json file', required: true }],
    flags: { device: deviceFlag },
    needs: 'app',
    run: simulator('push'),
  }),
  define({
    name: 'os appearance',
    group: 'os',
    summary: 'Simulator: light or dark',
    positionals: [{ name: 'mode', help: 'light | dark', required: true }],
    flags: { device: deviceFlag },
    needs: 'app',
    run: simulator('appearance'),
  }),
  define({
    name: 'os location',
    group: 'os',
    summary: 'Simulator: where the device is',
    positionals: [{ name: 'where', help: '<lat>,<lon> | clear', required: true }],
    flags: { device: deviceFlag },
    needs: 'app',
    run: simulator('location'),
  }),
  define({
    name: 'os language',
    group: 'os',
    summary: 'Simulator: relaunch the app in a locale; Android (API 33+): set the app’s own locale',
    mcp: 'core',
    positionals: [{ name: 'tag', help: 'de-DE, en-US, … (default: the locale in lynkeus.config.json)' }],
    flags: {
      app: { type: 'string', help: 'the app to relaunch on a simulator or emulator (default: the config’s app)', value: 'bundleId' },
      device: deviceFlag,
    },
    details:
      'Acts on the device the app is attached to: the simulator for an iOS app, the emulator or phone for an Android one. With several devices up, pick one with the global `--device` (or `LYNKEUS_DEVICE`). On Android it sets the app’s own locale with `cmd locale set-app-locales`, which needs API 33+. Every relaunch Lynkeus makes keeps it (iOS gets the same launch arguments again). A language the app stores itself (an in-app picker saved in its storage) wins over it: reset that in the app too, or the app keeps the language it saved.',
    needs: 'app',
    run: async (ctx) => {
      const tag = ctx.args[0] ?? ctx.config.locale?.languageTag ?? ctx.config.language;
      if (!tag) throw new Error('os language needs a tag, or `locale` in lynkeus.config.json');
      // A host has no OS to switch: what the launch pinned is what it runs in.
      const server = ctx.flags.device ? undefined : (await ctx.device()).server;
      if (server?.hello && !onPhone(server)) {
        const runs = server.hello.locale;
        if (sameLocale(runs, String(tag))) return { text: `already in ${runs}: nothing to relaunch`, json: { ran: [] } };
        return {
          text: `this host has no language switch (it runs in ${runs ?? 'a language of its own'}: pin the one the cases want with launch.locale)`,
          code: 1,
        };
      }
      return simulator('language')({ ...ctx, args: [tag] });
    },
  }),
];
