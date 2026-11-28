// Bug bash, round 1: things found by poking at a local copy the way roommates would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, person, addBill, q, sum } from './harness.js';

test('bugbash 1: percentages a hair off 100 still split the whole bill, to the cent', async () => {
  const { people } = await house(3);
  for (let i = 0; i < 20; i++) {
    const amountCents = R.int(1, 100_000_000);
    // 3 decimal places that land within the allowed 0.001 of 100
    const a = R.int(0, 100_000) / 1000;
    const b = R.int(0, Math.round((100 - a) * 1000)) / 1000;
    const c = Math.round((100 - a - b + R.pick([-0.0009, 0, 0.0009])) * 10000) / 10000;
    if (c < 0) continue;
    const r = await people[0].c.post('/bills', {
      title: 'pct', amountCents, paidBy: people[0].id, splitType: 'percent',
      participants: [{ userId: people[0].id, percent: a }, { userId: people[1].id, percent: b }, { userId: people[2].id, percent: c }],
    });
    if (r.status === 400) continue; // outside the tolerance: refused, which is fine
    assert.equal(r.status, 201, r.data.error);
    assert.equal(sum(r.data.bill.shares.map((s) => s.shareCents)), amountCents, `${a}% + ${b}% + ${c}% of ${amountCents}`);
  }
  const r = await people[0].c.post('/bills', {
    title: 'pct', amountCents: 100_000_000, paidBy: people[0].id, splitType: 'percent',
    participants: [{ userId: people[0].id, percent: 49.9995 }, { userId: people[1].id, percent: 50 }],
  });
  assert.equal(sum(r.data.bill.shares.map((s) => s.shareCents)), 100_000_000);
});

test('bugbash 1: a malformed list of people is a plain "pick who" error, not a crash', async () => {
  const { people } = await house(2);
  for (const participants of ['abc', [null], [5], { userId: people[1].id }]) {
    const r = await people[0].c.post('/bills', { title: 'x', amountCents: 100, paidBy: people[0].id, participants });
    assert.equal(r.status, 400, JSON.stringify(participants));
  }
});

test('bugbash 1: once someone moves out, bills and payments with them keep their money as it was', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  const all = people.map((p) => ({ userId: p.id }));
  const bill = await addBill(a, { title: 'Hydro', amountCents: 10_000, paidBy: a.id, splitType: 'equal', participants: all, date: '2026-09-01' });
  const pay = (await c.c.post('/payments', { toUser: a.id, amountCents: 3333 })).data.payment;
  assert.equal((await c.c.post(`/household/members/${c.id}/remove`)).status, 200, 'settled up, so they can move out');
  const before = (await a.c.get('/balances')).data.house.map((h) => h.netCents);

  // Fixing the name and date is fine, even when the app sends the people in another order.
  const fix = await a.c.put(`/bills/${bill.id}`, { title: 'Hydro (Aug)', amountCents: 10_000, paidBy: a.id, splitType: 'equal', participants: R.shuffle(all), date: '2026-08-31' });
  assert.equal(fix.status, 200, fix.data.error);
  assert.equal(fix.data.bill.title, 'Hydro (Aug)');
  assert.deepEqual(fix.data.bill.shares.map((s) => s.shareCents), bill.shares.map((s) => s.shareCents));

  // Changing the money, deleting the bill or removing their payment would change what they owed.
  const more = await a.c.put(`/bills/${bill.id}`, { title: 'Hydro', amountCents: 12_000, paidBy: a.id, splitType: 'equal', participants: all });
  assert.equal(more.status, 400);
  assert.match(more.data.error, /moved out/);
  const drop = await a.c.put(`/bills/${bill.id}`, { title: 'Hydro', amountCents: 10_000, paidBy: a.id, splitType: 'equal', participants: all.slice(0, 2) });
  assert.equal(drop.status, 400);
  const del = await a.c.del(`/bills/${bill.id}`);
  assert.equal(del.status, 400);
  assert.match(del.data.error, /moved out/);
  assert.equal((await a.c.del(`/payments/${pay.id}`)).status, 400);
  assert.deepEqual((await a.c.get('/balances')).data.house.map((h) => h.netCents), before, 'balances unchanged');

  // Bills only between people who still live there work as before.
  const ours = await addBill(a, { title: 'Pizza', amountCents: 2000, paidBy: a.id, participants: all.slice(0, 2) });
  assert.equal((await b.c.del(`/bills/${ours.id}`)).status, 403);
  assert.equal((await a.c.del(`/bills/${ours.id}`)).status, 200);
});

test('bugbash 1: "I paid" uses the date from the phone, not the server\'s UTC date', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const bill = await addBill(a, { title: 'b', amountCents: 2000, paidBy: a.id, participants: people.map((p) => ({ userId: p.id })) });
  assert.equal((await b.c.post(`/bills/${bill.id}/pay-share`, { date: '2026-03-04' })).status, 201);
  assert.equal((await a.c.get('/payments')).data.payments[0].date, '2026-03-04');
  const bill2 = await addBill(a, { title: 'c', amountCents: 2000, paidBy: a.id, participants: people.map((p) => ({ userId: p.id })) });
  assert.equal((await b.c.post(`/bills/${bill2.id}/pay-share`, { date: '2026-02-30' })).status, 400);
});

test('bugbash 1: requests to join never hang around waiting for nobody', async () => {
  // The last person moves out while someone is waiting: the request is closed and they're told.
  const { h, people } = await house(1);
  const x = await person();
  assert.equal((await x.c.post('/household/join', { code: h.inviteCode })).status, 202);
  assert.equal((await people[0].c.post(`/household/members/${people[0].id}/remove`)).status, 200);
  let me = (await x.c.get('/me')).data;
  assert.equal(me.pendingJoins.length, 0);
  assert.ok((await x.c.get('/notifications')).data.notifications.some((n) => /moved out/.test(n.title)));
  // Using the code again goes straight in, with nothing left pending.
  assert.equal((await x.c.post('/household/join', { code: h.inviteCode })).status, 200);
  me = (await x.c.get('/me')).data;
  assert.equal(me.household.id, h.id);
  assert.equal(me.pendingJoins.length, 0);
});

test('bugbash 1: a bill deleted more than 90 days ago can no longer be restored', async () => {
  const { people } = await house(2);
  const bill = await addBill(people[0], { title: 'old', amountCents: 500, paidBy: people[0].id, participants: people.map((p) => ({ userId: p.id })) });
  assert.equal((await people[0].c.del(`/bills/${bill.id}`)).status, 200);
  await q.run("UPDATE bills SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", bill.id);
  assert.equal((await people[0].c.post(`/bills/${bill.id}/restore`)).status, 404);
});
