// Joining a house: an invite code only asks to join, and a house admin lets people in (or doesn't).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { person, house, addBill } from './harness.js';

const waitingList = async (admin) => (await admin.c.get('/me')).data.household.joinRequests;

test('join requests 1: an invite code asks to join, and nothing in the house is visible until an admin approves', async () => {
  const { h, admin, people } = await house(2);
  await addBill(admin, { title: 'Rent', amount: 100, paidBy: admin.id, splitType: 'equal', participants: people.map((p) => ({ userId: p.id })) });
  const newbie = await person();

  const r = await newbie.c.post('/household/join', { code: h.inviteCode });
  assert.equal(r.status, 202);
  assert.equal(r.data.pending, true);
  assert.equal(r.data.house.name, h.name);

  const me = (await newbie.c.get('/me')).data;
  assert.equal(me.household, null, 'not in the house yet');
  assert.equal(me.households.length, 0);
  assert.deepEqual(me.pendingJoins.map((j) => j.house.id), [h.id]);
  newbie.c.use(h.id);
  for (const url of ['/bills', '/balances', '/ledger', '/groceries', '/activity']) {
    assert.equal((await newbie.c.get(url)).status, 409, `${url} stays closed while waiting`);
  }
  assert.equal((await newbie.c.post('/bills', { title: 'x', amount: 1, paidBy: newbie.id, participants: [{ userId: newbie.id }] })).status, 409);

  // The admin is told and sees the request; ordinary members see neither.
  assert.match((await admin.c.get('/notifications')).data.notifications[0].title, new RegExp(`${newbie.name} wants to join`));
  const waiting = await waitingList(admin);
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].user.id, newbie.id);
  assert.equal((await people[1].c.get('/me')).data.household.joinRequests, undefined);
  assert.ok(!(await people[1].c.get('/notifications')).data.notifications.some((n) => /wants to join/.test(n.title)));
});

test('join requests 2: approving lets them in, tells them, and tells the other roommates', async () => {
  const { h, admin, people } = await house(2);
  const newbie = await person();
  await newbie.c.post('/household/join', { code: h.inviteCode });
  const [req] = await waitingList(admin);

  const ok = await admin.c.post(`/household/requests/${req.id}/approve`);
  assert.equal(ok.status, 200);
  assert.ok(ok.data.household.members.some((m) => m.id === newbie.id && m.role === 'member'));
  assert.deepEqual(ok.data.household.joinRequests, []);

  const me = (await newbie.c.get('/me')).data;
  assert.equal(me.household.id, h.id);
  assert.deepEqual(me.pendingJoins, []);
  assert.match((await newbie.c.get('/notifications')).data.notifications[0].title, new RegExp(`You're in ${h.name}`));
  assert.match((await people[1].c.get('/notifications')).data.notifications[0].title, new RegExp(`${newbie.name} joined`));
  assert.equal((await newbie.c.get('/bills')).status, 200);

  // A request can only be answered once.
  assert.equal((await admin.c.post(`/household/requests/${req.id}/approve`)).status, 404);
  assert.equal((await admin.c.post(`/household/requests/${req.id}/reject`)).status, 404);
});

test('join requests 3: turning someone down keeps them out, and they can ask again', async () => {
  const { h, admin } = await house(1);
  const newbie = await person();
  await newbie.c.post('/household/join', { code: h.inviteCode });
  const [req] = await waitingList(admin);

  const no = await admin.c.post(`/household/requests/${req.id}/reject`);
  assert.equal(no.status, 200);
  assert.equal(no.data.household.members.length, 1);
  const me = (await newbie.c.get('/me')).data;
  assert.equal(me.household, null);
  assert.deepEqual(me.pendingJoins, []);
  assert.match((await newbie.c.get('/notifications')).data.notifications[0].title, /turned down/);

  assert.equal((await newbie.c.post('/household/join', { code: h.inviteCode })).status, 202);
  assert.equal((await waitingList(admin)).length, 1);
});

test('join requests 4: only an admin of that house can answer a request', async () => {
  const { h, admin, people } = await house(2);
  const other = await house(1);
  const newbie = await person();
  await newbie.c.post('/household/join', { code: h.inviteCode });
  const [req] = await waitingList(admin);

  assert.equal((await people[1].c.post(`/household/requests/${req.id}/approve`)).status, 403, 'a member cannot let people in');
  assert.equal((await other.admin.c.post(`/household/requests/${req.id}/approve`)).status, 404, "another house's admin cannot either");
  assert.equal((await newbie.c.post(`/household/requests/${req.id}/approve`)).status, 409, 'nor can the person asking');
  assert.equal((await waitingList(admin)).length, 1, 'still waiting');

  // A roommate made admin can answer it.
  await admin.c.post(`/household/members/${people[1].id}/role`, { role: 'admin' });
  assert.equal((await people[1].c.post(`/household/requests/${req.id}/approve`)).status, 200);
});

test('join requests 5: asking twice makes one request; you can take yours back, but not someone else\'s', async () => {
  const { h, admin } = await house(1);
  const newbie = await person();
  const snoop = await person();
  await newbie.c.post('/household/join', { code: h.inviteCode });
  await newbie.c.post('/household/join', { code: h.inviteCode });
  const waiting = await waitingList(admin);
  assert.equal(waiting.length, 1);
  const adminAlerts = (await admin.c.get('/notifications')).data.notifications.filter((n) => /wants to join/.test(n.title));
  assert.equal(adminAlerts.length, 1, 'the admin is told once');

  assert.equal((await snoop.c.del(`/join-requests/${waiting[0].id}`)).status, 404);
  const gone = await newbie.c.del(`/join-requests/${waiting[0].id}`);
  assert.equal(gone.status, 200);
  assert.deepEqual(gone.data.pendingJoins, []);
  assert.deepEqual(await waitingList(admin), []);
  assert.equal((await admin.c.post(`/household/requests/${waiting[0].id}/approve`)).status, 404, 'a taken-back request cannot be approved');
});

test('join requests 6: someone in another house asking to join still only sees their own house', async () => {
  const { h, admin } = await house(1);
  const mine = await house(1);
  const asker = mine.admin;
  asker.c.use(h.id);
  assert.equal((await asker.c.post('/household/join', { code: h.inviteCode })).status, 202);
  const me = (await asker.c.get('/me')).data;
  assert.equal(me.household.id, mine.h.id, 'asking for the other house falls back to their own');
  assert.equal((await asker.c.get('/bills')).data.bills.length, 0);
  assert.equal((await waitingList(admin)).length, 1);
});

test('join requests 7: a house everyone has moved out of has nobody to approve, so the code lets you straight back in', async () => {
  const { h, admin } = await house(1);
  await admin.c.post(`/household/members/${admin.id}/remove`);
  admin.c.use(null);
  const back = await admin.c.post('/household/join', { code: h.inviteCode });
  assert.equal(back.status, 200);
  assert.equal(back.data.household.members.find((m) => m.id === admin.id).role, 'admin');
});

test('join requests 8: signing up with an invite code asks to join too', async () => {
  const { h, admin } = await house(1);
  const { client } = await import('./harness.js');
  const c = client();
  const email = `invitee.${Date.now()}@feature.test`;
  const reg = await c.post('/auth/register', { name: 'Invitee', email, password: 'password1', inviteCode: h.inviteCode });
  assert.equal(reg.status, 201);
  const me = (await c.get('/me')).data;
  assert.equal(me.household, null);
  assert.equal(me.pendingJoins[0].house.id, h.id);
  assert.equal((await waitingList(admin))[0].user.name, 'Invitee');
});
