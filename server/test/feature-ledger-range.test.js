// The ledger's start and end date filter (e.g. "payments between Oct 1 and Nov 6").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, addBill } from './harness.js';
import { ledgerRange } from '../src/balances.js';

const pay = async (from, to, amountCents, date) => assert.equal((await from.c.post('/payments', { toUser: to.id, amountCents, date })).status, 201);

test('ledger range 1: both ends are inclusive and the running balance carries in from before the start', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const split = [{ userId: a.id }, { userId: b.id }];
  await addBill(a, { title: 'September rent', amountCents: 200_000, paidBy: a.id, participants: split, date: '2026-09-30' }); // +1000
  await pay(b, a, 30_000, '2026-10-01'); // -300, first day in range
  await addBill(a, { title: 'Internet', amountCents: 10_000, paidBy: a.id, participants: split, date: '2026-10-15' }); // +50
  await pay(b, a, 20_000, '2026-11-06'); // -200, last day in range
  await addBill(a, { title: 'Hydro', amountCents: 8_000, paidBy: a.id, participants: split, date: '2026-11-07' }); // after range

  const { data } = await a.c.get('/ledger?from=2026-10-01&to=2026-11-06');
  assert.deepEqual(data.rows.map((r) => r.date.slice(0, 10)), ['2026-10-01', '2026-10-15', '2026-11-06']);
  assert.equal(data.openingCents, 100_000);
  assert.deepEqual(data.rows.map((r) => r.runningCents), [70_000, 75_000, 55_000]);
  assert.equal(data.closingCents, 55_000);
  assert.equal(data.from, '2026-10-01');
  assert.equal(data.to, '2026-11-06');
});

test('ledger range 2: only a start, only an end, a single day, and an empty range', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  await pay(a, b, 1_000, '2026-10-01');
  await pay(a, b, 2_000, '2026-10-02');
  await pay(a, b, 4_000, '2026-10-03');
  const dates = async (qs) => (await a.c.get(`/ledger?${qs}`)).data.rows.map((r) => r.date.slice(0, 10));
  assert.deepEqual(await dates('from=2026-10-02'), ['2026-10-02', '2026-10-03']);
  assert.deepEqual(await dates('to=2026-10-02'), ['2026-10-01', '2026-10-02']);
  assert.deepEqual(await dates('from=2026-10-02&to=2026-10-02'), ['2026-10-02']);
  const empty = (await a.c.get('/ledger?from=2026-10-10&to=2026-10-20')).data;
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.openingCents, 7_000);
  assert.equal(empty.closingCents, 7_000);
  const none = (await a.c.get('/ledger?to=2026-09-30')).data;
  assert.equal(none.openingCents, 0);
  assert.equal(none.closingCents, 0);
});

test('ledger range 3: the filter works with one roommate selected and when viewing as someone else', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  await pay(a, b, 5_000, '2026-10-01');
  await pay(a, c, 7_000, '2026-10-05');
  await pay(b, a, 1_000, '2026-10-10');
  const pair = (await a.c.get(`/ledger?with=${b.id}&from=2026-10-02`)).data;
  assert.equal(pair.rows.length, 1);
  assert.equal(pair.openingCents, 5_000);
  assert.equal(pair.closingCents, 4_000);
  const asC = (await a.c.get(`/ledger?as=${c.id}&from=2026-10-01&to=2026-10-31`)).data;
  assert.equal(asC.rows.length, 1);
  assert.equal(asC.closingCents, -7_000);
});

test('ledger range 4: bad or backwards dates are refused', async () => {
  const { admin } = await house(1);
  for (const qs of ['from=2026-13-01', 'to=Nov 6', 'from=2026-02-30', 'from=2026-11-06&to=2026-10-01']) {
    const res = await admin.c.get(`/ledger?${qs}`);
    assert.equal(res.status, 400, qs);
    assert.ok(res.data.error);
  }
});

test('ledger range 5: on random history, opening plus the rows in range always lands on the closing balance', async () => {
  const { people } = await house(R.int(2, 5));
  for (let i = 0; i < 20; i++) {
    const [x, y] = R.shuffle(people);
    if (R.bool()) await pay(x, y, R.cents(1, 20_000), R.date());
    else await addBill(x, { title: `Bill ${i}`, amountCents: R.cents(), paidBy: x.id, participants: R.subset(people).map((p) => ({ userId: p.id })), date: R.date() });
  }
  const me = R.pick(people);
  const full = (await me.c.get('/ledger')).data.rows;
  let [from, to] = [R.date(), R.date()].sort();
  const { data } = await me.c.get(`/ledger?from=${from}&to=${to}`);
  assert.deepEqual(data.rows, full.filter((r) => r.date.slice(0, 10) >= from && r.date.slice(0, 10) <= to));
  const moved = data.rows.reduce((t, r) => t + r.effectCents, 0);
  assert.equal(data.openingCents + moved, data.closingCents);
});

test('ledger range 6: ledgerRange with no dates returns everything unchanged', () => {
  const rows = [
    { date: '2026-01-01', runningCents: 5 },
    { date: '2026-02-01', runningCents: 9 },
  ];
  assert.deepEqual(ledgerRange(rows), { rows, openingCents: 0, closingCents: 9 });
  assert.deepEqual(ledgerRange([]), { rows: [], openingCents: 0, closingCents: 0 });
});
