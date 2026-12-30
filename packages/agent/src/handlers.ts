import { Linking } from 'react-native';

import { openNotification } from './notifications';

import { type Backend, type Snapshot, centre } from './backend';
import type { NavigationAdapter } from './navigation';
import { lastSheet, openedSince, sheetSince } from './opened';
import type { CoreMethods, Element, PressOptions, Scope, Screen, Target } from './protocol';
import { devLoadingShowing, dismissStuckBanner } from './devLoading';
import { jsAge } from './jsAge';
import { logboxShown } from './logbox';
import { host } from './registry';
import { forgetRequests, recentRequests, requestsHeld, requestsInFlight } from './requests';
import { lastSeq, traceSince } from './trace';

/** How many touches a scroll may take from a control before the press is left as it is, and how long an animated scroll lasts. */
const TAKEN_PRESSES = 3;
const SCROLL_OVER_MS = 400;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
// 30 looks 40 ms apart: 1.2 s on a real clock, inside settle's 3 s deadline.
const MIN_SETTLE_LOOKS = 30;
// Longer than a conditional navigator takes to render its other branch, short enough that a wrong name fails fast.
const NAVIGATOR_SWAP_MS = 1500;
// No commit for this long after the target held still: the layout around it has stopped moving.
const LAYOUT_QUIET_MS = 120;
// The most a press waits for a screen that keeps committing (a ticking clock never stops).
const LAYOUT_MAX_MS = 1000;
// A scroll keeps coasting after a swipe for about this long on a device, and a tap that lands on it only stops it.
const MOMENTUM_MS = 2000;
// Looks in a row with the target within half a point: the scroll under it has stopped, not only slowed.
const MOMENTUM_STILL_LOOKS = 5;
// How many pages a press turns a pager towards its target before it gives up, and the time each turn adds to a wait.
const PAGES_MAX = 10;
const PAGE_TURN_MS = 1500;

// How well an element answers a target: 0 = no, higher = better. Exact text
// on a control beats the same text in a paragraph, and a substring of a
// paragraph is no target at all: its centre lands on whatever word sits there.
// Case is ignored: a text drawn with `textTransform` reads as drawn, and the
// source's own casing still finds it. A field also answers to its placeholder.
export const score = (element: Element, target: Target): number => {
  if ('testId' in target) return element.testId === target.testId ? 4 : 0;
  if ('i' in target) return element.i === target.i ? 4 : 0;
  if (!('text' in target)) return 0;
  const needle = target.text.toLowerCase().trim();
  const haystacks = [element.text, element.accessibilityLabel, element.kind === 'input' ? element.placeholder : undefined]
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.toLowerCase().trim());
  const control = element.kind === 'button' || element.kind === 'input';
  if (haystacks.some((h) => h === needle)) return control ? 4 : 3;
  // Part of a control's label: as whole words ("Favorite" in "Add to Favorite") before inside a word ("Favorites").
  if (control && haystacks.some((h) => hasWords(h, needle))) return 2;
  if (control && haystacks.some((h) => h.includes(needle))) return 1;
  return 0;
};

// A letter in any script, or a digit: what a word is made of.
const wordy = (c: string | undefined) => !!c && (c.toLowerCase() !== c.toUpperCase() || (c >= '0' && c <= '9'));

const hasWords = (haystack: string, needle: string): boolean => {
  if (!needle) return false;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1))
    if (!(wordy(needle[0]) && wordy(haystack[at - 1])) && !(wordy(needle[needle.length - 1]) && wordy(haystack[at + needle.length]))) return true;
  return false;
};

// Hidden belongs to another screen or to no one. An inert label inside a
// pressable is still readable, so it matches; it just cannot act.
const matchable = (e: Element) => !e.hidden || e.hidden === 'inert';

const insideOf = (elements: Element[], e: Element, ancestor: number): boolean => {
  for (let p = e.parent; p !== undefined; p = elements[p]?.parent) if (p === ancestor) return true;
  return false;
};

// `nth` counts the elements that say the whole text first, then those that only contain it: the second "Favorite"
// button is not a card whose label holds the word. Exact scores are 3 and 4.
// A control's own text is the control, not a second match: a device lists only the control, headless both.
const nthOf = (elements: Element[], matches: Element[], target: Target, nth: number): Element | undefined => {
  const controls = matches.filter((e) => e.kind === 'button' || e.kind === 'input');
  const own = matches.filter((e) => e.kind === 'button' || e.kind === 'input' || !controls.some((c) => insideOf(elements, e, c.i)));
  return [...own.filter((e) => score(e, target) >= 3), ...own.filter((e) => score(e, target) < 3)][nth];
};

// Of several rows with a "like" button, the one that goes with a text shares
// the smallest container with it, and within that container is nearest to it.
const pickWithin = (elements: Element[], { within, ...target }: Target & { within: Scope }): Element | undefined => {
  const scope = pick(elements, within);
  if (!scope) return undefined;
  const matches = elements.filter((e) => matchable(e) && score(e, target as Target) > 0);
  const nth = 'nth' in target ? target.nth : undefined;
  let container: Element | undefined = scope;
  while (true) {
    const level: Element | undefined = container;
    const here = level ? matches.filter((e) => e.i === level.i || insideOf(elements, e, level.i)) : matches;
    if (here.length > 0) {
      if (nth !== undefined) return nthOf(elements, here, target as Target, nth);
      // A card made accessible reads its children's words run together, so it contains the text of every button in
      // it: an exact label beats one that only contains the text, and of matches nested in one another the innermost wins.
      const top = Math.max(...here.map((e) => score(e, target as Target)));
      const strongest = here.filter((e) => score(e, target as Target) === top);
      const innermost = strongest.filter((e) => !strongest.some((other) => other !== e && insideOf(elements, other, e.i)));
      return innermost.reduce((best, e) => {
        const d = Math.abs(e.i - scope.i);
        const b = Math.abs(best.i - scope.i);
        return d < b || (d === b && e.i > best.i) ? e : best;
      });
    }
    if (!level) return undefined;
    container = level.parent === undefined ? undefined : elements[level.parent];
  }
};

/**
 * What closes the open sheet or modal when a person taps beside it: a large control of that layer, drawn before the
 * layer's content and with nothing of its own inside (one that wraps the content does something else). A sheet may
 * also leave it only the strip above its card: across the window from its top, wordless, with everything else below.
 */
const backdropOf = ({ elements, presenting }: Pick<Snapshot, 'elements' | 'presenting'>, window: { w: number; h: number }): Element | undefined => {
  if (!presenting) return undefined;
  const shown = elements.filter((e) => !e.hidden && insideOf(elements, e, presenting.i));
  const above = (e: Element) =>
    !e.text &&
    e.frame.y <= 1 &&
    e.frame.w >= window.w * 0.95 &&
    e.frame.h >= STRIP_HEIGHT &&
    shown.every((other) => other === e || other.frame.y >= e.frame.y + e.frame.h - STRIP_OVERLAP);
  return shown.find(
    (e) =>
      e.kind === 'button' &&
      e.enabled &&
      !e.covered &&
      (e.frame.w * e.frame.h >= window.w * window.h * BACKDROP_SHARE || above(e)) &&
      shown.some((other) => other.i > e.i) &&
      !shown.some((other) => insideOf(elements, other, e.i)),
  );
};

/**
 * The handle a sheet that covers the whole window is dragged down by: nothing beside it is left to tap. Everything else
 * of the sheet is below it.
 */
const handleOf = ({ elements, presenting }: Pick<Snapshot, 'elements' | 'presenting'>, window: { w: number; h: number }): Element | undefined => {
  if (!presenting) return undefined;
  const shown = elements.filter((e) => !e.hidden && e.i !== presenting.i && insideOf(elements, e, presenting.i));
  return shown.find(
    (e) =>
      e.kind === 'view' &&
      !e.text &&
      !e.covered &&
      e.frame.h > 0 &&
      e.frame.h <= HANDLE.h &&
      e.frame.w <= HANDLE.w &&
      e.frame.w > e.frame.h &&
      Math.abs(centre(e).x - window.w / 2) <= HANDLE.offCentre &&
      shown.length > 1 &&
      shown.every((other) => other === e || other.frame.y >= e.frame.y),
  );
};

/** Where everything of the open sheet or modal is, to tell whether it is still moving. */
const framesOf = ({ elements, presenting }: Pick<Snapshot, 'elements' | 'presenting'>): string =>
  presenting
    ? elements
        .filter((e) => !e.hidden && insideOf(elements, e, presenting.i))
        .map((e) => [e.frame.x, e.frame.y, e.frame.w, e.frame.h].map(Math.round).join())
        .join(' ')
    : '';

/**
 * Best match for a target. Reachable elements win; a covered one is returned
 * only when nothing reachable matches: an input under the pressable box that
 * focuses it is still on screen, and a tap at its centre reaches the box, as a
 * finger would. Ties go to the later element, which draws on top.
 */
export const pick = (elements: Element[], target: Target): Element | undefined => {
  if ('x' in target) return undefined;
  if ('within' in target && target.within) return pickWithin(elements, target as Target & { within: Scope });
  if ('nth' in target && target.nth !== undefined)
    return nthOf(
      elements,
      elements.filter((e) => matchable(e) && score(e, target) > 0),
      target,
      target.nth,
    );
  let best: Element | undefined;
  let bestRank = 0;
  for (const element of elements) {
    if (!matchable(element)) continue;
    const s = score(element, target);
    if (s === 0) continue;
    const rank = s + (element.covered ? 0 : 10) + (element.hidden === 'inert' ? 0 : 20);
    if (rank >= bestRank) {
      best = element;
      bestRank = rank;
    }
  }
  return best;
};

const describeTarget = (target: Target): string => JSON.stringify(target);

/**
 * A wait for what can be touched is a wait to act on it: an inert one (under a view that takes no touches, on a pager
 * page that has not landed) is not there yet, as a press or a swipe would refuse it. That is anything but a text or an
 * image, which are read: a slider drawn by a gesture handler is a plain view, and a swipe on it is refused all the same.
 * An input is typed into, and `type` fills an inert one without a touch: a one-time-code field kept under its digit
 * boxes with `pointerEvents="none"` is inert by design, and is there as `app.see` finds it.
 */
const actsOn = (element: Element): boolean => element.kind !== 'text' && element.kind !== 'image' && element.kind !== 'input';

/**
 * A target that was there while a press waited for it to hold still, and then was not: the list it is in kept
 * coasting after a scroll, or a view animated away. Said as such, so a wait that found it and a press that did not
 * do not read as two different ways of matching.
 */
class LeftScreen extends Error {}

const FOCUS_LOOKS = 12;
// A sheet slides out after the press on its backdrop: how many looks it gets to be gone.
const CLOSING_LOOKS = 40;
// A sheet's drag handle: a small wordless bar in the middle, at the top of the sheet.
const HANDLE = { w: 120, h: 16, offCentre: 8 };
// How much of the window a control behind a sheet's content takes to be its backdrop.
const BACKDROP_SHARE = 0.4;
// The strip a tall sheet leaves above its card: tall enough to be touched, and the card's rounded top may lap over it.
const STRIP_HEIGHT = 24;
const STRIP_OVERLAP = 32;

type Point = { x: number; y: number; element?: Element };

// Within a point is the same place: a breathing CTA is not a transition.
const sameFrame = (a: Element, b: Element) =>
  Math.abs(a.frame.x - b.frame.x) < 1 && Math.abs(a.frame.y - b.frame.y) < 1 && Math.abs(a.frame.w - b.frame.w) < 1 && Math.abs(a.frame.h - b.frame.h) < 1;

export type Handlers = {
  [M in keyof CoreMethods]: (params: CoreMethods[M]['params']) => CoreMethods[M]['result'] | Promise<CoreMethods[M]['result']>;
} & {
  debug: (params?: unknown) => unknown;
};

export const createHandlers = (navigation: NavigationAdapter, backend: Backend): Handlers => {
  const elements = () => backend.snapshot().elements;

  const busy = async (): Promise<boolean> => {
    if (requestsInFlight() > 0) return true;
    const custom = host.get('busy');
    if (!custom) return false;
    try {
      return (await custom(undefined)) === true;
    } catch {
      return false;
    }
  };

  const screen = async (): Promise<Screen> => {
    const started = Date.now();
    const { elements, presenting, system } = backend.snapshot();
    const route = navigation.currentRoute();
    const logbox = logboxShown();
    const sheet = lastSheet();
    return {
      route: route?.name,
      params: route?.params,
      path: navigation.path(),
      elements,
      commit: backend.commitCount(),
      busy: await busy(),
      window: backend.window(),
      presenting,
      ...(system ? { system } : {}),
      ...(logbox ? { logbox } : {}),
      ...(sheet ? { sheet } : {}),
      costMs: Date.now() - started,
    };
  };

  const find = (target: Target): Element | null => pick(elements(), target) ?? null;

  const presented = (target: Target): Element => {
    const element = find(target);
    if (!element) {
      // The same matching as find and waitFor: what they skip as not presented is named, not reported as absent.
      const unseen = 'x' in target ? undefined : elements().find((e) => e.hidden && score(e, target) > 0)?.hidden;
      throw new Error(`No element matches ${describeTarget(target)}${unseen ? `: one is in the tree but not presented (${unseen})` : ''}`);
    }
    if (element.hidden) throw new Error(`${describeTarget(target)} is not presented (${element.hidden})`);
    return element;
  };

  const pointOf = (target: Target): Point => {
    if ('x' in target) return { x: target.x, y: target.y };
    const element = presented(target);
    return { ...centre(element), element };
  };

  const inWindow = (e: Element) => {
    const { w, h } = backend.window();
    const { x, y } = centre(e);
    return !e.offscreen && x >= 0 && y >= 0 && x <= w && y <= h;
  };

  // In a pager, to the left or right of the window: on another page, which only turning the pager brings in.
  const besideWindow = (e: Element): boolean => {
    if (!e.across?.pager) return false;
    const { x } = centre(e);
    return x < 0 || x > backend.window().w;
  };

  // The page towards a target on another page of a pager, as a drag across the pager's own frame (a carousel has no
  // tab to press), from the target found peeking in or from what the pager holds outside the window.
  const pageTowards = (found: Element | undefined, aside: Element[] | undefined, target: Target) => {
    const off = found ?? (aside ? pick(aside, target) : undefined);
    if (!off || !besideWindow(off)) return undefined;
    const pager = off.across!.frame;
    const { w, h } = backend.window();
    const forward = centre(off).x > w;
    const y = Math.round(Math.min(Math.max(pager.y + pager.h / 2, 1), h - 1));
    const inside = (x: number) => Math.round(Math.min(Math.max(x, 8), w - 8));
    return {
      forward,
      // Only a pager whose middle is in the window can be dragged.
      reachable: pager.y + pager.h / 2 > 0 && pager.y + pager.h / 2 < h,
      y,
      from: inside(pager.x + pager.w * (forward ? 0.85 : 0.15)),
      to: inside(pager.x + pager.w * (forward ? 0.15 : 0.85)),
    };
  };

  // A host that is not a device moves a view per frame, which it runs on a timer of its own (the headless host's
  // requestAnimationFrame): two looks one frame apart see the move, and a landed target costs a frame, not 40 ms.
  const stillLookMs = backend.native ? 40 : 16;
  // When the last swipe went out: a scroll it set going may still be coasting.
  let swipedAt = 0;

  // A scroll wait is for a press where a person sees it: of the matches, one whose centre is across the window
  // (not a neighbouring pager page peeking in, or a frame that has not caught up) is the one looked for.
  const pickInView = (all: Element[], target: Target): Element | undefined => {
    if (('nth' in target && target.nth !== undefined) || ('within' in target && target.within)) return pick(all, target);
    const { w } = backend.window();
    const across = all.filter((e) => {
      const { x } = centre(e);
      return x >= 0 && x <= w;
    });
    return pick(across, target) ?? pick(all, target);
  };

  // A tap on a scroll still coasting from a swipe only stops it (iOS swallows it): within a moment of a swipe, on a
  // device, the target must hold within half a point for several looks in a row, which a slowing scroll does not.
  const coasted = async (target: Target, point: Point): Promise<Point> => {
    if (!backend.native || 'x' in target || !point.element || Date.now() - swipedAt > MOMENTUM_MS) return point;
    let last = point.element;
    let still = 0;
    for (let looks = 0; looks < Math.ceil(MOMENTUM_MS / stillLookMs) && still < MOMENTUM_STILL_LOOKS; looks++) {
      await sleep(stillLookMs);
      const now = find(target);
      if (!now) return point;
      still = Math.abs(now.frame.x - last.frame.x) < 0.5 && Math.abs(now.frame.y - last.frame.y) < 0.5 ? still + 1 : 0;
      last = now;
    }
    return { ...centre(last), element: last };
  };

  // An element still sliding in would be tapped where it was. Two identical
  // measurements 40 ms apart mean it has landed. An Android fling coasts for
  // seconds, and a finger that lands on it stops the scroll where it is: wait
  // it out, or the screen depends on when the tap came.
  const settled = async (target: Target, timeoutMs = 3000): Promise<Point> => {
    const deadline = Date.now() + timeoutMs;
    // On a host with a virtual clock (fastsim) Date.now jumps ahead while JavaScript sleeps, so the deadline can pass in a
    // few real milliseconds, before the native side has moved at all. The wait therefore also lasts a number of looks,
    // which costs nothing where the clock is real (they fit well inside the deadline).
    let looks = 0;
    const waiting = () => Date.now() < deadline || looks < MIN_SETTLE_LOOKS;
    // A control still becoming interactive (a pager's last page arriving, a sheet sliding in) reads as inert for a
    // moment, and may flicker while it lands, more so on a loaded machine: wait it out within the same deadline
    // before calling it not presented.
    const inert = () => !('x' in target) && find(target)?.hidden === 'inert';
    let seenAt: number | undefined;
    // On a native host the element list is read from the view tree while it changes, so two reads in a row can
    // disagree: an inert read right after a presented one is the same flicker, not an answer.
    const look = (): Point | undefined => {
      try {
        const point = pointOf(target);
        if (point.element) seenAt = Date.now();
        return point;
      } catch (error) {
        if (waiting() && error instanceof Error && error.message.endsWith('is not presented (inert)')) return undefined;
        if (seenAt !== undefined && error instanceof Error && error.message.startsWith('No element matches'))
          throw new LeftScreen(
            `${error.message}: it was on screen ${Date.now() - seenAt} ms before, and left while the press waited for it to hold still (a list still coasting after a scroll, a view animating away)`,
          );
        throw error;
      }
    };
    while (inert() && waiting()) {
      looks++;
      await sleep(stillLookMs);
    }
    let previous = look();
    while (waiting()) {
      looks++;
      await sleep(stillLookMs);
      if (inert()) continue;
      const current = look();
      if (!current) continue;
      if (!current.element || (previous?.element && current.element && sameFrame(current.element, previous.element))) return current;
      previous = current;
    }
    return previous ?? pointOf(target);
  };

  // A finger would land on what another window shows there (a system alert, a prompt), and the app would never
  // hear it: said, rather than a tap that answers as if it had worked.
  const underSystemView = (target: Target, element: Element) => {
    if (!element.covered || element.system) return;
    const { system, elements: now } = backend.snapshot();
    if (!system) return;
    const { x, y } = centre(element);
    const { frame } = system;
    if (x < frame.x || y < frame.y || x > frame.x + frame.w || y > frame.y + frame.h) return;
    const words = now.filter((e) => e.system && e.kind === 'button').map((e) => JSON.stringify(e.text));
    throw new Error(
      `${describeTarget(target)} is under a view the app did not draw (a system alert or prompt): ${
        words.length > 0
          ? `press one of its buttons first (${words.join(', ')})`
          : 'another process draws it, so no touch from Lynkeus reaches it; relaunch the app, or answer it on the device'
      }`,
    );
  };

  // A screen still committing while its target held still for one look (a banner arriving above, an image sizing
  // itself) moves the target a moment later, and the tap lands where it was. On a device the press waits, within a
  // bound, for the commits to stop, and measures again. Counted in looks, for a host whose clock jumps ahead.
  const laidOut = async (target: Target, point: Point, commitsBefore: number): Promise<Point> => {
    if (!backend.native || 'x' in target || backend.commitCount() === commitsBefore) return point;
    const quietLooks = Math.ceil(LAYOUT_QUIET_MS / stillLookMs);
    let commit = backend.commitCount();
    let quiet = 0;
    for (let looks = 0; looks < Math.ceil(LAYOUT_MAX_MS / stillLookMs) && quiet < quietLooks; looks++) {
      await sleep(stillLookMs);
      const now = backend.commitCount();
      quiet = now === commit ? quiet + 1 : 0;
      commit = now;
    }
    return settled(target);
  };

  // Where the target stands right after the tap, when that is no longer where the finger went: the press may have
  // landed on what was there before the layout moved.
  const movedUnder = (target: Target, point: Point): { from: Element['frame']; to: Element['frame'] } | undefined => {
    if (!point.element || 'x' in target) return undefined;
    const now = find(target);
    if (!now || sameFrame(now, point.element)) return undefined;
    const { frame } = now;
    const inside = point.x >= frame.x && point.x <= frame.x + frame.w && point.y >= frame.y && point.y <= frame.y + frame.h;
    return inside ? undefined : { from: point.element.frame, to: frame };
  };

  // Sends the touch, and says whether a scroll took it from the control before the finger lifted.
  const touchTaken = async (element: Element, holdMs: number): Promise<boolean> => {
    const followed = backend.followPress?.(element);
    try {
      await backend.press(element, holdMs);
      // A device's touch up reaches JavaScript a moment after the tap answered.
      for (let looks = 0; looks < 3 && followed?.outcome() === 'down'; looks++) await sleep(stillLookMs);
      return followed?.outcome() === 'taken';
    } finally {
      followed?.stop();
    }
  };

  const pressNative = async (target: Target, holdMs: number) => {
    const commitsBefore = backend.commitCount();
    let point = await coasted(target, await laidOut(target, await settled(target), commitsBefore));
    // With the keyboard up, a tap outside the field only dismisses it (the
    // scroll view swallows it): close it first and measure again once the layout moves back.
    if (point.element?.kind !== 'input' && elements().some((e) => e.focused)) {
      await backend.dismissKeyboard();
      // Only a device has a keyboard that slides away and a layout that follows it; a host has neither to wait for.
      if (backend.native) await sleep(300);
      point = await settled(target);
    }
    if (point.element) underSystemView(target, point.element);
    const pressedAt = Date.now();
    const commit = backend.commitCount();
    let taken = 0;
    if (point.element) {
      // The app never heard a touch a scroll took: sent again once that scroll is over, as a person taps again.
      let element: Element | undefined = point.element;
      while (element && (await touchTaken(element, holdMs)) && ++taken < TAKEN_PRESSES) {
        await sleep(SCROLL_OVER_MS);
        const again = await settled(target);
        element = again.element;
        if (element) point = again;
      }
    } else await backend.pressPoint(point.x, point.y, holdMs);
    const opened = openedSince(pressedAt);
    const sheet = sheetSince(pressedAt);
    const moved = movedUnder(target, point);
    return {
      ...point,
      mode: 'native' as const,
      commit,
      at: pressedAt,
      ...(opened ? { opened } : {}),
      ...(sheet ? { sheet } : {}),
      ...(moved ? { moved } : {}),
      ...(taken ? { taken } : {}),
    };
  };

  // No touch, no gesture recognizer, no settle wait; but a disabled or covered
  // control stays unreachable, or the UI's own gates would mean nothing.
  const pressJs = async (target: Target) => {
    const element = presented(target);
    if (!element.enabled) throw new Error(`${describeTarget(target)} is disabled`);
    if (element.covered) throw new Error(`${describeTarget(target)} is covered`);
    const pressedAt = Date.now();
    await backend.pressJs(element);
    const opened = openedSince(pressedAt);
    return { ...centre(element), element, mode: 'js' as const, ...(opened ? { opened } : {}) };
  };

  const press = async ({ mode, holdMs, ...rest }: Target & PressOptions) => {
    const target = rest as Target;
    if (mode === 'js') return pressJs(target);
    // A finger cannot reach what is outside the window, so bring it in first. A host's
    // geometry is only an estimate, so there the case has to ask for it (`wait --scroll`).
    const shot = 'x' in target || !backend.native ? undefined : backend.snapshot();
    const known = shot ? pick(shot.elements, target) : undefined;
    // On another page of a pager (a carousel's next slide): the wait turns the pager to it, as a person swipes there.
    const aside = shot && !known ? pick(shot.aside ?? [], target) : undefined;
    if ((known && !known.hidden && !inWindow(known)) || (aside && besideWindow(aside))) await waitFor({ target, scroll: true, timeoutMs: 5000 });
    try {
      return await pressNative(target, holdMs ?? 50);
    } catch (error) {
      if (!(error instanceof LeftScreen) || !backend.native) throw error;
      // Brought back once, as a person scrolls back to what slid away under their finger.
      const back = await waitFor({ target, scroll: true, timeoutMs: 5000 }).then(
        () => true,
        () => false,
      );
      if (!back) throw error;
      return pressNative(target, holdMs ?? 50);
    }
  };

  // Another field holding the focus while the target field does not: a tap that missed it. Only a target that is the
  // field itself is judged (a testID on a wrapper is not focused when its field is), and a host that tracks no focus
  // has no focused field, so it is never told it missed.
  const otherFocused = (target: Target): Element | undefined => {
    const field = find(target);
    if (field?.kind !== 'input' || field.focused) return undefined;
    return elements().find((e) => e.focused && e.i !== field.i);
  };

  // A device moves the focus a moment after the tap: given a few looks before it counts as missed.
  const focusMissed = async (target: Target): Promise<boolean> => {
    for (let looks = 0; backend.native && looks < FOCUS_LOOKS && otherFocused(target); looks++) await sleep(stillLookMs);
    return otherFocused(target) !== undefined;
  };

  // A press on something that is no field and holds none, after which no field has the focus (a device gives it a few
  // looks to arrive): keys typed now reach nothing.
  const noFieldTook = async (pressed: Element): Promise<boolean> => {
    if (pressed.kind === 'input') return false;
    const holdsField = (all: Element[]) => all.some((e) => e.kind === 'input' && insideOf(all, e, pressed.i));
    for (let looks = 0; looks < FOCUS_LOOKS; looks++) {
      const all = elements();
      if (all.some((e) => e.focused) || holdsField(all)) return false;
      if (!backend.native) return true;
      await sleep(stillLookMs);
    }
    return true;
  };

  // A field no touch reaches (`pointerEvents: none`) inside a control that focuses it when pressed, as many code inputs
  // are: a person touches the control where the field is.
  const pressedThrough = async (field: Element): Promise<boolean> => {
    const all = elements();
    if (!backend.native || !all.some((e) => e.kind === 'button' && e.enabled && !e.hidden && insideOf(all, field, e.i))) return false;
    await pressNative(centre(field), 50);
    const same = (e: Element) => e.kind === 'input' && !!e.focused && (field.testId ? e.testId === field.testId : e.i === field.i);
    for (let looks = 0; looks < FOCUS_LOOKS; looks++) {
      if (elements().some(same)) return true;
      await sleep(stillLookMs);
    }
    return false;
  };

  const nameOf = (e: Element) => (e.testId ? `#${e.testId}` : JSON.stringify(e.placeholder ?? e.accessibilityLabel ?? 'a field with no testID'));

  const shownText = () =>
    elements()
      .map((e) => `${e.text ?? ''}\u0000${e.value ?? ''}`)
      .join('\n');

  const type = async (params: CoreMethods['type']['params']) => {
    let element: Element | undefined;
    let tapped = false;
    if (params.target) {
      const found = find(params.target);
      if (found?.kind === 'input' && found.hidden === 'inert') {
        element = found;
        if (!found.focused) tapped = await pressedThrough(found);
      } else {
        tapped = true;
        // A tap where the keyboard covers the field would press a key into the field focused now.
        if (found?.covered && otherFocused(params.target)) {
          await backend.dismissKeyboard();
          if (backend.native) await sleep(300);
          await waitFor({ target: params.target, scroll: true, timeoutMs: 3000 }).catch(() => undefined);
        }
        element = (await pressNative(params.target, 50)).element;
        if (backend.native) {
          // The keyboard needs a frame to attach to the field before it accepts input.
          await sleep(80);
          // A screen that makes room for the keyboard moves the field meanwhile; text typed before it lands lays the
          // field out where it was then, so wait it out like a person would.
          await settled(params.target);
        }
        // The tap on a field the keyboard covers lands on the keyboard, and the keys would go to the field focused
        // before: the field is uncovered and tapped once more, and an answer names it when it still has no focus.
        if (await focusMissed(params.target)) {
          await backend.dismissKeyboard();
          if (backend.native) await sleep(300);
          await waitFor({ target: params.target, scroll: true, timeoutMs: 3000 }).catch(() => undefined);
          element = (await pressNative(params.target, 50)).element;
          if (backend.native) await sleep(80);
        }
        const other = (await focusMissed(params.target)) ? otherFocused(params.target) : undefined;
        if (other)
          throw new Error(
            `${describeTarget(params.target)} did not take the focus: ${other.testId ? `#${other.testId}` : JSON.stringify(other.text ?? other.accessibilityLabel ?? 'another field')} still has it, so nothing was typed (a view or the keyboard covers the field)`,
          );
        if (element && (await noFieldTook(element)))
          throw new Error(
            `${describeTarget(params.target)} is no text field (a ${element.kind}, with none inside it), and no field took the focus when it was pressed: the keys would go nowhere, so nothing was typed. A keypad drawn as buttons takes presses: press each key (app.press "1", then "2", …)`,
          );
      }
    }
    // Keys sent while no field holds the focus reach nothing, and the step would pass with nothing typed: what the
    // screen shows is compared after them, and an unchanged screen fails the step.
    // A field tapped first is judged by the checks above; one typed into untapped (no target, or a field drawn under
    // another view) only here.
    const unfocused = !tapped && params.text.length > 0 && !elements().some((e) => e.focused);
    const shownBefore = unfocused ? shownText() : undefined;
    if (params.clear) {
      const current = elements().find((e) => e.focused)?.value ?? element?.value ?? '';
      if (current.length > 0) await backend.deleteBackward(current.length, element);
    }
    if (params.paste) {
      await backend.typeText(params.text, element);
    } else {
      // A controlled input formats on every change, and keys faster than a commit race the formatter. A host commits
      // each key before it answers (the headless host types inside act()); a turn of the event loop lets a formatter
      // that defers to a timer run, as a frame would.
      // With no field named, a screen still arriving takes the focus from the one before it halfway through the text.
      const holder = params.target ? undefined : elements().find((e) => e.focused);
      let typed = 0;
      for (const char of params.text) {
        const now = holder && elements().find((e) => e.focused);
        if (holder && now && (now.testId !== holder.testId || (now.tag !== undefined && holder.tag !== undefined && now.tag !== holder.tag)))
          throw new Error(
            `the focus moved from ${nameOf(holder)} to ${nameOf(now)} while typing: ${JSON.stringify(params.text.slice(0, typed))} went to the first and the rest was not typed. The screen was still changing: name the field, app.type: { target: ${JSON.stringify(now.testId ? `#${now.testId}` : 'the field')}, text: "…" }`,
          );
        await backend.typeText(char, element);
        typed += char.length;
        await sleep(backend.native ? 25 : 0);
      }
    }
    if (shownBefore !== undefined) {
      let changed = shownText() !== shownBefore;
      for (let looks = 0; !changed && looks < FOCUS_LOOKS; looks++) {
        await sleep(stillLookMs);
        changed = shownText() !== shownBefore;
      }
      if (!changed)
        throw new Error(
          `nothing was typed: no field had the focus, so the keys went nowhere${
            params.target ? ` (${describeTarget(params.target)} is a field drawn under another view, which takes no touch, and it was not focused)` : ''
          }. Press the field, or what is drawn over it, before typing, or name the field: app.type: { target: "#field", text: "…" }`,
        );
    }
    if (params.submit) await backend.submit(element);
    return { typed: params.text, element };
  };

  const swipe = async (params: CoreMethods['swipe']['params']) => {
    const { w: width, h: height } = backend.window();
    const durationMs = params.durationMs ?? 250;
    if (params.target) {
      const landed = await settled(params.target);
      const element = landed.element ?? presented(params.target);
      const direction = params.direction ?? 'up';
      const distance = params.distance ?? (direction === 'up' || direction === 'down' ? height : width) * 0.6;
      const dx = direction === 'left' ? -distance : direction === 'right' ? distance : 0;
      const dy = direction === 'up' ? -distance : direction === 'down' ? distance : 0;
      // Keep the finger inside the target. Moving the start to force the requested distance used to put it on the
      // outer pager for small cards; clip the end at the window instead and use the edge that maximizes the drag.
      const inset = 8;
      // A sheet's handle is thinner than twice the inset: the finger starts at its middle.
      const insideX = Math.min(inset, element.frame.w / 2);
      const insideY = Math.min(inset, element.frame.h / 2);
      const middle = centre(element);
      const from = {
        x: dx < 0 ? element.frame.x + element.frame.w - insideX : dx > 0 ? element.frame.x + insideX : middle.x,
        y: dy < 0 ? element.frame.y + element.frame.h - insideY : dy > 0 ? element.frame.y + insideY : middle.y,
      };
      from.x = Math.max(inset, Math.min(width - inset, from.x));
      from.y = Math.max(inset, Math.min(height - inset, from.y));
      const to = {
        x: Math.max(inset, Math.min(width - inset, from.x + dx)),
        y: Math.max(inset, Math.min(height - inset, from.y + dy)),
      };
      swipedAt = Date.now();
      if (!backend.swipeOn || (await backend.swipeOn(element, dx, dy)) === false) await backend.swipe(from, to, durationMs);
      return { from, to };
    }
    const presets = {
      up: { from: { x: width / 2, y: height * 0.7 }, to: { x: width / 2, y: height * 0.3 } },
      down: { from: { x: width / 2, y: height * 0.3 }, to: { x: width / 2, y: height * 0.7 } },
      left: { from: { x: width * 0.8, y: height / 2 }, to: { x: width * 0.2, y: height / 2 } },
      right: { from: { x: width * 0.2, y: height / 2 }, to: { x: width * 0.8, y: height / 2 } },
    };
    const preset = params.direction ? presets[params.direction] : undefined;
    const from = params.from ?? preset?.from;
    const to = params.to ?? preset?.to;
    if (!from || !to) throw new Error('swipe needs a direction, a target, or from/to points');
    swipedAt = Date.now();
    await backend.swipe(from, to, durationMs);
    return { from, to };
  };

  // Towards an element that is known but outside the window, or onwards when it
  // has not rendered yet; over its own scroller when it has one.
  const swipeTowards = async (all: Element[], found: Element | undefined, back: boolean) => {
    const win = backend.window();
    let target = found;
    const side = target ? centre(target) : undefined;
    if (target && side && (side.x < 0 || side.x > win.w) && side.y >= 0 && side.y <= win.h) {
      // The finger travels along the target's own row, inside the list that scrolls sideways: a drag anywhere else
      // may belong to something else. A pager is not swiped here: that changes the page (another tab), and the same
      // control on this page may be further down. The wait turns it only once this page is searched.
      if (target.across && !target.across.pager) {
        const row = target.across.frame;
        const mid = row.x + row.w / 2;
        const reach = row.w * 0.3;
        const forward = side.x > win.w;
        swipedAt = Date.now();
        await backend.swipe({ x: mid + (forward ? reach : -reach), y: side.y }, { x: mid + (forward ? -reach : reach), y: side.y }, 250);
        return;
      }
      // On another page of a pager, or off to the side with nothing around it that scrolls sideways (a frame that has
      // not caught up): looked for down this page, as one not found yet.
      target = undefined;
    }
    let scroller: Element | undefined;
    for (let p = target?.parent; p !== undefined && !scroller; p = all[p]?.parent) if (all[p]?.kind === 'scroll') scroller = all[p];
    // A found target whose own scroller is not listed is not in another one: the biggest may sit behind a drawer,
    // where a drag lands on what closes it. Not found yet, the biggest one nothing covers.
    if (!target)
      scroller ??= all.filter((e) => e.kind === 'scroll' && !e.hidden && !e.covered).sort((a, b) => b.frame.w * b.frame.h - a.frame.w * a.frame.h)[0];
    const box = scroller?.frame ?? { x: 0, y: 0, w: win.w, h: win.h };
    const left = Math.max(box.x, 0);
    const top = Math.max(box.y, 0);
    const right = Math.min(box.x + box.w, win.w);
    const bottom = Math.min(box.y + box.h, win.h);
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const dy = (bottom - top) * 0.3;
    const at = target ? centre(target) : undefined;
    // In the window but covered (a tab bar or a header over it): a short move takes it out from under, where a
    // long one would carry it out of the window the other side.
    const under = at !== undefined && at.y >= 0 && at.y <= win.h;
    const up = at === undefined ? back : under ? at.y < cy : at.y < 0;
    const step = under ? Math.min(dy, Math.max(target!.frame.h * 1.5, (bottom - top) * 0.1)) : dy;
    const x = at === undefined ? cx : Math.min(Math.max(at.x, left + 1), right - 1);
    let from = cy + (up ? -step : step);
    let to = cy + (up ? step : -step);
    // Strictly vertical, and not started on a list that scrolls sideways (a carousel): the drag could go to it. A
    // pager the whole page sits in cannot be stepped around, and a vertical drag leaves it where it is.
    const carousel = all.find((e) => {
      const f = e.across?.frame;
      return f && !e.across?.pager && x >= f.x && x <= f.x + f.w && from >= f.y && from <= f.y + f.h;
    })?.across?.frame;
    if (carousel) {
      from = up ? Math.max(top + 1, carousel.y - 8) : Math.min(bottom - 1, carousel.y + carousel.h + 8);
      to = up ? Math.min(bottom - 1, from + 2 * step) : Math.max(top + 1, from - 2 * step);
    }
    swipedAt = Date.now();
    await backend.swipe({ x, y: from }, { x, y: to }, 250);
  };

  // The focused screen, and the navigators it sits in when it is nested: `Demo > DemoList`.
  const onRoute = (route: string | undefined) => {
    const path = navigation.path();
    return path.length > 1 ? path.join(' > ') : route;
  };

  const waitFor = async (params: CoreMethods['waitFor']['params']) => {
    let swipes = 0;
    let lastSwipe = 0;
    // A target that is not mounted yet gives no direction: go down until the
    // list stops moving, then back up, and give up when that stops moving too.
    let back = false;
    let before = '';
    let moving = '';
    let movedAt = 0;
    const shape = (all: Element[]) => all.map((e) => `${e.testId ?? e.text ?? ''}@${Math.round(e.frame.y)}`).join('|');
    if (params.anyOf && params.gone) throw new Error('waitFor: gone takes one target, not anyOf');
    let drawer = false;
    // Once this page is scrolled through without the target, a target on another page of a pager turns it a page at a
    // time towards it: never first, as the same control may be further down this page (tabs that share it).
    let paging = false;
    let pages = 0;
    let paged = '';
    const started = Date.now();
    let deadline = started + (params.timeoutMs ?? 5000);
    while (true) {
      // What a swipe closed is not where the target was looked for: found or not, the wait fails and says so.
      if (drawer && !backend.drawerOpen?.())
        throw new Error(`scrolling for ${describeTarget(params.target!)} closed the open drawer: swipe inside it, or open it again after scrolling`);
      const route = navigation.currentRoute()?.name;
      // A navigator's own name (a tab or stack nested in the root) is reached once the focused screen is inside it.
      const routeOk = params.route === undefined || route === params.route || navigation.path().includes(params.route);
      const shot = params.target || params.anyOf ? backend.snapshot() : undefined;
      const all = shot?.elements ?? [];
      const found = params.target ? (params.scroll ? pickInView(all, params.target) : pick(all, params.target)) : undefined;
      const page = params.scroll && params.target && !params.gone ? pageTowards(found, shot?.aside, params.target) : undefined;
      // Enabled means it takes a touch now: a control under a view that blocks touches (a pager whose last page has
      // not landed) reads as enabled but inert, and a swipe or press on it would be refused.
      const stateOk = (element: Element | undefined) =>
        element !== undefined &&
        (params.enabled === undefined || (element.enabled === params.enabled && (!params.enabled || element.kind === 'input' || element.hidden !== 'inert'))) &&
        (params.gone || params.enabled === false || !actsOn(element) || element.hidden !== 'inert');
      // A scroll wait is for a press: the target must be in the window and not under a bar or a sheet.
      const present = params.target ? stateOk(found) && !(params.scroll && (!inWindow(found!) || found!.covered)) : true;
      const targetOk = params.gone ? !present : present;
      const matched = params.anyOf?.find((t) => stateOk(pick(all, t)));
      const anyOk = !params.anyOf || matched !== undefined;
      // A device scroller keeps moving after the finger lifts; a host's stops at once.
      const now = shape(all);
      if (now !== moving) {
        moving = now;
        movedAt = Date.now();
      }
      const still = !backend.native || Date.now() - movedAt >= 120 || Date.now() - lastSwipe > 3000;
      // Found while the list still coasts from this wait's own swipe is not found where a press will look: the
      // scroll may carry it out of the window (a list virtualizes it away, or recycles its row for another).
      const landed = swipes === 0 || still;
      // A route gone is one no longer focused (nor a navigator the focused screen is in): a screen left behind in a
      // stack, under the one in front, has gone for the person using the app.
      if (params.gone && params.route !== undefined && !params.target && !params.anyOf) {
        if (!routeOk) return { route, waitedMs: Date.now() - started };
      } else if (routeOk && targetOk && anyOk && landed) return { route, matched, waitedMs: Date.now() - started };
      if (params.route !== undefined && params.since !== undefined && !params.target && !params.anyOf && !params.gone) {
        const reached = traceSince(params.since).some((e) => e.kind === 'route' && (e.route === params.route || e.path.includes(params.route!)));
        if (reached) return { route, waitedMs: Date.now() - started, passed: true };
      }
      if (Date.now() > deadline) {
        const off = found ?? (params.target && shot?.aside ? pick(shot.aside, params.target) : undefined);
        const side = off ? centre(off).x : undefined;
        const pager = off?.across?.pager ? off.across.frame : undefined;
        // A drag across the pager's own frame, a page's width towards the target: a carousel has no tab to press.
        const across =
          pager && side !== undefined
            ? {
                y: Math.round(pager.y + pager.h / 2),
                from: Math.round(pager.x + pager.w * (side > 0 ? 0.85 : 0.15)),
                to: Math.round(pager.x + pager.w * (side > 0 ? 0.15 : 0.85)),
              }
            : undefined;
        const elsewhere =
          params.scroll && pager && across && side !== undefined && (side < 0 || side > backend.window().w)
            ? `: it is on another page of a pager (tabs or a carousel swiped sideways a page at a time)${pages ? `, and turning the pager ${pages} page${pages === 1 ? '' : 's'} towards it did not bring it; open that page first` : paging ? ', and the pager did not turn under a drag; open that page first' : ': the wait scrolls this page through before it turns the pager, and ran out first; give it a longer timeoutMs, or open that page first'}: press its tab, or drag across the pager itself (app.swipe: { from: "${across.from},${across.y}", to: "${across.to},${across.y}" }) once per page`
            : '';
        const inert =
          !params.gone && found?.hidden === 'inert' && actsOn(found)
            ? `: it is in the tree but inert (a view over it takes no touches, such as a pager page that has not landed), so a press or a swipe on it would be refused${
                params.scroll && !besideWindow(found)
                  ? '. scroll brings a target into the window and turns a sideways pager to a target on another of its pages; it does not turn on a control the app keeps inert until something else happens (a pager reaching its last page, a form filled in): do that first (app.swipe on the pager once per page), then wait'
                  : ''
              }`
            : '';
        throw new Error(
          `Timed out waiting for ${params.route ?? ''} ${params.target ? describeTarget(params.target) : ''}${params.anyOf ? `any of ${params.anyOf.map(describeTarget).join(', ')}` : ''}${params.gone ? ' to disappear' : ''} (on ${onRoute(route)})${elsewhere}${inert}`,
        );
      }
      // The next swipe waits for the scroll to stop, so that whether one more is needed is decided where it
      // ends, not on its way.
      if (paging && still && Date.now() - lastSwipe > (backend.native ? 400 : 50)) {
        // A turn that changed nothing is the pager's last page, or a pager that does not turn under a drag.
        if (!page?.reachable || pages >= PAGES_MAX || (pages > 0 && shape(all) === paged)) {
          paging = false;
          swipes = 30;
          continue;
        }
        paged = shape(all);
        swipedAt = Date.now();
        await backend.swipe({ x: page.from, y: page.y }, { x: page.to, y: page.y }, 250);
        pages += 1;
        lastSwipe = Date.now();
        deadline = Math.max(deadline, lastSwipe + PAGE_TURN_MS);
        continue;
      }
      if (params.scroll && params.target && !params.gone && swipes < 30 && still && Date.now() - lastSwipe > (backend.native ? 400 : 50)) {
        if ((!found || page) && swipes > 0 && shape(all) === before) {
          if (back) {
            swipes = 30;
            if (page) {
              paging = true;
              deadline = Math.max(deadline, Date.now() + PAGE_TURN_MS);
              continue;
            }
          }
          back = true;
        }
        before = shape(all);
        drawer ||= backend.drawerOpen?.() ?? false;
        await swipeTowards(all, found, back);
        swipes += 1;
        lastSwipe = Date.now();
        continue;
      }
      await sleep(40);
    }
  };

  // Gives up quietly: a screen with a ticking clock never settles, and that is information, not a failure.
  const idle = async (params: CoreMethods['idle']['params']) => {
    const quietMs = params?.quietMs ?? 150;
    const after = params?.after;
    const deadline = Date.now() + (params?.timeoutMs ?? 3000);
    let lastCommit = backend.commitCount();
    let quietSince = Date.now();
    let arrived = after === undefined || lastCommit > after;
    while (Date.now() < deadline) {
      await sleep(30);
      const commit = backend.commitCount();
      if (after !== undefined && commit > after) arrived = true;
      // React Native's "Refreshing..." banner over the app is not the app at rest: a frame taken now would show it.
      dismissStuckBanner();
      if (commit !== lastCommit || devLoadingShowing() || (await busy())) {
        lastCommit = commit;
        quietSince = Date.now();
      } else if (arrived && Date.now() - quietSince >= quietMs) {
        return { commit, idle: true };
      }
    }
    return { commit: backend.commitCount(), idle: false };
  };

  const handlers: Handlers = {
    ping: () => ({ pong: true, native: backend.native, commands: host.commands(), js: jsAge() }),
    screen,
    find,
    press,
    type,
    swipe,
    navigate: async (params) => {
      // Right after a launch the app may not have mounted its navigation container yet (an emulator takes a few
      // hundred milliseconds more than a host).
      const deadline = Date.now() + 10_000;
      while (!navigation.isReady() && Date.now() < deadline) await sleep(50);
      // A navigator that swaps its screens on a state change (signed in, signed out) declares the new ones a render
      // or a remount later: a navigate sent right after the change would be dropped. Looks are counted too, for a
      // host whose clock jumps ahead while JavaScript sleeps.
      const listedBy = Date.now() + NAVIGATOR_SWAP_MS;
      for (let looks = 0; navigation.declares?.(params.name) === false && (Date.now() < listedBy || looks < NAVIGATOR_SWAP_MS / 50); looks++) await sleep(50);
      navigation.navigate(params.name, params.params);
      return { route: params.name };
    },
    // As a person's back does: an open drawer or menu closes first, and only then the route pops: a
    // back on a screen with its drawer open must not pop that screen.
    back: async () => {
      if (navigation.closeDrawer?.()) return { route: navigation.currentRoute()?.name, closed: 'drawer' };
      // A react-native-drawer-layout drawer no navigator holds: closed by its own onClose.
      if (await backend.closeDrawer?.()) {
        await sleep(50);
        return { route: navigation.currentRoute()?.name, closed: 'drawer' };
      }
      const closer = elements().find((e) => e.enabled && e.hidden !== 'a11y' && CLOSES.test((e.accessibilityLabel ?? e.text ?? '').trim()));
      if (closer) {
        await press(closer.testId ? { testId: closer.testId } : { text: (closer.accessibilityLabel ?? closer.text)! }).catch(() => undefined);
        await sleep(50);
        if (!elements().some((e) => e.enabled && e.hidden !== 'a11y' && CLOSES.test((e.accessibilityLabel ?? e.text ?? '').trim())))
          return { route: navigation.currentRoute()?.name, closed: (closer.accessibilityLabel ?? closer.text)! };
      }
      // An open sheet or modal closes before the screen under it goes anywhere, as it does for a person.
      // One still on its way in ignores the tap that would close it, and the screen under it went back instead.
      let shot = backend.snapshot();
      for (let looks = 0, seen = ''; shot.presenting && looks < CLOSING_LOOKS; looks++) {
        const placed = framesOf(shot);
        if (placed === seen) break;
        seen = placed;
        await sleep(stillLookMs);
        shot = backend.snapshot();
      }
      const window = backend.window();
      const backdrop = backdropOf(shot, window);
      const handle = backdrop ? undefined : handleOf(shot, window);
      if (backdrop) await backend.press(backdrop, 50);
      else if (handle) {
        const from = centre(handle);
        swipedAt = Date.now();
        await backend.swipe(from, { x: from.x, y: window.h * 0.95 }, 300);
      }
      if (backdrop || handle) {
        for (let looks = 0; looks < CLOSING_LOOKS; looks++) {
          await sleep(stillLookMs);
          if (!backend.snapshot().presenting) return { route: navigation.currentRoute()?.name, closed: shot.presenting?.modal ? 'modal' : 'sheet' };
        }
      }
      if (!navigation.canGoBack()) throw new Error('Nothing to go back to');
      navigation.goBack();
      return { route: navigation.currentRoute()?.name };
    },
    waitFor,
    idle,
    deepLink: async (params) => {
      await Linking.openURL(params.url);
      return { opened: params.url };
    },
    notificationOpen: (params) => openNotification(params),
    requests: (params) => ({ inFlight: requestsInFlight(), held: requestsHeld(), requests: recentRequests(params?.since) }),
    trace: (params) => ({ last: lastSeq(), events: traceSince(params?.since), now: Date.now() }),
    dismissKeyboard: async () => {
      await backend.dismissKeyboard();
      return true;
    },
    debug: (params) => backend.debug(params),
    batch: async (params) => {
      const results: unknown[] = [];
      for (const call of params.calls) results.push(await dispatch(handlers, call.method, call.params, navigation));
      return { results };
    },
  };
  return handlers;
};

// `__DEV__` is false in a release bundle, the kind Lynkeus FastSim runs: an app that registered its commands inside
// `if (__DEV__)` has none there, and only this side can tell the driver why.
// What an open drawer's or menu's own dismiss control is called: react-native-drawer-layout labels its overlay
// "Close drawer"; a person's back closes it before it leaves the screen.
const CLOSES = /^(close|dismiss) (drawer|menu|navigation menu|sidebar)$/i;

const releaseBundle = (): boolean => typeof __DEV__ !== 'undefined' && __DEV__ === false;

/** What a command the app did not register is missing, said so that a release bundle's reason is in the error. */
const unregistered = (head: string, method: string): string =>
  releaseBundle()
    ? `${head} (this is a release bundle, __DEV__ is false, as on Lynkeus FastSim: if the app registers ${method} inside if (__DEV__), that never ran here; call qa.register without the guard, it does nothing until Lynkeus connects)`
    : head;

/** Core methods first, then whatever the app registered. Unknown names fail loudly. */
export const dispatch = async (handlers: Handlers, method: string, params: unknown, navigation?: NavigationAdapter): Promise<unknown> => {
  const core = (handlers as Record<string, (p: unknown) => unknown>)[method];
  if (core) return (await core(params)) ?? null;
  const custom = host.get(method);
  // The app resets its own stores; the agent adds what only it reaches: the
  // host's mocked native state and the navigation stack.
  if (method === 'reset') {
    // A relaunch is a new process, not the app's own `reset`: what the app stored stays, as on a device.
    if ((params as { relaunch?: boolean } | undefined)?.relaunch && host.resetsItself()) {
      forgetRequests();
      await host.runReset({ keepStorage: true });
      navigation?.resetToRoot?.();
      return null;
    }
    // With nothing to reset the app's own state, an answer of null would read as a reset that happened.
    if (!custom && !host.resetsItself())
      throw new Error(unregistered(`no command reset registered; registered: ${host.commands().join(', ') || 'none'}`, 'reset'));
    const result = custom ? ((await custom(params)) ?? null) : null;
    if (host.resetsItself()) forgetRequests();
    await host.runReset();
    navigation?.resetToRoot?.();
    return result;
  }
  if (custom) return (await custom(params)) ?? null;
  throw new Error(unregistered(`Unknown method ${method}`, method));
};
