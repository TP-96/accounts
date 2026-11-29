import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missedRepeats } from '../src/lib/repeat.js';

test('a repeating bill dated in the past lists the ones it will add right away', () => {
  assert.deepEqual(missedRepeats('2026-09-01', 'monthly', '2026-11-28'), ['2026-10-01', '2026-11-01']);
  assert.deepEqual(missedRepeats('2026-01-31', 'monthly', '2026-04-01'), ['2026-02-28', '2026-03-31']);
  assert.deepEqual(missedRepeats('2026-11-14', 'weekly', '2026-11-28'), ['2026-11-21', '2026-11-28']);
  assert.deepEqual(missedRepeats('2026-11-28', 'monthly', '2026-11-28'), []);
  assert.deepEqual(missedRepeats('2026-11-28', 'none', '2026-11-28'), []);
  assert.deepEqual(missedRepeats('', 'monthly', '2026-11-28'), []);
});
