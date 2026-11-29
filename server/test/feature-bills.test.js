// Bills and the four ways to split them, with random amounts, people and percentages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, addBill, sum, dollars } from './harness.js';

const everyone = (people) => people.map((p) => ({ userId: p.id }));
const total = (bill) => sum(bill.shares.map((s) => s.shareCents));

test('bills 1: random equal splits add up to the cent and differ by at most 1 cent', async () => {
  const { people } = await house(R.int(2, 6));
  for (let i = 0; i < 15; i++) {
    const on = R.subset(people);
    const amountCents = R.cents(1, 500_000);
    const bill = await addBill(people[0], { title: `Equal ${i}`, amountCents, paidBy: R.pick(people).id, participants: everyone(on) });
    assert.equal(total(bill), amountCents);
    const cents = bill.shares.map((s) => s.shareCents);
    assert.ok(Math.max(...cents) - Math.min(...cents) <= 1, `${cents} for $${dollars(amountCents)}`);
  }
});

test('bills 2: random percentage splits add up to the cent', async () => {
  const { people } = await house(R.int(2, 5));
  for (let i = 0; i < 12; i++) {
    const on = R.subset(people);
    // Random whole-number percentages that total exactly 100.
    let left = 100;
    const parts = on.map((p, k) => {
      const pct = k === on.length - 1 ? left : R.int(0, left);
      left -= pct;
      return { userId: p.id, percent: pct };
    });
    const amountCents = R.cents();
    const bill = await addBill(people[0], { title: `Pct ${i}`, amountCents, paidBy: people[0].id, splitType: 'percent', participants: parts });
    assert.equal(total(bill), amountCents);
    for (const s of bill.shares) {
      const pct = parts.find((p) => p.userId === s.userId).percent;
      assert.ok(Math.abs(s.shareCents - (amountCents * pct) / 100) < 1, 'each share is within a cent of its percentage');
    }
  }
});

test('bills 3: random exact splits are kept as typed', async () => {
  const { people } = await house(R.int(2, 5));
  for (let i = 0; i < 10; i++) {
    const on = R.subset(people);
    const amounts = on.map(() => R.cents(0, 20_000));
    const amountCents = sum(amounts) || 1;
    if (!sum(amounts)) amounts[0] = 1;
    const bill = await addBill(people[0], {
      title: `Exact ${i}`, amountCents, paidBy: people[0].id, splitType: 'exact',
      participants: on.map((p, k) => ({ userId: p.id, amount: dollars(amounts[k]) })),
    });
    for (const [k, p] of on.entries()) assert.equal(bill.shares.find((s) => s.userId === p.id).shareCents, amounts[k]);
  }
});

test('bills 4: exact amounts that do not add up are refused with the gap in dollars', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const gap = R.cents(1, 999);
  const r = await a.c.post('/bills', {
    title: 'Off', amountCents: 10_000, paidBy: a.id, splitType: 'exact',
    participants: [{ userId: a.id, amount: '50.00' }, { userId: b.id, amount: dollars(5000 - gap) }],
  });
  assert.equal(r.status, 400);
  assert.ok(r.data.error.includes(`$${dollars(gap)}`), r.data.error);
});

test('bills 5: random share splits are proportional and add up', async () => {
  const { people } = await house(R.int(2, 5));
  for (let i = 0; i < 10; i++) {
    const units = people.map(() => R.int(0, 4));
    if (!sum(units)) units[0] = 1;
    const amountCents = R.cents(100, 300_000);
    const bill = await addBill(people[0], {
      title: `Shares ${i}`, amountCents, paidBy: people[0].id, splitType: 'shares',
      participants: people.map((p, k) => ({ userId: p.id, shares: units[k] })),
    });
    assert.equal(total(bill), amountCents);
    for (const [k, p] of people.entries()) {
      const exact = (amountCents * units[k]) / sum(units);
      assert.ok(Math.abs(bill.shares.find((s) => s.userId === p.id).shareCents - exact) < 1);
    }
  }
});

test('bills 6: amounts typed as dollars, with $ and commas, become exact cents', async () => {
  const { people } = await house(1);
  const p = people[0];
  const cases = [['$1,234.56', 123456], ['19.99', 1999], [0.29, 29], ['1.005', 101], [' 7 ', 700]];
  for (const [amount, cents] of R.shuffle(cases)) {
    const bill = await addBill(p, { title: 'Typed', amount, paidBy: p.id, participants: [{ userId: p.id }] });
    assert.equal(bill.amountCents, cents, `${amount}`);
  }
});

test('bills 7: zero, negative, non-numeric and absurd amounts are refused', async () => {
  const { people } = await house(1);
  const p = people[0];
  for (const amount of [0, '-5', -R.int(1, 1000), 'abc', '', null, '1e12', 2_000_000]) {
    const r = await p.c.post('/bills', { title: 'Bad', amount, paidBy: p.id, participants: [{ userId: p.id }] });
    assert.equal(r.status, 400, `amount ${amount}`);
  }
  for (const amountCents of [0.5, 12.34, -1]) {
    const r = await p.c.post('/bills', { title: 'Bad', amountCents, paidBy: p.id, participants: [{ userId: p.id }] });
    assert.equal(r.status, 400, `amountCents ${amountCents}`);
  }
});

test('bills 8: dates must be real calendar days', async () => {
  const { people } = await house(1);
  const p = people[0];
  const base = { title: 'Dated', amountCents: 500, paidBy: p.id, participants: [{ userId: p.id }] };
  for (const date of ['2026-13-01', 'yesterday', '26-01-01', '2026-1-5']) {
    assert.equal((await p.c.post('/bills', { ...base, date })).status, 400, date);
  }
  for (const date of ['2026-02-30', '2026-04-31', '2025-02-29']) {
    assert.equal((await p.c.post('/bills', { ...base, date })).status, 400, `${date} is not a real day`);
  }
  assert.equal((await p.c.post('/bills', { ...base, date: '2024-02-29' })).status, 201, 'leap day is fine');
  const noDate = await addBill(p, base);
  assert.equal(noDate.date, new Date().toISOString().slice(0, 10));
});

test('bills 9: titles must be 1 to 120 characters; unknown categories become "other"', async () => {
  const { people } = await house(1);
  const p = people[0];
  const base = { amountCents: 500, paidBy: p.id, participants: [{ userId: p.id }] };
  assert.equal((await p.c.post('/bills', { ...base, title: '   ' })).status, 400);
  assert.equal((await p.c.post('/bills', { ...base, title: R.word(121) })).status, 400);
  const bill = await addBill(p, { ...base, title: R.word(120), category: R.word(6) });
  assert.equal(bill.category, 'other');
  const rent = await addBill(p, { ...base, title: 'Rent', category: 'rent' });
  assert.equal(rent.category, 'rent');
});

test('bills 10: people listed twice, outsiders, or an outside payer are refused', async () => {
  const { people } = await house(2);
  const outsider = (await house(1)).admin;
  const [a, b] = people;
  const base = { title: 'X', amountCents: 1000, paidBy: a.id };
  assert.equal((await a.c.post('/bills', { ...base, participants: [{ userId: b.id }, { userId: b.id }] })).status, 400);
  assert.equal((await a.c.post('/bills', { ...base, participants: [{ userId: a.id }, { userId: outsider.id }] })).status, 400);
  assert.equal((await a.c.post('/bills', { ...base, paidBy: outsider.id, participants: [{ userId: a.id }] })).status, 400);
  assert.equal((await a.c.post('/bills', { ...base, participants: [] })).status, 400);
});

test('bills 11: percentages that do not total 100 are refused', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  // Keep the second share positive even with the -20 offset, so the total (not a negative share) is what's refused.
  const x = R.int(1, 79);
  const off = R.pick([1, -1, 5, -20]);
  const r = await a.c.post('/bills', {
    title: 'Pct', amountCents: 1000, paidBy: a.id, splitType: 'percent',
    participants: [{ userId: a.id, percent: x }, { userId: b.id, percent: 100 - x + off }],
  });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /not 100%/);
});

test('bills 12: only whoever added a bill (or an admin) can edit or delete it', async () => {
  const { people, admin } = await house(3);
  const [, creator, other] = people;
  const bill = await addBill(creator, { title: 'Pizza', amountCents: 3000, paidBy: creator.id, participants: everyone(people) });
  const edit = { title: 'Pizza (edited)', amountCents: 4500, paidBy: creator.id, participants: everyone(people) };
  assert.equal((await other.c.put(`/bills/${bill.id}`, edit)).status, 403);
  assert.equal((await other.c.del(`/bills/${bill.id}`)).status, 403);
  const r = await creator.c.put(`/bills/${bill.id}`, edit);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.bill.shares.map((s) => s.shareCents), [1500, 1500, 1500]);
  const fixed = await admin.c.put(`/bills/${bill.id}`, { ...edit, title: 'Pizza (admin fix)' });
  assert.equal(fixed.data.bill.title, 'Pizza (admin fix)');
});

test('bills 13: deleting moves a bill to "recently deleted", and restoring brings it back', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const bill = await addBill(b, { title: 'Wi-Fi', amountCents: 8000, paidBy: b.id, participants: everyone(people) });
  assert.equal((await b.c.del(`/bills/${bill.id}`)).status, 200);
  assert.equal((await a.c.get(`/bills/${bill.id}`)).status, 404);
  assert.ok((await a.c.get('/bills-deleted')).data.bills.some((x) => x.id === bill.id));
  assert.equal((await a.c.post(`/bills/${bill.id}/restore`)).status, 200, 'the admin may restore it');
  assert.equal((await b.c.get(`/bills/${bill.id}`)).status, 200);
  assert.equal((await b.c.post(`/bills/${bill.id}/restore`)).status, 404, 'cannot restore twice');
});

test('bills 14: search treats % and _ literally; category and "mine" filters work', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  await addBill(a, { title: '100% juice', amountCents: 500, paidBy: a.id, category: 'groceries', participants: [{ userId: a.id }] });
  await addBill(a, { title: 'snack_bar', amountCents: 500, paidBy: a.id, category: 'food', participants: [{ userId: a.id }, { userId: b.id }] });
  await addBill(a, { title: '100 juice boxes', amountCents: 500, paidBy: a.id, category: 'groceries', participants: [{ userId: a.id }] });
  assert.equal((await a.c.get('/bills?search=100%25')).data.bills.length, 1);
  assert.equal((await a.c.get('/bills?search=k_b')).data.bills.length, 1);
  assert.equal((await a.c.get('/bills?search=JUICE')).data.bills.length, 2);
  assert.equal((await a.c.get('/bills?category=groceries')).data.bills.length, 2);
  assert.equal((await b.c.get('/bills?mine=1')).data.bills.length, 1);
  assert.equal((await c.c.get('/bills?mine=1')).data.bills.length, 0);
});

test('bills 15: another house\'s bill cannot be seen, edited or deleted', async () => {
  const one = await house(1);
  const two = await house(1);
  const bill = await addBill(one.admin, { title: 'Private', amountCents: 999, paidBy: one.admin.id, participants: [{ userId: one.admin.id }] });
  const spy = two.admin;
  assert.equal((await spy.c.get(`/bills/${bill.id}`)).status, 404);
  assert.equal((await spy.c.put(`/bills/${bill.id}`, { title: 'Mine now', amountCents: 1, paidBy: spy.id, participants: [{ userId: spy.id }] })).status, 404);
  assert.equal((await spy.c.del(`/bills/${bill.id}`)).status, 404);
  assert.equal((await spy.c.get(`/bills/${bill.id}/comments`)).status, 404);
  assert.equal((await spy.c.get('/bills/not-a-number')).status, 404);
});

test('bills 16: bills are listed newest date first', async () => {
  const { people } = await house(1);
  const p = people[0];
  for (let i = 0; i < 8; i++) await addBill(p, { title: `B${i}`, amountCents: 100, paidBy: p.id, date: R.date(), participants: [{ userId: p.id }] });
  const dates = (await p.c.get('/bills')).data.bills.map((b) => b.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test('bills 30: a date more than a year away is refused as a likely typo, and a future payment too', async () => {
  const { people: [p, other] } = await house(2);
  const far = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const base = { title: 'Rent', amountCents: 1000, paidBy: p.id, participants: [{ userId: p.id }, { userId: other.id }] };
  const r = await p.c.post('/bills', { ...base, date: far });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /more than a year away/);
  assert.equal((await p.c.post('/bills', { ...base, date: soon })).status, 201, 'next month is fine');
  const pay = await other.c.post('/payments', { toUser: p.id, amountCents: 100, date: soon });
  assert.equal(pay.status, 400);
  assert.match(pay.data.error, /hasn't happened yet/);
});

test('bills 31: editing a repeating bill can change the bills still to come', async () => {
  const { people: [p, other] } = await house(2);
  const base = { title: 'Internet', amountCents: 8500, paidBy: p.id, repeat: 'monthly', participants: [{ userId: p.id }, { userId: other.id }] };
  const first = (await p.c.post('/bills', base)).data.bill;
  // Only this bill: the series keeps its old price.
  await p.c.put(`/bills/${first.id}`, { ...base, repeat: undefined, amountCents: 9000 });
  assert.equal((await p.c.get('/recurring')).data.recurring[0].template.amountCents, 8500);
  // This and future ones.
  const r = await p.c.put(`/bills/${first.id}`, { ...base, repeat: undefined, title: 'Internet (new plan)', amountCents: 9500, alsoFuture: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.futureUpdated, true);
  const t = (await p.c.get('/recurring')).data.recurring[0].template;
  assert.equal(t.amountCents, 9500);
  assert.equal(t.title, 'Internet (new plan)');
  assert.equal(t.alsoFuture, undefined);
});

test('bills 32: a repeating bill dated in the past adds the ones already due straight away', async () => {
  const { people: [p] } = await house(1);
  const d = new Date();
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
  const r = await p.c.post('/bills', { title: 'Rent', amountCents: 10000, paidBy: p.id, date: start, repeat: 'monthly', catchUp: true, participants: [{ userId: p.id }] });
  assert.equal(r.status, 201);
  const dates = (await p.c.get('/bills')).data.bills.filter((b) => b.title === 'Rent').map((b) => b.date);
  assert.equal(dates.length, 3, `expected 3 bills, got ${dates.join(', ')}`);
  const next = (await p.c.get('/recurring')).data.recurring[0].nextDate;
  assert.ok(next > new Date().toISOString().slice(0, 10), `next date ${next} should be in the future`);
});
