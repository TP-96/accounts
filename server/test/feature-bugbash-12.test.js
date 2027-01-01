// Round twelve of bug fixes (Dec 2026): rent that's due when someone moves out, ids that aren't ids,
// requests with no body, Excel sheet names, all-time stats, and two admins stepping each other down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { person, house, addBill, joinAndApprove, q, sum, base } from './harness.js';

const todayUtc = () => new Date().toISOString().slice(0, 10);
// Repeating bills go by Canada's date, which can be a day behind UTC's; yesterday (UTC) is always due.
// The rent is dated yesterday too, so its day of the month matches; otherwise two rents come due when this runs on the 1st.
const yesterdayUtc = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);

test('bugbash 12.1: moving out counts a repeating bill that is due but not made yet', async () => {
  for (const leave of ['move', 'delete']) {
    const { people } = await house(3);
    const [, b, c] = people;
    const rent = await addBill(c, { title: 'Rent', amountCents: 200000, paidBy: c.id, participants: [{ userId: b.id }, { userId: c.id }], date: yesterdayUtc(), repeat: 'monthly' });
    // b pays their share of this month, so they're all square for now...
    assert.equal((await b.c.post(`/bills/${rent.id}/pay-share`)).status, 201);
    // ...but the next rent is already due and nothing has made it yet.
    await q.run('UPDATE recurring_bills SET next_date = ? WHERE id = ?', yesterdayUtc(), rent.recurringId);
    const r = leave === 'move' ? await b.c.post(`/household/members/${b.id}/remove`) : await b.c.post('/me/delete', { confirm: 'DELETE' });
    assert.equal(r.status, 409, 'the rent that just came due has to be paid first');
    assert.match(r.data.error, /\$1,?000\.00/);
    const rents = (await c.c.get('/bills?search=Rent')).data.bills;
    assert.equal(rents.length, 2, 'the due rent was made');
  }
});

test('bugbash 12.2: ids that are not ids get a 404, not a server error', async () => {
  const { people } = await house(2);
  const [a] = people;
  const checks = [
    ['POST', '/household/members/abc/remove'],
    ['POST', '/household/members/99999999999/role'],
    ['GET', '/bills/99999999999'],
    ['GET', '/bills/99999999999/comments'],
    ['DELETE', '/comments/1.5'],
    ['DELETE', '/payments/99999999999'],
    ['DELETE', '/recurring/99999999999'],
    ['PATCH', '/groceries/99999999999'],
    ['GET', '/ledger?as=99999999999'],
    ['GET', '/ledger?with=99999999999'],
  ];
  for (const [method, url] of checks) {
    const r = await a.c.raw(method, url, method === 'GET' || method === 'DELETE' ? undefined : {});
    assert.equal(r.status, 404, `${method} ${url} gave ${r.status}: ${r.data?.error}`);
  }
});

test('bugbash 12.3: a request with no body gets a clear answer, not a server error', async () => {
  const { people } = await house(1);
  const [a] = people;
  const { sessionToken } = await import('../src/auth.js'); // the same module the harness loaded
  const token = sessionToken(a.id);
  // A plain POST with no body and no content type (fetch always adds an empty JSON body, so use http directly).
  const post = (url) =>
    new Promise((resolve, reject) => {
      const req = http.request(`${base}${url}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
  for (const url of ['/groceries', '/auth/login']) {
    const status = await post(url);
    assert.ok(status >= 400 && status < 500, `POST ${url} with no body gave ${status}`);
  }
});

test('bugbash 12.4: the Excel export works when a cut-short sheet name would end in an apostrophe', async () => {
  const me = await person('Alexandra Smithe');
  const them = await person("Daniel Mc O'Brien");
  const h = (await me.c.post('/household', { name: 'Apostrophe Ave' })).data.household;
  me.c.use(h.id);
  await joinAndApprove(them, h.inviteCode, me);
  const r = await me.c.get('/export.xlsx');
  assert.equal(r.status, 200, r.data?.error);
});

test('bugbash 12.5: all-time stats agree with themselves when bills go back more than five years', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  await addBill(a, { title: 'Old couch', amountCents: 50000, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }], date: '2006-03-10', category: 'household' });
  await addBill(a, { title: 'Groceries', amountCents: 8000, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }], date: todayUtc(), category: 'groceries' });
  const s = (await a.c.get('/stats?range=all')).data;
  assert.equal(sum(s.byCategory.map((c) => c.totalCents)), s.summary.houseCents, 'categories add up to the total shown');
  assert.equal(sum(s.byPerson.map((p) => p.paidCents)), s.summary.houseCents, 'who paid adds up to the total shown');
});

test('bugbash 12.6: two admins stepping each other down at once still leaves the house an admin', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  assert.equal((await a.c.post(`/household/members/${b.id}/role`, { role: 'admin' })).status, 200);
  await Promise.all([
    a.c.post(`/household/members/${b.id}/role`, { role: 'member' }),
    b.c.post(`/household/members/${a.id}/role`, { role: 'member' }),
  ]);
  const { n } = await q.get("SELECT COUNT(*)::int AS n FROM household_members m JOIN users u ON u.id = m.user_id WHERE u.id = ANY(?::int[]) AND m.left_at IS NULL AND m.role = 'admin'", [a.id, b.id]);
  assert.equal(n, 1);
});
