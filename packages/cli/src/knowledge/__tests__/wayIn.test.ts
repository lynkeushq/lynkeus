import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Project } from 'ts-morph';

import { figureOf } from '../../commands/coverage.js';
import { screenDeclarations } from '../extract.js';
import { reachability } from '../reachability.js';
import type { FileFacts, ScreenGraph, ScreenNode } from '../types.js';
import { collectRouteMentions } from '../wayIn.js';

const file = (code: string) => new Project({ useInMemoryFileSystem: true }).createSourceFile('Nav.tsx', code);

test('a screen registered only in a development build says under what condition', () => {
  const decls = screenDeclarations(
    file(`
    const Root = () => (
      <Stack.Navigator>
        <Stack.Screen name="Home" component={Home} />
        {config.ENV !== 'prod' && (
          <Stack.Group>
            <Stack.Screen name="Dev.Options" component={DevOptions} />
          </Stack.Group>
        )}
        {__DEV__ ? <Stack.Screen name="Dev.Forms" component={DevForms} /> : <Stack.Screen name="Release.Notes" component={Notes} />}
        {!__DEV__ && <Stack.Screen name="Store.Review" component={Review} />}
        {process.env.NODE_ENV === 'production' && <Stack.Screen name="Prod.Only" component={ProdOnly} />}
        {user.isAdmin && <Stack.Screen name="Admin" component={Admin} />}
      </Stack.Navigator>
    )
  `),
    'app/Root.tsx',
  );
  const dev = Object.fromEntries(decls.map((d) => [d.route, d.devOnly]));
  assert.equal(dev['Dev.Options'], "`config.ENV !== 'prod'` (app/Root.tsx:5)");
  assert.equal(dev['Dev.Forms'], '`__DEV__` (app/Root.tsx:10)');
  for (const route of ['Home', 'Release.Notes', 'Store.Review', 'Prod.Only', 'Admin']) assert.equal(dev[route], undefined, route);
});

test('screens of a tab or drawer navigator are opened by the navigator itself', () => {
  const decls = screenDeclarations(
    file(`
    const Tab = createBottomTabNavigator()
    const Stack = createNativeStackNavigator()
    const Tabs = () => <Tab.Navigator><Tab.Screen name="Feed" component={Feed} /></Tab.Navigator>
    const Root = () => <Stack.Navigator><Stack.Screen name="Details" component={Details} /></Stack.Navigator>
  `),
  );
  assert.deepEqual(
    decls.map((d) => [d.route, !!d.byNavigator]),
    [
      ['Feed', true],
      ['Details', false],
    ],
  );
});

test('route names are mentions where they can open the route, not where they are read', () => {
  const routes = new Set(['Pay.Success', 'Pay.Error', 'Notifications', 'Promo', 'Dev.Options', 'Debug.Log', 'Quiet', 'Card.Apple', 'Start', 'Home']);
  const mentions = collectRouteMentions(
    file(`
    type P = { 'Quiet': undefined }
    const SKIP = ['Quiet', 'Home'] as const
    const tracking = { 'Quiet': { flow: 'x' } }
    const tabs = { bell: { route: 'Notifications' } }
    const linking = { config: { screens: { 'Card.Apple': 'apple-pay', Home: { screen: HomeScreen } } } }
    export const Pay = ({ navigation, ok }) => {
      if (route.name === 'Quiet') return null
      navigation.resetTo(ok ? 'Pay.Success' : 'Pay.Error')
      const next = promo ? 'Promo' : undefined
      DevSettings.addMenuItem('Open dev options', () => ref.navigate('Dev.Options'))
      if (__DEV__) navigation.navigate('Debug.Log')
      return <Stack.Navigator initialRouteName="Start"><Stack.Screen name="Quiet" component={Q} /></Stack.Navigator>
    }
  `),
    routes,
    'app/Pay.tsx',
  );
  const by = (to: string) => mentions.filter((m) => m.to === to).map((m) => (m.dev ? `${m.how}+dev` : m.how));
  assert.deepEqual(by('Pay.Success'), ['navigation']);
  assert.deepEqual(by('Pay.Error'), ['navigation']);
  assert.deepEqual(by('Notifications'), ['navigation']);
  assert.deepEqual(by('Promo'), ['navigation']);
  assert.deepEqual(by('Card.Apple'), ['deepLink']);
  assert.deepEqual(by('Home'), [], 'a static declaration or a list read for a check opens nothing');
  assert.deepEqual(by('Dev.Options'), ['devMenu']);
  assert.deepEqual(by('Debug.Log'), ['navigation+dev']);
  assert.deepEqual(by('Start'), ['initial']);
  assert.deepEqual(by('Quiet'), [], 'types, keys, comparisons, lists and the declaration open nothing');
});

const screen = (route: string, extra: Partial<ScreenNode> = {}): ScreenNode => ({
  route,
  component: route,
  file: `app/${route}.tsx`,
  declaredIn: 'app/Root.tsx',
  ...extra,
});
const facts = (o: Partial<FileFacts> = {}): FileFacts => ({ selectors: [], navigates: [], imports: [], ...o });

const graph: ScreenGraph = {
  app: 'shop',
  root: '/app',
  extractedAt: '2026-12-07T00:00:00Z',
  format: 3,
  screens: {
    Home: screen('Home', { initial: true }),
    Pay: screen('Pay'),
    Linked: screen('Linked'),
    Feed: screen('Feed', { opensBy: 'navigator' }),
    Orphan: screen('Orphan'),
    Walked: screen('Walked'),
    DevOnly: screen('DevOnly', { devOnly: '`__DEV__` (app/Root.tsx:9)' }),
    Menu: screen('Menu'),
    Guarded: screen('Guarded'),
  },
  files: {
    'app/Home.tsx': facts({
      navigates: [{ to: 'Pay', line: 3, confidence: 'static', via: { kind: 'unknown' } }],
      mentions: [
        { to: 'Linked', line: 5, how: 'deepLink' },
        { to: 'Menu', line: 7, how: 'devMenu' },
        { to: 'Guarded', line: 9, how: 'navigation', dev: '`__DEV__` (app/Home.tsx:8)' },
      ],
    }),
    'app/Push.tsx': facts({ navigates: [{ to: 'data.screen', line: 12, confidence: 'dynamic', via: { kind: 'unknown' } }] }),
  },
  warnings: [],
};

test('a screen no navigation, link, tab or run opens is dead; one only a development build opens is said so', () => {
  const all = Object.keys(graph.screens);
  const r = reachability(graph, all, { observed: [{ to: 'Walked' }] });
  assert.deepEqual(
    r.unreachable.map((u) => [u.route, u.why]),
    [
      ['Orphan', 'dead'],
      ['DevOnly', 'dev-only'],
      ['Menu', 'dev-menu'],
      ['Guarded', 'dev-only'],
    ],
  );
  assert.match(r.unreachable.find((u) => u.route === 'Menu')!.evidence, /dev menu \(DevSettings\.addMenuItem at app\/Home\.tsx:7\)/);
  assert.match(r.unreachable.find((u) => u.route === 'Guarded')!.evidence, /opened only when `__DEV__`/);
  assert.deepEqual(r.runtime, [{ file: 'app/Push.tsx', line: 12, to: 'data.screen' }]);
});

test('cases.coverage.include counts a route back; a graph from before format 3 classifies nothing', () => {
  const r = reachability(graph, ['Orphan', 'Menu'], { include: ['Orphan'] });
  assert.deepEqual(r.included, ['Orphan']);
  assert.deepEqual(
    r.unreachable.map((u) => u.route),
    ['Menu'],
  );
  const old = reachability({ ...graph, format: 2 }, ['Orphan']);
  assert.equal(old.read, false);
  assert.deepEqual(old.unreachable, []);
});

test('cases.coverage.exclude leaves a route out only with a reason, and names routes the app lacks', () => {
  const told = figureOf({ include: ['Gone'], exclude: { Pay: 'kept for old app versions', Home: '' } }, new Set(['Home', 'Pay']));
  assert.deepEqual(told.excluded, [{ route: 'Pay', reason: 'kept for old app versions' }]);
  assert.deepEqual(told.problems, [
    'cases.coverage.exclude: Home gives no reason, so it is still counted',
    "cases.coverage names Gone, which is not one of the app's screens (lynkeus map screens lists them)",
  ]);
});
