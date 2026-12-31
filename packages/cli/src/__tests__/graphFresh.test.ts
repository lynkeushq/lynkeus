import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { rememberScreens } from '../commands/crawl.js';
import { mapCommands } from '../commands/map.js';
import { graphFile, loadGraph } from '../config.js';
import { type Base, register } from '../registry.js';
import { execute, graphStale } from '../runtime.js';

register(mapCommands);

const later = (file: string, by = 5000) => {
  const at = new Date(Date.now() + by);
  fs.utimesSync(file, at, at);
};

const project = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-graph-fresh-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fresh', dependencies: { 'react-native': '0.76.0' } }));
  fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'react-jsx', strict: true }, include: ['src'] }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'Home.tsx'), `export const Home = () => <Button testID="go" />;\n`);
  fs.writeFileSync(
    path.join(root, 'src', 'Nav.tsx'),
    `import { Home } from './Home';\nexport const Nav = () => <Stack.Navigator><Stack.Screen name="Home.Main" component={Home} /></Stack.Navigator>;\n`,
  );
  const base: Base = {
    root,
    config: {},
    attached: false,
    err: () => undefined,
    graph: () => loadGraph(root)!,
    device: () => Promise.reject(new Error('no app')),
  };
  return { root, base };
};

test('a command that reads the graph builds it when missing and again only when the source changed', async () => {
  const { root, base } = project();
  const first = await execute(['map', 'screens'], base);
  assert.equal(first.code, 0, first.error);
  assert.match(first.text ?? '', /Home\.Main/);
  const builtMs = fs.statSync(graphFile(root)).mtimeMs;

  await execute(['map', 'screens'], base);
  assert.equal(fs.statSync(graphFile(root)).mtimeMs, builtMs, 'nothing changed, so nothing was built');

  // A new screen in the navigator, saved after the graph was built.
  const nav = path.join(root, 'src', 'Nav.tsx');
  fs.writeFileSync(
    nav,
    `import { Home } from './Home';\nexport const Nav = () => <Stack.Navigator><Stack.Screen name="Home.Main" component={Home} /><Stack.Screen name="Home.Detail" component={Home} /></Stack.Navigator>;\n`,
  );
  later(nav);
  const after = await execute(['map', 'screens'], base);
  assert.match(after.text ?? '', /Home\.Detail/);
});

test('a graph is stale when a file it read changed or went, or a folder of its gained a file', () => {
  const { root } = project();
  const graph = { files: { 'src/Home.tsx': { selectors: [], navigates: [], imports: [] } } };
  const builtMs = Date.now() + 2000;
  for (const at of [path.join(root, 'src'), path.join(root, 'src', 'Home.tsx')]) fs.utimesSync(at, new Date(builtMs - 1000), new Date(builtMs - 1000));
  assert.equal(graphStale(root, graph, builtMs), false);
  fs.writeFileSync(path.join(root, 'src', 'New.tsx'), 'export {};\n');
  later(path.join(root, 'src'));
  assert.equal(graphStale(root, graph, builtMs), true);
  fs.utimesSync(path.join(root, 'src'), new Date(builtMs - 1000), new Date(builtMs - 1000));
  later(path.join(root, 'src', 'Home.tsx'));
  assert.equal(graphStale(root, graph, builtMs), true);
  assert.equal(graphStale(root, { files: { 'src/Gone.tsx': graph.files['src/Home.tsx'] } }, builtMs), true);
});

test('a screen a passing case run went through is not told as never opened', async () => {
  const { root, base } = project();
  assert.match((await execute(['map', 'show', 'Home.Main'], base)).text ?? '', /never opened by a run/);
  fs.mkdirSync(path.join(root, '.lynkeus', 'seen'), { recursive: true });
  fs.writeFileSync(path.join(root, '.lynkeus', 'seen', 'smoke.json'), JSON.stringify({ id: 'smoke', routes: ['Home.Main'] }));
  const shown = (await execute(['map', 'show', 'Home.Main'], base)).text ?? '';
  assert.match(shown, /opened by passing case run\(s\): smoke /);
  assert.doesNotMatch(shown, /never opened/);
  assert.match((await execute(['map', 'screens'], base)).text ?? '', /Home\.Main {2}opened by 1 passing case\(s\)/);
});

test('a graph an older Lynkeus wrote is built again, though the source is unchanged', async () => {
  const { root, base } = project();
  await execute(['map', 'screens'], base);
  const file = graphFile(root);
  const graph = JSON.parse(fs.readFileSync(file, 'utf8')) as { format?: number; screens: Record<string, { declaredBy?: string }> };
  assert.equal(graph.screens['Home.Main']?.declaredBy, 'Nav');
  // As 0.7.6 left it: no format, no declaredBy; and newer than every source.
  delete graph.format;
  delete graph.screens['Home.Main']!.declaredBy;
  fs.writeFileSync(file, JSON.stringify(graph));
  later(file, 60_000);
  await execute(['map', 'screens'], base);
  assert.equal(loadGraph(root)?.screens['Home.Main']?.declaredBy, 'Nav');
});

test('a screen a crawl stood on is not told as never opened', async () => {
  const { root, base } = project();
  assert.match((await execute(['map', 'show', 'Home.Main'], base)).text ?? '', /never opened by a run/);
  const screen = { route: 'Home.Main', path: ['Home.Main'], elements: [], commit: 1, busy: false, window: { w: 400, h: 800 }, costMs: 1 };
  rememberScreens(path.join(root, '.lynkeus'), { 'Home.Main|a': screen, 'Home.Main|b': screen });
  const shown = (await execute(['map', 'show', 'Home.Main'], base)).text ?? '';
  assert.doesNotMatch(shown, /never opened/);
  assert.match(shown, /seen 1x/);
});

test('map show answers several screens at once, and names the ones it does not know', async () => {
  const { base } = project();
  const both = await execute(['map', 'show', 'Home.Main', 'Nowhere'], base);
  assert.match(both.text ?? '', /^Home\.Main {2}\(.*\n[\s\S]*\n\nUnknown route Nowhere$/);
  assert.equal(both.code, 1);
  assert.equal(((await execute(['map', 'show', 'Home.Main'], base)).json as { route: string }).route, 'Home.Main');
});

test('map show keeps the testIDs of files a screen imports apart from its own, and says which screen a run saw them on', async () => {
  const { root, base } = project();
  const write = (name: string, text: string) => fs.writeFileSync(path.join(root, 'src', name), text);
  write('Pay.tsx', `export const Pay = () => <Button testID="pay-now" />;\nexport const Row = () => <View testID="shared-row" />;\n`);
  write('Home.tsx', `import { Row } from './Pay';\nexport const Home = () => <><Button testID="go" /><Row /></>;\n`);
  write(
    'Nav.tsx',
    `import { Home } from './Home';\nimport { Pay } from './Pay';\nexport const Nav = () => <Stack.Navigator><Stack.Screen name="Home.Main" component={Home} /><Stack.Screen name="Pay.Main" component={Pay} /></Stack.Navigator>;\n`,
  );
  const element = { i: 0, kind: 'press', testId: 'pay-now', enabled: true };
  const screen = { route: 'Pay.Main', path: ['Pay.Main'], elements: [element], commit: 1, busy: false, window: { w: 400, h: 800 }, costMs: 1 };
  rememberScreens(path.join(root, '.lynkeus'), { 'Pay.Main|a': screen } as unknown as Parameters<typeof rememberScreens>[1]);
  const shown = (await execute(['map', 'show', 'Home.Main'], base)).text ?? '';
  assert.match(shown, /\ntestIDs in its source, not seen: #go\n/);
  assert.match(shown, /\ntestIDs in files it imports, not seen here \(they may be another screen's\): #pay-now \(seen on Pay\.Main\) #shared-row\n/);
});
