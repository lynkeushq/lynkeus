import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { caseFiles } from '../commands/cases.js';

test('a case named twice, or with the folder that holds it, runs once', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-case-files-'));
  const dir = path.join(home, 'cases');
  fs.mkdirSync(dir);
  const one = path.join(dir, '01-one.md');
  fs.writeFileSync(one, '---\nid: one\ntitle: One\n---\nsteps:\n  - app.back\n');
  assert.deepEqual(caseFiles([one, one, dir], home, 'cases'), [one]);
});
