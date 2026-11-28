// Bug bash, round 12: amounts typed with a decimal comma.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { house } from './harness.js';

test('bugbash 9: "12,50" is $12.50 on bills, splits and payments (and "1,250" is still $1,250)', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const r = await a.c.post('/bills', { title: 'Dépanneur', amount: '12,50', paidBy: a.id, splitType: 'exact', participants: [{ userId: a.id, amount: '6,25' }, { userId: b.id, amount: '6,25' }] });
  assert.equal(r.status, 201, r.data.error);
  assert.equal(r.data.bill.amountCents, 1250);
  assert.equal((await a.c.post('/bills', { title: 'Big', amount: '1,250', paidBy: a.id, participants: [{ userId: b.id }] })).data.bill.amountCents, 125000);
  assert.equal((await b.c.post('/payments', { toUser: a.id, amount: '3,75' })).status, 201);
  assert.equal((await a.c.get('/payments')).data.payments[0].amountCents, 375);
});

test('bugbash 9: percents and shares with a decimal comma, and invite codes typed loosely', async () => {
  const { h, people } = await house(2);
  const [a, b] = people;
  const r = await a.c.post('/bills', { title: 'p', amountCents: 1000, paidBy: a.id, splitType: 'percent', participants: [{ userId: a.id, percent: '33,3' }, { userId: b.id, percent: '66,7' }] });
  assert.equal(r.status, 201, r.data.error);
  assert.deepEqual(r.data.bill.shares.map((s) => s.shareCents), [333, 667]);
  const s = await a.c.post('/bills', { title: 's', amountCents: 900, paidBy: a.id, splitType: 'shares', participants: [{ userId: a.id, shares: '1,5' }, { userId: b.id, shares: '1,5' }] });
  assert.deepEqual(s.data.bill.shares.map((x) => x.shareCents), [450, 450]);
  const { person } = await import('./harness.js');
  const code = h.inviteCode;
  const messy = ` ${code.slice(0, 4).toLowerCase()} - ${code.slice(4)} `.replace(/0/g, 'O');
  const x = await person();
  assert.equal((await x.c.post('/household/join', { code: messy })).status, 202, messy);
});
