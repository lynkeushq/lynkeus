import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { driveCommands } from '../commands/drive.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...driveCommands]);

const line = (id: string, result: string, startedAt: string, error?: string) =>
  JSON.stringify({
    id,
    result,
    attempt: 1,
    startedAt,
    ms: 10,
    file: `${id}.md`,
    steps: [{ step: 'app.wait CashAdvance.Intro', status: result === 'failed' ? 'failed' : 'passed', ms: 5, ...(error ? { error } : {}) }],
    ...(error ? { evidence: { screen: 'Home.Main\nbutton #banner', requests: ['200 GET http://x/api/home'], why: '  • the banner led nowhere' } } : {}),
  });

test('why --run explains a failure an earlier run kept in its folder, by case and target', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-why-run-'));
  const run = path.join(root, 'out', 'rep-6');
  fs.mkdirSync(path.join(run, 'fastsim-ios'), { recursive: true });
  fs.writeFileSync(
    path.join(run, 'fastsim-ios', 'cases.jsonl'),
    [
      line('advance-banner-intro', 'failed', '2026-12-07T14:34:45Z', 'Timed out waiting for CashAdvance.Intro (on Home.Main)'),
      line('other', 'passed', '2026-12-07T14:35:00Z'),
    ].join('\n'),
  );
  const base = { root, config: {}, err: () => undefined } as unknown as Base;
  const named = await execute(['why', '--run', 'out/rep-6', '--case', 'advance-banner-intro'], base);
  assert.equal(named.code ?? 0, 0, named.text);
  assert.match(
    named.text ?? '',
    /^the last failure of advance-banner-intro on FastSim iOS in out\/rep-6 failed at app\.wait CashAdvance\.Intro: Timed out waiting/,
  );
  assert.match(named.text ?? '', /the banner led nowhere/);
  assert.match(named.text ?? '', /\(as out\/rep-6 kept it\)/);
  const last = await execute(['why', '--run', run, '--on', 'fastsim:ios'], base);
  assert.match(last.text ?? '', /advance-banner-intro/);
  // A later failure that is the case's known bug, on another target, is not the one asked about.
  fs.mkdirSync(path.join(run, 'fastsim-android'));
  const marked = { ...JSON.parse(line('advance-banner-intro', 'failed', '2026-12-07T14:36:00Z', 'the known one')), knownBug: 'the banner is broken' };
  fs.writeFileSync(path.join(run, 'fastsim-android', 'cases.jsonl'), JSON.stringify(marked));
  const news = await execute(['why', '--run', 'out/rep-6', '--case', 'advance-banner-intro'], base);
  assert.match(news.text ?? '', /on FastSim iOS in/);
  const passed = await execute(['why', '--run', 'out/rep-6', '--case', 'other'], base);
  assert.equal(passed.code, 1);
  assert.match(passed.text ?? '', /other did not fail in .*rep-6/);
  const missing = await execute(['why', '--run', 'nope'], base);
  assert.match(missing.text ?? '', /^no run folder nope/);
});

test("why --run on a target's own folder heads the answer with that run's lane, not the attached app's", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-why-run-lane-'));
  const run = path.join(root, 'broken', 'fastsim-android');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'run.json'), JSON.stringify({ schema: 1, target: 'fastsim-android', platform: 'android' }));
  fs.writeFileSync(path.join(run, 'cases.jsonl'), line('card-limits', 'failed', '2026-12-07T16:59:30Z', 'No element matches #card-limits-button'));
  const base = { root, config: {}, err: () => undefined } as unknown as Base;
  const read = await execute(['why', '--run', run], base);
  assert.equal(read.code ?? 0, 0, read.text);
  assert.equal(read.lane, 'FastSim Android');
  assert.match(read.text ?? '', /^the last failure of card-limits on FastSim Android in broken\/fastsim-android failed at/);
  const on = await execute(['why', '--run', run, '--on', 'fastsim:android'], base);
  assert.equal(on.lane, 'FastSim Android');
  const elsewhere = await execute(['why', '--run', run, '--on', 'fastsim:ios'], base);
  assert.equal(elsewhere.code, 1);
});
