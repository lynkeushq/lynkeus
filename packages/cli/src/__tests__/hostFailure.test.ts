import assert from 'node:assert/strict';
import { test } from 'node:test';

import { whyHostFailed } from '../commands/cases.js';

test('a headless host that did not start says what its suite threw, not the heading above it', () => {
  const printed = `FAIL headless/host.test.tsx
  ● Test suite failed to run

    Jest encountered an unexpected token

    Jest failed to parse a file.

      at ScriptTransformer.transform (node_modules/x.js:1:1)
`;
  assert.equal(whyHostFailed(printed), 'Jest encountered an unexpected token Jest failed to parse a file.');
  assert.equal(
    whyHostFailed(`${printed}\nlynkeus: what this looks like\n  a package is not transformed\n  run headless doctor`),
    'a package is not transformed · run headless doctor',
  );
  assert.equal(whyHostFailed('sh: no such command'), undefined);
});
