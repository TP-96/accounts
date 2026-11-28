// A bill's "who owes what" must agree with the balances, however people paid each other back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, addBill } from './harness.js';

const shareOf = async (viewer, billId, userId) => (await viewer.c.get(`/bills/${billId}`)).data.bill.shares.find((s) => s.userId === userId);
const outstanding = (s) => s.shareCents - s.paidCents;
const equalBill = (payer, people, cents, date) =>
  addBill(payer, { title: R.word(6), amountCents: cents, paidBy: payer.id, splitType: 'equal', date, participants: people.map((p) => ({ userId: p.id })) });

test('paid back 1: paying the whole balance from the home page marks every bill paid back', async () => {
  const { people } = await house(2);
  const [payer, me] = people;
  const bills = [];
  for (let i = 0; i < R.int(1, 4); i++) bills.push(await equalBill(payer, people, R.int(2, 5000) * 2, `2026-0${i + 1}-15`));
  const owe = -(await me.c.get('/balances')).data.me.people[0].balanceCents;
  assert.ok(owe > 0);
  assert.equal((await me.c.post('/payments', { toUser: payer.id, amountCents: owe })).status, 201);
  for (const b of bills) assert.equal(outstanding(await shareOf(me, b.id, me.id)), 0, 'every bill shows as paid back');
  // ... and "I paid" on any of them is refused, so nobody pays twice.
  assert.equal((await me.c.post(`/bills/${R.pick(bills).id}/pay-share`)).status, 400);
});

test('paid back 2: a part payment clears the oldest bills first, and the bills add up to the balance', async () => {
  const { people } = await house(2);
  const [payer, me] = people;
  const old = await equalBill(payer, people, 4000, '2026-01-10'); // my share $20
  const mid = await equalBill(payer, people, 6000, '2026-02-10'); // $30
  const recent = await equalBill(payer, people, 2000, '2026-03-10'); // $10
  await me.c.post('/payments', { toUser: payer.id, amountCents: 2500 }); // $25: clears old, $5 of mid
  assert.equal(outstanding(await shareOf(me, old.id, me.id)), 0);
  assert.equal(outstanding(await shareOf(me, mid.id, me.id)), 2500);
  assert.equal(outstanding(await shareOf(me, recent.id, me.id)), 1000);
  const owe = -(await me.c.get('/balances')).data.me.people[0].balanceCents;
  assert.equal(owe, 2500 + 1000);
});

test('paid back 3: "I paid" on a newer bill counts toward that bill, not an older one', async () => {
  const { people } = await house(2);
  const [payer, me] = people;
  const old = await equalBill(payer, people, 4000, '2026-01-10');
  const recent = await equalBill(payer, people, 2000, '2026-03-10');
  assert.equal((await me.c.post(`/bills/${recent.id}/pay-share`)).status, 201);
  assert.equal(outstanding(await shareOf(me, recent.id, me.id)), 0);
  assert.equal(outstanding(await shareOf(me, old.id, me.id)), 2000);
});

test('paid back 4: when the payer owes you more for other bills, your share counts as paid back', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const small = await equalBill(a, people, 2000, '2026-01-10'); // b owes a $10
  await equalBill(b, people, 8000, '2026-01-11'); // a owes b $40
  assert.equal(outstanding(await shareOf(b, small.id, b.id)), 0);
});
