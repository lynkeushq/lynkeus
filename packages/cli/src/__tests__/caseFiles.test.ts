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

test('a case is named by its id too, and a file that is not there names the nearest ones', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-case-ids-'));
  const dir = path.join(home, 'cases', 'rewards');
  fs.mkdirSync(dir, { recursive: true });
  const rules = path.join(dir, '03-rules.md');
  fs.writeFileSync(rules, '---\nid: rewards-tab-rules\n---\n');
  fs.writeFileSync(path.join(dir, '01-list.md'), '---\nid: rewards-list\n---\n');
  assert.deepEqual(caseFiles(['rewards-tab-rules'], home, 'cases'), [rules]);
  const missing = caseFiles([path.join(dir, '03-tab-rules.md')], home, 'cases');
  assert.match(String(missing), /no such case file: .*03-tab-rules\.md; nearest: .*03-rules\.md \(rewards-tab-rules\)\. A case's id works too$/);
  assert.match(String(caseFiles(['checkout'], home, 'cases')), /no such case file: checkout$|no such case file: .*\/checkout$/);
});
