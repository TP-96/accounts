// Payments between roommates and "I paid my share", with random amounts and people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, addBill, dollars } from './harness.js';

test('payments 1: the payer is always whoever records it, even if the request says otherwise', async () => {
  const { people } = await house(R.int(3, 5));
  const [me, ...rest] = R.shuffle(people);
  const to = R.pick(rest);
  const someoneElse = R.pick(rest.filter((p) => p.id !== to.id).concat(me));
  const amountCents = R.cents();
  const r = await me.c.post('/payments', { fromUser: someoneElse.id, toUser: to.id, amountCents });
  assert.equal(r.status, 201);
  const p = (await me.c.get('/payments')).data.payments.find((x) => x.id === r.data.payment.id);
  assert.equal(p.fromUser, me.id);
  assert.equal(p.toUser, to.id);
  assert.equal(p.amountCents, amountCents);
});

test('payments 2: you cannot pay yourself or someone outside the house', async () => {
  const { people } = await house(2);
  const outsider = (await house(1)).admin;
  const me = people[0];
  assert.equal((await me.c.post('/payments', { toUser: me.id, amountCents: 500 })).status, 400);
  assert.equal((await me.c.post('/payments', { toUser: outsider.id, amountCents: 500 })).status, 400);
  assert.equal((await me.c.post('/payments', { toUser: 'nobody', amountCents: 500 })).status, 400);
});

test('payments 3: bad amounts are refused; dollar strings become cents', async () => {
  const { people } = await house(2);
  const [me, them] = people;
  for (const body of [{ amountCents: 0 }, { amountCents: -R.int(1, 999) }, { amountCents: 1.5 }, { amount: 'ten' }, { amount: '' }, { amountCents: 100_000_001 }]) {
    assert.equal((await me.c.post('/payments', { toUser: them.id, ...body })).status, 400, JSON.stringify(body));
  }
  const cents = R.cents();
  const r = await me.c.post('/payments', { toUser: them.id, amount: `$${dollars(cents)}` });
  assert.equal(r.status, 201);
  assert.equal((await me.c.get('/payments')).data.payments[0].amountCents, cents);
});

test('payments 4: known methods are kept, anything else is saved as "other"', async () => {
  const { people } = await house(2);
  const [me, them] = people;
  const method = R.pick(['etransfer', 'cash', 'cheque', 'bankdraft', 'card', 'paypal']);
  await me.c.post('/payments', { toUser: them.id, amountCents: 100, method });
  await me.c.post('/payments', { toUser: them.id, amountCents: 100, method: 'bitcoin' });
  const [odd, known] = (await me.c.get('/payments')).data.payments;
  assert.equal(known.method, method);
  assert.equal(odd.method, 'other');
});

test('payments 5: impossible payment dates are refused', async () => {
  const { people } = await house(2);
  const [me, them] = people;
  for (const date of ['2026-13-45', '2026-02-30', '2026-00-10']) {
    const r = await me.c.post('/payments', { toUser: them.id, amountCents: 100, date });
    assert.equal(r.status, 400, `${date} should be refused`);
  }
  const good = R.date();
  await me.c.post('/payments', { toUser: them.id, amountCents: 100, date: good });
  assert.equal((await me.c.get('/payments')).data.payments.find((p) => p.date === good)?.date, good);
});

test('payments 6: notes are cut to 200 characters', async () => {
  const { people } = await house(2);
  const [me, them] = people;
  await me.c.post('/payments', { toUser: them.id, amountCents: 100, note: R.word(300) });
  assert.equal((await me.c.get('/payments')).data.payments[0].note.length, 200);
});

test('payments 7: only the two people, whoever recorded it, or an admin can remove a payment', async () => {
  const { people } = await house(4);
  const [, a, b, bystander] = people;
  const id = (await a.c.post('/payments', { toUser: b.id, amountCents: 2500 })).data.payment.id;
  assert.equal((await bystander.c.del(`/payments/${id}`)).status, 403);
  assert.equal((await b.c.del(`/payments/${id}`)).status, 200, 'the person paid can remove it');
  assert.equal((await b.c.del(`/payments/${id}`)).status, 404, 'already gone');
  const id2 = (await a.c.post('/payments', { toUser: b.id, amountCents: 2500 })).data.payment.id;
  assert.equal((await people[0].c.del(`/payments/${id2}`)).status, 200, 'the admin can remove it');
});

test('payments 8: a removed payment stops counting toward balances', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const cents = R.cents();
  const id = (await a.c.post('/payments', { toUser: b.id, amountCents: cents })).data.payment.id;
  assert.equal((await a.c.get('/balances')).data.me.netCents, cents);
  await a.c.del(`/payments/${id}`);
  assert.equal((await a.c.get('/balances')).data.me.netCents, 0);
});

test('payments 9: "I paid my share" pays exactly what is left, once', async () => {
  const { people } = await house(R.int(2, 5));
  const [payer, ...others] = people;
  const amountCents = R.cents(100, 200_000);
  const bill = await addBill(payer, { title: 'Groceries', amountCents, paidBy: payer.id, participants: people.map((p) => ({ userId: p.id })) });
  const me = R.pick(others);
  const mine = bill.shares.find((s) => s.userId === me.id).shareCents;
  const r = await me.c.post(`/bills/${bill.id}/pay-share`, { method: 'etransfer' });
  assert.equal(r.status, 201);
  assert.equal(r.data.bill.shares.find((s) => s.userId === me.id).paidCents, mine);
  const pay = (await me.c.get('/payments')).data.payments.find((p) => p.id === r.data.payment.id);
  assert.equal(pay.amountCents, mine);
  assert.equal(pay.toUser, payer.id);
  assert.equal(pay.billId, bill.id);
  assert.equal((await me.c.post(`/bills/${bill.id}/pay-share`)).status, 400, 'already paid');
});

test('payments 10: the payer and people not on the bill cannot "pay my share"', async () => {
  const { people } = await house(3);
  const [payer, on, off] = people;
  const bill = await addBill(payer, { title: 'Dinner', amountCents: 5000, paidBy: payer.id, participants: [{ userId: payer.id }, { userId: on.id }] });
  assert.equal((await payer.c.post(`/bills/${bill.id}/pay-share`)).status, 400);
  assert.equal((await off.c.post(`/bills/${bill.id}/pay-share`)).status, 400);
  assert.equal((await on.c.post(`/bills/${bill.id + 999}/pay-share`)).status, 404);
});

test('payments 11: deleting a bill keeps the share payments as plain payments', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const bill = await addBill(a, { title: 'Hydro', amountCents: 6000, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }] });
  const pid = (await b.c.post(`/bills/${bill.id}/pay-share`)).data.payment.id;
  await a.c.del(`/bills/${bill.id}`);
  const p = (await b.c.get('/payments')).data.payments.find((x) => x.id === pid);
  assert.ok(p, 'payment still there');
  assert.equal(p.billId, null);
  // With the bill gone, b now has $30.00 credit with a.
  assert.equal((await b.c.get('/balances')).data.me.netCents, 3000);
});

test('payments 12: another house cannot remove your payment', async () => {
  const mine = await house(2);
  const theirs = await house(1);
  const id = (await mine.people[0].c.post('/payments', { toUser: mine.people[1].id, amountCents: 100 })).data.payment.id;
  assert.equal((await theirs.admin.c.del(`/payments/${id}`)).status, 404);
  assert.equal((await theirs.admin.c.get('/payments')).data.payments.length, 0);
});

test('payments 13: payments are listed newest date first', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  for (let i = 0; i < 8; i++) await a.c.post('/payments', { toUser: b.id, amountCents: R.cents(), date: R.date() });
  const dates = (await a.c.get('/payments')).data.payments.map((p) => p.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
});
