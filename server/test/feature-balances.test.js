// Balances, the ledger, nudges and "simplify debts", checked against an independent model
// built from random bills and payments.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, addBill, sum } from './harness.js';

/** Random activity in a house; returns our own model of who owes whom (owes[a][b] gross cents). */
async function randomHistory(people, rounds = 25) {
  const gross = new Map();
  const add = (a, b, c) => gross.set(`${a}|${b}`, (gross.get(`${a}|${b}`) || 0) + c);
  for (let i = 0; i < rounds; i++) {
    if (R.float() < 0.7) {
      const payer = R.pick(people);
      const on = R.subset(people);
      const splitType = R.pick(['equal', 'shares']);
      const participants = on.map((p) => (splitType === 'shares' ? { userId: p.id, shares: R.int(1, 3) } : { userId: p.id }));
      const bill = await addBill(R.pick(people), { title: `Bill ${i}`, amountCents: R.cents(), paidBy: payer.id, splitType, participants, date: R.date() });
      for (const s of bill.shares) if (s.userId !== payer.id) add(s.userId, payer.id, s.shareCents);
    } else {
      const [from, to] = R.shuffle(people);
      const amountCents = R.cents(1, 20_000);
      const r = await from.c.post('/payments', { toUser: to.id, amountCents, date: R.date() });
      assert.equal(r.status, 201);
      add(to.id, from.id, amountCents); // paying someone puts them in your debt
    }
  }
  const owes = (a, b) => (gross.get(`${a}|${b}`) || 0) - (gross.get(`${b}|${a}`) || 0); // net a owes b
  const net = (id) => sum(people.filter((p) => p.id !== id).map((p) => owes(p.id, id)));
  return { owes, net };
}

test('balances 1: everyone\'s net position matches an independent calculation', async () => {
  const { people } = await house(R.int(3, 6));
  const model = await randomHistory(people);
  const { house: nets } = (await people[0].c.get('/balances')).data;
  for (const p of people) assert.equal(nets.find((n) => n.user.id === p.id).netCents, model.net(p.id), p.name);
});

test('balances 2: what the house owes and is owed always nets to $0.00', async () => {
  const { people } = await house(R.int(2, 6));
  await randomHistory(people, 20);
  const { house: nets } = (await people[0].c.get('/balances')).data;
  assert.equal(sum(nets.map((n) => n.netCents)), 0);
});

test('balances 3: each pair agrees: what A says B owes is what B says they owe A', async () => {
  const { people } = await house(R.int(3, 5));
  const model = await randomHistory(people, 20);
  const views = new Map();
  for (const p of people) views.set(p.id, (await p.c.get('/balances')).data.me);
  for (const a of people) {
    for (const b of people) {
      if (a.id === b.id) continue;
      const aSays = views.get(a.id).people.find((x) => x.user.id === b.id).balanceCents;
      const bSays = views.get(b.id).people.find((x) => x.user.id === a.id).balanceCents;
      // `+ 0` turns -0 into 0: strict equality tells them apart, which made this fail now and then when a pair was exactly settled.
      assert.equal(aSays, -bSays + 0);
      assert.equal(aSays, model.owes(b.id, a.id) + 0);
    }
  }
});

test('balances 4: your own summary adds up (owed to me minus I owe = net)', async () => {
  const { people } = await house(R.int(3, 5));
  await randomHistory(people, 15);
  for (const p of people) {
    const me = (await p.c.get('/balances')).data.me;
    assert.equal(me.owedToMeCents - me.iOweCents, me.netCents);
    assert.equal(sum(me.people.map((x) => x.balanceCents)), me.netCents);
  }
});

test('balances 5: the simplified plan settles everyone with at most n - 1 payments', async () => {
  const { people } = await house(R.int(3, 7));
  await randomHistory(people, 30);
  const { house: nets, simplified } = (await people[0].c.get('/balances')).data;
  assert.ok(simplified.length <= people.length - 1, `${simplified.length} payments for ${people.length} people`);
  const after = new Map(nets.map((n) => [n.user.id, n.netCents]));
  for (const step of simplified) {
    assert.ok(step.amountCents > 0);
    after.set(step.from.id, after.get(step.from.id) + step.amountCents);
    after.set(step.to.id, after.get(step.to.id) - step.amountCents);
  }
  for (const [id, cents] of after) assert.equal(cents, 0, `user ${id} left with ${cents}`);
});

test('balances 6: actually making the simplified payments leaves everyone at $0.00', async () => {
  const { people } = await house(R.int(3, 6));
  await randomHistory(people, 20);
  const byId = new Map(people.map((p) => [p.id, p]));
  const { simplified } = (await people[0].c.get('/balances')).data;
  for (const s of simplified) {
    const r = await byId.get(s.from.id).c.post('/payments', { toUser: s.to.id, amountCents: s.amountCents });
    assert.equal(r.status, 201);
  }
  const after = (await people[0].c.get('/balances')).data;
  assert.ok(after.house.every((n) => n.netCents === 0));
  assert.equal(after.simplified.length, 0);
});

test('balances 7: the ledger\'s running total ends at your balance, overall and with one person', async () => {
  const { people } = await house(R.int(3, 5));
  const model = await randomHistory(people, 20);
  const me = R.pick(people);
  const rows = (await me.c.get('/ledger')).data.rows;
  assert.equal(rows.at(-1)?.runningCents ?? 0, model.net(me.id));
  const dates = rows.map((r) => r.date);
  assert.deepEqual(dates, [...dates].sort(), 'oldest first');
  const other = R.pick(people.filter((p) => p.id !== me.id));
  const pair = (await me.c.get(`/ledger?with=${other.id}`)).data.rows;
  assert.ok(pair.every((r) => r.counterpart.id === other.id));
  assert.equal(pair.at(-1)?.runningCents ?? 0, model.owes(other.id, me.id));
});

test('balances 8: the ledger can be read as a housemate, but not as an outsider', async () => {
  const { people } = await house(2);
  const outsider = (await house(1)).admin;
  const [a, b] = people;
  await addBill(a, { title: 'Rent', amountCents: 200_000, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }] });
  const asB = (await a.c.get(`/ledger?as=${b.id}`)).data.rows;
  assert.equal(asB.at(-1).runningCents, -100_000);
  assert.equal((await a.c.get(`/ledger?as=${outsider.id}`)).status, 404);
});

test('balances 9: nudges only go to people who owe you', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  const cents = R.int(1, 5000) * 2;
  await addBill(a, { title: 'Snacks', amountCents: cents, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }] });
  assert.equal((await a.c.post('/nudge', { userId: b.id })).status, 200);
  const note = (await b.c.get('/notifications')).data.notifications.find((n) => n.type === 'reminder');
  assert.ok(note.title.includes(`$${(cents / 2 / 100).toFixed(2)}`), note.title);
  assert.equal((await a.c.post('/nudge', { userId: c.id })).status, 400, 'c owes nothing');
  assert.equal((await b.c.post('/nudge', { userId: a.id })).status, 400, 'a does not owe b');
  assert.equal((await a.c.post('/nudge', { userId: a.id })).status, 400, 'not yourself');
});

test('balances 10: editing a bill moves balances to the new amounts', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const first = R.int(1, 50_000) * 2;
  const second = R.int(1, 50_000) * 2;
  const body = (amountCents) => ({ title: 'Internet', amountCents, paidBy: a.id, participants: [{ userId: a.id }, { userId: b.id }] });
  const bill = await addBill(a, body(first));
  assert.equal((await b.c.get('/balances')).data.me.netCents, -first / 2);
  await a.c.put(`/bills/${bill.id}`, body(second));
  assert.equal((await b.c.get('/balances')).data.me.netCents, -second / 2);
});

test('balances 11: deleted bills stop counting and restored bills count again', async () => {
  const { people } = await house(3);
  const model = await randomHistory(people, 10);
  const bill = await addBill(people[0], { title: 'Extra', amountCents: 9000, paidBy: people[0].id, participants: people.map((p) => ({ userId: p.id })) });
  const net0 = () => people[0].c.get('/balances').then((r) => r.data.house.find((n) => n.user.id === people[0].id).netCents);
  assert.equal(await net0(), model.net(people[0].id) + 6000);
  await people[0].c.del(`/bills/${bill.id}`);
  assert.equal(await net0(), model.net(people[0].id));
  await people[0].c.post(`/bills/${bill.id}/restore`);
  assert.equal(await net0(), model.net(people[0].id) + 6000);
});

test('balances 12: one house\'s bills never touch another house\'s balances', async () => {
  const p = (await house(2)).people;
  const other = await house(2);
  await randomHistory(other.people, 10);
  const nets = (await p[0].c.get('/balances')).data.house;
  assert.ok(nets.every((n) => n.netCents === 0));
});
