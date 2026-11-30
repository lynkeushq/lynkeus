/**
 * Preloaded into the jest process of a headless host (NODE_OPTIONS=--require): gives the `require` jest hands each
 * module a `context`, as Metro's does. An app on the React Native CLI that mounts Expo Router itself
 * (`<ExpoRoot context={require.context('./app/routes')} />`, Mattermost) otherwise dies under jest with
 * "require.context is not a function" (trial run 35). Nothing in the app's transform changes: jest-runtime's require
 * factory is wrapped when jest loads it, and the context it returns requires each file through jest, so its
 * transform and mocks apply as to any other module.
 */
import fs = require('node:fs');
import path = require('node:path');
import Module = require('node:module');

type RequireFn = ((id: string) => unknown) & { context?: unknown };
type RuntimeClass = { prototype: { _createRequireImplementation?: (from: { filename?: string } | undefined, options?: unknown) => RequireFn } };

const SOURCE = /\.[cm]?[jt]sx?$/;

const contextFor = (load: RequireFn, from: string) =>
  function context(dir = '.', recursive = true, filter: RegExp = SOURCE) {
    const base = path.resolve(path.dirname(from), dir);
    const keys: string[] = [];
    const walk = (folder: string) => {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(folder, e.name);
        if (e.isDirectory()) {
          if (recursive && e.name !== 'node_modules') walk(full);
          continue;
        }
        const key = `./${path.relative(base, full).split(path.sep).join('/')}`;
        // Metro's context holds the files it can bundle: a key the filter takes that is no module (a .md beside the
        // routes) would fail when the router requires it.
        if (filter.test(key) && SOURCE.test(key)) keys.push(key);
      }
    };
    walk(base);
    keys.sort();
    return Object.assign((key: string) => load(path.join(base, key)), {
      keys: () => [...keys],
      resolve: (key: string) => path.join(base, key),
      id: base,
    });
  };

const patched = new WeakSet<object>();

/** Wraps a jest-runtime class so every module's require has a `context`; returns whether it could. */
export const addRequireContext = (runtime: unknown): boolean => {
  const proto = (runtime as RuntimeClass | undefined)?.prototype;
  const create = proto?._createRequireImplementation;
  if (!proto || typeof create !== 'function' || patched.has(proto)) return false;
  patched.add(proto);
  proto._createRequireImplementation = function (this: unknown, from, options) {
    const made = create.call(this, from, options);
    if (from?.filename && made && made.context === undefined) made.context = contextFor(made, from.filename);
    return made;
  };
  return true;
};

const loader = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const load = loader._load;
loader._load = function (request: string, parent: unknown, isMain: boolean) {
  const loaded = load.call(this, request, parent, isMain);
  if (request === 'jest-runtime') addRequireContext((loaded as { default?: unknown } | undefined)?.default ?? loaded);
  return loaded;
};
