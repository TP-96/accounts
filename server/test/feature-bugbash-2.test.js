// Bug bash, round 2: stats, switching houses on a stale screen, sign-up invite codes, typo years.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { house, person, addBill, client, base } from './harness.js';

const ym = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const nextYm = (s) => { const [y, m] = s.split('-').map(Number); return ym(new Date(Date.UTC(y, m, 1))); };

test('bugbash 2: next month\'s rent, added early, shows in the stats charts and the Month tab', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const now = ym(new Date());
  const next = nextYm(now);
  const all = people.map((p) => ({ userId: p.id }));
  await addBill(a, { title: 'Groceries', amountCents: 4000, paidBy: a.id, participants: all, date: `${now}-02` });
  await addBill(a, { title: 'Rent', amountCents: 200000, paidBy: a.id, participants: all, date: `${next}-01` });
  const s = (await b.c.get(`/stats?range=3&now=${now}`)).data;
  assert.equal(s.months.at(-1).month, next, 'the chart runs to next month');
  assert.equal(s.summary.houseCents, 204000, 'totals agree with the categories');
  assert.equal(s.byCategory.reduce((t, c) => t + c.totalCents, 0), 204000);
  assert.equal(s.summary.thisMonthMyShareCents, 2000, '"this month" is still this month');
  const m = (await b.c.get(`/stats/month?now=${now}`)).data;
  assert.equal(m.month, now);
  assert.equal(m.nextMonth, next, 'you can step forward to next month');
});

test('bugbash 2: "this month" follows the phone\'s month, not UTC\'s', async () => {
  const { people } = await house(1);
  const s = (await people[0].c.get('/stats?range=3&now=2026-11')).data;
  assert.equal(s.months.at(-1).month >= '2026-11', true);
  assert.ok(s.months.some((x) => x.month === '2026-11'));
});

test('bugbash 2: a screen still showing a house you left can\'t save into a different house', async () => {
  const A = await house(2);
  const me = A.people[1];
  const B = await house(1);
  await me.c.post('/household/join', { code: B.h.inviteCode });
  B.admin.c.use(B.h.id);
  const jr = (await B.admin.c.get('/me')).data.household.joinRequests;
  await B.admin.c.post(`/household/requests/${jr[0].id}/approve`);
  me.c.use(A.h.id);
  assert.equal((await me.c.post(`/household/members/${me.id}/remove`)).status, 200);
  // Still "looking at" house A:
  const add = await me.c.post('/groceries', { name: 'milk' });
  assert.equal(add.status, 409);
  assert.equal(add.data.code, 'house-gone');
  me.c.use(B.h.id);
  assert.equal((await me.c.post('/groceries', { name: 'milk' })).status, 201);
});

test('bugbash 2: a mistyped invite code at sign-up is caught, not silently ignored', async () => {
  const c = client();
  const r = await c.post('/auth/register', { name: 'Newbie', email: `newbie.${Date.now()}@feature.test`, password: 'longenough', inviteCode: 'NOPE1234' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /invite code/);
  const { h } = await house(1);
  const ok = await c.post('/auth/register', { name: 'Newbie', email: `newbie2.${Date.now()}@feature.test`, password: 'longenough', inviteCode: h.inviteCode.toLowerCase() });
  assert.equal(ok.status, 201);
});

test('bugbash 2: a year typo on a bill or payment is refused', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  for (const date of ['2062-01-01', '1926-01-01']) {
    const r = await a.c.post('/bills', { title: 'x', amountCents: 100, paidBy: a.id, participants: [{ userId: b.id }], date });
    assert.equal(r.status, 400, date);
    assert.match(r.data.error, /typo/);
    assert.equal((await a.c.post('/payments', { toUser: b.id, amountCents: 100, date })).status, 400);
  }
});
