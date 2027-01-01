import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { driveCommands } from '../commands/drive.js';
import { forgetSteps, stepsCommands } from '../commands/steps.js';
import type { Device } from '../device/driver.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...driveCommands, ...stepsCommands]);
after(forgetSteps);

/** A project whose fixtures server makes a user and says which user it was asked about, and an app that answers. */
const project = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-steps-'));
  const server = path.join(root, 'fixtures.mjs');
  const asked = path.join(root, 'asked.txt');
  fs.writeFileSync(
    server,
    `import fs from 'node:fs';\nimport readline from 'node:readline';\nfor await (const line of readline.createInterface({ input: process.stdin })) { const r = JSON.parse(line); if (r.command === 'give') fs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify(r.params ?? r.args ?? r) + '\\n'); console.log(JSON.stringify({ ok: true, request: r.request, id: 7 })); }\n`,
  );
  const cleared: string[] = [];
  const device = {
    server: { connected: true, hello: { commands: [] }, call: async () => null },
    screen: async () => ({ route: 'Home', path: ['Home'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements: [] }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    idle: async () => ({ idle: true }),
    command: async (name: string, params?: { action?: string }) => {
      if (name === 'netmock' && params?.action === 'clear') cleared.push(name);
      return {};
    },
  } as unknown as Device;
  const base: Base = {
    root,
    config: { cases: { fixtures: { command: `node ${server}` }, macros: { 'app.enter': [{ 'app.wait': 5 }] } } },
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { root, base, asked, cleared };
};

test('steps runs data commands, macros and app steps without a case, and keeps what they named for the next call', async () => {
  const p = project();
  const first = await execute(['steps', '- create_user: { as: u }\n- app.enter\n- app.wait: 5'], p.base);
  assert.equal(first.code ?? 0, 0, first.text);
  assert.match(first.text ?? '', /named so far: u/);
  assert.deepEqual(
    (first.json as { steps: { status: string }[] }).steps.map((s) => s.status),
    ['passed', 'passed', 'passed'],
  );
  // The app stays as the steps left it: no mock is cleared before or after.
  assert.deepEqual(p.cleared, []);
  const second = await execute(['steps', '- give: { user: "{{u.id}}", amount: 5 }'], p.base);
  assert.equal(second.code ?? 0, 0, second.text);
  assert.match(fs.readFileSync(p.asked, 'utf8'), /"user":7/);
  const fresh = await execute(['steps', '- give: { user: "{{u.id}}" }', '--fresh'], p.base);
  assert.notEqual(fresh.code ?? 0, 0, 'a name forgotten with --fresh still resolved');
});

test('steps refuses what is not a list of steps', async () => {
  const p = project();
  assert.equal((await execute(['steps', 'create_user'], p.base)).code, 2);
  assert.equal((await execute(['steps', '- { a: 1, b: 2 }'], p.base)).code, 2);
});
