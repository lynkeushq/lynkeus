import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { changesOfRun, describeChanges, flakes, listRuns, plan, pushRun, serviceBase, startLiveRun, tarOf } from '../commands/report.js';

const runDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-push-'));
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ schema: 1, startedAt: '2026-10-10T00:00:00Z' }));
  const line = {
    id: 'home',
    result: 'passed',
    video: 'home/video.mp4',
    steps: [{ step: 'app.login', screenshot: 'home/01-app-login.png' }, { step: 'checkout' }],
  };
  fs.writeFileSync(path.join(dir, 'cases.jsonl'), `${JSON.stringify(line)}\n`);
  fs.mkdirSync(path.join(dir, 'home'));
  fs.writeFileSync(path.join(dir, 'home/01-app-login.png'), 'png');
  fs.writeFileSync(path.join(dir, 'home/video.mp4'), 'film');
  return dir;
};

const localService = async (handler: RequestListener) => {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { server, url: `http://127.0.0.1:${address.port}` };
};

const closeService = async (server: Server) => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
};

// A service on a plan that keeps frames and refuses films.
const filmlessService = () => {
  const asked: { method: string; path: string; auth: string | null }[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push({ method: init?.method ?? 'GET', path: url.pathname, auth: new Headers(init?.headers).get('authorization') });
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.pathname === '/v1/runs') return reply(201, { id: 'r1', url: 'https://reports.test/r/abc' });
    if (url.pathname.endsWith('.mp4')) return reply(402, { error: 'films are not kept on this plan' });
    if (url.pathname.endsWith('/finish')) return reply(200, { url: 'https://reports.test/r/abc' });
    if (url.searchParams.has('part')) return reply(200, { cases: 1, part: Number(url.searchParams.get('part')) });
    return reply(200, {});
  }) as typeof fetch;
  return { fake, asked };
};

test('a run goes up as its run file, its cases and the files they name, and a film the plan refuses is said so', async () => {
  const { fake, asked } = filmlessService();
  const pushed = await pushRun(runDir(), { url: 'https://reports.test/', key: 'lk_1', project: 'example-app', fetch: fake });
  assert.equal(pushed.url, 'https://reports.test/r/abc');
  assert.equal(pushed.files, 1);
  assert.deepEqual(pushed.refused, ['home/video.mp4']);
  assert.deepEqual(
    asked.map((a) => `${a.method} ${a.path}`),
    ['POST /v1/runs', 'PUT /v1/runs/r1/cases', 'POST /v1/runs/r1/finish', 'PUT /v1/runs/r1/bundle', 'PUT /v1/runs/r1/files/home/video.mp4'],
  );
  assert.ok(asked.every((a) => a.auth === 'Bearer lk_1'));
});

test('a failed case’s frame gets a link a pull request comment can show, kept beside the run', async () => {
  const dir = runDir();
  fs.writeFileSync(
    path.join(dir, 'cases.jsonl'),
    `${JSON.stringify({ id: 'home', result: 'failed', steps: [{ step: 'app.login', status: 'failed', screenshot: 'home/01-app-login.png' }] })}\n`,
  );
  const asked: string[] = [];
  const service = (links: boolean) =>
    (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/pictures')) asked.push(String(init?.body));
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      if (url.pathname === '/v1/runs') return reply(201, { id: 'r1', url: 'https://reports.test/r/abc' });
      if (url.pathname.endsWith('/finish')) return reply(200, { url: 'https://reports.test/r/abc' });
      if (url.pathname.endsWith('/pictures'))
        return links ? reply(200, { pictures: { 'home/01-app-login.png': 'https://reports.test/p/ab.png' } }) : reply(404, { error: 'not found' });
      return reply(200, {});
    }) as typeof fetch;
  await pushRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: service(true) });
  assert.deepEqual(asked, [JSON.stringify({ paths: ['home/01-app-login.png'] })]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'pictures.json'), 'utf8')), { 'home/01-app-login.png': 'https://reports.test/p/ab.png' });
  // A service from before the links: no file, so the comment shows no picture rather than a broken one.
  fs.rmSync(path.join(dir, 'push.json'), { force: true });
  await pushRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: service(false) });
  assert.ok(!fs.existsSync(path.join(dir, 'pictures.json')));
});

test('a case cannot read a file outside its run directory', async () => {
  const dir = runDir();
  const secret = path.join(os.tmpdir(), 'lynkeus-upload-secret.txt');
  fs.writeFileSync(secret, 'top-secret');
  const escaped = path.relative(dir, secret);
  const line = { id: 'home', result: 'passed', steps: [{ step: 'app.login', screenshot: escaped }] };
  fs.writeFileSync(path.join(dir, 'cases.jsonl'), `${JSON.stringify(line)}\n`);
  const { fake } = filmlessService();
  await assert.rejects(pushRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: fake }), /escapes the run directory/);
  fs.unlinkSync(secret);
});

test('a case cannot upload a symlink that points outside its run directory', async () => {
  const dir = runDir();
  const secret = path.join(os.tmpdir(), `lynkeus-upload-symlink-${process.pid}.txt`);
  fs.writeFileSync(secret, 'top-secret-from-symlink');
  fs.unlinkSync(path.join(dir, 'home/01-app-login.png'));
  fs.symlinkSync(secret, path.join(dir, 'home/01-app-login.png'));
  const uploaded: Uint8Array[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.body instanceof Uint8Array) uploaded.push(init.body);
    const url = new URL(String(input));
    if (url.pathname === '/v1/runs') return new Response(JSON.stringify({ id: 'r1' }), { status: 201 });
    if (url.pathname.endsWith('/finish')) return new Response(JSON.stringify({ url: 'https://reports.test/r/abc' }));
    return new Response('{}');
  }) as typeof fetch;
  try {
    await assert.rejects(pushRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: fake }), /escapes the run directory/);
    assert.ok(!uploaded.some((body) => Buffer.from(body).includes('top-secret-from-symlink')));
  } finally {
    fs.unlinkSync(secret);
  }
});

test('a symlink swapped after realpath validation cannot leak a file', async () => {
  const dir = runDir();
  const secret = path.join(os.tmpdir(), `lynkeus-race-secret-${process.pid}.txt`);
  fs.writeFileSync(secret, 'top-secret-from-race');
  const originalOpen = fs.openSync;
  fs.openSync = ((target: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    if (String(target).endsWith('01-app-login.png')) {
      fs.unlinkSync(target);
      fs.symlinkSync(secret, target);
    }
    return originalOpen(target, flags, mode);
  }) as typeof fs.openSync;
  try {
    await assert.rejects(pushRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: filmlessService().fake }), /escapes the run directory/);
  } finally {
    fs.openSync = originalOpen;
    fs.unlinkSync(secret);
  }
});

test('a hardlink to a file outside the run is refused', async () => {
  const dir = runDir();
  const secret = path.join(os.tmpdir(), `lynkeus-hardlink-secret-${process.pid}.txt`);
  fs.writeFileSync(secret, 'top-secret-from-hardlink');
  fs.unlinkSync(path.join(dir, 'home/01-app-login.png'));
  fs.linkSync(secret, path.join(dir, 'home/01-app-login.png'));
  try {
    await assert.rejects(pushRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: filmlessService().fake }), /escapes the run directory/);
  } finally {
    fs.unlinkSync(secret);
  }
});

test('report uploads require HTTPS outside loopback', async () => {
  await assert.rejects(pushRun(runDir(), { url: 'http://reports.test', key: 'lk_1', project: 'x', fetch: filmlessService().fake }), /HTTPS/);
});

test('a report service redirect is not followed to another host', async () => {
  let calls = 0;
  const fake = (async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: 'https://evil.test/' } });
  }) as typeof fetch;
  await assert.rejects(pushRun(runDir(), { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: fake }), /creating the run/);
  assert.equal(calls, 1);
});

test('a legacy whole-case upload is not redirected with its report data', async () => {
  const received: string[] = [];
  const capture = await localService((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      received.push(body);
      res.end('{}');
    });
  });
  const service = await localService((req, res) => {
    if (req.url === '/v1/runs') {
      res.writeHead(201).end(JSON.stringify({ id: 'r1' }));
    } else if (req.url?.startsWith('/v1/runs/r1/cases?part=')) {
      res.end(JSON.stringify({ cases: 1 }));
    } else if (req.url === '/v1/runs/r1/cases') {
      res.writeHead(307, { location: `${capture.url}/stolen` }).end();
    } else if (req.url?.endsWith('/finish')) {
      res.end(JSON.stringify({ url: 'https://reports.test/r/abc' }));
    } else {
      res.end('{}');
    }
  });
  try {
    await assert.rejects(pushRun(runDir(), { url: service.url, key: 'lk_1', project: 'x' }), /sending its cases:.*307/);
    assert.ok(!received.some((body) => body.includes('"id":"home"')));
  } finally {
    await closeService(service.server);
    await closeService(capture.server);
  }
});

test('finishing a run is not redirected to another service', async () => {
  let captured = 0;
  const capture = await localService((_req, res) => {
    captured += 1;
    res.end(JSON.stringify({ url: 'https://reports.test/r/abc' }));
  });
  const service = await localService((req, res) => {
    if (req.url === '/v1/runs') {
      res.writeHead(201).end(JSON.stringify({ id: 'r1' }));
    } else if (req.url?.startsWith('/v1/runs/r1/cases?part=')) {
      res.end(JSON.stringify({ cases: 1, part: 0 }));
    } else if (req.url?.endsWith('/finish')) {
      res.writeHead(307, { location: `${capture.url}/stolen` }).end();
    } else {
      res.end('{}');
    }
  });
  try {
    await assert.rejects(pushRun(runDir(), { url: service.url, key: 'lk_1', project: 'x' }), /finishing the run:.*307/);
    assert.equal(captured, 0);
  } finally {
    await closeService(service.server);
    await closeService(capture.server);
  }
});

test('a case’s frames go as one tar, and one by one to a service from before bundles', async () => {
  const sent: Record<string, Uint8Array> = {};
  const older = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/v1/runs') return new Response(JSON.stringify({ id: 'r1' }), { status: 201 });
    if (url.pathname.endsWith('/bundle')) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    if (url.pathname.endsWith('/finish')) return new Response(JSON.stringify({ url: 'https://reports.test/r/abc' }));
    if (init?.body instanceof Uint8Array) sent[url.pathname] = init.body;
    return new Response('{}');
  }) as typeof fetch;
  const pushed = await pushRun(runDir(), { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: older });
  assert.equal(pushed.files, 2);
  assert.equal(Buffer.from(sent['/v1/runs/r1/files/home/01-app-login.png']!).toString(), 'png');

  const tar = tarOf([['home/01-app-login.png', Buffer.from('png')]]);
  assert.equal(tar.length % 512, 0);
  assert.equal(Buffer.from(tar.subarray(0, 100)).toString().replace(/\0+$/, ''), '01-app-login.png');
  assert.equal(Buffer.from(tar.subarray(345, 500)).toString().replace(/\0+$/, ''), 'home');
  assert.equal(Number.parseInt(Buffer.from(tar.subarray(124, 135)).toString(), 8), 3);
  assert.equal(Buffer.from(tar.subarray(512, 515)).toString(), 'png');
});

test('frame bundles stay below the service byte limit', async () => {
  const dir = runDir();
  const screenshots = Array.from({ length: 4 }, (_, n) => {
    const file = `home/frame-${n}.png`;
    fs.writeFileSync(path.join(dir, file), '');
    fs.truncateSync(path.join(dir, file), 20 * 1024 * 1024);
    return { step: `step-${n}`, screenshot: file };
  });
  fs.writeFileSync(path.join(dir, 'cases.jsonl'), `${JSON.stringify({ id: 'home', result: 'passed', steps: screenshots })}\n`);
  const { fake: service } = filmlessService();
  const sizes: number[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/bundle') && init?.body instanceof Uint8Array) sizes.push(init.body.byteLength);
    return service(input, init);
  }) as typeof fetch;
  await pushRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: fake });
  assert.equal(sizes.length, 2);
  assert.ok(sizes.every((size) => size <= 64 * 1024 * 1024));
});

test('a refusal from the service comes back as what it said', async () => {
  const fake = (async () => new Response(JSON.stringify({ error: 'run schema 2 is not one this service reads (1)' }), { status: 422 })) as typeof fetch;
  await assert.rejects(pushRun(runDir(), { url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: fake }), /creating the run: run schema 2/);
});

const billingService = () => {
  const asked: string[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.pathname === '/v1/runs')
      return reply({
        runs: [
          { project: 'example-app', platform: 'ios', totals: { cases: 6, passed: 5 }, createdAt: '2026-10-11T01:00:00Z', url: 'https://reports.test/r/abc' },
        ],
      });
    if (url.pathname === '/v1/billing') return reply({ name: 'Acme', plan: 'basic', days: 7, projects: 1, film: false });
    if (url.pathname === '/v1/billing/checkout') return reply({ url: 'https://billing.test/c' });
    return new Response(JSON.stringify({ error: 'this organization has not paid yet' }), { status: 409 });
  }) as typeof fetch;
  return { fake, asked };
};

test('the reports are listed newest first, as the service sends them', async () => {
  const { fake, asked } = billingService();
  const runs = await listRuns({ url: 'https://reports.test', key: 'lk_1', limit: 5, fetch: fake });
  assert.equal(runs[0]!.url, 'https://reports.test/r/abc');
  assert.deepEqual(asked, ['GET /v1/runs?limit=5']);
});

test('the plan is read, and upgrading prints the page that changes it', async () => {
  const { fake, asked } = billingService();
  const service = { url: 'https://reports.test', key: 'lk_1', fetch: fake };
  assert.equal((await plan(service)).url, null);
  assert.equal((await plan({ ...service, go: 'upgrade' })).url, 'https://billing.test/c');
  await assert.rejects(plan({ ...service, go: 'manage' }), /opening the billing portal: this organization has not paid yet/);
  assert.deepEqual(asked, ['GET /v1/billing', 'GET /v1/billing', 'POST /v1/billing/checkout', 'GET /v1/billing', 'POST /v1/billing/portal']);
});

test('flake trends are read for the project asked', async () => {
  const asked: string[] = [];
  const fake = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(`${url.pathname}${url.search}`);
    return new Response(JSON.stringify({ runs: 3, cases: [{ id: 'down', state: 'broken', firstTryRate: 0 }] }), { status: 200 });
  }) as typeof fetch;
  const found = await flakes({ url: 'https://reports.test', key: 'lk_1', project: 'my app', runs: 10, fetch: fake });
  assert.equal(found.cases[0]!.state, 'broken');
  assert.deepEqual(asked, ['/v1/flakes?project=my%20app&runs=10']);
});

test('says what a pushed run broke and fixed, and nothing for a first run', () => {
  assert.deepEqual(describeChanges({ newFailures: ['login'], fixed: ['checkout', 'refund'] }), [
    'newly failing (1): login',
    'fixed since the run before (2): checkout, refund',
  ]);
  assert.deepEqual(describeChanges({ newFailures: [], fixed: [] }), []);
  assert.deepEqual(describeChanges(undefined), []);
});

test('a case that failed the run before and is not in this one is said not run, never fixed', () => {
  const said = changesOfRun({ newFailures: [], fixed: ['checkout', 'ride-resume', 'card-main'] }, new Set(['checkout', 'login']));
  assert.deepEqual(said, { newFailures: [], fixed: ['checkout'], notRun: ['ride-resume', 'card-main'] });
  assert.deepEqual(describeChanges(said), [
    'fixed since the run before (1): checkout',
    'failed the run before, not run in this one (2): ride-resume, card-main',
  ]);
  const whole = { newFailures: ['login'], fixed: ['checkout'] };
  assert.equal(changesOfRun(whole, new Set(['checkout', 'login'])), whole);
  assert.equal(changesOfRun(undefined, new Set()), undefined);
});

test('a live report is made when the run starts, gets each attempt as it ends, and closes with the final manifest', async () => {
  const asked: { method: string; path: string; part: string | null; body?: string }[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === 'string' ? init.body : init?.body instanceof Uint8Array ? Buffer.from(init.body).toString() : undefined;
    asked.push({ method: init?.method ?? 'GET', path: url.pathname, part: url.searchParams.get('part'), ...(body !== undefined ? { body } : {}) });
    if (url.pathname === '/v1/runs') return new Response(JSON.stringify({ id: 'r1', url: 'https://reports.test/r/abc' }), { status: 201 });
    if (url.searchParams.has('part')) return new Response(JSON.stringify({ cases: 1, part: Number(url.searchParams.get('part')) }));
    if (url.pathname.endsWith('/finish')) return new Response(JSON.stringify({ url: 'https://reports.test/r/abc' }));
    return new Response('{}');
  }) as typeof fetch;
  const dir = runDir();
  const live = await startLiveRun(dir, { url: 'https://reports.test', key: 'lk_1', project: 'example-app', planned: 2, fetch: fake });
  assert.equal(live.url, 'https://reports.test/r/abc');
  const created = JSON.parse(asked[0]!.body!) as { project: string; live: boolean; planned: number; run: { schema: number } };
  assert.deepEqual([created.project, created.live, created.planned, created.run.schema], ['example-app', true, 2, 1]);
  live.add({ steps: [{ screenshot: 'home/01-app-login.png' }], video: 'home/video.mp4' });
  live.add({ steps: [] });
  const pushed = await live.finish({ schema: 1, startedAt: '2026-10-10T00:00:00Z', finishedAt: '2026-10-10T00:05:00Z' });
  assert.equal(pushed.url, 'https://reports.test/r/abc');
  assert.equal(pushed.files, 2);
  assert.deepEqual(
    asked.slice(1).map((a) => `${a.method} ${a.path}${a.part !== null ? ` part ${a.part}` : ''}`),
    [
      'PUT /v1/runs/r1/cases part 0',
      'PUT /v1/runs/r1/bundle',
      'PUT /v1/runs/r1/files/home/video.mp4',
      'PUT /v1/runs/r1/cases part 1',
      'POST /v1/runs/r1/finish',
    ],
  );
  assert.match(asked.at(-1)!.body!, /"finishedAt":"2026-10-10T00:05:00Z"/);
});

test('a service from before parts gets the whole run file when the run ends', async () => {
  const asked: string[] = [];
  const older = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    if (url.pathname === '/v1/runs') return new Response(JSON.stringify({ id: 'r1', url: 'https://reports.test/r/abc' }), { status: 201 });
    if (url.pathname.endsWith('/finish')) return new Response(JSON.stringify({ url: 'https://reports.test/r/abc' }));
    return new Response(JSON.stringify({ cases: 1 }));
  }) as typeof fetch;
  const live = await startLiveRun(runDir(), { url: 'https://reports.test', key: 'lk_1', project: 'x', planned: 2, fetch: older });
  live.add({ steps: [] });
  live.add({ steps: [] });
  await live.finish({ schema: 1 });
  assert.deepEqual(
    asked.filter((a) => a.includes('/cases')),
    ['PUT /v1/runs/r1/cases?part=0', 'PUT /v1/runs/r1/cases'],
  );
});

test('serviceBase accepts an IPv6 loopback over plain HTTP and nothing else', () => {
  assert.equal(serviceBase('http://[::1]:8787/'), 'http://[::1]:8787');
  assert.throws(() => serviceBase('http://[2001:db8::1]/'), /HTTPS/);
});

// What a test service answers, by what was asked; anything else goes through.
const serviceThat = (answers: (method: string, url: URL) => [number, unknown] | undefined, created: object = {}) => {
  const asked: string[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url.pathname}`);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const said = answers(method, url);
    if (said) return reply(said[0], said[1]);
    if (url.pathname === '/v1/runs') return reply(201, { id: 'r1', url: 'https://reports.test/r/abc', ...created });
    if (url.pathname.endsWith('/finish')) return reply(200, { url: 'https://reports.test/r/abc' });
    if (url.searchParams.has('part')) return reply(200, { cases: 1, part: 0 });
    return reply(200, {});
  }) as typeof fetch;
  return { fake, asked };
};
const withGif = () => {
  const dir = runDir();
  const line = {
    id: 'home',
    result: 'failed',
    video: 'home/video.mp4',
    gif: 'home/before-failure.gif',
    steps: [{ step: 'a', screenshot: 'home/01-app-login.png' }],
  };
  fs.writeFileSync(path.join(dir, 'cases.jsonl'), `${JSON.stringify(line)}\n`);
  fs.writeFileSync(path.join(dir, 'home/before-failure.gif'), 'gif');
  return dir;
};
const to = (fake: typeof fetch) => ({ url: 'https://reports.test', key: 'lk_1', project: 'x', fetch: fake });

test('the failure GIF goes only to a service that says it takes it', async () => {
  const old = serviceThat(() => undefined);
  const dir = withGif();
  await pushRun(dir, to(old.fake));
  assert.ok(!old.asked.some((a) => a.endsWith('.gif')), old.asked.join('; '));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'not-kept.json'), 'utf8')), ['home/before-failure.gif']);
  const newer = serviceThat(() => undefined, { accepts: ['before-failure.gif'] });
  await pushRun(withGif(), to(newer.fake));
  assert.ok(newer.asked.includes('PUT /v1/runs/r1/files/home/before-failure.gif'), newer.asked.join('; '));
});

test('a service that compares screens gets those of the passing cases without what was moving, and no other service does', async () => {
  const dir = runDir();
  const frame = (y: number) => ({ x: 0, y, w: 100.04, h: 20 });
  const screen = {
    route: 'Home',
    window: { w: 400, h: 800 },
    settled: true,
    elements: [
      { i: 0, kind: 'view', testId: 'covered-page', frame: frame(0), enabled: true, depth: 0, hidden: 'inert' },
      { i: 1, kind: 'button', testId: 'send', text: 'Send', font: { size: 14 }, frame: frame(10), enabled: true, depth: 0 },
      { i: 2, kind: 'text', text: 'Send', frame: frame(12), enabled: true, depth: 1, parent: 1 },
      { i: 3, kind: 'input', testId: 'email', text: 'ana@example.com', value: 'ana@example.com', frame: frame(40), enabled: true, depth: 0 },
    ],
  };
  const keep = (name: string, over: object = {}) => fs.writeFileSync(path.join(dir, 'home', `${name}.json`), JSON.stringify({ ...screen, ...over }));
  keep('01-app-login');
  keep('02-between', { settled: false });
  keep('03-ticking', {
    settled: false,
    moving: [
      { x: 0, y: 5, w: 120, h: 28 },
      { x: 0, y: 0, w: 400, h: 800 },
    ],
  });
  const steps = [
    { step: 'app.login', screenshot: 'home/01-app-login.png' },
    { step: 'app.press #send', screenshot: 'home/02-between.png' },
    { step: 'app.see Paid', screenshot: 'home/03-ticking.png' },
    { step: 'app.see Home', screenshot: 'home/04-no-list.png' },
  ];
  const lines = [
    { id: 'home', result: 'failed', steps },
    { id: 'home', result: 'passed', steps },
    { id: 'broken', result: 'failed', steps },
  ];
  fs.writeFileSync(path.join(dir, 'cases.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
  const service = serviceThat(() => undefined, { accepts: ['screens.json'] });
  let sent = '';
  const listening = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/screens.json')) sent = Buffer.from(init!.body as Uint8Array).toString();
    return service.fake(input, init);
  }) as typeof fetch;
  await pushRun(dir, to(listening));
  assert.deepEqual(JSON.parse(sent), {
    schema: 1,
    cases: {
      home: [
        {
          n: 0,
          step: 'app.login',
          route: 'Home',
          shot: 'home/01-app-login.png',
          window: [400, 800],
          elements: [
            ['button', 'send', 'Send', 0, 10, 100, 20, 14, -1],
            ['text', '', 'Send', 0, 12, 100, 20, 0, 0],
            ['input', 'email', '', 0, 40, 100, 20, 0, -1],
          ],
        },
        {
          n: 2,
          step: 'app.see Paid',
          route: 'Home',
          shot: 'home/03-ticking.png',
          window: [400, 800],
          elements: [['input', 'email', '', 0, 40, 100, 20, 0, -1]],
        },
      ],
    },
  });
  const old = serviceThat(() => undefined);
  fs.rmSync(path.join(dir, 'push.json'), { force: true });
  await pushRun(dir, to(old.fake));
  assert.ok(!old.asked.some((a) => a.endsWith('screens.json')), old.asked.join('; '));
});

test('a file the service refuses is left out and said, and the run is finished', async () => {
  const refusing = serviceThat((method, url) =>
    method === 'PUT' && (url.pathname.endsWith('/bundle') || url.pathname.endsWith('.png') || url.pathname.endsWith('.mp4'))
      ? [415, { error: 'frames are jpeg here' }]
      : undefined,
  );
  const pushed = await pushRun(runDir(), to(refusing.fake));
  assert.deepEqual(pushed.skipped, ['home/01-app-login.png: frames are jpeg here', 'home/video.mp4: frames are jpeg here']);
  assert.ok(refusing.asked.includes('PUT /v1/runs/r1/files/home/01-app-login.png'), 'the bundle’s files went one by one');
});

test('pushing again after a failure goes on with the same report', async () => {
  let broken = true;
  const service = serviceThat((_, url) => (broken && url.pathname.endsWith('/finish') ? [503, { error: 'busy' }] : undefined));
  const dir = runDir();
  await assert.rejects(pushRun(dir, to(service.fake)), /finishing the run/);
  broken = false;
  await pushRun(dir, to(service.fake));
  assert.equal(service.asked.filter((a) => a === 'POST /v1/runs').length, 1);
});

test('a finish the service answers with a 500 once is tried again, and the push succeeds without a second run', async () => {
  let fails = 1;
  const service = serviceThat((_, url) => (url.pathname.endsWith('/finish') && fails-- > 0 ? [500, { error: 'internal' }] : undefined));
  const pushed = await pushRun(runDir(), to(service.fake));
  assert.ok(pushed.url);
  assert.equal(service.asked.filter((a) => a === 'POST /v1/runs/r1/finish').length, 2);
  assert.equal(service.asked.filter((a) => a === 'POST /v1/runs').length, 1);
});

test('pushing a folder that already went up goes on with its report, unless a newer run wrote into it', async () => {
  const service = serviceThat(() => undefined);
  const dir = runDir();
  const first = await startLiveRun(dir, { ...to(service.fake), planned: 1 });
  first.add(JSON.parse(fs.readFileSync(path.join(dir, 'cases.jsonl'), 'utf8')) as never);
  await first.finish({ schema: 1 });
  await pushRun(dir, to(service.fake));
  assert.equal(service.asked.filter((a) => a === 'POST /v1/runs').length, 1, service.asked.join('; '));
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ schema: 1, startedAt: '2026-10-11T00:00:00Z' }));
  await pushRun(dir, to(service.fake));
  assert.equal(service.asked.filter((a) => a === 'POST /v1/runs').length, 2);
});

test('a case never names the GIF a service is not offered', async () => {
  const bodies: string[] = [];
  const service = serviceThat(() => undefined);
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(input)).searchParams.has('part')) bodies.push(Buffer.from(init?.body as Uint8Array).toString());
    return service.fake(input, init);
  }) as typeof fetch;
  await pushRun(withGif(), to(fake));
  assert.ok(bodies.length > 0 && bodies.every((b) => !b.includes('before-failure.gif')), bodies.join());
});
