import assert from 'node:assert/strict';
import { test } from 'node:test';

import { walkedAndJumped } from '../cases/coverage.js';
import type { Case, Step } from '../cases/format.js';

const caseOf = (steps: Step[]) => ({ id: 'pay', setup: [], steps, teardown: [], meta: {} }) as unknown as Case;

test('a check that a screen is absent does not count that screen as walked, one that it is there does', () => {
  const { walked } = walkedAndJumped(
    caseOf([
      { verb: 'app.press', value: '#next' },
      { verb: 'app.see', value: { route: 'Pay.Main' } },
      { verb: 'app.see', value: { route: 'Pay.Contacts', absent: true } },
    ] as Step[]),
  );
  assert.deepEqual([...walked], ['Pay.Main']);
});
