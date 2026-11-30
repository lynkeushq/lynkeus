/**
 * `cases.nativeViews`: a native view Lynkeus FastSim does not have, drawn as one of the host components it does
 * (`{ "PasteTextInput": "TextInput" }`: a TextInput with a feature added). Without it the view is an empty box that
 * typing never reaches. The host gets the map as LYNKEUS_NATIVE_VIEWS when it starts, and says which views it met.
 */
import fs from 'node:fs';

/** The host components a native view may be drawn as: what FastSim knows how to stand in for. */
export const NATIVE_VIEW_HOSTS = ['TextInput'] as const;

/** Why `cases.nativeViews` cannot be used, or undefined when it can (or is not set). */
export const nativeViewsProblem = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return 'cases.nativeViews maps a native view to the host component it is drawn as, e.g. { "PasteTextInput": "TextInput" }';
  for (const [view, as] of Object.entries(value)) {
    if (!/^[A-Za-z_$][\w$]*$/.test(view))
      return `cases.nativeViews: "${view}" is no native view name (a component name, as the app's native code registers it)`;
    if (!(NATIVE_VIEW_HOSTS as readonly unknown[]).includes(as))
      return `cases.nativeViews.${view} is ${JSON.stringify(as)}: Lynkeus FastSim draws a native view only as ${NATIVE_VIEW_HOSTS.map((h) => `"${h}"`).join(', ')}`;
  }
  return undefined;
};

/** The map as JSON for the host's environment (`LYNKEUS_NATIVE_VIEWS`); undefined when there is none. */
export const nativeViewsEnv = (views: Record<string, string> | undefined): string | undefined =>
  views && Object.keys(views).length ? JSON.stringify(views) : undefined;

// The host's line for a native view it does not have that carries TextInput's props (it names this config).
const HINT = /^\[fastsim\] (\S+ is a native view [^\n]*nativeViews[^\n]*)$/gm;

/** What a FastSim host's log said of native views it does not have, one line each. */
export const nativeViewHints = (log: string | undefined): string[] => {
  if (!log) return [];
  try {
    return [...fs.readFileSync(log, 'utf8').matchAll(HINT)].map((m) => m[1]!);
  } catch {
    return [];
  }
};
