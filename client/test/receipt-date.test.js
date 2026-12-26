import test from 'node:test';
import assert from 'node:assert/strict';
import { findDate } from '../src/lib/receipt/parse.js';

test('two-digit dates can be written year first, and the closest reading to today wins', () => {
  const today = new Date(2026, 11, 26);
  const read = (s) => findDate([s], today);
  assert.equal(read('26/12/24'), '2026-12-24');
  assert.equal(read('26-12-20 14:22'), '2026-12-20');
  assert.equal(read('24/12/26'), '2026-12-24');
  assert.equal(read('12/24/26'), '2026-12-24');
  assert.equal(read('2026/12/24'), '2026-12-24');
});
