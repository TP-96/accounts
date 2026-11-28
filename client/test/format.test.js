import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCents } from '../src/lib/format.js';

test('amounts typed the Quebec way ("12,50") mean dollars and cents, not thousands', () => {
  const cases = { '12,50': 1250, '12,5': 1250, '$1 234,56': 123456, '1.234,56': 123456, '1,250': 125000, '1,250.50': 125050, '1,234,567': 123456700, '12.50': 1250, ' $7 ': 700 };
  for (const [typed, cents] of Object.entries(cases)) assert.equal(parseCents(typed), cents, typed);
  assert.equal(parseCents('abc'), null);
  assert.equal(parseCents(''), null);
});
