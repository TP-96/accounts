// Everything else, each on its own: comments, notifications, activity, repeating bills,
// spending stats, the Excel export, and the API's own plumbing (health, CORS, errors).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, addBill, client, person, sum, q } from './harness.js';

const { runRecurring } = await import('../src/recurring.js');
const ExcelJS = (await import('exceljs')).default;
const everyone = (people) => people.map((p) => ({ userId: p.id }));

/* ---------- Comments ---------- */

test('comments 1: anyone in the house can comment; everyone on the bill hears about it', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  const bill = await addBill(a, { title: 'Hydro', amountCents: 9000, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }] });
  const body = `Was this the ${R.int(1, 12)}-month bill? ${R.word()}`;
  assert.equal((await c.c.post(`/bills/${bill.id}/comments`, { body })).status, 201);
  const list = (await b.c.get(`/bills/${bill.id}/comments`)).data.comments;
  assert.equal(list[0].body, body);
  assert.equal(list[0].user.id, c.id);
  for (const p of [a, b]) {
    assert.ok((await p.c.get('/notifications')).data.notifications.some((n) => n.type === 'comment'), p.name);
  }
});

test('comments 2: empty and over-1,000-character comments are refused', async () => {
  const { people } = await house(1);
  const p = people[0];
  const bill = await addBill(p, { title: 'X', amountCents: 100, paidBy: p.id, participants: [{ userId: p.id }] });
  assert.equal((await p.c.post(`/bills/${bill.id}/comments`, { body: '   ' })).status, 400);
  assert.equal((await p.c.post(`/bills/${bill.id}/comments`, { body: R.word(1001) })).status, 400);
  assert.equal((await p.c.post(`/bills/${bill.id}/comments`, { body: R.word(1000) })).status, 201);
});

test('comments 3: you can only delete your own comments', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const bill = await addBill(a, { title: 'X', amountCents: 100, paidBy: a.id, participants: everyone(people) });
  const id = (await a.c.post(`/bills/${bill.id}/comments`, { body: 'mine' })).data.id;
  assert.equal((await b.c.del(`/comments/${id}`)).status, 403);
  assert.equal((await a.c.del(`/comments/${id}`)).status, 200);
  assert.equal((await a.c.del(`/comments/${id}`)).status, 404);
});

test('comments 4: deleted bills and other houses\' bills cannot be commented on', async () => {
  const { people } = await house(1);
  const outsider = (await house(1)).admin;
  const p = people[0];
  const bill = await addBill(p, { title: 'X', amountCents: 100, paidBy: p.id, participants: [{ userId: p.id }] });
  assert.equal((await outsider.c.post(`/bills/${bill.id}/comments`, { body: 'hi' })).status, 404);
  await p.c.del(`/bills/${bill.id}`);
  assert.equal((await p.c.post(`/bills/${bill.id}/comments`, { body: 'hi' })).status, 404);
});

/* ---------- Notifications ---------- */

test('notifications 1: new bills tell each person what they owe, in dollars', async () => {
  const { people } = await house(R.int(2, 4));
  const [payer, ...rest] = people;
  const bill = await addBill(payer, { title: 'Groceries', amountCents: R.cents(), paidBy: payer.id, participants: everyone(people) });
  for (const p of rest) {
    const share = bill.shares.find((s) => s.userId === p.id).shareCents;
    const n = (await p.c.get('/notifications')).data;
    assert.ok(n.unread >= 1);
    assert.ok(n.notifications.find((x) => x.type === 'bill').title.includes(`$${(share / 100).toFixed(2)}`), n.notifications.find((x) => x.type === 'bill').title);
  }
  const payerBills = (await payer.c.get('/notifications')).data.notifications.filter((n) => n.type === 'bill');
  assert.equal(payerBills.length, 0, 'the payer is not told they owe themselves');
});

test('notifications 2: mark some or all as read, and never someone else\'s', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  for (let i = 0; i < 4; i++) await addBill(a, { title: `B${i}`, amountCents: 300, paidBy: a.id, participants: everyone(people) });
  const bn = (await b.c.get('/notifications')).data;
  const cn = (await c.c.get('/notifications')).data;
  // b tries to mark c's notifications read: nothing should change for c.
  await b.c.post('/notifications/read', { ids: cn.notifications.map((n) => n.id) });
  assert.equal((await c.c.get('/notifications')).data.unread, cn.unread);
  await b.c.post('/notifications/read', { ids: [bn.notifications[0].id] });
  assert.equal((await b.c.get('/notifications')).data.unread, bn.unread - 1);
  await b.c.post('/notifications/read');
  assert.equal((await b.c.get('/notifications')).data.unread, 0);
});

/* ---------- Activity ---------- */

test('activity 1: the house feed records bills, payments and joins, newest first', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  await addBill(a, { title: 'Rent', amountCents: 150_000, paidBy: a.id, participants: everyone(people) });
  await b.c.post('/payments', { toUser: a.id, amountCents: 75_000 });
  const acts = (await a.c.get('/activity')).data.activity.map((x) => x.action);
  assert.deepEqual(acts.slice(0, 3), ['payment.created', 'bill.created', 'member.joined']);
  const summary = (await a.c.get('/activity')).data.activity[0].summary;
  assert.ok(summary.includes('$750.00'), summary);
});

/* ---------- Repeating bills ---------- */

test('recurring 1: a weekly bill catches up one copy per week', async () => {
  const { people } = await house(2);
  const [a] = people;
  const title = `Cleaner ${R.word()}`;
  const start = '2026-03-02';
  await addBill(a, { title, amountCents: 4000, paidBy: a.id, participants: everyone(people), date: start, repeat: 'weekly' });
  const weeks = R.int(1, 6);
  const until = new Date(Date.UTC(2026, 2, 2 + 7 * weeks)).toISOString().slice(0, 10);
  await runRecurring(until);
  const dates = (await a.c.get('/bills')).data.bills.filter((b) => b.title === title).map((b) => b.date);
  assert.equal(dates.length, weeks + 1);
  assert.equal((await a.c.get('/recurring')).data.recurring[0].frequency, 'weekly');
});

test('recurring 2: only whoever set up a repeating bill (or an admin) can stop it', async () => {
  const { people, admin } = await house(3);
  const [, creator, other] = people;
  await addBill(creator, { title: 'Netflix', amountCents: 2099, paidBy: creator.id, participants: everyone(people), repeat: 'monthly' });
  const rec = (await creator.c.get('/recurring')).data.recurring[0];
  assert.equal(rec.createdBy, creator.id, 'the app is told who set it up, so it only shows Stop to them and admins');
  assert.equal((await other.c.del(`/recurring/${rec.id}`)).status, 403, 'a roommate who did not set it up cannot stop it');
  assert.equal((await other.c.get('/recurring')).data.recurring.length, 1);
  assert.equal((await admin.c.del(`/recurring/${rec.id}`)).status, 200);
  assert.equal((await other.c.get('/recurring')).data.recurring.length, 0);
});

test('recurring 3: another house cannot stop your repeating bill', async () => {
  const mine = await house(1);
  const theirs = await house(1);
  await addBill(mine.admin, { title: 'Gym', amountCents: 4500, paidBy: mine.admin.id, participants: [{ userId: mine.admin.id }], repeat: 'monthly' });
  const rec = (await mine.admin.c.get('/recurring')).data.recurring[0];
  await theirs.admin.c.del(`/recurring/${rec.id}`);
  assert.equal((await mine.admin.c.get('/recurring')).data.recurring.length, 1);
});

test('recurring 4: moving out stops repeating bills that include you', async () => {
  const { people } = await house(3);
  const [a, , c] = people;
  await addBill(a, { title: 'Internet', amountCents: 9000, paidBy: a.id, participants: everyone(people), repeat: 'monthly' });
  await addBill(a, { title: 'Just us', amountCents: 1000, paidBy: a.id, participants: [{ userId: a.id }], repeat: 'monthly' });
  await addBill(a, { title: 'Shared', amountCents: 6000, paidBy: a.id, participants: [{ userId: a.id }, { userId: c.id }], repeat: 'weekly' });
  // c settles up first, then moves out.
  const owed = -(await c.c.get('/balances')).data.me.netCents;
  await c.c.post('/payments', { toUser: a.id, amountCents: owed });
  assert.equal((await c.c.post(`/household/members/${c.id}/remove`)).status, 200);
  const left = (await a.c.get('/recurring')).data.recurring.map((r) => r.template.title);
  assert.deepEqual(left, ['Just us']);
});

/* ---------- Stats ---------- */

test('stats 1: monthly totals and categories add up to the bills in range', async () => {
  const { people } = await house(3);
  const me = people[0];
  const ym = new Date().toISOString().slice(0, 7);
  let houseCents = 0;
  let mine = 0;
  const cats = new Map();
  for (let i = 0; i < 10; i++) {
    const category = R.pick(['rent', 'utilities', 'groceries', 'food']);
    const bill = await addBill(R.pick(people), { title: `S${i}`, amountCents: R.cents(), paidBy: R.pick(people).id, category, participants: everyone(R.subset(people)), date: `${ym}-01` });
    houseCents += bill.amountCents;
    mine += bill.shares.find((s) => s.userId === me.id)?.shareCents || 0;
    cats.set(category, (cats.get(category) || 0) + bill.amountCents);
  }
  const s = (await me.c.get('/stats?range=3')).data;
  const month = s.months.find((m) => m.month === ym);
  assert.equal(month.houseCents, houseCents);
  assert.equal(month.myShareCents, mine);
  for (const c of s.byCategory) assert.equal(c.totalCents, cats.get(c.category));
  const detail = (await me.c.get(`/stats/month?month=${ym}`)).data;
  assert.equal(detail.houseCents ?? sum(detail.byCategory.map((c) => c.totalCents)), houseCents);
});

test('stats 2: odd ranges fall back to 6 months, and empty houses still answer', async () => {
  const { people } = await house(1);
  const s = (await people[0].c.get(`/stats?range=${R.word(3)}`)).data;
  assert.equal(s.range, '6');
  assert.ok(Array.isArray(s.months));
  assert.equal((await people[0].c.get('/stats/month?month=2026-13')).status, 200);
});

/* ---------- Export ---------- */

test('export 1: the Excel file lists every bill in the house', async () => {
  const { people } = await house(2);
  const titles = [];
  for (let i = 0; i < R.int(2, 6); i++) {
    const t = `Export ${R.word()}`;
    titles.push(t);
    await addBill(people[0], { title: t, amountCents: R.cents(), paidBy: people[0].id, participants: everyone(people) });
  }
  const r = await people[1].c.get('/export.xlsx');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /spreadsheetml/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.data);
  const text = [];
  wb.eachSheet((ws) => ws.eachRow((row) => text.push(row.values.join('|'))));
  for (const t of titles) assert.ok(text.some((line) => line.includes(t)), t);
});

/* ---------- Plumbing ---------- */

test('api 1: health check, unknown routes and bad JSON answer cleanly', async () => {
  const c = client();
  assert.deepEqual((await c.get('/health')).data, { ok: true });
  const { admin: p } = await house(1);
  const missing = await p.c.get(`/${R.word()}`);
  assert.equal(missing.status, 404);
  assert.ok(missing.data.error);
  const bad = await p.c.raw('PATCH', '/me', '{"name": "oops"');
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'Invalid JSON');
});

test('api 2: CORS is open to the mobile apps only', async () => {
  const c = client();
  const app = await c.raw('OPTIONS', '/health', undefined, { origin: 'capacitor://localhost' });
  assert.equal(app.status, 204);
  assert.equal(app.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  const evil = await c.get('/health', { origin: `https://${R.word()}.example` });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

test('api 3: answers are never cached and do not advertise Express', async () => {
  const p = await person();
  const r = await p.c.get('/me');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-powered-by'), null);
  const { n } = await q.get('SELECT COUNT(*)::int AS n FROM users WHERE id = ?', p.id);
  assert.equal(n, 1);
});
