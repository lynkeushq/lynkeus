/**
 * What each route needs to open, read from the app's React Navigation param list types. Only a route known to require a
 * param is left out: `undefined`, all keys optional, or a type that cannot be read here is tried.
 */
import fs from 'node:fs';
import path from 'node:path';

export type RouteParamsInfo = { route: string; free: boolean; shape: string };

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

const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');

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

const freeShape = (shape: string): boolean => {
  if (/(^|\|)\s*undefined\s*(\||$)/.test(shape)) return true;
  if (!shape.startsWith('{')) return true;
  return members(bodyAt(shape, 0)).every((m) => /^['"]?[\w$]+['"]?\?/.test(m) || m.startsWith('['));
};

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

/** From `paramsFile` when given, else the default types file, else every param list the app's sources declare. */
export const readRouteParams = (root: string, paramsFile?: string): RouteParamsInfo[] => {
  const named = path.join(root, paramsFile ?? DEFAULT_FILE);
  if (paramsFile !== undefined || fs.existsSync(named)) {
    if (!fs.existsSync(named)) return [];
    const found = declared([named]);
    if (found.length) return found;
    // A file of quoted entries with no ParamList type around them (generated route maps).
    const text = withoutComments(fs.readFileSync(named, 'utf8'));
    return [...text.matchAll(/'([A-Z][\w.]+)':\s*/g)].map((match) => {
      const at = match.index + match[0].length;
      const shape = text[at] === '{' ? `{${bodyAt(text, at)}}` : text.slice(at, text.indexOf('\n', at)).trim().replace(/[;,]$/, '');
      return { route: match[1]!, free: freeShape(shape), shape: shape.replace(/\s+/g, ' ').slice(0, 120) };
    });
  }
  return declared(sources(root));
};
