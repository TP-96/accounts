// Bug bash, round 5: reminders and odd ledger links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { house, addBill } from './harness.js';

test('bugbash 5: tapping "Remind" over and over sends one reminder a day, not one per tap', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  await addBill(a, { title: 'n', amountCents: 300, paidBy: a.id, participants: people.map((p) => ({ userId: p.id })) });
  assert.equal((await a.c.post('/nudge', { userId: b.id })).status, 200);
  const again = await a.c.post('/nudge', { userId: b.id });
  assert.equal(again.status, 429);
  assert.match(again.data.error, /already reminded/);
  assert.equal((await a.c.post('/nudge', { userId: c.id })).status, 200, 'someone else can still be reminded');
  const reminders = (await b.c.get('/notifications')).data.notifications.filter((n) => n.type === 'reminder');
  assert.equal(reminders.length, 1);
});

test('bugbash 5: a ledger link for someone who is not in the house is a 404, not everyone\'s ledger', async () => {
  const { people } = await house(2);
  assert.equal((await people[0].c.get('/ledger?with=abc')).status, 404);
  assert.equal((await people[0].c.get('/ledger?with=99999')).status, 404);
  assert.equal((await people[0].c.get(`/ledger?with=${people[1].id}`)).status, 200);
});
