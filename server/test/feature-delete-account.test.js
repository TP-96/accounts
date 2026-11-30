// Deleting your own account: only when all square, keeps roommates' balances, hands over admin, and can't be signed into again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { R, q, person, house, addBill } from './harness.js';

const del = (p, body = { confirm: 'DELETE' }) => p.c.post('/me/delete', body);

test('delete 1: needs DELETE typed, and your password if you have one', async () => {
  const p = await person();
  assert.equal((await del(p, {})).status, 400);
  assert.equal((await del(p, { confirm: 'nope' })).status, 400);
  await q.run('UPDATE users SET password_hash = ? WHERE id = ?', await bcrypt.hash('correct horse', 4), p.id);
  assert.equal((await del(p, { confirm: 'DELETE', password: 'wrong pass' })).status, 400);
  assert.equal((await del(p, { confirm: 'delete', password: 'correct horse' })).status, 200);
});

test('delete 2: blocked while you owe or are owed in any house, with the house named', async () => {
  const { h, people } = await house(2);
  const [a, b] = people;
  const cents = R.int(2, 99_999) * 2;
  await addBill(a, { title: 'Hydro', amountCents: cents, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }] });
  for (const who of [a, b]) {
    const r = await del(who);
    assert.equal(r.status, 409);
    assert.ok(r.data.error.includes(h.name) && r.data.error.includes(`$${(cents / 2 / 100).toFixed(2)}`), r.data.error);
  }
  assert.equal((await b.c.get('/me')).data.user.id, b.id, 'nothing happened to the account');
});

test('delete 3: once settled, the account goes; roommates keep their history and balances, and the bills lock', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  const bill = await addBill(a, { title: 'Internet', amountCents: 9000, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }, { userId: c.id }] });
  await b.c.post('/payments', { toUser: a.id, amountCents: 3000 });
  const before = (await a.c.get('/balances')).data.me;

  assert.equal((await del(b)).status, 200);

  const after = (await a.c.get('/balances')).data.me;
  const owed = (bal) => bal.people.filter((p) => p.balanceCents !== 0).map((p) => [p.user.id, p.balanceCents]).sort();
  assert.deepEqual(owed(after), owed(before));
  assert.deepEqual(owed(after), [[c.id, 3000]]);
  const hh = (await a.c.get('/me')).data.household;
  assert.ok(!hh.members.some((m) => m.id === b.id));
  assert.ok(hh.formerMembers.some((m) => m.id === b.id && m.name === b.name), 'their name stays on old bills');
  // The money on a bill with them on it can't change any more.
  const edit = await a.c.put(`/bills/${bill.id}`, { title: 'Internet', amountCents: 12000, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }, { userId: c.id }] });
  assert.notEqual(edit.status, 200);
});

test('delete 4: an only admin deleting their account hands the house to the longest-standing roommate', async () => {
  const { people, admin } = await house(3);
  assert.equal((await del(admin)).status, 200);
  const hh = (await people[1].c.get('/me')).data.household;
  assert.equal(hh.members.find((m) => m.id === people[1].id).role, 'admin');
  assert.equal(hh.members.find((m) => m.id === people[2].id).role, 'member');
});

test('delete 5: a deleted account is signed out everywhere and its email is free again', async () => {
  const { people } = await house(2);
  const [a, p] = people;
  assert.equal((await del(p)).status, 200);
  assert.equal((await p.c.get('/me')).data.user, null, 'the old token no longer signs in');
  const alerts = (await a.c.get('/notifications')).data;
  assert.ok(JSON.stringify(alerts).includes(`${p.name} deleted their account`), 'roommates are told');
  const row = await q.get('SELECT email, password_hash, deleted_at FROM users WHERE id = ?', p.id);
  assert.ok(row.deleted_at);
  assert.equal(row.password_hash, null);
  assert.notEqual(row.email, p.email);
  assert.equal(await q.get('SELECT id FROM users WHERE email = ?', p.email), undefined);
});

test('delete 6: deleting the last person in a house works, and works with no house at all', async () => {
  const solo = await house(1);
  assert.equal((await del(solo.admin)).status, 200);
  const loner = await person();
  assert.equal((await del(loner)).status, 200);
});
