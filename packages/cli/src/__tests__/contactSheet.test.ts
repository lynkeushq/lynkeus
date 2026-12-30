import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { contactSheet, framesFor, layout } from '../cases/contactSheet.js';

test('the sheet stays small however many frames a case has', () => {
  for (const count of [1, 3, 8, 24, 60, 200]) {
    const { width, cols } = layout(count, 2.16);
    const w = cols * (width + 6) + 6;
    const h = Math.ceil(count / cols) * (Math.round(width * 2.16) + 24) + 6;
    assert.ok(w <= 1560 && h <= 1560, `${count}: ${w}x${h}`);
    if (count <= 60) assert.ok(w * h <= 900_000, `${count}: ${w}x${h} = ${w * h}`);
  }
});

test('a frame shared by looking steps is shown once with their numbers, and a case with frames gets a small sheet', async (t) => {
  const sharp = await import('sharp').then((m) => m.default).catch(() => undefined);
  if (!sharp) return t.skip('sharp is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-sheet-'));
  const frames = await Promise.all(
    Array.from({ length: 20 }, async (_, i) => {
      const file = path.join(dir, `${i}.png`);
      await sharp({ create: { width: 1170, height: 2532, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 40 } } })
        .png()
        .toFile(file);
      return file;
    }),
  );
  const steps = [
    ...frames
      .flatMap((screenshot, i) => (i === 2 ? [screenshot, screenshot] : [screenshot]))
      .map((screenshot) => ({ step: 'x', status: 'passed' as const, ms: 1, screenshot })),
    { step: 'y', status: 'skipped' as const, ms: 0 },
  ];
  assert.deepEqual(framesFor({ steps })[2]!.steps, [3, 4]);
  const sheet = await contactSheet({ steps }, path.join(dir, 'case'));
  assert.ok(sheet);
  assert.equal(sheet.frames, 20);
  const meta = await sharp(sheet.file).metadata();
  assert.ok(meta.width! * meta.height! <= 900_000, `${meta.width}x${meta.height}`);
  assert.ok(sheet.bytes < 400_000, `${sheet.bytes} B`);
  assert.equal(await contactSheet({ steps: [] }, path.join(dir, 'none')), undefined);
});

test("each attempt of a retried case gets its frames in its own folder, not the last attempt's", async () => {
  const { attemptFrames } = await import('../commands/evidence.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-attempts-'));
  const line = (attempt: number, result: string, shot: string) =>
    JSON.stringify({ id: 'card-request', attempt, result, steps: [{ step: 'x', status: result, ms: 1, screenshot: shot }] });
  fs.writeFileSync(path.join(dir, 'cases.jsonl'), `${line(1, 'failed', 'card-request/01.avif')}\n${line(2, 'passed', 'card-request.2/01.avif')}\n`);
  const attempts = attemptFrames({ dir, reports: [] });
  assert.deepEqual(
    attempts.map((a) => [path.relative(dir, a.dir), a.failed, path.relative(dir, a.steps[0]!.screenshot!)]),
    [
      ['card-request', true, 'card-request/01.avif'],
      ['card-request.2', false, 'card-request.2/01.avif'],
    ],
  );
});

test('an element that moves in frame after frame is said once with its setting; a frame something else moved in stays', async () => {
  const { foldMoving } = await import('../commands/evidence.js');
  const { FRAME_MOVING, movingSaid } = await import('../cases/runner.js');
  const place = { x: 0, y: 0, w: 10, h: 10 };
  const flag = (id: string, step: number, ...ignore: string[]) =>
    `fastsim:ios ${id}: ${FRAME_MOVING} at step ${step} (app.see "x"): ${movingSaid({ matched: [], places: ignore.map((i) => ({ place, element: { name: i, ignore: i } })) }, [])}`;
  const ticks = [1, 2, 3, 4].flatMap((n) => [flag('home', n, '#balance'), flag('pay', n, '#balance')]);
  const prices = [1, 2, 3, 4, 5].map((n) => flag('market (attempt 1)', n, `$${n}2.${n}0 "live"`));
  const other = [flag('home', 5, '#balance', '#badge'), flag('pay', 5, '#badge'), 'fastsim:ios pay step 2 (app.press "#a"): same frame as the step before'];
  const { suspects, moving } = foldMoving([...ticks, ...prices, ...other]);
  assert.deepEqual(suspects, other);
  assert.equal(moving.length, 2);
  assert.match(
    moving[0]!,
    /^#balance moves by itself: it was moving in 9 frames of 2 cases\. Add it to the config, "cases": \{ "stillIgnore": \["#balance"\] \}/,
  );
  assert.match(moving[1]!, /live.* moves by itself: it was moving in 5 frames of 1 case\. Give it a testID if its text changes/);
  const few = ticks.slice(0, 4);
  assert.deepEqual(foldMoving(few), { suspects: few, moving: [] });
});

test('the frame flags of an attempt the report no longer holds are counted from cases.jsonl, so the answer and the file agree', async () => {
  const { earlierAttemptFlags } = await import('../commands/evidence.js');
  const { FRAME_MOVING } = await import('../cases/runner.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flags-'));
  const line = (attempt: number, warnings: string[]) => JSON.stringify({ id: 'card', attempt, result: 'passed', steps: [], warnings });
  fs.writeFileSync(
    path.join(dir, 'cases.jsonl'),
    [
      line(1, [`${FRAME_MOVING} at step 3`, 'a mock nothing asked for']),
      line(2, [`${FRAME_MOVING} at step 4`]),
      JSON.stringify({ id: 'once', attempt: 1, warnings: [`${FRAME_MOVING} at step 1`] }),
    ].join('\n'),
  );
  assert.deepEqual(earlierAttemptFlags({ dir, label: 'fastsim:ios' }), [`fastsim:ios card (attempt 1): ${FRAME_MOVING} at step 3`]);
});
