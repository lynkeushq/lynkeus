import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PNG } from 'pngjs';

import { movingSaid } from '../runner.js';
import { alikeOutside, contentParts, elementAt, movedOnlyByItself, movedPlaces, saidDiffers, ticking } from '../stillness.js';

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

test('where two pictures a moment apart differ is named by the element there, and what stillIgnore matched is said', () => {
  // Scale 2: 160 px are 80 pt. A ticker at cells (1,1)-(2,1), a badge at (8,8); the ticker is left out by a mask.
  const a = picture([
    [1, 1],
    [8, 8],
  ]);
  const b = picture([[2, 1]]);
  const places = movedPlaces(a, b, 2);
  assert.equal(places.length, 2);
  assert.deepEqual(places[0], { x: 8, y: 8, w: 16, h: 8 });
  assert.deepEqual(movedPlaces(a, a, 2), []);
  const masked = movedPlaces(a, b, 2, [{ x: 8, y: 8, w: 16, h: 8 }]);
  assert.deepEqual(masked, [{ x: 64, y: 64, w: 8, h: 8 }]);
  const elements = [
    { kind: 'view' as const, frame: { x: 0, y: 0, w: 80, h: 80 }, testId: 'screen' },
    { kind: 'text' as const, frame: { x: 8, y: 8, w: 18, h: 8 }, testId: 'balance', text: '$12.30' },
    { kind: 'text' as const, frame: { x: 62, y: 62, w: 12, h: 12 }, text: 'New' },
  ];
  assert.deepEqual(elementAt(places[0]!, elements), { name: '#balance ("$12.30")', ignore: '#balance' });
  assert.deepEqual(elementAt(masked[0]!, elements), { name: 'text "New"', ignore: 'New' });
  const said = movingSaid({ matched: ['#balance'], places: masked.map((place) => ({ place, element: elementAt(place, elements) })) }, ['#balance', '#gone']);
  assert.match(said, /moved 1\.5 s after the step, at text "New" \(x 64, y 64, 8×8 pt\)/);
  assert.match(said, /put "New" in cases\.stillIgnore \(a text that changes needs a testID instead\)/);
  assert.match(said, /cases\.stillIgnore matched #balance here, and the screen moved outside it; #gone matched nothing on this screen$/);
  assert.match(movingSaid({ matched: [], places: [] }, ['#ticker']), /cases\.stillIgnore \(#ticker\) matched nothing on this screen$/);
});
