// Houses: creating, joining, invite codes, admins, moving out, and belonging to several houses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, person, house, addBill, client, approveAll } from './harness.js';

test('houses 1: whoever creates a house is its admin and gets an 8-character invite code', async () => {
  const p = await person();
  const name = `${R.word(6)} Ave`;
  const r = await p.c.post('/household', { name });
  assert.equal(r.status, 201);
  const h = r.data.household;
  assert.equal(h.name, name);
  assert.match(h.inviteCode, /^[0-9A-F]{8}$/);
  assert.equal(h.currency, 'CAD');
  assert.equal(h.members[0].role, 'admin');
});

test('houses 2: blank names get a default, long names are cut to 60, odd currencies fall back to CAD', async () => {
  const p = await person();
  assert.equal((await p.c.post('/household', { name: '   ' })).data.household.name, 'Our place');
  assert.equal((await p.c.post('/household', { name: R.word(90) })).data.household.name.length, 60);
  assert.equal((await p.c.post('/household', { name: 'x', currency: 'cad$' })).data.household.currency, 'CAD');
  assert.equal((await p.c.post('/household', { name: 'x', currency: 'EUR' })).data.household.currency, 'EUR');
});

test('houses 3: invite codes work in any case and with stray spaces', async () => {
  const { h } = await house(1);
  const j = await person();
  const messy = R.bool() ? h.inviteCode.toLowerCase() : `  ${h.inviteCode}  `;
  const r = await j.c.post('/household/join', { code: messy });
  assert.equal(r.status, 202);
  assert.equal(r.data.house.id, h.id);
});

test('houses 4: a wrong code is not found, and joining twice is refused', async () => {
  const { h, people } = await house(2);
  const stranger = await person();
  assert.equal((await stranger.c.post('/household/join', { code: R.word(8).toUpperCase() })).status, 404);
  assert.equal((await stranger.c.post('/household/join', { code: '' })).status, 404);
  assert.equal((await people[1].c.post('/household/join', { code: h.inviteCode })).status, 409);
});

test('houses 5: only an admin can rename the house; the admin can', async () => {
  const { people, admin } = await house(3);
  const member = R.pick(people.slice(1));
  assert.equal((await member.c.patch('/household', { name: 'Hijacked' })).status, 403);
  const name = `${R.word(7)} Rd`;
  const r = await admin.c.patch('/household', { name });
  assert.equal(r.status, 200);
  assert.equal(r.data.household.name, name);
});

test('houses 6: a new invite code stops the old one working', async () => {
  const { h, admin } = await house(1);
  const fresh = (await admin.c.patch('/household', { regenerateCode: true })).data.household.inviteCode;
  assert.notEqual(fresh, h.inviteCode);
  const late = await person();
  assert.equal((await late.c.post('/household/join', { code: h.inviteCode })).status, 404);
  assert.equal((await late.c.post('/household/join', { code: fresh })).status, 202);
});

test('houses 7: admins can promote; the last admin cannot step down', async () => {
  const { people, admin } = await house(3);
  assert.equal((await admin.c.post(`/household/members/${admin.id}/role`, { role: 'member' })).status, 409);
  const other = R.pick(people.slice(1));
  const r = await admin.c.post(`/household/members/${other.id}/role`, { role: 'admin' });
  assert.equal(r.data.household.members.find((m) => m.id === other.id).role, 'admin');
  assert.equal((await admin.c.post(`/household/members/${admin.id}/role`, { role: 'member' })).status, 200);
  // A plain member can't hand out admin.
  assert.equal((await admin.c.post(`/household/members/${other.id}/role`, { role: 'member' })).status, 403);
});

test('houses 8: a plain member cannot remove someone else', async () => {
  const { people } = await house(3);
  const [, m1, m2] = people;
  assert.equal((await m1.c.post(`/household/members/${m2.id}/remove`)).status, 403);
});

test('houses 9: moving out is blocked until you are settled, with the amount in dollars', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const cents = R.int(2, 99_999) * 2; // even, so an equal split is exact
  await addBill(a, { title: 'Hydro', amountCents: cents, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }] });
  const blocked = await b.c.post(`/household/members/${b.id}/remove`);
  assert.equal(blocked.status, 409);
  assert.ok(blocked.data.error.includes(`$${(cents / 2 / 100).toFixed(2)}`), blocked.data.error);
  await b.c.post('/payments', { toUser: a.id, amountCents: cents / 2 });
  assert.equal((await b.c.post(`/household/members/${b.id}/remove`)).status, 200);
});

test('houses 10: with two houses, the X-Household header picks which one you see', async () => {
  const p = await person();
  const h1 = (await p.c.post('/household', { name: 'North' })).data.household;
  const h2 = (await p.c.post('/household', { name: 'South' })).data.household;
  assert.notEqual(h1.color, h2.color, 'each house gets its own colour');
  p.c.use(h1.id);
  await addBill(p, { title: 'North only', amountCents: 1000, paidBy: p.id, participants: [{ userId: p.id }] });
  p.c.use(h2.id);
  assert.equal((await p.c.get('/bills')).data.bills.length, 0);
  p.c.use(h1.id);
  assert.equal((await p.c.get('/bills')).data.bills.length, 1);
  const me = (await p.c.get('/me')).data;
  assert.equal(me.households.length, 2);
});

test('houses 11: asking for a house you are not in falls back to your own', async () => {
  const mine = await house(1);
  const theirs = await house(1);
  mine.admin.c.use(theirs.h.id);
  const me = (await mine.admin.c.get('/me')).data;
  assert.equal(me.household.id, mine.h.id);
});

test('houses 12: people who moved out show as former members and cannot be put on new bills', async () => {
  const { people, admin } = await house(3);
  const leaver = people[2];
  assert.equal((await leaver.c.post(`/household/members/${leaver.id}/remove`)).status, 200);
  const me = (await admin.c.get('/me')).data.household;
  assert.ok(me.formerMembers.some((m) => m.id === leaver.id));
  assert.ok(!me.members.some((m) => m.id === leaver.id));
  const r = await admin.c.post('/bills', { title: 'Late', amountCents: 900, paidBy: admin.id, participants: [{ userId: admin.id }, { userId: leaver.id }] });
  assert.equal(r.status, 400);
});

test('houses 13: when the only admin moves out, the longest-standing roommate takes over', async () => {
  const { people, admin } = await house(3);
  assert.equal((await admin.c.post(`/household/members/${admin.id}/remove`)).status, 200);
  const after = (await people[1].c.get('/me')).data.household;
  assert.equal(after.members.find((m) => m.id === people[1].id).role, 'admin');
  assert.equal(after.members.find((m) => m.id === people[2].id).role, 'member');
});

test('houses 14: you can rejoin a house after moving out', async () => {
  const { h, people } = await house(2);
  const b = people[1];
  await b.c.post(`/household/members/${b.id}/remove`);
  b.c.use(null);
  assert.equal((await b.c.post('/household/join', { code: h.inviteCode })).status, 202);
  await approveAll(people[0]);
  const back = (await people[0].c.get('/me')).data.household;
  assert.ok(back.members.some((m) => m.id === b.id));
  assert.ok(!back.formerMembers.some((m) => m.id === b.id));
});

test('houses 15: anyone signed out cannot create or join a house', async () => {
  const anon = client();
  assert.equal((await anon.post('/household', { name: 'x' })).status, 401);
  assert.equal((await anon.post('/household/join', { code: 'ABCDEF12' })).status, 401);
});
