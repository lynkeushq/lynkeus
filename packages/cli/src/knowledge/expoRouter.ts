/**
 * Expo Router's routes, read from its files: each file under the router's root is a screen, named as React
 * Navigation names it inside the nearest `_layout` (`order_list`, `(authenticated)`), declared by that layout, and
 * each folder with a layout of its own is a navigator route in its parent's. The root is where the app's
 * `require.context` hands ExpoRoot its routes (an RN CLI app's `./app/routes`), else expo-router's `root` option in
 * app.json, else `app` (or `src/app`).
 */
import fs from 'node:fs';
import path from 'node:path';

import type { ScreenNode, SourcePath } from './types.js';

const ROUTE_FILE = /\.(tsx?|jsx?)$/;
const ENTRIES = ['index.tsx', 'index.ts', 'index.jsx', 'index.js', 'App.tsx', 'App.js', 'app/_layout.tsx'];

/** The router's root folder, relative to the project; undefined when the app has none on disk. */
export const routerRoot = (root: string): SourcePath | undefined => {
  for (const entry of ENTRIES) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(root, entry), 'utf8');
    } catch {
      continue;
    }
    const given = /ExpoRoot[\s\S]{0,400}?require\.context\(\s*['"]([^'"]+)['"]|require\.context\(\s*['"]([^'"]+)['"][\s\S]{0,400}?ExpoRoot/.exec(text);
    const dir = given?.[1] ?? given?.[2];
    if (dir) {
      const rel = path.normalize(path.join(path.dirname(entry), dir));
      if (fs.existsSync(path.join(root, rel))) return rel;
    }
  }
  try {
    const plugins = (JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')) as { expo?: { plugins?: unknown[] } }).expo?.plugins ?? [];
    for (const p of plugins)
      if (Array.isArray(p) && p[0] === 'expo-router' && typeof (p[1] as { root?: unknown })?.root === 'string') {
        const rel = path.normalize((p[1] as { root: string }).root);
        if (fs.existsSync(path.join(root, rel))) return rel;
      }
  } catch {
    // No app.json, or one this cannot read.
  }
  return ['app', path.join('src', 'app')].find(
    (dir) => fs.existsSync(path.join(root, dir, '_layout.tsx')) || fs.existsSync(path.join(root, dir, '_layout.js')),
  );
};

const layoutIn = (root: string, dir: SourcePath): SourcePath | undefined =>
  ['_layout.tsx', '_layout.ts', '_layout.jsx', '_layout.js'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(path.join(root, f)));

const routeName = (from: SourcePath, file: SourcePath) => path.relative(from, file).replace(ROUTE_FILE, '').split(path.sep).join('/');

/** The screens Expo Router makes of the files under `dir` (relative to the project), and why any was left out. */
export const expoRouterScreens = (root: string, dir: SourcePath): { screens: ScreenNode[]; warnings: string[] } => {
  const screens: ScreenNode[] = [];
  const warnings: string[] = [];
  const top = layoutIn(root, dir);
  const walk = (folder: SourcePath, layoutDir: SourcePath, layout: SourcePath | undefined) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const at = path.join(folder, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '__tests__') continue;
        const own = layoutIn(root, at);
        // A folder with a layout of its own is a navigator, a route of its parent's.
        if (own)
          screens.push({
            route: routeName(layoutDir, at),
            component: 'default',
            file: own,
            declaredIn: layout ?? path.join(dir, '_layout'),
            declaredBy: 'default',
            opensBy: 'url',
          });
        walk(at, own ? at : layoutDir, own ?? layout);
        continue;
      }
      if (!ROUTE_FILE.test(e.name) || /^[_+]/.test(e.name) || /\.(test|spec)\.[jt]sx?$/.test(e.name) || e.name.endsWith('.d.ts')) continue;
      screens.push({
        route: routeName(layoutDir, at),
        component: 'default',
        file: at,
        declaredIn: layout ?? path.join(dir, '_layout'),
        declaredBy: 'default',
        opensBy: 'url',
      });
    }
  };
  walk(dir, dir, top);
  if (!screens.length) warnings.push(`${dir}: Expo Router's root has no route file`);
  return { screens, warnings };
};
