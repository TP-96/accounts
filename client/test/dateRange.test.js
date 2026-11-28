import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanDate, readRange, ledgerPath, dayBefore, emptyRangeText } from '../src/lib/dateRange.js';

test('cleanDate keeps real days and drops anything else', () => {
  assert.equal(cleanDate('2026-10-01'), '2026-10-01');
  assert.equal(cleanDate('2028-02-29'), '2028-02-29');
  for (const bad of ['2026-02-30', '2026-13-01', 'Oct 1', '', null, undefined, '2026-1-1']) assert.equal(cleanDate(bad), '', String(bad));
});

test('readRange reads from/to and swaps a backwards range', () => {
  assert.deepEqual(readRange(new URLSearchParams('from=2026-10-01&to=2026-11-06')), { from: '2026-10-01', to: '2026-11-06' });
  assert.deepEqual(readRange(new URLSearchParams('from=2026-11-06&to=2026-10-01')), { from: '2026-10-01', to: '2026-11-06' });
  assert.deepEqual(readRange(new URLSearchParams('from=junk')), { from: '', to: '' });
  assert.deepEqual(readRange(new URLSearchParams('')), { from: '', to: '' });
});

test('ledgerPath only adds the parts that are set', () => {
  assert.equal(ledgerPath({ as: 3 }), '/ledger?as=3');
  assert.equal(ledgerPath({ as: 3, withId: 7 }), '/ledger?as=3&with=7');
  assert.equal(ledgerPath({ as: 3, from: '2026-10-01', to: '2026-11-06' }), '/ledger?as=3&from=2026-10-01&to=2026-11-06');
  assert.equal(ledgerPath({ as: 3, withId: 7, to: '2026-11-06' }), '/ledger?as=3&with=7&to=2026-11-06');
});

test('dayBefore crosses month and year boundaries', () => {
  assert.equal(dayBefore('2026-10-01'), '2026-09-30');
  assert.equal(dayBefore('2026-01-01'), '2025-12-31');
  assert.equal(dayBefore('2028-03-01'), '2028-02-29');
});

test('emptyRangeText names the dates that came up empty', () => {
  assert.equal(emptyRangeText('2026-10-01', '2026-11-06'), 'No bills or payments between Oct 1, 2026 and Nov 6, 2026.');
  assert.equal(emptyRangeText('2026-10-01', '2026-10-01'), 'No bills or payments on Oct 1, 2026.');
  assert.equal(emptyRangeText('2026-10-01', ''), 'No bills or payments since Oct 1, 2026.');
  assert.equal(emptyRangeText('', '2026-11-06'), 'No bills or payments up to Nov 6, 2026.');
});

test('presets: this month, last month (across a new year), last 3 months, this year', async () => {
  const { presetRange, whichPreset } = await import('../src/lib/dateRange.js');
  assert.deepEqual(presetRange('month', '2026-11-28'), { from: '2026-11-01', to: '2026-11-28' });
  assert.deepEqual(presetRange('last-month', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(presetRange('last-month', '2028-03-02'), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(presetRange('3-months', '2026-02-10'), { from: '2025-12-01', to: '2026-02-10' });
  assert.deepEqual(presetRange('year', '2026-11-28'), { from: '2026-01-01', to: '2026-11-28' });
  assert.deepEqual(presetRange('all', '2026-11-28'), { from: '', to: '' });
  assert.equal(whichPreset('', '', '2026-11-28'), 'all');
  assert.equal(whichPreset('2026-10-01', '2026-10-31', '2026-11-28'), 'last-month');
  assert.equal(whichPreset('2026-10-03', '2026-10-31', '2026-11-28'), 'custom');
});

test('rangeLabel spells the month out', async () => {
  const { rangeLabel } = await import('../src/lib/dateRange.js');
  assert.match(rangeLabel('2026-11-01', '2026-11-28'), /November 1, 2026 to November 28, 2026/);
  assert.match(rangeLabel('2026-03-04', '2026-03-04'), /^Only March 4, 2026$/);
  assert.match(rangeLabel('', ''), /from the start/);
});
