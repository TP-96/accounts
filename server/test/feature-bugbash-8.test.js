// Bug bash, round 8: changing your password signs out your other devices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { client } from './harness.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('bugbash 8: a new password signs out every other phone and browser, but not this one', async () => {
  const email = `pw.${Date.now()}@feature.test`;
  const laptop = client();
  assert.equal((await laptop.post('/auth/register', { name: 'Pat', email, password: 'firstpass1' })).status, 201);
  const phone = client();
  assert.equal((await phone.post('/auth/login', { email, password: 'firstpass1' })).status, 200);
  await sleep(1100); // sessions are stamped to the second
  const change = await laptop.patch('/me', { currentPassword: 'firstpass1', newPassword: 'secondpass2' });
  assert.equal(change.status, 200);
  assert.equal((await laptop.get('/me')).data.user?.email, email, 'the device that changed it stays signed in');
  assert.equal((await phone.get('/me')).data.user, null, 'the other device is signed out');
  assert.equal((await phone.post('/auth/login', { email, password: 'secondpass2' })).status, 200);
  assert.equal((await phone.get('/me')).data.user?.email, email, 'and can sign in again with the new password');
  // Changing only your name doesn't sign anyone out.
  await laptop.patch('/me', { name: 'Patty' });
  assert.equal((await phone.get('/me')).data.user?.name, 'Patty');
});

test('bugbash 8: someone who moved out stops getting alerts about the old house, except being removed', async () => {
  const { house, addBill } = await import('./harness.js');
  const { people } = await house(3);
  const [a, b, c] = people;
  const bill = await addBill(a, { title: 'Old', amountCents: 300, paidBy: a.id, participants: people.map((p) => ({ userId: p.id })) });
  await c.c.post('/payments', { toUser: a.id, amountCents: 100 });
  assert.equal((await a.c.post(`/household/members/${c.id}/remove`)).status, 200);
  const before = (await c.c.get('/notifications')).data.notifications;
  assert.ok(before.some((n) => /was removed/.test(n.title)), 'they are told they were removed');
  await b.c.post(`/bills/${bill.id}/comments`, { body: 'anyone?' });
  await a.c.put(`/bills/${bill.id}`, { title: 'Old (renamed)', amountCents: 300, paidBy: a.id, participants: people.map((p) => ({ userId: p.id })) });
  const after = (await c.c.get('/notifications')).data.notifications;
  assert.equal(after.length, before.length, 'no comment or edit alerts after leaving');
  assert.ok((await a.c.get('/notifications')).data.notifications.some((n) => /commented/.test(n.title)), 'people still there are told');
});
