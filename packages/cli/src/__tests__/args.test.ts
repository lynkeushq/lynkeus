import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pairs, parseArgs, splitLine, UsageError } from '../args.js';
import { driveCommands } from '../commands/drive.js';
import { headlessCommands } from '../commands/headless.js';
import { skillCommands } from '../commands/skill.js';
import { mapCommands } from '../commands/map.js';
import { osCommands } from '../commands/os.js';
import { describeCrawl } from '../commands/crawl.js';
import { runsCommands } from '../commands/runs.js';
import { argvFor, schemaFor } from '../mcp/server.js';
import { argvFor as stepArgv } from '../cases/runner.js';

const FLAGS = {
  direct: { type: 'boolean' as const, help: '' },
  depth: { type: 'number' as const, help: '', default: 4 },
  var: { type: 'list' as const, help: '' },
  out: { type: 'string' as const, help: '' },
};

test('booleans never eat the next positional; numbers are numbers; lists collect', () => {
  const p = parseArgs(
    ['--direct', 'a.ts', 'b.ts', '--depth', '2', '--var', 'x=1', '--var', 'y=2'],
    [{ name: 'file', help: '', required: true, rest: true }],
    FLAGS,
  );
  assert.deepEqual(p.args, ['a.ts', 'b.ts']);
  assert.equal(p.flags.direct, true);
  assert.equal(p.flags.depth, 2);
  assert.deepEqual(p.flags.var, ['x=1', 'y=2']);
  assert.deepEqual(pairs(p.flags.var as string[]), { x: '1', y: '2' });
});

test('defaults, --no-flag, --flag=value and passthrough after --', () => {
  const p = parseArgs(['--no-direct', '--out=x.json', '--', '--jest-flag'], [], FLAGS);
  assert.equal(p.flags.direct, false);
  assert.equal(p.flags.depth, 4);
  assert.equal(p.flags.out, 'x.json');
  assert.deepEqual(p.passthrough, ['--jest-flag']);
});

test('unknown flags, missing values and missing positionals are usage errors that name what exists', () => {
  assert.throws(
    () => parseArgs(['--nope'], [], FLAGS),
    (e: unknown) => e instanceof UsageError && /--direct/.test((e as Error).message),
  );
  assert.throws(() => parseArgs(['--depth', '--direct'], [], FLAGS), /--depth needs a value/);
  assert.throws(() => parseArgs(['--depth', 'x'], [], FLAGS), /expects a number/);
  assert.throws(() => parseArgs([], [{ name: 'target', help: '', required: true }], FLAGS), /missing <target>/);
  assert.throws(() => parseArgs(['a', 'b'], [{ name: 'one', help: '' }], FLAGS), /unexpected argument "b"/);
});

test('a session line splits on spaces and keeps quoted text together', () => {
  assert.deepEqual(splitLine('press "Comenzar ya" --hold 200'), ['press', 'Comenzar ya', '--hold', '200']);
});

test('every command is named once, documented, and its aliases are unique', () => {
  const all = [...driveCommands, ...osCommands, ...mapCommands, ...runsCommands, ...headlessCommands];
  const names = new Set<string>();
  for (const c of all) {
    assert.ok(c.summary.length > 10, `${c.name} has a summary`);
    assert.ok(!names.has(c.name), `${c.name} defined once`);
    names.add(c.name);
    for (const a of c.aliases ?? []) {
      assert.ok(!names.has(a), `${a} unique`);
      names.add(a);
    }
    for (const [flag, spec] of Object.entries(c.flags ?? {})) assert.ok(spec.help, `${c.name} --${flag} has help`);
    for (const p of c.positionals ?? []) assert.ok(p.help, `${c.name} <${p.name}> has help`);
  }
  for (const short of ['plan', 'deeplink', 'appstate', 'network', 'clock', 'biometrics', 'scan', 'gallery', 'headless'])
    assert.ok(names.has(short), `${short} accepted`);
});

test('MCP serves a small core by default and everything else on request', () => {
  const all = [...driveCommands, ...osCommands, ...mapCommands, ...runsCommands, ...headlessCommands, ...skillCommands];
  const core = all.filter((c) => c.mcp === 'core').map((c) => c.name);
  assert.deepEqual(core.sort(), [
    'back',
    'call',
    'crawl',
    'guide',
    'headless doctor',
    'headless init',
    'init',
    'map plan',
    'map show',
    'mock',
    'os appstate',
    'os deeplink',
    'os language',
    'os notification',
    'press',
    'record',
    'screen',
    'smoke',
    'status',
    'swipe',
    'type',
    'wait',
    'why',
  ]);
});

test('crawl over MCP is one level and a few presses unless the call asks for more', () => {
  const crawl = runsCommands.find((c) => c.name === 'crawl')!;
  assert.deepEqual(argvFor(crawl, {}), ['crawl', '--depth', '1', '--max', '12']);
  assert.deepEqual(argvFor(crawl, { max: 80, depth: 3, Route: 'Settings.Main' }), ['crawl', 'Settings.Main', '--depth', '3', '--max', '80']);
  const { properties } = schemaFor(crawl);
  assert.match(properties.max!.description, /default 12/);
  assert.equal(properties.verbose, undefined);
  for (const flag of Object.keys(crawl.mcpDefaults ?? {})) assert.ok(crawl.flags?.[flag], `crawl has --${flag}`);
});

test("a crawl's answer is a few lines: screens, new edges, problems, never one per press", () => {
  const press = (i: number) => ({ from: 'k', fromRoute: 'Home', button: { testId: `item-${i}` }, to: 'k', toRoute: 'Home', ms: 1, problems: [] });
  const text = describeCrawl({
    transitions: [
      ...Array.from({ length: 30 }, (_, i) => press(i)),
      { from: 'k', fromRoute: 'Home', button: { testId: 'menu' }, to: 'm', toRoute: 'Home', toLayer: 'menu', ms: 1, problems: [] },
      {
        from: 'k',
        fromRoute: 'Home',
        button: { text: 'Buy' },
        to: 'c',
        toRoute: 'Checkout',
        ms: 1,
        problems: ['500 POST /api/cart'],
        wrote: ['POST /api/cart'],
      },
    ],
    learned: ['Home #menu → Home#menu', 'Home "Buy" → Checkout'],
    reinforced: 1,
    seconds: 9,
    spent: true,
    outDir: '/tmp/crawl',
  });
  assert.match(text, /32 presses on 3 screens in 9s; 2 new edges \(1 seen again\), 1 problems/);
  assert.match(text, /screens: Checkout, Home, Home#menu/);
  assert.match(text, /Home "Buy" → Checkout: 500 POST \/api\/cart/);
  assert.match(text, /not explored past/);
  assert.match(text, /crawl again/);
  assert.doesNotMatch(text, /item-3/);
  assert.ok(text.split('\n').length < 15);
});

test('what MCP leaves out of a tool is still a flag of the command', () => {
  for (const c of [...driveCommands, ...osCommands, ...mapCommands, ...runsCommands, ...headlessCommands]) {
    for (const flag of c.mcpOmit ?? []) assert.ok(c.flags?.[flag], `${c.name} omits --${flag}, which it does not have`);
  }
});

test('mock --lost refuses a status, a body or a delay, which a lost answer would drop', async () => {
  const mock = osCommands.find((c) => c.name === 'mock')!;
  const ctx = (flags: Record<string, unknown>) =>
    ({ args: ['GET /x'], flags: { status: 200, ...flags }, device: () => Promise.reject(new Error('no app')) }) as unknown as Parameters<typeof mock.run>[0];
  const refused = (await mock.run(ctx({ lost: true, status: 500, delay: 100 }))) as { code?: number; text?: string };
  assert.equal(refused.code, 2);
  assert.match(refused.text ?? '', /--status, --delay/);
  await assert.rejects(Promise.resolve(mock.run(ctx({ lost: true }))), /no app/);
});

test('mock refuses a full URL before it reaches the app, and names the path to write', async () => {
  const mock = osCommands.find((c) => c.name === 'mock')!;
  const ctx = (route: string, flags: Record<string, unknown> = {}) =>
    ({ args: [route], flags: { status: 200, ...flags }, device: () => Promise.reject(new Error('no app')) }) as unknown as Parameters<typeof mock.run>[0];
  const refused = (await mock.run(ctx('GET https://api.example.com/v1/me'))) as { code?: number; text?: string };
  assert.equal(refused.code, 2);
  assert.match(refused.text ?? '', /is a full URL.*write "GET \/v1\/me"/);
  assert.equal(((await mock.run(ctx('https://api.example.com/v1/me', { hold: true }))) as { code?: number }).code, 2);
  await assert.rejects(Promise.resolve(mock.run(ctx('GET /v1/me'))), /no app/);
});

test('mock --patch takes a JSON object and nothing that answers in place of the server', async () => {
  const mock = osCommands.find((c) => c.name === 'mock')!;
  const sent: unknown[] = [];
  const ctx = (flags: Record<string, unknown>, answer: (method: string, params: unknown) => unknown = () => ({ patches: 1 })) =>
    ({
      args: ['GET /api/user'],
      flags: { status: 200, ...flags },
      device: async () => ({
        command: async (method: string, params: unknown) => {
          sent.push([method, params]);
          return answer(method, params);
        },
      }),
    }) as unknown as Parameters<typeof mock.run>[0];
  const run = async (flags: Record<string, unknown>) => (await mock.run(ctx(flags))) as { code?: number; text?: string; json?: unknown };

  for (const [flags, named] of [
    [{ status: 500 }, '--status'],
    [{ body: '{}' }, '--body'],
    [{ lost: true }, '--lost'],
    [{ hold: true }, '--hold'],
    [{ release: true }, '--release'],
  ] as const) {
    const refused = await run({ patch: '{"can_serve":"no"}', ...flags });
    assert.equal(refused.code, 2, named);
    assert.match(refused.text ?? '', new RegExp(`--patch keeps the server's answer.*${named}`));
  }
  assert.match((await run({ patch: '[1]' })).text ?? '', /takes a JSON object/);
  assert.match((await run({ patch: '{can_serve: no}' })).text ?? '', /takes a JSON object, like/);
  assert.deepEqual(sent, []);

  assert.deepEqual((await run({ patch: '{"can_serve":"no"}', times: 2, sticky: true })).json, { patches: 1 });
  assert.deepEqual(sent, [['netpatch', { action: 'add', method: 'GET', path: '/api/user', patch: { can_serve: 'no' }, times: 2 }]]);

  const older = () => {
    throw new Error('Unknown method netpatch');
  };
  await assert.rejects(Promise.resolve(mock.run(ctx({ patch: '{"a":1}' }, older))), /predates mock --patch: update lynkeus-agent/);
  // --clear and --list take in the patches, and still work with an agent that has none.
  sent.length = 0;
  const cleared = await mock.run(ctx({ clear: true }, (method) => (method === 'netpatch' ? older() : { rules: 0 })));
  assert.deepEqual((cleared as { json: unknown }).json, { rules: 0 });
  assert.deepEqual(
    sent.map((s) => (s as [string])[0]),
    ['netmock', 'netpatch', 'socketmock'],
  );
  const listed = await mock.run(
    ctx({ list: true }, (method) => (method === 'netpatch' ? { patches: [{ path: '/api/user', hits: 1 }] } : { rules: [], holds: [] })),
  );
  assert.deepEqual((listed as { json: unknown }).json, { rules: [], holds: [], patches: [{ path: '/api/user', hits: 1 }] });
});

test("a case's app.mock with a patch becomes mock --patch with the patch as JSON", () => {
  const mock = osCommands.find((c) => c.name === 'mock')!;
  assert.deepEqual(stepArgv(mock, { route: 'GET /api/user', patch: { can_serve: 'no' }, sticky: true }), [
    'mock',
    'GET /api/user',
    '--patch',
    '{"can_serve":"no"}',
    '--sticky',
  ]);
});

test('os language takes the app, as the CLI flag does', () => {
  const language = osCommands.find((c) => c.name === 'os language');
  assert.ok(language?.flags?.app);
  assert.ok(!language.mcpOmit?.includes('app'));
});

test("over MCP a tool takes a case step's spelling, and case coverage answers its whole result as JSON when asked", async () => {
  const { stepSpelling } = await import('../mcp/server.js');
  const { coverageCommands } = await import('../commands/coverage.js');
  const wait = driveCommands.find((c) => c.name === 'wait')!;
  assert.deepEqual(argvFor(wait, stepSpelling(wait, { target: 'Pay.Success', timeoutMs: 15000 })), ['wait', 'Pay.Success', '--timeout', '15000']);
  assert.deepEqual(argvFor(wait, stepSpelling(wait, { testId: 'done' })), ['wait', '#done']);
  assert.deepEqual(stepSpelling(wait, { what: 'Home', timeout: 1 }), { what: 'Home', timeout: 1 });
  const coverage = coverageCommands.find((c) => c.name === 'case coverage')!;
  assert.equal(schemaFor(coverage).properties.json?.type, 'boolean');
  assert.deepEqual(argvFor(coverage, { json: true }), ['case', 'coverage']);
  assert.equal(schemaFor(wait).properties.json, undefined);
});

test('mock --remove deletes paths from the real answer, alone or with --patch, and refuses an agent that would drop them', async () => {
  const mock = osCommands.find((c) => c.name === 'mock')!;
  const sent: unknown[] = [];
  const ctx = (flags: Record<string, unknown>, answer: (method: string, params: unknown) => unknown = () => ({ patches: 1, removes: 1 })) =>
    ({
      args: ['GET /api/user'],
      flags: { status: 200, ...flags },
      device: async () => ({
        command: async (method: string, params: unknown) => {
          sent.push([method, params]);
          return answer(method, params);
        },
      }),
    }) as unknown as Parameters<typeof mock.run>[0];
  const run = async (flags: Record<string, unknown>, answer?: (method: string, params: unknown) => unknown) =>
    (await mock.run(ctx(flags, answer))) as { code?: number; text?: string; json?: unknown };

  assert.deepEqual((await run({ remove: 'user, data.items.0' })).json, { patches: 1, removes: 1 });
  assert.deepEqual(sent.at(-1), [
    'netpatch',
    { action: 'add', method: 'GET', path: '/api/user', patch: {}, remove: ['user', 'data.items.0'], times: undefined },
  ]);
  await run({ patch: '{"plan":"pro"}', remove: '["user"]' });
  assert.deepEqual(sent.at(-1), ['netpatch', { action: 'add', method: 'GET', path: '/api/user', patch: { plan: 'pro' }, remove: ['user'], times: undefined }]);
  const refused = await run({ remove: 'user', status: 500 });
  assert.equal(refused.code, 2);
  assert.match(refused.text ?? '', /--remove keeps the server's answer.*--status/);
  assert.match((await run({ remove: 'user..name' })).text ?? '', /takes dotted paths/);
  sent.length = 0;
  await assert.rejects(Promise.resolve(mock.run(ctx({ remove: 'user' }, () => ({ patches: 1 })))), /predates mock --remove: update lynkeus-agent/);
  assert.deepEqual(
    sent.map((s) => (s as [string, { action: string }])[1].action),
    ['add', 'clear'],
  );
  assert.deepEqual(stepArgv(mock, { route: 'GET /api/user', remove: ['user', 'data.items.0'] }), [
    'mock',
    'GET /api/user',
    '--remove',
    '["user","data.items.0"]',
  ]);
});

test('mock --socket asks the agent to drop, hold, release or change the messages of a WebSocket', async () => {
  const mock = osCommands.find((c) => c.name === 'mock')!;
  const sent: unknown[] = [];
  const run = async (flags: Record<string, unknown>, args: string[] = [], answer: () => unknown = () => ({ sockets: 1 })) =>
    (await mock.run({
      args,
      flags: { status: 200, ...flags },
      device: async () => ({
        command: async (method: string, params: unknown) => {
          sent.push([method, JSON.parse(JSON.stringify(params))]);
          return answer();
        },
      }),
    } as unknown as Parameters<typeof mock.run>[0])) as { code?: number; text?: string; json?: unknown };

  for (const [flags, said, args] of [
    [{ drop: true }, /--drop is about a WebSocket's messages: name the socket/],
    [{ message: 'a' }, /--message is about/],
    [{ socket: '/cable' }, /takes one of --drop, --hold, --release, or --patch and --remove$/],
    [{ socket: '/cable', drop: true, hold: true }, /not 2 of them/],
    [{ socket: '/cable', drop: true, patch: '{}' }, /not 2 of them/],
    [{ socket: '/cable', drop: true, status: 500 }, /--status cannot go with --socket/],
    [{ socket: '/cable', drop: true, times: 0 }, /whole number from 1/],
    [{ socket: '', drop: true }, /--socket is empty/],
    [{ socket: '/cable', message: '^(', drop: true }, /--message starts with \^/],
    [{ socket: '/cable', patch: '[1]' }, /takes a JSON object/],
    [{ socket: '/cable', drop: true }, /a route names HTTP requests/, ['GET /a']],
  ] as [Record<string, unknown>, RegExp, string[]?][]) {
    const refused = await run(flags, args);
    assert.equal(refused.code, 2, JSON.stringify(flags));
    assert.match(refused.text ?? '', said);
  }
  assert.deepEqual(sent, []);

  await run({ socket: '/cable', message: 'balance', drop: true, times: 2 });
  await run({ socket: '/cable', patch: '{"a":1}', remove: 'b.c' });
  await run({ socket: '/cable', hold: true });
  await run({ socket: '/cable', release: true });
  assert.deepEqual(sent, [
    ['socketmock', { action: 'add', socket: '/cable', message: 'balance', does: 'drop', times: 2 }],
    ['socketmock', { action: 'add', socket: '/cable', does: 'patch', patch: { a: 1 }, remove: ['b.c'] }],
    ['socketmock', { action: 'add', socket: '/cable', does: 'hold' }],
    ['socketmock', { action: 'release', socket: '/cable' }],
  ]);
  await assert.rejects(
    run({ socket: '/cable', drop: true }, [], () => {
      throw new Error('Unknown method socketmock');
    }),
    /predates mock --socket: update lynkeus-agent/,
  );
});
