// Bug bash, round 4: a long random run with several roommates. After every step the house must still add up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, sum } from './harness.js';

test('bugbash 4: 150 random bills, payments, edits, deletes and move-outs never unbalance the books', async () => {
  const { people, h, admin } = await house(4);
  let live = [...people];
  const bills = [];
  const pays = [];
  for (let step = 0; step < 150; step++) {
    const who = R.pick(live);
    const act = R.int(0, 9);
    try {
      if (act <= 3) {
        const parts = R.subset(live);
        const type = R.pick(['equal', 'exact', 'percent', 'shares']);
        const amountCents = R.int(1, 300000);
        let participants = parts.map((p) => ({ userId: p.id }));
        if (type === 'exact') {
          let left = amountCents;
          participants = parts.map((p, i) => { const c = i === parts.length - 1 ? left : R.int(0, left); left -= c; return { userId: p.id, amount: (c / 100).toFixed(2) }; });
        } else if (type === 'percent') {
          let left = 10000;
          participants = parts.map((p, i) => { const c = i === parts.length - 1 ? left : R.int(0, left); left -= c; return { userId: p.id, percent: c / 100 }; });
        } else if (type === 'shares') participants = parts.map((p) => ({ userId: p.id, shares: R.int(1, 4) }));
        const r = await who.c.post('/bills', { title: R.word(), amountCents, paidBy: R.pick(live).id, splitType: type, participants, date: R.date() });
        assert.equal(r.status, 201, r.data.error);
        assert.equal(sum(r.data.bill.shares.map((s) => s.shareCents)), amountCents);
        bills.push(r.data.bill.id);
      } else if (act === 4 && bills.length) {
        const id = R.pick(bills);
        const r = await who.c.post(`/bills/${id}/pay-share`, { date: R.date() });
        if (r.status === 201) pays.push(r.data.payment.id);
      } else if (act === 5) {
        const to = R.pick(live.filter((p) => p !== who));
        const r = await who.c.post('/payments', { toUser: to.id, amountCents: R.int(1, 50000), date: R.date() });
        assert.equal(r.status, 201, r.data.error);
        pays.push(r.data.payment.id);
      } else if (act === 6 && bills.length) {
        const id = R.pick(bills);
        const r = await admin.c.del(`/bills/${id}`);
        if (r.status === 200) bills.splice(bills.indexOf(id), 1);
      } else if (act === 7 && pays.length) {
        const id = R.pick(pays);
        const r = await admin.c.del(`/payments/${id}`);
        if (r.status === 200) pays.splice(pays.indexOf(id), 1);
      } else if (act === 8 && bills.length) {
        const id = R.pick(bills);
        const b = (await admin.c.get(`/bills/${id}`)).data.bill;
        const r = await admin.c.put(`/bills/${id}`, { title: b.title + 'x', amountCents: b.amountCents, paidBy: b.paidBy, splitType: 'equal', date: b.date, participants: b.shares.map((s) => ({ userId: s.userId })) });
        assert.ok([200, 400].includes(r.status), r.data.error);
      } else if (act === 9 && live.length > 2 && R.int(0, 5) === 0) {
        // settle someone fully then move them out
        const leaver = R.pick(live.filter((p) => p !== admin));
        const bal = (await leaver.c.get('/balances')).data.me.people;
        for (const p of bal) {
          if (p.balanceCents < 0) await leaver.c.post('/payments', { toUser: p.user.id, amountCents: -p.balanceCents });
          if (p.balanceCents > 0) await live.find((x) => x.id === p.user.id).c.post('/payments', { toUser: leaver.id, amountCents: p.balanceCents });
        }
        const r = await leaver.c.post(`/household/members/${leaver.id}/remove`);
        assert.equal(r.status, 200, r.data.error);
        live = live.filter((p) => p !== leaver);
      }
    } catch (e) { throw new Error(`step ${step} act ${act}: ${e.message}`); }
    // invariants
    const bal = (await admin.c.get('/balances')).data;
    assert.equal(sum(bal.house.map((x) => x.netCents)), 0, `step ${step}: house nets sum to 0`);
    for (const p of live) {
      const me = (await p.c.get('/balances')).data.me;
      const n = bal.house.find((x) => x.user.id === p.id).netCents;
      assert.equal(me.netCents, n, `step ${step}: personal net matches house net`);
    }
    const plan = bal.simplified;
    assert.equal(sum(plan.map((x) => x.amountCents)), sum(bal.house.filter((x) => x.netCents > 0).map((x) => x.netCents)));
    if (step % 50 === 0) {
      for (const p of live) {
        const l = (await p.c.get(`/ledger?as=${p.id}`)).data;
        const me = (await p.c.get('/balances')).data.me;
        assert.equal(l.closingCents, me.netCents, `step ${step}: ledger closing = net for ${p.name}`);
        // bill paid-back never exceeds share and outstanding sums to pair balance
      }
    }
  }
  // paid back consistency for each pair
  for (const id of bills) {
    const b = (await admin.c.get(`/bills/${id}`)).data.bill;
    for (const s of b.shares) assert.ok(s.paidCents >= 0 && s.paidCents <= s.shareCents, `bill ${id} paid within share`);
  }
});
