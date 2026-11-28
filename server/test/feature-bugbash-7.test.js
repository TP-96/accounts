// Bug bash, round 7: long bill lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { house, addBill, q } from './harness.js';

test('bugbash 7: past 500 bills, the list says it is showing the newest ones', async () => {
  const { h, people } = await house(2);
  const [a, b] = people;
  const first = await addBill(a, { title: 'oldest', amountCents: 100, paidBy: a.id, participants: [{ userId: b.id }], date: '2020-01-01' });
  assert.equal((await a.c.get('/bills')).data.more, false);
  await q.run(
    `INSERT INTO bills (household_id, title, amount_cents, paid_by, split_type, date, created_by)
     SELECT ?, 'bulk ' || g, 100, ?, 'equal', '2026-01-01', ? FROM generate_series(1, 500) g`,
    h.id, a.id, a.id
  );
  const list = (await a.c.get('/bills')).data;
  assert.equal(list.bills.length, 500);
  assert.equal(list.more, true);
  assert.ok(!list.bills.some((x) => x.id === first.id), 'the oldest is the one left off');
  assert.equal((await a.c.get('/bills?search=oldest')).data.bills[0].id, first.id, 'searching still finds it');
});
