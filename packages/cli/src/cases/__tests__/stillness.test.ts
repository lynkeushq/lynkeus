import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PNG } from 'pngjs';

import { alikeOutside, contentParts, movedOnlyByItself, saidDiffers, ticking } from '../stillness.js';

// A 160×160 picture, white but for black squares at the given cells of 16 pixels.
const picture = (cells: [number, number][]): Buffer => {
  const png = new PNG({ width: 160, height: 160 });
  png.data.fill(255);
  for (const [cx, cy] of cells)
    for (let y = cy * 16; y < cy * 16 + 16; y++)
      for (let x = cx * 16; x < cx * 16 + 16; x++) {
        const i = (y * 160 + x) * 4;
        png.data[i] = png.data[i + 1] = png.data[i + 2] = 0;
      }
  return PNG.sync.write(png);
};

test('two pictures that differ only where the screen moves by itself are the same apart from that', () => {
  // A ticker at cell (1,1): its digits differ from before, and again a moment later.
  const before = picture([[1, 1]]);
  const after = picture([[2, 1]]);
  const again = picture([[1, 1]]);
  assert.equal(movedOnlyByItself(before, after, again), true);
  // The press also opened something at (8,8), far from the ticker, still there a moment later: a change of its own.
  assert.equal(
    movedOnlyByItself(
      before,
      picture([
        [2, 1],
        [8, 8],
      ]),
      picture([
        [1, 1],
        [8, 8],
      ]),
    ),
    false,
  );
  // Nothing moves by itself: the pictures differ, full stop.
  assert.equal(movedOnlyByItself(before, after, after), false);
  // Not PNGs: no judgement.
  assert.equal(movedOnlyByItself(Buffer.from('a'), Buffer.from('b'), Buffer.from('c')), false);
});

test('a text that changes between reads after an action is ticking; one changed once and then still is not', () => {
  const screen = (balance: string, field: string) =>
    contentParts({
      route: 'Home',
      path: ['Home'],
      commit: 1,
      busy: false,
      window: { w: 390, h: 844 },
      costMs: 1,
      elements: [
        { i: 0, kind: 'text', testId: 'balance', text: balance, enabled: true, depth: 0, frame: { x: 0, y: 0, w: 100, h: 20 } },
        { i: 1, kind: 'input', testId: 'amount', value: field, enabled: true, depth: 0, frame: { x: 0, y: 40, w: 100, h: 20 } },
      ],
    });
  const before = screen('$75.0001', '');
  const reads = [screen('$75.0002', '5'), screen('$75.0003', '5'), screen('$75.0004', '5')];
  assert.deepEqual(saidDiffers(before, reads[2]!), [0, 1]);
  assert.deepEqual([...ticking(reads)], [0]);
  assert.equal(saidDiffers(before, { ...reads[0]!, head: 'Other|' }), undefined);
});

test('two pictures alike but for an element asked to be ignored are alike; a change anywhere else is not', () => {
  // A balance that ticks at cell (1,1), at 2 pixels to a point: its frame in points is 8,8 8×8.
  const balance = { x: 8, y: 8, w: 8, h: 8 };
  assert.equal(alikeOutside(picture([[1, 1]]), picture([]), [balance], 2), true);
  assert.equal(alikeOutside(picture([[1, 1]]), picture([[6, 6]]), [balance], 2), false);
  // Masks over most of the picture leave nothing to judge by.
  assert.equal(alikeOutside(picture([]), picture([]), [{ x: 0, y: 0, w: 80, h: 80 }], 2), false);
});
