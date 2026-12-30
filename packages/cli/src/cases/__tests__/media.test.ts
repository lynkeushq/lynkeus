import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { shrinkFilm } from '../film.js';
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
