/**
 * What each route needs to open, read from the app's React Navigation param list types and from its screen's source.
 * Only a route known to require a param is left out: `undefined`, all keys optional, or a type that cannot be read here
 * is tried, unless its screen reads `route.params` with no default (it throws when opened without one).
 */
import fs from 'node:fs';
import path from 'node:path';

import type { ScreenGraph } from './types.js';

/** `why` says what tells a route needs params, when it is not its type's shape. */
export type RouteParamsInfo = { route: string; free: boolean; shape: string; why?: string };

const DEFAULT_FILE = 'app/navigation/types.d.ts';
const SKIP = new Set(['node_modules', 'android', 'ios', 'build', 'dist', '__tests__', 'coverage']);
const MAX_DEPTH = 6;

const sources = (dir: string, depth = 0): string[] => {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => {
    if (e.name.startsWith('.') || SKIP.has(e.name)) return [];
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return depth < MAX_DEPTH ? sources(full, depth + 1) : [];
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });
};

// Lines kept where they were, so a match's line is the source's.
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).replace(/(^|[^:'"])\/\/.*$/gm, '$1');

// The text between the brace at `open` and the one that closes it.
const bodyAt = (text: string, open: number): string => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
};

// A body's members: split where a line, `;` or `,` ends one, not inside braces or type arguments, nor before a `|`.
const members = (body: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i];
    if (c === '{' || c === '(' || c === '[' || c === '<') depth++;
    else if (c === '}' || c === ')' || c === ']' || (c === '>' && body[i - 1] !== '=')) depth--;
    else if (i === body.length || (depth === 0 && (c === ';' || c === ',' || c === '\n'))) {
      const so = body.slice(from, i).trim();
      if (c === '\n' && (/[:|&=]$/.test(so) || /^\s*[|&]/.test(body.slice(i + 1)))) continue;
      if (so) out.push(so);
      from = i + 1;
    }
  }
  return out;
};

// A union's branches at its top level: `| { id: string } | { item: Item }` is two, each of which needs a param.
const branches = (shape: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i <= shape.length; i++) {
    const c = shape[i];
    if (c === '{' || c === '(' || c === '[' || c === '<') depth++;
    else if (c === '}' || c === ')' || c === ']' || (c === '>' && shape[i - 1] !== '=')) depth--;
    else if (i === shape.length || (depth === 0 && c === '|')) {
      const branch = shape.slice(from, i).trim();
      if (branch) out.push(branch);
      from = i + 1;
    }
  }
  return out;
};

// Free unless every branch is an object literal with a required key: `undefined`, all keys optional, or a type not
// spelled out here (an alias, a generic) may be opened without params.
const freeShape = (shape: string): boolean =>
  branches(shape).some((branch) => {
    if (branch === 'undefined' || !branch.startsWith('{')) return true;
    return members(bodyAt(branch, 0)).every((m) => /^['"]?[\w$]+['"]?\?/.test(m) || m.startsWith('['));
  });

/** The routes of every `…ParamList` type (or the type a navigator is created with) in these files. */
const declared = (files: string[]): RouteParamsInfo[] => {
  const texts = files.flatMap((f) => {
    try {
      const text = fs.readFileSync(f, 'utf8');
      return /ParamList|Navigator</.test(text) ? [withoutComments(text)] : [];
    } catch {
      return [];
    }
  });
  const used = new Set(texts.flatMap((t) => [...t.matchAll(/create\w*Navigator<\s*(\w+)/g)].map((m) => m[1]!)));
  const out = new Map<string, RouteParamsInfo>();
  for (const text of texts)
    for (const match of text.matchAll(/\b(?:type\s+(\w+)\s*=\s*|interface\s+(\w+)\b[^{;]*)(?=\{)/g)) {
      const name = match[1] ?? match[2]!;
      if (!name.endsWith('ParamList') && !used.has(name)) continue;
      for (const member of members(bodyAt(text, match.index + match[0].length))) {
        const entry = /^['"]?([A-Z][\w.]*)['"]?\??\s*:\s*([\s\S]+)$/.exec(member);
        if (!entry || out.has(entry[1]!)) continue;
        const shape = entry[2]!.replace(/\s+/g, ' ').trim();
        out.set(entry[1]!, { route: entry[1]!, free: freeShape(shape), shape: shape.slice(0, 120) });
      }
    }
  return [...out.values()];
};

// A read of the params object itself throws when a screen is opened without any: a member (`route.params.id`), a
// destructuring with no `?? {}` after it, an `in` test. `route.params?.id` and `route.params ?? {}` do not.
const ROUTE_PARAMS = String.raw`(?:\broute|\buseRoute(?:<[^()]*?>)?\(\))\.params!?`;
const NO_FALLBACK = String.raw`(?!\s*(?:\?\?|\|\||\?\.|&&|\?(?!\.)))`;
const READS_PARAMS = [
  new RegExp(`${ROUTE_PARAMS}(?:\\.[A-Za-z_$]|\\[)`, 'g'),
  new RegExp(String.raw`\}\s*=\s*(?:[\w$]+\.)?` + ROUTE_PARAMS + String.raw`(?![\w$.\[])` + NO_FALLBACK, 'g'),
  // An `in` test throws on undefined whatever follows it (`'id' in params ? … : …`).
  new RegExp(String.raw`\bin\s+(?:[\w$]+\.)?` + ROUTE_PARAMS + String.raw`(?![\w$.\[])`, 'g'),
];
// `params` taken out of the route with no default (`const { params } = route`, `({ route: { params } })`), then read.
const PARAMS_TAKEN = /\{[^{}=]*\bparams\b(?!\s*[=:])[^{}=]*\}\s*=\s*(?:[\w$]+\.)?(?:route\b|useRoute(?:<[^()]*?>)?\(\))|\broute\s*:\s*\{\s*params\s*\}/;
const READS_TAKEN = [
  /(?<![.\w$])params!?(?:\.[A-Za-z_$]|\[)/g,
  new RegExp(String.raw`\}\s*=\s*params(?![\w$.\[])` + NO_FALLBACK, 'g'),
  /\bin\s+params(?![\w$.[])/g,
];

/** Where a screen's source reads its params with no default, as `route.params.id (Detail.tsx:12)`; undefined when it does not. */
export const paramsReadWithoutDefault = (text: string, file = ''): string | undefined => {
  const code = withoutComments(text);
  const patterns = PARAMS_TAKEN.test(code) ? [...READS_PARAMS, ...READS_TAKEN] : READS_PARAMS;
  for (const pattern of patterns)
    for (const match of code.matchAll(pattern)) {
      const lineStart = code.lastIndexOf('\n', match.index) + 1;
      // Guarded on its line (`route.params && route.params.id`, `params ? params.id : …`): it does not throw.
      if (/\bparams!?\s*(?:&&|\?(?!\.))/.test(code.slice(lineStart, match.index))) continue;
      const lineEnd = code.indexOf('\n', match.index);
      const said = code
        .slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
        .trim()
        .slice(0, 80);
      const line = code.slice(0, match.index).split('\n').length;
      return `${said} (${file ? `${file}:` : 'line '}${line})`;
    }
  return undefined;
};

/** From `paramsFile` when given, else the default types file, else every param list the app's sources declare; and a
 * route whose screen reads its params with no default needs them, whatever its type says. */
export const readRouteParams = (root: string, paramsFile?: string, graph?: ScreenGraph): RouteParamsInfo[] => {
  const typed = typedRouteParams(root, paramsFile);
  if (!graph) return typed;
  const out = new Map(typed.map((p) => [p.route, p]));
  for (const [route, node] of Object.entries(graph.screens)) {
    if (!node.file || out.get(route)?.free === false) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, node.file), 'utf8');
    } catch {
      continue;
    }
    const read = paramsReadWithoutDefault(text, node.file);
    if (read) out.set(route, { route, free: false, shape: out.get(route)?.shape ?? '', why: `its screen reads ${read} with no default` });
  }
  return [...out.values()];
};

// An entry's type from `at`: an object literal, a line, or a union of them over several lines (`| { id: string }`).
const shapeAt = (text: string, at: number): string => {
  const parts: string[] = [];
  let i = at;
  for (;;) {
    while (/\s/.test(text[i] ?? '')) i++;
    if (text[i] === '|') {
      i++;
      while (/\s/.test(text[i] ?? '')) i++;
    }
    if (text[i] === '{') {
      const body = bodyAt(text, i);
      parts.push(`{${body}}`);
      i += body.length + 2;
    } else {
      const end = text.indexOf('\n', i);
      const line = text.slice(i, end === -1 ? undefined : end).trim();
      parts.push(line);
      i = end === -1 ? text.length : end;
      if (!line.endsWith('|')) {
        if (!/^\s*\|/.test(text.slice(i))) break;
        continue;
      }
    }
    if (!/^\s*\|/.test(text.slice(i))) break;
  }
  return parts
    .join(' | ')
    .replace(/\|\s*\|/g, '|')
    .replace(/[;,]$/, '');
};

const typedRouteParams = (root: string, paramsFile?: string): RouteParamsInfo[] => {
  const named = path.join(root, paramsFile ?? DEFAULT_FILE);
  if (paramsFile !== undefined || fs.existsSync(named)) {
    if (!fs.existsSync(named)) return [];
    const found = declared([named]);
    if (found.length) return found;
    // A file of quoted entries with no ParamList type around them (generated route maps).
    const text = withoutComments(fs.readFileSync(named, 'utf8'));
    return [...text.matchAll(/'([A-Z][\w.]+)':\s*/g)].map((match) => {
      const shape = shapeAt(text, match.index + match[0].length);
      return { route: match[1]!, free: freeShape(shape), shape: shape.replace(/\s+/g, ' ').slice(0, 120) };
    });
  }
  return declared(sources(root));
};
