/**
 * Whether a testID a run saw once is still in the app's source: an edge kept from before a rename would draft a press
 * on a control that is gone (trial run 14: case new drafted `#login-button` after it became `#login-submit-button`).
 */
import fs from 'node:fs';
import path from 'node:path';

import type { ObservedEdge } from './edges.js';
import type { ScreenGraph } from './types.js';

const TEMPLATE = /testID=\{\s*`([^`]*\$\{[^`]*)`\s*\}/g;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Everything a testID can be: literal ones, any quoted string the source writes, and the shapes of `testID={`…${x}…`}`. */
export const currentIds = (root: string, graph: Pick<ScreenGraph, 'files'>): ((id: string) => boolean) => {
  const literal = new Set<string>();
  const shapes: RegExp[] = [];
  let read = 0;
  for (const [file, facts] of Object.entries(graph.files)) {
    for (const s of facts.selectors) literal.add(s.id);
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    read += 1;
    for (const [, quoted] of text.matchAll(/['"`]([\w.:-]+)['"`]/g)) literal.add(quoted!);
    for (const [, template] of text.matchAll(TEMPLATE)) {
      const shape = template!
        .split(/\$\{[^}]*\}/)
        .map(escaped)
        .join('.+');
      if (shape !== '.+') shapes.push(new RegExp(`^${shape}$`));
    }
  }
  // Nothing could be read: nothing can be called stale.
  return read === 0 ? () => true : (id) => literal.has(id) || shapes.some((s) => s.test(id));
};

/** The edges whose testID is still in the source; a press known by its text is kept as it is. */
export const currentEdges = (root: string, graph: Pick<ScreenGraph, 'files'>, edges: ObservedEdge[]): ObservedEdge[] => {
  const current = currentIds(root, graph);
  return edges.filter((e) => e.via.startsWith('text:') || current(e.via));
};
