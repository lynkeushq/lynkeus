/**
 * Whether an action changed nothing, on a screen where something changes by itself (a balance that ticks, a counter
 * that animates): what moves on its own between two reads after the action is left out of the comparison with
 * before, in the app's tree and in the picture. Without this, a press lost on such a screen read as one that worked.
 */
import { PNG } from 'pngjs';

import type { Element, Screen } from 'lynkeus-protocol';

/** The app's screen as the effect check compares it: where each element is and its state, apart from what it says. */
export type Content = { head: string; keys: string[]; said: string[] };

export const contentParts = (screen: Screen): Content => ({
  head: `${screen.route ?? ''}|${screen.presenting?.testId ?? (screen.presenting ? 'layer' : '')}`,
  keys: screen.elements.map(
    (e) => `${e.testId ?? ''}:${e.enabled ? 1 : 0}${e.focused ? 'f' : ''}${e.hidden ?? ''}:${Math.round(e.frame.x)},${Math.round(e.frame.y)}`,
  ),
  said: screen.elements.map((e) => `${e.text ?? ''}:${e.value ?? ''}`),
});

/** Elements stand where they stood, in the same state, on the same route and layer: only what they say may differ. */
export const samePlaces = (a: Content, b: Content): boolean => a.head === b.head && a.keys.length === b.keys.length && a.keys.every((k, i) => k === b.keys[i]);

/** The elements whose words differ from `before`'s; undefined when anything else differs (a route, a place, a state). */
export const saidDiffers = (before: Content, now: Content): number[] | undefined =>
  samePlaces(before, now) ? now.said.flatMap((s, i) => (s === before.said[i] ? [] : [i])) : undefined;

/** The elements whose words changed between reads taken after the action, with nothing done in between: they move by themselves. */
export const ticking = (reads: Content[]): Set<number> => {
  const moving = new Set<number>();
  for (let r = 1; r < reads.length; r++) {
    if (!samePlaces(reads[r - 1]!, reads[r]!)) continue;
    for (const [i, s] of reads[r]!.said.entries()) if (s !== reads[r - 1]!.said[i]) moving.add(i);
  }
  return moving;
};

// Pixels are compared in cells this many pixels wide: a digit that ticks moves its neighbors' pixels as well.
const CELL = 16;
// What moves by itself is widened by this many cells on each side: the digits before the last tick less often.
const REACH = 3;
// More of the picture than this moving by itself is a screen in motion (a transition, a video): no judgement.
const MOST = 0.25;
// A channel that differs by no more than this is the same pixel (a PNG from a device is lossless; a host may dither).
const NOISE = 2;

const decode = (bytes: Buffer): PNG | undefined => {
  try {
    return PNG.sync.read(bytes);
  } catch {
    return undefined;
  }
};

/** The cells of the grid where two pictures of one size differ. */
const differing = (a: PNG, b: PNG): Set<number> => {
  const columns = Math.ceil(a.width / CELL);
  const out = new Set<number>();
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      if (Math.abs(a.data[i]! - b.data[i]!) > NOISE || Math.abs(a.data[i + 1]! - b.data[i + 1]!) > NOISE || Math.abs(a.data[i + 2]! - b.data[i + 2]!) > NOISE) {
        out.add(Math.floor(y / CELL) * columns + Math.floor(x / CELL));
        x = (Math.floor(x / CELL) + 1) * CELL - 1;
      }
    }
  return out;
};

/**
 * Whether `before` and `after` differ only where the screen moves by itself, which `again` (taken a moment after
 * `after`, with nothing done in between) shows. False when they differ elsewhere, when nothing moves by itself, when
 * most of the picture moves, or when the pictures cannot be read as PNGs of one size.
 */
export const movedOnlyByItself = (before: Buffer, after: Buffer, again: Buffer): boolean => {
  const [a, b, c] = [decode(before), decode(after), decode(again)];
  if (!a || !b || !c || a.width !== b.width || a.width !== c.width || a.height !== b.height || a.height !== c.height) return false;
  const columns = Math.ceil(a.width / CELL);
  const rows = Math.ceil(a.height / CELL);
  const moving = differing(b, c);
  if (moving.size === 0 || moving.size > columns * rows * MOST) return false;
  const near = new Set<number>();
  for (const cell of moving) {
    const [row, column] = [Math.floor(cell / columns), cell % columns];
    for (let r = Math.max(0, row - REACH); r <= Math.min(rows - 1, row + REACH); r++)
      for (let k = Math.max(0, column - REACH); k <= Math.min(columns - 1, column + REACH); k++) near.add(r * columns + k);
  }
  for (const cell of differing(a, b)) if (!near.has(cell)) return false;
  return true;
};

type Rect = { x: number; y: number; w: number; h: number };

/**
 * Whether two pictures of one size are alike outside `masks` (in the app's points; `scale` pixels to a point): what is
 * left out moves by itself and was asked to be ignored (a balance that ticks). False when they cannot be read as PNGs
 * of one size, or when the masks cover most of the picture, where alike would say nothing.
 */
export const alikeOutside = (a: Buffer, b: Buffer, masks: Rect[], scale: number): boolean => {
  const [p, q] = [decode(a), decode(b)];
  if (!p || !q || p.width !== q.width || p.height !== q.height) return false;
  const boxes = pixelBoxes(masks, scale);
  if (maskedArea(boxes, p) > p.width * p.height * MOST) return false;
  for (let y = 0; y < p.height; y++)
    for (let x = 0; x < p.width; x++) {
      if (boxes.some((b) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1)) continue;
      const i = (y * p.width + x) * 4;
      if (Math.abs(p.data[i]! - q.data[i]!) > NOISE || Math.abs(p.data[i + 1]! - q.data[i + 1]!) > NOISE || Math.abs(p.data[i + 2]! - q.data[i + 2]!) > NOISE)
        return false;
    }
  return true;
};

type Box = { x0: number; y0: number; x1: number; y1: number };

const pixelBoxes = (masks: Rect[], scale: number): Box[] =>
  masks.map((m) => ({
    x0: Math.floor(m.x * scale) - 1,
    y0: Math.floor(m.y * scale) - 1,
    x1: Math.ceil((m.x + m.w) * scale) + 1,
    y1: Math.ceil((m.y + m.h) * scale) + 1,
  }));

const maskedArea = (boxes: Box[], p: PNG): number =>
  boxes.reduce((n, b) => n + Math.max(0, Math.min(b.x1, p.width) - Math.max(b.x0, 0)) * Math.max(0, Math.min(b.y1, p.height) - Math.max(b.y0, 0)), 0);

// At most this many places are named: past them the screen is in motion as a whole.
const MOST_PLACES = 3;

/**
 * Where two pictures of one size taken a moment apart differ outside `masks`, as boxes in the app's points (`scale`
 * pixels to a point): cells that differ and touch are one place, largest first. Empty when they are alike, cannot be
 * read as PNGs of one size, or most of the picture moves (a transition: no one place to name).
 */
export const movedPlaces = (a: Buffer, b: Buffer, scale: number, masks: Rect[] = []): Rect[] => {
  const [p, q] = [decode(a), decode(b)];
  if (!p || !q || p.width !== q.width || p.height !== q.height || !(scale > 0)) return [];
  const columns = Math.ceil(p.width / CELL);
  const boxes = pixelBoxes(masks, scale);
  const inMask = (cell: number) => {
    const [x, y] = [(cell % columns) * CELL + CELL / 2, Math.floor(cell / columns) * CELL + CELL / 2];
    return boxes.some((m) => x >= m.x0 && x < m.x1 && y >= m.y0 && y < m.y1);
  };
  const cells = new Set([...differing(p, q)].filter((cell) => !inMask(cell)));
  if (cells.size === 0 || cells.size > columns * Math.ceil(p.height / CELL) * MOST) return [];
  const places: { cells: number; box: Box }[] = [];
  const seen = new Set<number>();
  for (const start of cells) {
    if (seen.has(start)) continue;
    seen.add(start);
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    let count = 0;
    for (const stack = [start]; stack.length; ) {
      const cell = stack.pop()!;
      count += 1;
      const [row, column] = [Math.floor(cell / columns), cell % columns];
      box.x0 = Math.min(box.x0, column);
      box.y0 = Math.min(box.y0, row);
      box.x1 = Math.max(box.x1, column + 1);
      box.y1 = Math.max(box.y1, row + 1);
      // A gap of one cell still joins: the digits of one number leave blank cells between them.
      for (let r = row - 2; r <= row + 2; r++)
        for (let k = column - 2; k <= column + 2; k++) {
          const next = r * columns + k;
          if (k >= 0 && k < columns && r >= 0 && cells.has(next) && !seen.has(next)) {
            seen.add(next);
            stack.push(next);
          }
        }
    }
    places.push({ cells: count, box });
  }
  return places
    .sort((x, y) => y.cells - x.cells)
    .slice(0, MOST_PLACES)
    .map(({ box }) => ({
      x: (box.x0 * CELL) / scale,
      y: (box.y0 * CELL) / scale,
      w: Math.min((box.x1 - box.x0) * CELL, p.width - box.x0 * CELL) / scale,
      h: Math.min((box.y1 - box.y0) * CELL, p.height - box.y0 * CELL) / scale,
    }));
};

type Named = Pick<Element, 'frame' | 'testId' | 'text' | 'accessibilityLabel' | 'hidden' | 'kind'>;

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * The element a moving place belongs to: of those with a testID, a text or a label, the one whose frame matches the
 * place best (shared area over both together), else the nearest. How cases.stillIgnore names it: `#testId`, else its
 * text or label; undefined when no element is named at all.
 */
export const elementAt = (place: Rect, elements: readonly Named[]): { name: string; ignore: string } | undefined => {
  const named = elements.filter((e) => !e.hidden && e.frame.w > 0 && e.frame.h > 0 && (e.testId || e.text || e.accessibilityLabel));
  if (!named.length) return undefined;
  const score = (e: Named) => {
    const shared = overlap(place, e.frame);
    return shared / (place.w * place.h + e.frame.w * e.frame.h - shared);
  };
  const centre = (r: Rect) => [r.x + r.w / 2, r.y + r.h / 2] as const;
  const distance = (e: Named) => {
    const [[ax, ay], [bx, by]] = [centre(place), centre(e.frame)];
    return Math.hypot(ax - bx, ay - by);
  };
  const best = named.reduce((a, e) => (score(e) > score(a) || (score(e) === score(a) && distance(e) < distance(a)) ? e : a));
  const text = best.text ?? best.accessibilityLabel;
  const quoted = text ? `"${text.length > 40 ? `${text.slice(0, 40)}…` : text}"` : undefined;
  return best.testId
    ? { name: `#${best.testId}${quoted ? ` (${quoted})` : ''}`, ignore: `#${best.testId}` }
    : { name: `${best.kind} ${quoted}`, ignore: text! };
};
