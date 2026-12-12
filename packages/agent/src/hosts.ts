import type { ElementKind } from './protocol';

// Host component names on a device (Fabric) and under the test renderer, where
// the JS component name is the host type.
export const HOST_INPUT = new Set(['TextInput', 'RCTSinglelineTextInputView', 'RCTMultilineTextInputView', 'AndroidTextInput']);
export const HOST_TEXT = new Set(['Text', 'RCTText']);
export const HOST_SWITCH = new Set(['Switch', 'RCTSwitch', 'AndroidSwitch']);
export const HOST_SCROLL = new Set(['ScrollView', 'RCTScrollView']);
export const HOST_IMAGE = new Set(['Image', 'RCTImageView']);
export const SCREEN_CONTAINERS = new Set(['RNSScreenStack', 'RNSScreenContainer']);

// Pressability (Pressable, Touchable*) installs onClick; a bare responder
// handler is usually a scroll or keyboard-dismiss wrapper, not a button.
export const isPressable = (name: string, p: Record<string, unknown>): boolean =>
  name === 'RNGestureHandlerButton' || typeof p.onClick === 'function' || p.accessibilityRole === 'button' || p.role === 'button';

/**
 * A container that scrolls sideways: a pager (react-native-pager-view, a horizontal ScrollView that pages) or a
 * horizontal list. Android draws a horizontal ScrollView with a host of its own; iOS sets `horizontal` on the one.
 */
export const acrossOf = (name: string, p: Record<string, unknown>): { pager: boolean } | undefined => {
  if (/ViewPager/i.test(name)) return { pager: true };
  if (name === 'AndroidHorizontalScrollView' || (HOST_SCROLL.has(name) && p.horizontal === true)) return { pager: p.pagingEnabled === true };
  return undefined;
};

const TOGGLE_ROLES = new Set(['switch', 'checkbox', 'radio', 'togglebutton']);

/** A pressable that flips a state (a settings row's switch, a checkbox) rather than going somewhere. */
export const isToggle = (p: Record<string, unknown>): boolean =>
  TOGGLE_ROLES.has(String(p.accessibilityRole ?? p.role ?? '')) ||
  (p.accessibilityState as { checked?: unknown } | undefined)?.checked !== undefined ||
  p['aria-checked'] !== undefined;

/**
 * A component whose name says it flips a setting (an app's own `Checkbox`, `ThemeToggle`, `RadioButton`): the
 * pressable it renders is a toggle even when it sets no role or checked state.
 */
export const isToggleComponent = (name: string | undefined): boolean => !!name && /(?:Check[Bb]ox|Switch|Toggle|Radio|RadioButton|ToggleButton)$/.test(name);

/** The name a composite fiber's type goes by: its displayName, a function's name, or what memo or forwardRef wraps. */
export const componentName = (type: unknown): string | undefined => {
  if (typeof type === 'function') return (type as { displayName?: string }).displayName ?? type.name;
  if (type && typeof type === 'object') {
    const t = type as { displayName?: string; render?: { name?: string }; type?: unknown };
    return t.displayName ?? t.render?.name ?? (t.type ? componentName(t.type) : undefined);
  }
  return undefined;
};

export const kindOf = (name: string, p: Record<string, unknown>, pressable = isPressable): ElementKind => {
  if (HOST_INPUT.has(name)) return 'input';
  if (pressable(name, p)) return 'button';
  if (HOST_TEXT.has(name)) return 'text';
  if (HOST_SCROLL.has(name)) return 'scroll';
  if (HOST_SWITCH.has(name)) return 'switch';
  if (HOST_IMAGE.has(name)) return 'image';
  return 'view';
};
