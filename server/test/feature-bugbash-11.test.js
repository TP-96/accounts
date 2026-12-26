// Regressions: database hiccups, alerts for everyone whose balance moved, the settle-up list, same-name roommates.
import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { q, person, joinAndApprove, addBill, base } from './harness.js';
import { runRecurring, todayInCanada } from '../src/recurring.js';

const day = '2026-06-01';
const on = (...people) => people.map((p) => ({ userId: p.id }));
const alerts = async (p) => (await p.c.get('/notifications')).data.notifications.map((n) => n.title);
const balances = async (p) => Object.fromEntries((await p.c.get('/balances')).data.me.people.map((x) => [x.user.name, x.balanceCents]));

async function named(...names) {
  const first = await person(names[0]);
  const h = (await first.c.post('/household', { name: 'Test house' })).data.household;
  first.c.use(h.id);
  const people = [first];
  for (const n of names.slice(1)) {
    const p = await person(n);
    await joinAndApprove(p, h.inviteCode, first);
    p.c.use(h.id);
    people.push(p);
  }
  return people;
}

/** Run fn while a table can't be reached. */
async function without(table, fn) {
  await q.run(`ALTER TABLE ${table} RENAME TO ${table}_away`);
  try {
    return await fn();
  } finally {
    await q.run(`ALTER TABLE ${table}_away RENAME TO ${table}`);
  }
}

test('a database hiccup answers 503, not "signed out"', async () => {
  const [ann] = await named('Ann');
  const r = await without('users', () => ann.c.get('/me'));
  assert.equal(r.status, 503);
  assert.equal((await ann.c.get('/me')).data.user.name, 'Ann');
  const bad = await ann.c.get('/me', { authorization: 'Bearer nonsense' });
  assert.equal(bad.status, 200);
  assert.equal(bad.data.user, null);
});

test('a database hiccup leaves a repeating bill running, and the bill is added once on the next run', async () => {
  const [ann, ben] = await named('Ann', 'Ben');
  await addBill(ann, { title: 'Internet', amount: '20', date: '2026-05-20', paidBy: ann.id, participants: on(ann, ben), repeat: 'monthly' });
  const count = async () => (await ann.c.get('/bills')).data.bills.length;
  await without('bill_shares', () => runRecurring('2026-06-20'));
  assert.equal(await count(), 1);
  assert.equal((await ann.c.get('/recurring')).data.recurring[0].nextDate, '2026-06-20');
  await Promise.all([runRecurring('2026-06-21'), runRecurring('2026-06-21')]);
  assert.equal(await count(), 2);

  // The bill went in but its alerts failed: it still counts as done, so it isn't added again.
  await without('activity', () => runRecurring('2026-07-20'));
  await runRecurring('2026-07-21');
  assert.equal(await count(), 3);
  assert.equal((await ann.c.get('/recurring')).data.recurring[0].nextDate, '2026-08-20');
});

test('the payer and anyone taken off a bill are told their balance changed', async () => {
  const [ann, ben, cat] = await named('Ann', 'Ben', 'Cat');
  const bill = await addBill(ann, { title: 'Rent', amount: '90', date: day, paidBy: ben.id, participants: on(ann, cat) });
  assert.equal((await alerts(ben))[0], 'Ann added "Rent" as paid by you');
  const r = await ann.c.put(`/bills/${bill.id}`, { title: 'Rent', amount: '90', date: day, paidBy: ben.id, participants: on(ann) });
  assert.equal(r.status, 200);
  assert.equal((await alerts(cat))[0], 'Ann took you off "Rent"');
  assert.equal((await alerts(ben))[0], 'Ann edited "Rent"');
  await ann.c.del(`/bills/${bill.id}`);
  assert.equal((await alerts(ben))[0], 'Ann deleted "Rent"');
  assert.ok(!(await alerts(ann)).some((t) => t.startsWith('Ann ')), 'no alerts about your own changes');
});

test("the Excel file's settle-up payments really do settle everyone", async () => {
  const [ann, ben, cat] = await named('Ann', 'Ben', 'Cat');
  await addBill(ben, { title: 'One', amount: '10', date: day, paidBy: ben.id, participants: on(ann) });
  await addBill(cat, { title: 'Two', amount: '10', date: day, paidBy: cat.id, participants: on(ben) });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await ann.c.get('/export.xlsx')).data);
  const byName = { Ann: ann, Ben: ben, Cat: cat };
  const plan = [];
  wb.getWorksheet('Balances').eachRow((row) => {
    const m = /^(\w+) → (\w+)$/.exec(String(row.getCell(1).value));
    if (m) plan.push([byName[m[1]], byName[m[2]], Math.round(row.getCell(2).value * 100)]);
  });
  assert.equal(plan.length, 2);
  for (const [from, to, amountCents] of plan) await from.c.post('/payments', { toUser: to.id, amountCents, date: day });
  for (const p of [ann, ben, cat]) assert.ok(Object.values(await balances(p)).every((c) => c === 0));
});

test('reminders and join alerts go by person, not by name', async () => {
  const [sam, lee, bob, sam2] = await named('Sam', 'Sam Lee', 'Bob', 'Sam');
  for (const p of [sam, lee, sam2]) await addBill(p, { title: 'Food', amount: '20', date: day, paidBy: p.id, participants: on(bob) });
  for (const p of [lee, sam, sam2]) assert.equal((await p.c.post('/nudge', { userId: bob.id })).status, 200);
  assert.equal((await sam.c.post('/nudge', { userId: bob.id })).status, 429);

  const code = (await sam.c.get('/me')).data.household.inviteCode;
  for (const p of [await person('Kai'), await person('Kai')]) await p.c.post('/household/join', { code });
  const waiting = async () => (await sam.c.get('/notifications')).data.notifications.filter((n) => !n.read && n.title.startsWith('Kai wants')).length;
  assert.equal(await waiting(), 2);
  const [first] = (await sam.c.get('/me')).data.household.joinRequests;
  await sam.c.post(`/household/requests/${first.id}/reject`);
  assert.equal(await waiting(), 1);
});

test('a $0 share says who really paid, and a near-miss percent total never reads as 100%', async () => {
  const [ann, ben, cat] = await named('Ann', 'Ben', 'Cat');
  await addBill(ann, { title: 'Zero', amount: '30', date: day, paidBy: ann.id, splitType: 'exact', participants: [{ userId: ann.id, amount: '30' }, { userId: ben.id, amount: '0' }] });
  assert.equal((await ann.c.get('/ledger')).data.rows[0].detail, "Ben's share of a bill you paid");
  const r = await ann.c.post('/bills', { title: 'Pct', amount: '30', date: day, paidBy: ann.id, splitType: 'percent', participants: [ann, ben, cat].map((p) => ({ userId: p.id, percent: 33.332 })) });
  assert.equal(r.data.error, 'Percentages add up to 99.996%, not 100%');
});

test('opening Notifications also clears unread alerts too old to be on the page', async () => {
  const [ann] = await named('Ann');
  for (let i = 0; i < 130; i++) await q.run("INSERT INTO notifications (user_id, type, title) VALUES (?, 'bill', 'old')", ann.id);
  const page = (await ann.c.get('/notifications')).data.notifications;
  await q.run("INSERT INTO notifications (user_id, type, title) VALUES (?, 'bill', 'just arrived')", ann.id);
  await ann.c.post('/notifications/read', { ids: page.map((n) => n.id), olderThan: Math.min(...page.map((n) => n.id)) });
  assert.equal((await ann.c.get('/notifications')).data.unread, 1);
});

test('repeating bills go by the date in Canada, not UTC', async () => {
  assert.equal(todayInCanada(new Date('2026-12-01T02:00:00Z')), '2026-11-30'); // evening of the 30th everywhere in Canada
  assert.equal(todayInCanada(new Date('2026-12-01T13:00:00Z')), '2026-12-01'); // when the daily run happens
});

test('missing bodies, impossible ids and unstorable characters are refused, not errors', async () => {
  const [ann] = await named('Ann');
  const none = await fetch(`${base}/auth/login`, { method: 'POST' });
  assert.equal(none.status, 401);
  assert.equal((await ann.c.raw('POST', '/bills', 'null')).status, 400);
  // Impossible ids are refused as not found (404) once ids are checked before the database sees them; either refusal is fine.
  for (const id of ['99999999999', 'abc']) assert.ok([400, 404].includes((await ann.c.post(`/household/members/${id}/remove`)).status));
  assert.ok([400, 404].includes((await ann.c.get('/bills/99999999999')).status));
  assert.equal((await ann.c.post('/groceries', { name: 'mi\u0000lk' })).status, 400);
});
