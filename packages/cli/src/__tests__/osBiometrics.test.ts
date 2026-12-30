import assert from 'node:assert/strict';
import { test } from 'node:test';
import { argvFor } from '../cases/runner.js';
import { osCommands, outcomesOf } from '../commands/os.js';

test("a case's list of answers and a shell's reach the host as the same list", () => {
  assert.deepEqual(outcomesOf('success'), ['success']);
  assert.deepEqual(outcomesOf('success, cancel'), ['success', 'cancel']);
  const biometrics = osCommands.find((c) => c.name === 'os biometrics')!;
  const argv = argvFor(biometrics, { available: 'FaceID', next: ['success', 'cancel'] });
  assert.deepEqual(outcomesOf(argv[argv.indexOf('--next') + 1]!), ['success', 'cancel']);
});
