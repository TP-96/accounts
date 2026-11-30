// Round three of bug fixes: deleting an account, and roommates moving out while things they set up live on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { person, house, addBill } from './harness.js';

test('bugbash 10.1: deleting an account while waiting to join clears the admins\' "wants to join" alert', async () => {
  const { h, admin } = await house(1);
  const p = await person();
  assert.equal((await p.c.post('/household/join', { code: h.inviteCode })).status, 202);
  assert.equal((await admin.c.get('/notifications')).data.unread, 1);
  assert.equal((await p.c.post('/me/delete', { confirm: 'DELETE' })).status, 200);
  const n = (await admin.c.get('/notifications')).data;
  assert.equal(n.unread, 0, 'nothing left for the admin to answer');
  assert.deepEqual((await admin.c.get('/me')).data.household.joinRequests, []);
});

test('bugbash 10.2: a repeating bill set up by someone who moves out passes to its payer, who can stop it', async () => {
  for (const leave of ['move', 'delete']) {
    const { people } = await house(4);
    const [, a, b, c] = people; // a is not an admin
    await addBill(b, { title: 'Rent', amountCents: 100000, paidBy: c.id, participants: [{ userId: a.id }, { userId: c.id }], date: '2026-11-01', repeat: 'monthly' });
    const r = leave === 'move' ? await b.c.post(`/household/members/${b.id}/remove`) : await b.c.post('/me/delete', { confirm: 'DELETE' });
    assert.equal(r.status, 200, r.data.error);
    const rec = (await c.c.get('/recurring')).data.recurring;
    assert.equal(rec.length, 1, 'it keeps running for the people still living there');
    assert.equal((await a.c.del(`/recurring/${rec[0].id}`)).status, 403, 'still not just anyone');
    assert.equal((await c.c.del(`/recurring/${rec[0].id}`)).status, 200, 'the payer can stop it now');
  }
});

test('bugbash 10.3: a bill whose adder moved out says only an admin can change it, not to ask them', async () => {
  const { people } = await house(3);
  const [, b, c] = people;
  const bill = await addBill(b, { title: 'Snacks', amountCents: 900, paidBy: c.id, participants: [{ userId: c.id }] });
  assert.equal((await b.c.post(`/household/members/${b.id}/remove`)).status, 200);
  const r = await c.c.del(`/bills/${bill.id}`);
  assert.equal(r.status, 403);
  assert.match(r.data.error, /moved out, so only a house admin/);
});
