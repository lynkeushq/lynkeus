import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { nativeViewHints, nativeViewsEnv, nativeViewsProblem } from '../nativeViews.js';

test('cases.nativeViews maps a native view only to a host component FastSim knows, and is refused otherwise', () => {
  assert.equal(nativeViewsProblem(undefined), undefined);
  assert.equal(nativeViewsProblem({ PasteTextInput: 'TextInput' }), undefined);
  assert.match(
    nativeViewsProblem({ PasteTextInput: 'Text' }) ?? '',
    /cases\.nativeViews\.PasteTextInput is "Text": Lynkeus FastSim draws a native view only as "TextInput"/,
  );
  assert.match(nativeViewsProblem({ 'paste input': 'TextInput' }) ?? '', /"paste input" is no native view name/);
  assert.match(nativeViewsProblem(['TextInput']) ?? '', /maps a native view to the host component/);
  assert.equal(nativeViewsEnv({ PasteTextInput: 'TextInput' }), '{"PasteTextInput":"TextInput"}');
  assert.equal(nativeViewsEnv({}), undefined);
});

test('what a FastSim host said of a native view it does not have is read from its log, one line each', () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-views-')), '8124.err');
  fs.writeFileSync(
    log,
    `[stub] RNTurboLog\n[fastsim] PasteTextInput is a native view with a TextInput's props that FastSim does not have: it draws as an empty box and typing does not reach it. If it is a TextInput with a feature added, "nativeViews": { "PasteTextInput": "TextInput" } in lynkeus.config.json's cases makes FastSim draw and type it as one.\n[fastsim] something else\n`,
  );
  assert.deepEqual(
    nativeViewHints(log).map((h) => h.slice(0, 60)),
    ["PasteTextInput is a native view with a TextInput's props tha"],
  );
  assert.deepEqual(nativeViewHints(path.join(path.dirname(log), 'none.err')), []);
});
