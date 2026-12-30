import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathHint } from '../cases/format.js';

test('a path that reads nothing is told what the answer holds where it stops, by name and never by value', () => {
  const answer = { wallet: { balance: 'private' }, cash_advance: { loans: [{ id: 1 }] }, gone: null };
  assert.equal(pathHint(answer, 'loans.0'), ' (the answer has wallet, cash_advance, gone)');
  assert.equal(pathHint(answer, 'wallet.amount'), ' (wallet has balance)');
  assert.equal(pathHint(answer, 'cash_advance.loans.3.id'), ' (cash_advance.loans is a list of 1, counted from 0)');
  assert.equal(pathHint(answer, 'gone.id'), ' (gone is null)');
  assert.equal(pathHint({}, 'user'), ' (the answer is empty)');
  assert.equal(pathHint(answer, 'wallet.balance'), '');
});
