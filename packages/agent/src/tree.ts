import { Dimensions, Platform, StyleSheet, TextInput } from 'react-native';

import { centre, type Snapshot } from './backend';
import { acrossOf, componentName, isToggle, isToggleComponent, kindOf, SCREEN_CONTAINERS } from './hosts';
import { touch } from './native';
import {
  blocksTouches,
  isA11yHidden,
  isOpenDrawer,
  isUnrendered,
  layerKindOf,
  opaqueContainer,
  resolvePresentation,
  textTransformOf,
  transformText,
  type Layer,
  type TextTransform,
} from './presentation';
import type { Element, Frame, HiddenReason } from './protocol';

/*
 * The screen as React knows it, in one tick: the fiber tree from the React
 * DevTools hook, measured through the Fabric shadow tree, with the platform's
 * hit test saying what a touch would reach.
 *
 * Coupled by design to React internals (fiber tags 5/6, the DevTools hook): a
 * React upgrade that changes them yields empty snapshots, not wrong ones, and
 * `debugTree()` reports what the walker can see.
 */

type Fiber = {
  tag: number;
  type: unknown;
  stateNode: unknown;
  memoizedProps: Record<string, unknown> | string | null;
  memoizedState?: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
};

type DevToolsHook = {
  renderers: Map<number, unknown>;
  getFiberRoots: (rendererId: number) => Set<{ current: Fiber }>;
  onCommitFiberRoot: (...args: unknown[]) => unknown;
};

type HostInstance = {
  node?: unknown;
  canonical?: { publicInstance?: unknown; nativeTag?: number };
};

type FabricUIManager = {
  getBoundingClientRect: (node: unknown, includeTransform: boolean) => readonly [number, number, number, number];
};

const HOST_COMPONENT = 5;
const HOST_TEXT = 6;
const HOOK_KEY = '__REACT_DEVTOOLS_GLOBAL_HOOK__';

const globals = globalThis as Record<string, unknown>;
const hook = (): DevToolsHook | undefined => globals[HOOK_KEY] as DevToolsHook | undefined;
const fabric = (): FabricUIManager | undefined => globals.nativeFabricUIManager as FabricUIManager | undefined;

const rootFibers = (): Fiber[] => {
  const devtools = hook();
  if (!devtools) return [];
  const roots: Fiber[] = [];
  for (const id of devtools.renderers.keys()) {
    for (const root of devtools.getFiberRoots(id)) roots.push(root.current);
  }
  return roots;
};

const props = (fiber: Fiber): Record<string, unknown> => (typeof fiber.memoizedProps === 'object' && fiber.memoizedProps !== null ? fiber.memoizedProps : {});

type AnimatedHandle = { viewDescriptors?: unknown; initial?: { value?: Record<string, unknown>; updater?: () => unknown } };

const A11Y_KEYS = ['accessibilityElementsHidden', 'importantForAccessibility', 'aria-hidden'] as const;

/**
 * Reanimated applies `useAnimatedProps` on the UI thread and leaves React's props at their first value, so a drawer
 * (react-native-drawer-layout) opened since still reads `accessibilityElementsHidden` from when it was closed. The
 * handle keeps the updater; run on this thread, as Reanimated runs it for the first render, it reads the shared values
 * as they are now. Only the accessibility props are taken: they decide what is presented.
 */
const liveA11yProps = (fiber: Fiber): Record<string, unknown> | undefined => {
  for (let owner = fiber.return; owner && owner.tag !== HOST_COMPONENT; owner = owner.return) {
    const animated = props(owner).animatedProps;
    if (animated === undefined || animated === null) continue;
    const live: Record<string, unknown> = {};
    for (const handle of (Array.isArray(animated) ? animated : [animated]) as (AnimatedHandle | null)[]) {
      const initial = handle?.initial;
      if (!handle?.viewDescriptors || !initial?.value || typeof initial.updater !== 'function') continue;
      if (!A11Y_KEYS.some((key) => key in initial.value!)) continue;
      try {
        const now = initial.updater() as Record<string, unknown> | null;
        if (now && typeof now === 'object') for (const key of A11Y_KEYS) if (key in now) live[key] = now[key];
        // View renders `aria-hidden` as the two props below and never passes it on: what the first render made of it
        // would keep an opened drawer's "Close drawer" hidden.
        if (now && typeof now === 'object' && 'aria-hidden' in now) {
          live.accessibilityElementsHidden = now['aria-hidden'];
          live.importantForAccessibility = now['aria-hidden'] === true ? 'no-hide-descendants' : 'auto';
        }
      } catch {
        // An updater that cannot run off the UI thread leaves React's props as the answer.
      }
    }
    return Object.keys(live).length > 0 ? live : undefined;
  }
  return undefined;
};

const isEnabled = (p: Record<string, unknown>): boolean => {
  const state = p.accessibilityState as { disabled?: boolean } | undefined;
  if (state?.disabled) return false;
  return !(p.editable === false || p.disabled === true || p.enabled === false);
};

const instanceOf = (fiber: Fiber): HostInstance | null => fiber.stateNode as HostInstance | null;

// Synchronous, straight from the shadow tree: no bridge round trip per node.
const measure = (fiber: Fiber): Frame | undefined => {
  const instance = instanceOf(fiber);
  const manager = fabric();
  if (!instance?.node || !manager) return undefined;
  try {
    const [x, y, w, h] = manager.getBoundingClientRect(instance.node, true);
    return { x, y, w, h };
  } catch {
    return undefined;
  }
};

// A nested text inherits the transform of the text around it, unless its own style sets another.
const gatherText = (fiber: Fiber | null, out: string[], transform: TextTransform | 'none' | undefined): void => {
  for (let node = fiber; node; node = node.sibling) {
    if (node.tag === HOST_TEXT && typeof node.memoizedProps === 'string') {
      out.push(transformText(node.memoizedProps, transform, Platform.OS));
    } else {
      gatherText(node.child, out, (node.tag === HOST_COMPONENT ? textTransformOf(props(node)) : undefined) ?? transform);
    }
  }
};

/** What the text reads on screen, whole: a target or a check names all of it; only printouts shorten it. */
const textOf = (fiber: Fiber): string | undefined => {
  const parts: string[] = [];
  gatherText(fiber.child, parts, textTransformOf(props(fiber)));
  const text = parts.join('').replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : undefined;
};

/** A text inside a button, with its own frame, for the button's `texts`. */
const addButtonText = (button: Element | undefined, fiber: Fiber): void => {
  const text = textOf(fiber);
  const frame = measure(fiber);
  if (!button || text === undefined || !frame || frame.w <= 0 || frame.h <= 0) return;
  button.texts = [...(button.texts ?? []), { text, frame }];
};

// React Native's own default when a style names no size.
const DEFAULT_FONT_SIZE = 14;

/** The size and weight of an element's text: its own style when it is text, or its first text's when it is a control. */
const fontOf = (fiber: Fiber): Element['font'] => {
  const visit = (node: Fiber | null, own: boolean): Element['font'] => {
    for (let at = node; at; at = own ? null : at.sibling) {
      if (at.tag === HOST_COMPONENT) {
        const p = props(at);
        const kind = kindOf(String(at.type), p);
        if (kind === 'text' || kind === 'input') {
          const style = (StyleSheet.flatten(p.style as never) ?? {}) as { fontSize?: unknown; fontWeight?: unknown };
          const size = typeof style.fontSize === 'number' ? style.fontSize : DEFAULT_FONT_SIZE;
          const weight = style.fontWeight;
          const bold = weight === 'bold' || Number(weight) >= 700;
          return bold ? { size, bold } : { size };
        }
      }
      const below = visit(at.child, false);
      if (below) return below;
    }
    return undefined;
  };
  return visit(fiber, true);
};

const firstHost = (fiber: Fiber | null): Fiber | null => {
  let node = fiber;
  while (node && node.tag !== HOST_COMPONENT && node.tag !== HOST_TEXT) {
    node = node.child;
  }
  return node;
};

// Stack and tab containers keep inactive screens mounted; the last child
// whose RNSScreen is still active is the one on top.
const topScreenChild = (container: Fiber): Fiber | null => {
  let top: Fiber | null = null;
  for (let child = container.child; child; child = child.sibling) {
    const host = firstHost(child);
    const isScreen = host?.tag === HOST_COMPONENT && host.type === 'RNSScreen';
    if (!isScreen || props(host).activityState !== 0) top = child;
  }
  return top;
};

const onScreen = (frame: Frame, window: { w: number; h: number }): boolean =>
  frame.w > 0 && frame.h > 0 && frame.x < window.w && frame.y < window.h && frame.x + frame.w > 0 && frame.y + frame.h > 0;

const aboveHeaderText = (kind: Element['kind'], frame: Frame, window: { w: number; h: number }): boolean =>
  kind === 'text' && frame.w > 0 && frame.h > 0 && frame.y + frame.h <= 0 && frame.x < window.w && frame.x + frame.w > 0;

// Inside a control whose centre something else takes: a floating label sits over a field's middle, never all of it.
const INNER = [
  [0.85, 0.5],
  [0.15, 0.75],
  [0.85, 0.75],
  [0.5, 0.85],
  [0.15, 0.25],
  [0.85, 0.25],
] as const;

// Hidden elements cannot be reached anyway, so only presented controls are asked about.
const markCovered = (elements: Element[]): void => {
  const controls = elements.filter((e) => e.hidden === undefined && (e.kind === 'button' || e.kind === 'input') && e.tag !== undefined);
  if (controls.length === 0) return;
  let chains: number[][] | null;
  try {
    chains = touch.hitTest(controls.map(centre));
  } catch {
    return;
  }
  if (!chains) return;
  const missed: Element[] = [];
  const byTag = new Map(elements.filter((e) => e.tag !== undefined).map((e) => [e.tag as number, e]));
  // The chain runs from the view a touch reaches up through its ancestors: the first listed one is what is on top.
  const coverOf = (chain: number[] | undefined, e: Element) => chain?.map((t) => byTag.get(t)).find((x) => x !== undefined && x !== e)?.i;
  const covers = new Map<Element, number | undefined>();
  controls.forEach((e, index) => {
    if (chains[index]?.includes(e.tag as number)) {
      delete e.covered;
      delete e.coveredBy;
    } else {
      missed.push(e);
      covers.set(e, coverOf(chains[index], e));
    }
  });
  // Covered only when no point inside reaches it (a field under its floating label read covered).
  const points = missed.flatMap((e) => INNER.map(([fx, fy]) => ({ x: e.frame.x + e.frame.w * fx, y: e.frame.y + e.frame.h * fy })));
  let inner: number[][] | null = null;
  try {
    inner = points.length ? touch.hitTest(points) : null;
  } catch {
    inner = null;
  }
  missed.forEach((e, index) => {
    const at = inner ? INNER.findIndex((_, k) => inner![index * INNER.length + k]?.includes(e.tag as number)) : -1;
    if (at === -1) {
      e.covered = true;
      const by = covers.get(e);
      if (by !== undefined) e.coveredBy = by;
      else delete e.coveredBy;
      return;
    }
    delete e.covered;
    delete e.coveredBy;
    e.touchAt = points[index * INNER.length + at]!;
  });
};

const TOUCHABLE = new Set(['button', 'input', 'switch']);

/**
 * The control a touch at a point reached. `chain` is what the native hit test says a touch there reaches, the view and
 * its ancestors, innermost first: the first control on it is the one. Without it, the smallest control there that is
 * presented and not covered: what an open sheet or modal covers (the screen under it) is never the one, however small.
 */
export const controlAt = (elements: Element[], point: { x: number; y: number }, chain?: number[] | null): Element | undefined => {
  const there = elements.filter(
    (e) =>
      TOUCHABLE.has(e.kind) &&
      e.hidden === undefined &&
      e.frame.w > 0 &&
      point.x >= e.frame.x &&
      point.x <= e.frame.x + e.frame.w &&
      point.y >= e.frame.y &&
      point.y <= e.frame.y + e.frame.h,
  );
  if (chain?.length) {
    const byTag = new Map(there.filter((e) => e.tag !== undefined).map((e) => [e.tag as number, e]));
    for (const tag of chain) {
      const hit = byTag.get(tag);
      if (hit) return hit;
    }
  }
  const open = there.filter((e) => !e.covered);
  return (open.length ? open : there).sort((a, b) => a.frame.w * a.frame.h - b.frame.w * b.frame.h || b.i - a.i)[0];
};

const rectOf = ([x = 0, y = 0, w = 0, h = 0]: number[]): Frame => ({ x, y, w, h });

// What another window shows over the app is read as words with frames, after the app's own elements: the overlay
// mechanism and a press by text then find an alert's buttons like any others.
const addSystemViews = (elements: Element[]): Snapshot['system'] => {
  let found: ReturnType<typeof touch.systemViews>;
  try {
    found = touch.systemViews();
  } catch {
    return undefined;
  }
  if (!found) return undefined;
  for (const item of found.items) {
    if (typeof item.text !== 'string' || !Array.isArray(item.frame)) continue;
    elements.push({
      i: elements.length,
      kind: item.kind === 'button' ? 'button' : 'text',
      frame: rectOf(item.frame),
      enabled: true,
      depth: 0,
      text: item.text,
      system: true,
    });
  }
  return { frame: rectOf(found.frame) };
};

/**
 * Moves each element to where its native view stands. An element with no view
 * of its own (flattened away) moves by what its nearest listed ancestor moved.
 */
export const moveToViews = (elements: Element[], frameOf: (tag: number) => number[] | null | undefined): void => {
  const moved = new Map<number, { dx: number; dy: number }>();
  for (const e of elements) {
    const frame = e.tag === undefined ? undefined : frameOf(e.tag);
    if (!frame) continue;
    const [x = 0, y = 0, w = 0, h = 0] = frame;
    moved.set(e.i, { dx: x - e.frame.x, dy: y - e.frame.y });
    e.frame = { x, y, w, h };
  }
  for (const e of elements) {
    if (moved.has(e.i)) continue;
    for (let parent = e.parent; parent !== undefined; parent = elements[parent]?.parent) {
      const by = moved.get(parent);
      if (by) {
        e.frame = { ...e.frame, x: e.frame.x + by.dx, y: e.frame.y + by.dy };
        break;
      }
    }
  }
};

// On Android a view can stand somewhere other than where the shadow tree puts
// it (a status bar lower, in an app that draws under it), and on iOS inside a sheet (a pageSheet modal shows its
// surface lower than its origin); a touch goes to where the view is. iOS answers nothing while no sheet is up.
const placeAsViews = (elements: Element[]): void => {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;
  const tags = elements.flatMap((e) => (e.tag === undefined ? [] : [e.tag]));
  let frames: (number[] | null)[] | null;
  try {
    frames = touch.frames(tags);
  } catch {
    return;
  }
  if (!frames) return;
  const byTag = new Map(tags.map((tag, index) => [tag, frames[index]]));
  moveToViews(elements, (tag) => byTag.get(tag));
};

// What the shadow tree put on screen and whose view stands outside the window (a footer moved down by a native
// animation, a pager's other page) is no more on screen than what the shadow tree put outside it: it goes too, and the
// indexes that point at elements follow.
const keepOnScreen = (elements: Element[], layers: Layer[], window: { w: number; h: number }): Element[] => {
  const index = new Map<number, number>();
  const dropped: Element[] = [];
  // A header can center a taller title over its fixed height. Its first text ends above the native window while
  // remaining a valid assertion target; mark it offscreen so gestures still refuse it. Pager pages and footers below
  // the window stay out.
  const kept = elements.filter((e) => {
    if (onScreen(e.frame, window)) return true;
    if (!aboveHeaderText(e.kind, e.frame, window)) {
      dropped.push(e);
      return false;
    }
    e.offscreen = true;
    return true;
  });
  if (kept.length === elements.length) return dropped;
  for (const [i, e] of kept.entries()) index.set(e.i, i);
  for (const e of kept) {
    e.i = index.get(e.i) as number;
    if (e.parent !== undefined) e.parent = index.get(e.parent);
  }
  for (let k = layers.length - 1; k >= 0; k--) {
    const layer = layers[k];
    const to = layer && index.get(layer.i);
    if (layer && to !== undefined) layer.i = to;
    else layers.splice(k, 1);
  }
  elements.splice(0, elements.length, ...kept);
  return dropped;
};

// Enough to find a press target on a pager's other pages, not a second tree.
const ASIDE_MAX = 300;

/** What a pager holds outside the window, as a press looks for it: its own frame and page, no place in the tree. */
const asideOf = (e: Element): Element => ({ ...e, i: -1, parent: undefined, offscreen: true });

type Field = { element: Element; secure: boolean };

// A field the app does not control keeps what was typed in its view, and one with a defaultValue goes on
// saying that in its props. So the view is asked, and the props stand wherever it does not answer.
const readFields = (fields: Field[]): void => {
  const asked = fields.filter((f) => f.element.tag !== undefined);
  let texts: (string | null)[] | null;
  try {
    texts = touch.texts(asked.map((f) => f.element.tag as number));
  } catch {
    return;
  }
  if (!texts) return;
  asked.forEach(({ element, secure }, index) => {
    const text = texts[index];
    if (typeof text !== 'string') return;
    element.value = text.length === 0 ? undefined : secure ? '•'.repeat(text.length) : text;
  });
};

type Walk = {
  depth: number;
  inButton: boolean;
  /** The outermost listed button above, whose `texts` collect the text inside it. */
  button?: number;
  owner?: number;
  hidden?: HiddenReason;
  /** Still a direct child of the app's root, so a full-size view is a layer. */
  rootAttached: boolean;
  /** The nearest container above that scrolls sideways. */
  across?: { frame: Frame; pager: boolean };
  /** Inside a component named as a toggle (`Checkbox`), down to the first element listed. */
  toggleBy?: boolean;
};

export const snapshotElements = (): Snapshot => {
  const { width, height } = Dimensions.get('window');
  const window = { w: width, h: height };
  const focusedInput = TextInput.State.currentlyFocusedInput();
  const elements: Element[] = [];
  const fields: Field[] = [];
  const layers: Layer[] = [];
  const aside: Element[] = [];

  const walkChildren = (parent: Fiber, at: Walk) => {
    for (let node = parent.child; node; node = node.sibling) walk(node, at);
  };

  const walk = (node: Fiber, at: Walk) => {
    if (node.tag !== HOST_COMPONENT) {
      walkChildren(node, !at.toggleBy && isToggleComponent(componentName(node.type)) ? { ...at, toggleBy: true } : at);
      return;
    }
    const name = String(node.type);
    const live = liveA11yProps(node);
    const p = live ? { ...props(node), ...live } : props(node);

    if (isUnrendered(name, p)) return;
    if (SCREEN_CONTAINERS.has(name)) {
      const top = topScreenChild(node);
      if (top) walk(top, at);
      return;
    }

    const hidden = at.hidden ?? (isA11yHidden(p) ? 'a11y' : blocksTouches(p) ? 'inert' : undefined);
    const layer = layerKindOf(name, p, at.rootAttached);
    const sideways = acrossOf(name, p);
    const sidewaysFrame = sideways ? measure(node) : undefined;
    const inside: Walk = {
      ...at,
      hidden,
      rootAttached: at.rootAttached && layer === null && !opaqueContainer(name, p),
      ...(sideways && sidewaysFrame ? { across: { frame: sidewaysFrame, pager: sideways.pager } } : {}),
    };

    const kind = kindOf(name, p);
    const testId = typeof p.testID === 'string' ? p.testID : undefined;
    const label = typeof p.accessibilityLabel === 'string' ? p.accessibilityLabel : undefined;
    const meaningful =
      layer !== null ||
      testId !== undefined ||
      label !== undefined ||
      kind === 'button' ||
      kind === 'input' ||
      kind === 'switch' ||
      (kind === 'text' && !at.inButton);

    if (!meaningful) {
      if (kind === 'text' && at.button !== undefined) addButtonText(elements[at.button], node);
      else walkChildren(node, inside);
      return;
    }

    const frame = measure(node);
    const aboveHeader = frame !== undefined && aboveHeaderText(kind, frame, window);
    // On Android the shadow tree's frame can lag a scroll the native view has already made (a pager's page after a
    // scrollTo without animation), so what it puts outside the window is kept, placed by its view and filtered by
    // keepOnScreen. Elsewhere the frame is all there is.
    const outside = frame !== undefined && !onScreen(frame, window) && !aboveHeader;
    if (!frame || (outside && Platform.OS !== 'android')) {
      // On another page of a pager: kept apart, so a press can turn the pager to it.
      const beside = frame !== undefined && at.across?.pager === true && aside.length < ASIDE_MAX;
      if (beside)
        aside.push({
          i: -1,
          kind,
          frame,
          enabled: isEnabled(p),
          depth: at.depth,
          testId,
          accessibilityLabel: label,
          hidden,
          across: at.across,
          offscreen: true,
          ...(kind !== 'view' && kind !== 'input' ? { text: textOf(node) } : {}),
        });
      // A button's text is its label there too: not kept apart a second time.
      if (kind !== 'text') walkChildren(node, beside && kind === 'button' ? { ...inside, inButton: true } : inside);
      return;
    }

    const element: Element = {
      i: elements.length,
      kind,
      frame,
      enabled: isEnabled(p),
      depth: at.depth,
      testId,
      accessibilityLabel: label,
      parent: at.owner,
      tag: instanceOf(node)?.canonical?.nativeTag,
      hidden,
    };
    if (aboveHeader) element.offscreen = true;
    if (kind === 'button' && (isToggle(p) || at.toggleBy)) element.toggle = true;
    if (at.across) element.across = at.across;
    if (kind === 'input') {
      const value = p.text ?? p.value ?? p.defaultValue;
      // A masked field stays masked here too: the agent learns the length, not the secret.
      if (typeof value === 'string' && value.length > 0) {
        element.value = p.secureTextEntry ? '•'.repeat(value.length) : value;
      }
      fields.push({ element, secure: !!p.secureTextEntry });
      if (typeof p.placeholder === 'string') element.placeholder = p.placeholder;
      if (focusedInput && instanceOf(node)?.canonical?.publicInstance === focusedInput) element.focused = true;
    } else if (kind !== 'view') {
      element.text = textOf(node);
    }
    if (kind !== 'view' && (element.text !== undefined || element.value !== undefined || element.placeholder !== undefined)) element.font = fontOf(node);
    elements.push(element);
    if (layer) layers.push({ i: element.i, kind: layer, testId });

    // A button's text is its label, so its descendants are not listed again
    // unless they identify themselves.
    if (kind !== 'text') {
      walkChildren(node, {
        ...inside,
        depth: at.depth + 1,
        inButton: at.inButton || kind === 'button',
        button: at.button ?? (kind === 'button' ? element.i : undefined),
        owner: element.i,
        toggleBy: undefined,
      });
    }
  };

  for (const root of rootFibers()) {
    walkChildren(root, { depth: 0, inButton: false, rootAttached: true });
  }
  for (const element of elements) if (element.texts && element.texts.length < 2) delete element.texts;
  placeAsViews(elements);
  if (Platform.OS === 'android')
    for (const e of keepOnScreen(elements, layers, window)) if (e.across?.pager && aside.length < ASIDE_MAX) aside.push(asideOf(e));
  readFields(fields);
  const presenting = resolvePresentation(elements, layers);
  markCovered(elements);
  const system = addSystemViews(elements);
  return { elements, presenting, ...(system ? { system } : {}), ...(aside.length ? { aside } : {}) };
};

/** The props the app gave each mounted WebView, in the order of the tree: those of the component that takes its `source`. */
export const webViewProps = (): Record<string, unknown>[] => {
  const found: Record<string, unknown>[] = [];
  const visit = (fiber: Fiber | null) => {
    for (let node = fiber; node; node = node.sibling) {
      if (node.tag === HOST_COMPONENT && node.type === 'RNCWebView') {
        let owner: Fiber | null = node.return;
        while (owner && !('source' in props(owner))) owner = owner.return;
        found.push(props(owner ?? node));
      } else visit(node.child);
    }
  };
  for (const root of rootFibers()) visit(root.child);
  return found;
};

type Pressable = {
  onPress?: (event: unknown) => void;
  onClick?: (event: unknown) => void;
};

// The nearest onPress/onClick at or above the host element with this testID.
export const pressHandlerFor = (testId: string): ((event: unknown) => void) | undefined => {
  let found = null as Fiber | null;
  const visit = (fiber: Fiber | null) => {
    for (let node = fiber; node && !found; node = node.sibling) {
      if (node.tag === HOST_COMPONENT && props(node).testID === testId) {
        found = node;
        return;
      }
      visit(node.child);
    }
  };
  for (const root of rootFibers()) {
    visit(root.child);
    if (found) break;
  }
  for (let node: Fiber | null = found; node; node = node.return) {
    const p = props(node) as Pressable;
    if (typeof p.onPress === 'function') return p.onPress;
    if (typeof p.onClick === 'function') return p.onClick;
  }
  return undefined;
};

type Pressability = { _receiveSignal: (signal: string, event?: { nativeEvent?: { contentOffset?: unknown } }) => void };

const asPressability = (value: unknown): Pressability | undefined =>
  typeof (value as Pressability | null | undefined)?._receiveSignal === 'function' ? (value as Pressability) : undefined;

/** The React Native press recognizer a component owns: a function component's in a ref, a class component's in its state. */
const pressabilityOf = (fiber: Fiber): Pressability | undefined => {
  if (fiber.tag === HOST_COMPONENT || fiber.tag === HOST_TEXT) return undefined;
  const ofClass = asPressability((fiber.stateNode as { state?: { pressability?: unknown } } | null)?.state?.pressability);
  if (ofClass) return ofClass;
  let hookState = fiber.memoizedState as { memoizedState?: { current?: unknown } | null; next?: unknown } | null | undefined;
  for (let hooks = 0; hookState && typeof hookState === 'object' && hooks < 100; hooks++) {
    const found = asPressability(hookState.memoizedState?.current);
    if (found) return found;
    hookState = hookState.next as typeof hookState;
  }
  return undefined;
};

/**
 * Follows what React Native makes of the touch about to go to this view. `taken`: a scroll event that arrived while the
 * finger was down (an autoplaying carousel) handed the touch to the scroll view around, so `onPress` never ran. A touch
 * the system or a gesture cancelled is not told apart from one a gesture answered, so it is not reported.
 */
export const followPress = (tag: number): { outcome: () => 'down' | 'released' | 'taken' | undefined; stop: () => void } | undefined => {
  let found = null as Fiber | null;
  const visit = (fiber: Fiber | null) => {
    for (let node = fiber; node && !found; node = node.sibling) {
      if (node.tag === HOST_COMPONENT && instanceOf(node)?.canonical?.nativeTag === tag) found = node;
      else visit(node.child);
    }
  };
  for (const root of rootFibers()) visit(root.child);
  let recognizer: Pressability | undefined;
  for (let node = found; node && !recognizer; node = node.return) recognizer = pressabilityOf(node);
  if (!recognizer || Object.isFrozen(recognizer)) return undefined;
  const watched = recognizer;
  let outcome: 'down' | 'released' | 'taken' | undefined;
  const receive = watched._receiveSignal;
  watched._receiveSignal = function (this: Pressability, signal, event) {
    if (signal === 'RESPONDER_GRANT') outcome = 'down';
    else if (signal === 'RESPONDER_RELEASE') outcome = 'released';
    else if (signal === 'RESPONDER_TERMINATED') outcome = event?.nativeEvent?.contentOffset ? 'taken' : undefined;
    return receive.call(this, signal, event);
  };
  return {
    outcome: () => outcome,
    stop: () => {
      // The method lives on the prototype: the instance goes back to it.
      delete (watched as Partial<Pressability>)._receiveSignal;
    },
  };
};

/** The `onClose` of the innermost open drawer in the tree (`isOpenDrawer`), composite components included. */
export const openDrawerOnClose = (): (() => void) | undefined => {
  let found: (() => void) | undefined;
  const visit = (fiber: Fiber | null) => {
    for (let node = fiber; node; node = node.sibling) {
      const p = props(node);
      if (isOpenDrawer(p)) found = p.onClose as () => void;
      visit(node.child);
    }
  };
  for (const root of rootFibers()) visit(root.child);
  return found;
};

let commits = 0;
let subscribed = false;

// React resolves `onCommitFiberRoot` on the hook at every commit, so wrapping
// it counts commits without depending on the hook's event names.
export const trackCommits = (): void => {
  if (subscribed) return;
  const devtools = hook();
  if (!devtools) return;
  const original = devtools.onCommitFiberRoot;
  if (typeof original !== 'function') return;
  devtools.onCommitFiberRoot = (...args) => {
    commits += 1;
    return original.apply(devtools, args);
  };
  subscribed = true;
};

export const commitCount = (): number => commits;

export const debugTree = () => {
  const roots = rootFibers();
  const hostTypes: Record<string, number> = {};
  let measurable = 0;
  let total = 0;
  const visit = (fiber: Fiber | null) => {
    for (let node = fiber; node; node = node.sibling) {
      if (node.tag === HOST_COMPONENT) {
        total += 1;
        const name = String(node.type);
        hostTypes[name] = (hostTypes[name] ?? 0) + 1;
        if (measure(node)) measurable += 1;
      }
      visit(node.child);
    }
  };
  for (const root of roots) visit(root.child);
  const { elements, presenting } = snapshotElements();
  const hiddenBy: Record<string, number> = {};
  for (const { hidden } of elements) if (hidden) hiddenBy[hidden] = (hiddenBy[hidden] ?? 0) + 1;
  return {
    hookPresent: hook() !== undefined,
    fabricPresent: fabric() !== undefined,
    nativePresent: touch.available(),
    roots: roots.length,
    hostNodes: total,
    measurable,
    hostTypes,
    presented: elements.filter((e) => e.hidden === undefined).length,
    hiddenBy,
    presenting,
  };
};
