import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { paramsReadWithoutDefault, readRouteParams } from '../route-params.js';

test('param lists declared anywhere in the app are read, and only a required param keeps a route out', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-params-'));
  fs.mkdirSync(path.join(root, 'app', 'navigators'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'app', 'navigators', 'types.ts'),
    `// Demo tabs
export type DemoTabParamList = {
  DemoCommunity: undefined
  DemoShowroom: { queryIndex?: string; itemIndex?: string }
  Article: { id: string }
}
export type AppStackParamList = {
  Welcome: undefined; Login: undefined
  Demo: NavigatorScreenParams<DemoTabParamList>
  Detail:
    | { id: string }
    | undefined
  Profile: ProfileParams
  // Commented: { id: string }
}
`,
  );
  const read = readRouteParams(root);
  assert.deepEqual(Object.fromEntries(read.map((p) => [p.route, p.free])), {
    DemoCommunity: true,
    DemoShowroom: true,
    Article: false,
    Welcome: true,
    Login: true,
    Demo: true,
    Detail: true,
    Profile: true,
  });
  assert.deepEqual(readRouteParams(root, 'missing.ts'), []);
});

test('a screen that reads route.params with no default needs params, whatever its type says; a guarded read does not', () => {
  const reads = [
    'const { id } = route.params;',
    'const id = route.params.id;',
    "if ('id' in route.params) {}",
    'const id = useRoute<RouteProp<Stack, "Detail">>().params.id;',
    'const { params } = useRoute();\nconst id = params.id;',
    'export const Detail = ({ route: { params } }) => <Text>{params.id}</Text>;',
    // An `in` test throws on undefined params, whatever the ternary after it does.
    "const Detail = ({ route: { params } }) => {\n  const id = 'id' in params ? params.id : params.item.id;\n};",
    "const ok = 'id' in route.params ? 1 : 2;",
  ];
  for (const text of reads) assert.ok(paramsReadWithoutDefault(text), text);
  const safe = [
    'const id = route.params?.id ?? "1";',
    'const { id } = route.params ?? {};',
    'const id = route.params && route.params.id;',
    'const { params = {} } = route;\nconst id = params.id;',
    '// route.params.id',
    'const id = params.id;',
  ];
  for (const text of safe) assert.equal(paramsReadWithoutDefault(text), undefined, text);
  assert.equal(paramsReadWithoutDefault('/* a\nb */\nconst id = route.params.id;', 'src/Detail.tsx'), 'const id = route.params.id; (src/Detail.tsx:3)');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-params-reads-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/types.ts'), 'export type StackParamList = { Detail: undefined; Home: undefined };\n');
  fs.writeFileSync(path.join(root, 'src/Detail.tsx'), 'export const Detail = ({ route }) => route.params.id;\n');
  fs.writeFileSync(path.join(root, 'src/Home.tsx'), 'export const Home = () => null;\n');
  const graph = {
    screens: {
      Detail: { route: 'Detail', component: 'Detail', file: 'src/Detail.tsx', declaredIn: 'src/App.tsx' },
      Home: { route: 'Home', component: 'Home', file: 'src/Home.tsx', declaredIn: 'src/App.tsx' },
    },
  };
  const read = Object.fromEntries(readRouteParams(root, undefined, graph as never).map((p) => [p.route, p]));
  assert.equal(read.Home!.free, true);
  assert.equal(read.Detail!.free, false);
  assert.equal(read.Detail!.why, 'its screen reads export const Detail = ({ route }) => route.params.id; (src/Detail.tsx:1) with no default');
});

test('a union of objects that each require a key needs params; one branch that does not keeps the route free', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-params-union-'));
  fs.writeFileSync(
    path.join(root, 'types.ts'),
    `export type RootParamList = {
  'Activity.Detail':
    | {
        activityId: string
      }
    | {
        activity: Activity
      }
  'Loan.Details': undefined | { loanId: string }
  'Item.View': { id: string } | { slug?: string }
  'Order.View': OrderParams | { id: string }
}
`,
  );
  const read = Object.fromEntries(readRouteParams(root, 'types.ts').map((p) => [p.route, p.free]));
  assert.deepEqual(read, { 'Activity.Detail': false, 'Loan.Details': true, 'Item.View': true, 'Order.View': true });
});
