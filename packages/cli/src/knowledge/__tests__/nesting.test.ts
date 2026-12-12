import assert from 'node:assert/strict';
import { test } from 'node:test';

import { leafOf, navigatorRoutes, nestedNavigate, routeChain } from '../nesting.js';
import type { Observed } from '../screens.js';
import type { ScreenGraph } from '../types.js';

const screen = (route: string, file: string | null, declaredIn: string) => ({ route, component: route, file, declaredIn });

// Ignite's shape: the root stack declares Welcome and Demo; Demo's component declares the tabs.
const graph: ScreenGraph = {
  app: 'shop',
  root: '/app',
  extractedAt: '2026-11-27T00:00:00Z',
  screens: {
    Welcome: screen('Welcome', 'app/screens/WelcomeScreen.tsx', 'app/navigators/AppNavigator.tsx'),
    Demo: screen('Demo', 'app/navigators/DemoNavigator.tsx', 'app/navigators/AppNavigator.tsx'),
    ArticleList: screen('ArticleList', 'app/screens/ArticleListScreen.tsx', 'app/navigators/DemoNavigator.tsx'),
  },
  files: {},
  warnings: [],
};

test('a nested screen is reached through the navigators the graph puts it in', () => {
  assert.deepEqual(routeChain('ArticleList', { graph }), ['Demo', 'ArticleList']);
  assert.deepEqual(routeChain('Welcome', { graph }), ['Welcome']);
  assert.equal(routeChain('Unknown', { graph }), undefined);
  assert.equal(routeChain('ArticleList', {}), undefined);
});

test('the path a run saw on the device wins over the graph', () => {
  const observed = new Map<string, Observed>([
    ['ArticleList', { route: 'ArticleList', path: ['Main', 'Demo', 'ArticleList'], seen: 1, date: '', testIds: [] }],
  ]);
  assert.deepEqual(routeChain('ArticleList', { graph, observed }), ['Main', 'Demo', 'ArticleList']);
});

test('a navigator bound under two routes leaves the parent unknown', () => {
  const twice: ScreenGraph = {
    ...graph,
    screens: { ...graph.screens, Other: screen('Other', 'app/navigators/DemoNavigator.tsx', 'app/navigators/AppNavigator.tsx') },
  };
  assert.equal(routeChain('ArticleList', { graph: twice }), undefined);
});

test('navigating through parents nests each screen in the one above it', () => {
  assert.deepEqual(nestedNavigate(['Demo', 'ArticleList']), { name: 'Demo', params: { screen: 'ArticleList' } });
  assert.deepEqual(nestedNavigate(['Main', 'Demo', 'Article'], { id: 3 }), {
    name: 'Main',
    params: { screen: 'Demo', params: { screen: 'Article', params: { id: 3 } } },
  });
  assert.deepEqual(nestedNavigate(['Welcome'], { a: 1 }), { name: 'Welcome', params: { a: 1 } });
});

test('the screen a navigation lands on is the innermost params.screen', () => {
  assert.equal(leafOf('Demo', { screen: 'ArticleList' }), 'ArticleList');
  assert.equal(leafOf('Main', { screen: 'Demo', params: { screen: 'Article', params: { id: 1 } } }), 'Article');
  assert.equal(leafOf('Welcome', undefined), 'Welcome');
});

test('a route whose component declares other routes is a navigator', () => {
  assert.deepEqual(navigatorRoutes(graph), ['Demo']);
});

test('the tab routes an object-built navigator puts around a screen come between it and its navigator', () => {
  const tabs: ScreenGraph = {
    ...graph,
    screens: {
      'Shop.Tabs': { ...screen('Shop.Tabs', 'app/nav/Tabs.tsx', 'app/nav/Root.tsx'), component: 'ShopTabs' },
      'Orders.Main': { ...screen('Orders.Main', 'app/screens/Orders.tsx', 'app/nav/Tabs.tsx'), declaredBy: 'ShopTabs', nestedIn: ['Shop.Orders'] },
    },
  };
  assert.deepEqual(routeChain('Orders.Main', { graph: tabs }), ['Shop.Tabs', 'Shop.Orders', 'Orders.Main']);
  assert.deepEqual(nestedNavigate(['Shop.Tabs', 'Shop.Orders', 'Orders.Main']), {
    name: 'Shop.Tabs',
    params: { screen: 'Shop.Orders', params: { screen: 'Orders.Main' } },
  });
});
