import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { afterCuts, cutStill, filmSeconds, shrinkFilm, stillCuts } from '../film.js';
import { compactFrame, MEDIA_WIDTH } from '../frames.js';

test('a report frame is narrowed to MEDIA_WIDTH and never widened', async (t) => {
  const sharp = await import('sharp').then((m) => m.default).catch(() => undefined);
  if (!sharp) return t.skip('sharp is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-media-'));
  for (const [w, h, want] of [
    [1206, 2622, MEDIA_WIDTH],
    [402, 874, 402],
  ] as const) {
    const png = path.join(dir, `${w}.png`);
    await sharp({ create: { width: w, height: h, channels: 3, background: '#fff' } })
      .png()
      .toFile(png);
    assert.equal((await sharp(await compactFrame(png)).metadata()).width, want);
  }
});

test('a film is encoded smaller with its index first, and kept as recorded when that fails or ffmpeg is missing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-film-'));
  const film = path.join(dir, 'video.mp4');
  fs.writeFileSync(film, Buffer.alloc(100));
  let args: string[] = [];
  assert.equal(
    await shrinkFilm(film, async (a) => {
      args = a;
      fs.writeFileSync(a.at(-1)!, Buffer.alloc(500));
    }),
    'kept',
  );
  assert.ok(args.includes('+faststart') && args.includes(`scale='min(${MEDIA_WIDTH},iw)':-2`) && args.includes('libx264'));
  assert.equal(fs.statSync(film).size, 100);
  const missing = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
  assert.equal(await shrinkFilm(film, () => Promise.reject(missing)), 'no-ffmpeg');
  assert.deepEqual(fs.readdirSync(dir), ['video.mp4']);
});

test('a still stretch is cut between the steps in it, each left a moment of its own, longer after a touch', () => {
  const still = [{ from: 2, to: 12 }];
  assert.deepEqual(stillCuts(still, []), [{ from: 2.4, to: 11.6 }]);
  assert.deepEqual(stillCuts(still, [{ videoS: 5, touch: { x: 0, y: 0 } }, { videoS: 8 }, {}]), [
    { from: 2.4, to: 5 },
    { from: 5.9, to: 8 },
    { from: 8.4, to: 11.6 },
  ]);
  assert.deepEqual(stillCuts([{ from: 2, to: 3 }], []), [], 'a second still is left alone');
  const cuts = [{ from: 2.4, to: 5 }];
  assert.deepEqual(
    [1, 4, 5, 9].map((s) => afterCuts(s, cuts)),
    [1, 2.4, 2.4, 6.4],
  );
});

test('a film loses its still stretches and each step moves along with it, or both stay as they were', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-cut-'));
  const film = path.join(dir, 'video.mp4');
  const none = [{ videoS: 7 }];
  assert.equal(await cutStill(film, none, () => Promise.reject(new Error('no ffmpeg'))), 0);
  assert.deepEqual(none, [{ videoS: 7 }]);
  // Moves for a second, holds for six, moves again for a second.
  try {
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x640:r=30:d=2', '-vf', 'tpad=stop=0,loop=loop=180:size=1:start=30'],
      ...['-pix_fmt', 'yuv420p', film],
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return t.skip('ffmpeg is not installed');
    throw error;
  }
  const before = filmSeconds(film)!;
  const steps = [{ videoS: 0.5 }, { videoS: 7.5 }];
  const gone = await cutStill(film, steps);
  assert.ok(gone > 4.5 && gone < 5.6, `took out ${gone} s`);
  assert.ok(Math.abs(before - gone - filmSeconds(film)!) < 0.15, `${before} s became ${filmSeconds(film)} s`);
  assert.equal(steps[0]!.videoS, 0.5);
  assert.ok(Math.abs(steps[1]!.videoS - (7.5 - gone)) < 0.02);
  assert.deepEqual(fs.readdirSync(dir), ['video.mp4']);
});
