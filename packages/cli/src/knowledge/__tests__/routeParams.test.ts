import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { readRouteParams } from '../route-params.js';

test('param lists declared anywhere in the app are read, and only a required param keeps a route out', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-params-'));
  fs.mkdirSync(path.join(root, 'app', 'navigators'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'app', 'navigators', 'types.ts'),
    `// Demo tabs
export type DemoTabParamList = {
  DemoCommunity: undefined
  DemoShowroom: { queryIndex?: string; itemIndex?: string }
  Episode: { id: string }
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
    Episode: false,
    Welcome: true,
    Login: true,
    Demo: true,
    Detail: true,
    Profile: true,
  });
  assert.deepEqual(readRouteParams(root, 'missing.ts'), []);
});
