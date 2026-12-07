/**
 * The screens no user of the released app can get to: registered only in a development build, opened only from React
 * Native's dev menu or a development-only branch, or opened by nothing at all (no navigation in the source names them,
 * no tab or URL opens them, no run went there). Case coverage counts its figure without them and lists each with why.
 */
import type { ScreenGraph } from './types.js';

export type NoWayIn = {
  route: string;
  /** `dead`: nothing opens it; `dev-only`: registered, or opened, only in a development build; `dev-menu`: opened only from the dev menu. */
  why: 'dead' | 'dev-only' | 'dev-menu';
  evidence: string;
};

export type Reachability = {
  /** False for a graph built before Lynkeus read where routes are opened (format 3): nothing is classified. */
  read: boolean;
  unreachable: NoWayIn[];
  /** Routes `cases.coverage.include` counts although nothing seems to open them. */
  included: string[];
  /** Navigations to a route computed at runtime (`navigate(data.screen)`), any of which may open a route listed as dead. */
  runtime: { file: string; line: number; to: string }[];
};

const SHOWN_PLACES = 3;

export const reachability = (
  graph: ScreenGraph,
  candidates: string[],
  o: { observed?: { to: string }[]; seen?: string[]; start?: string; include?: string[] } = {},
): Reachability => {
  // A graph saved by this Lynkeus has its format; one built in memory just now has none and is current.
  const read = graph.format === undefined || graph.format >= 3;
  const runtime = Object.entries(graph.files).flatMap(([file, facts]) =>
    facts.navigates.filter((e) => e.confidence === 'dynamic' && !graph.screens[e.to]).map((e) => ({ file, line: e.line, to: e.to })),
  );
  if (!read) return { read, unreachable: [], included: [], runtime };
  const walkedTo = new Set([...(o.observed ?? []).map((e) => e.to), ...(o.seen ?? [])]);
  const include = new Set(o.include ?? []);
  const unreachable: NoWayIn[] = [];
  const included: string[] = [];
  for (const route of candidates) {
    const screen = graph.screens[route];
    if (!screen) continue;
    const verdict = ((): NoWayIn | undefined => {
      if (screen.devOnly) return { route, why: 'dev-only', evidence: `registered only when ${screen.devOnly}` };
      if (walkedTo.has(route) || screen.opensBy || screen.initial || o.start === route) return undefined;
      const open: string[] = [];
      const dev: { place: string; menu: boolean; guard?: string }[] = [];
      for (const [file, facts] of Object.entries(graph.files)) {
        const devLines = new Set<number>();
        for (const m of facts.mentions ?? []) {
          if (m.to !== route) continue;
          if (m.how === 'devMenu' || m.dev) {
            devLines.add(m.line);
            dev.push({ place: `${file}:${m.line}`, menu: m.how === 'devMenu', guard: m.dev });
          } else open.push(`${file}:${m.line}`);
        }
        for (const e of facts.navigates) if (e.confidence === 'static' && e.to === route && !devLines.has(e.line)) open.push(`${file}:${e.line}`);
      }
      if (open.length) return undefined;
      if (dev.length) {
        const menu = dev.filter((d) => d.menu);
        return menu.length
          ? {
              route,
              why: 'dev-menu',
              evidence: `opened only from React Native's dev menu (DevSettings.addMenuItem at ${menu
                .slice(0, SHOWN_PLACES)
                .map((d) => d.place)
                .join(', ')})`,
            }
          : { route, why: 'dev-only', evidence: `opened only when ${dev[0]!.guard} (${dev.length === 1 ? dev[0]!.place : `${dev.length} places`})` };
      }
      return {
        route,
        why: 'dead',
        evidence: `declared in ${screen.declaredIn}, and no navigation, link or tab in the source opens it, nor did any run go there`,
      };
    })();
    if (!verdict) continue;
    if (include.has(route)) included.push(route);
    else unreachable.push(verdict);
  }
  return { read, unreachable, included, runtime };
};
