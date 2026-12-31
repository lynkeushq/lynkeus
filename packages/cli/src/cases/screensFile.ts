import type { Element, Screen } from 'lynkeus-protocol';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The screens a run left, for a reports service that says what changed on them between runs (`accepts:
 * ["screens.json"]`): what each frame's step left on screen, read from the list kept beside the frame. Only cases that
 * passed. What was moving when the frame was taken (a balance that ticks, a carousel) is left out: it differs from itself.
 */
export const SCREENS_FILE = 'screens.json';

const TEXT_MAX = 200;

type Line = { id: string; result?: string; steps?: { step: string; screenshot?: string }[] };
type Frame = Element['frame'];
type Kept = Screen & { settled?: boolean; moving?: Frame[] };

const tenth = (n: number) => Math.round(n * 10) / 10;

/** What a field holds was typed or came with the user: only that the field is there says anything. */
const textOf = (e: Element) => (e.kind === 'input' ? '' : (e.text ?? '').slice(0, TEXT_MAX));

/** An area that moves inside the screen; one as large as the screen names nothing on it. */
const movingIn = ({ moving, window }: Kept) => (moving ?? []).filter((m) => !window || m.w * m.h < (window.w * window.h) / 4);
const centerIn = (f: Frame, m: Frame) => f.x + f.w / 2 >= m.x && f.x + f.w / 2 <= m.x + m.w && f.y + f.h / 2 >= m.y && f.y + f.h / 2 <= m.y + m.h;

const elementsOf = (screen: Kept) => {
  const moving = movingIn(screen);
  const shown = screen.elements.filter((e) => !e.hidden && !e.system && !moving.some((m) => centerIn(e.frame, m)));
  const at = new Map(shown.map((e, n) => [e.i, n]));
  return shown.map((e) => [
    e.kind,
    e.testId ?? '',
    textOf(e),
    tenth(e.frame.x),
    tenth(e.frame.y),
    tenth(e.frame.w),
    tenth(e.frame.h),
    e.font?.size ?? 0,
    e.parent === undefined ? -1 : (at.get(e.parent) ?? -1),
  ]);
};

const keptBeside = (dir: string, shot: string): Kept | undefined => {
  const file = path.resolve(dir, shot.replace(/\.\w+$/, '.json'));
  if (!file.startsWith(path.resolve(dir) + path.sep)) return undefined;
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as Kept;
    return Array.isArray(kept.elements) ? kept : undefined;
  } catch {
    // A step with no list beside its frame says nothing.
    return undefined;
  }
};

/** The run directory's screens as the service takes them; undefined for a run that kept none. */
export const screensOfRun = (dir: string): string | undefined => {
  // A retried case has a line per attempt: the last is its verdict.
  const last = new Map<string, Line>();
  for (const text of fs.readFileSync(path.join(dir, 'cases.jsonl'), 'utf8').split('\n')) {
    if (!text.trim()) continue;
    const line = JSON.parse(text) as Line;
    last.set(line.id, line);
  }
  const cases: Record<string, unknown[]> = {};
  for (const { id, result, steps } of last.values()) {
    if (result !== 'passed') continue;
    const screens = (steps ?? []).flatMap(({ step, screenshot }, n) => {
      const kept = screenshot ? keptBeside(dir, screenshot) : undefined;
      // A screen that never came to rest, with nothing named that moves, was caught on its way to another.
      if (!screenshot || !kept?.window || kept.system || (!kept.settled && !kept.moving?.length)) return [];
      return [{ n, step, route: kept.route ?? '', shot: screenshot, window: [kept.window.w, kept.window.h], elements: elementsOf(kept) }];
    });
    if (screens.length) cases[id] = screens;
  }
  return Object.keys(cases).length ? JSON.stringify({ schema: 1, cases }) : undefined;
};
