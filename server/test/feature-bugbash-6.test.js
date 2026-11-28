// Bug bash, round 6: living in more than one house.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { house, addBill } from './harness.js';

const { emailLink, APP_URL } = await import('../src/notify.js');

test('bugbash 6: alert emails link to the right house', () => {
  assert.equal(emailLink('/bills/5', 7), `${APP_URL}/bills/5?house=7`);
  assert.equal(emailLink('/settings?s=house', 7), `${APP_URL}/settings?s=house&house=7`);
  assert.equal(emailLink(null, 7), `${APP_URL}/?house=7`);
  assert.equal(emailLink('/bills', null), `${APP_URL}/bills`);
});

test('bugbash 6: ?house= opens that house only if you live there', async () => {
  const A = await house(2);
  const B = await house(1);
  const me = A.people[1];
  me.c.use(null);
  assert.equal((await me.c.get(`/me?house=${B.h.id}`)).data.household.id, A.h.id, "not your house: you stay in your own");
  const bill = await addBill(A.admin, { title: 'x', amountCents: 100, paidBy: A.admin.id, participants: A.people.map((p) => ({ userId: p.id })) });
  assert.equal((await me.c.get(`/bills/${bill.id}?house=${A.h.id}`)).status, 200);
});

test('bugbash 6: "X wants to join" alerts clear once anyone answers, or the request is taken back', async () => {
  const { h, people } = await house(2);
  const [a, b] = people;
  await a.c.post(`/household/members/${b.id}/role`, { role: 'admin' });
  const { person } = await import('./harness.js');
  const x = await person();
  await x.c.post('/household/join', { code: h.inviteCode });
  const unreadJoin = async (p) => (await p.c.get('/notifications')).data.notifications.filter((n) => /wants to join/.test(n.title) && !n.read).length;
  assert.equal(await unreadJoin(b), 1);
  const jr = (await a.c.get('/me')).data.household.joinRequests[0];
  await a.c.post(`/household/requests/${jr.id}/approve`);
  assert.equal(await unreadJoin(b), 0, 'the other admin is not left with a stale alert');
  const y = await person();
  const req = (await y.c.post('/household/join', { code: h.inviteCode })).data.pendingJoins[0];
  assert.equal(await unreadJoin(a), 1);
  await y.c.del(`/join-requests/${req.id}`);
  assert.equal(await unreadJoin(a), 0);
});

test('bugbash 6: "repeating bills, $X of it yours" matches the bills to the cent', async () => {
  const { people } = await house(3);
  const all = people.map((p) => ({ userId: p.id }));
  const r = await people[0].c.post('/bills', { title: 'Internet', amountCents: 8500, paidBy: people[0].id, participants: all, repeat: 'monthly' });
  const mine = r.data.bill.shares.find((s) => s.userId === people[0].id).shareCents;
  assert.equal(mine, 2834);
  const s = (await people[0].c.get('/stats')).data.summary;
  assert.equal(s.recurringMyMonthlyCents, mine);
  assert.equal(s.recurringMonthlyCents, 8500);
});
