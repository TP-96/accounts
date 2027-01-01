import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCents, dayAndYear } from '../src/lib/format.js';

test('amounts typed the Quebec way ("12,50") mean dollars and cents, not thousands', () => {
  const cases = { '12,50': 1250, '12,5': 1250, '$1 234,56': 123456, '1.234,56': 123456, '1,250': 125000, '1,250.50': 125050, '1,234,567': 123456700, '12.50': 1250, ' $7 ': 700 };
  for (const [typed, cents] of Object.entries(cases)) assert.equal(parseCents(typed), cents, typed);
  assert.equal(parseCents('abc'), null);
  assert.equal(parseCents(''), null);
});

test('list dates keep the year apart from the day, and only for other years', () => {
  const thisYear = new Date().getFullYear();
  assert.deepEqual(dayAndYear(`${thisYear - 1}-12-24`), { day: 'Dec 24', year: String(thisYear - 1) });
  assert.deepEqual(dayAndYear(`${thisYear}-01-02`), { day: 'Jan 2', year: null });
  assert.deepEqual(dayAndYear(null), { day: '', year: null });
});
