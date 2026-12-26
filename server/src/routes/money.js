import { Router } from 'express';
import { q, tx } from '../db.js';
import { requireHousehold } from '../auth.js';
import { normalizeBill, createBill, updateBill, getBill, serializeBill, CATEGORIES, formerOnBill } from '../bills.js';
import { toCents, fmt, ValidationError, isIsoDate } from '../money.js';
import { notify, logActivity } from '../notify.js';
import { balancesFor, householdNets, simplifyDebts, ledgerFor, ledgerRange } from '../balances.js';
import { advanceDate, runRecurring, runRecurringThrottled } from '../recurring.js';
import { isAdmin } from './account.js';

const r = Router();
r.use(requireHousehold);

const hid = (req) => req.user.household_id;
const isMember = async (householdId, userId) =>
  Number.isInteger(userId) && !!(await q.get('SELECT 1 AS ok FROM active_members WHERE id = ? AND household_id = ?', userId, householdId));
const nameOf = async (id) => (await q.get('SELECT name FROM users WHERE id = ?', id))?.name || 'Someone';
const todayIso = () => new Date().toISOString().slice(0, 10);

/* ---------------- Bills ---------------- */

r.get('/bills', async (req, res) => {
  const search = String(req.query.search || '');
  const category = String(req.query.category || '');
  const mine = !!req.query.mine;
  const like = `%${search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const rows = await q.all(
    `SELECT * FROM bills WHERE household_id = ? AND deleted_at IS NULL
       AND (?::text = '' OR title ILIKE ? OR description ILIKE ?)
       AND (?::text = '' OR category = ?)
     ORDER BY date DESC, id DESC LIMIT 501`,
    hid(req), search, like, like, category, category
  );
  // Only the newest 500 come back; say so, so the list doesn't look like older bills vanished.
  const more = rows.length > 500;
  if (more) rows.pop();
  const shares = rows.length
    ? await q.all('SELECT * FROM bill_shares WHERE bill_id = ANY(?::int[])', rows.map((b) => b.id))
    : [];
  const byBill = new Map();
  for (const s of shares) {
    if (!byBill.has(s.bill_id)) byBill.set(s.bill_id, []);
    byBill.get(s.bill_id).push({ userId: s.user_id, shareCents: s.share_cents, percent: s.percent, units: s.units });
  }
  for (const list of byBill.values()) list.sort((a, b) => a.userId - b.userId);
  let bills = rows.map((b) => serializeBill(b, byBill.get(b.id) || []));
  if (mine) bills = bills.filter((b) => b.paidBy === req.user.id || b.shares.some((s) => s.userId === req.user.id));
  res.json({ bills, categories: CATEGORIES, more });
});

r.get('/bills/:id', async (req, res) => {
  const bill = await getBill(hid(req), Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  res.json({ bill });
});

r.post('/bills', async (req, res) => {
  const bill = await normalizeBill(hid(req), req.body);
  const id = await createBill(hid(req), req.user.id, bill);

  if (['weekly', 'monthly'].includes(req.body.repeat)) {
    // anchorDay: a bill on the 31st repeats on the last day of shorter months, then goes back to the 31st.
    const template = { ...req.body, date: undefined, repeat: undefined, catchUp: undefined, amountCents: bill.amountCents, anchorDay: Number(bill.date.slice(8, 10)) };
    const rec = await q.get(
      'INSERT INTO recurring_bills (household_id, template, frequency, next_date, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id',
      hid(req), JSON.stringify(template), req.body.repeat, advanceDate(bill.date, req.body.repeat), req.user.id
    );
    await q.run('UPDATE bills SET recurring_id = ? WHERE id = ?', rec.id, id);
    // Dated in the past? The app's form lists the ones already due and asks for them now (catchUp), rather
    // than leaving them to the background run, which showed "next on Oct 1" in November for up to 10 minutes.
    // The app sends the phone's own date, so exactly the ones the form listed are added.
    const near = (d) => isIsoDate(d) && Math.abs(Date.parse(d) - Date.parse(todayIso())) <= 86400000;
    const upTo = near(req.body.catchUp) ? req.body.catchUp : todayIso();
    if (req.body.catchUp && advanceDate(bill.date, req.body.repeat) <= upTo) await runRecurring(upTo);
  }
  res.status(201).json({ bill: await getBill(hid(req), id) });
});

/** Only the person who added a bill, or a house admin, may edit, delete or restore it. Sends a 403 and returns true otherwise. */
export async function notCreator(req, res, createdBy, verb) {
  if (createdBy === req.user.id) return false;
  if (await isAdmin(req.user.household_id, req.user.id)) return false;
  const who = await q.get('SELECT name FROM users WHERE id = ?', createdBy);
  // Whoever added it has moved out (or deleted their account), so only an admin is left to ask.
  if (!(await isMember(req.user.household_id, createdBy)))
    res.status(403).json({ error: `${who?.name || 'The person who added this bill'} added it and has since moved out, so only a house admin can ${verb} it now. Leave a comment on the bill to ask for a change.` });
  else res.status(403).json({ error: `Only ${who?.name || 'the person who added this bill'} (who added it) or a house admin can ${verb} it. Leave a comment on the bill to ask for a change.` });
  return true;
}

r.put('/bills/:id', async (req, res) => {
  const id = Number(req.params.id);
  const bill = await getBill(hid(req), id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (await notCreator(req, res, bill.createdBy, 'edit')) return;
  // Someone on this bill has moved out. They left settled up, so the money on it can't change any more,
  // but fixing the name, note, category or date is still fine.
  const gone = await formerOnBill(hid(req), bill);
  const next = await normalizeBill(hid(req), req.body, { alsoAllow: gone });
  if (gone.length) {
    const key = (shares) => shares.filter((s) => s.shareCents > 0).map((s) => `${s.userId}:${s.shareCents}`).sort().join(',');
    const samePeople = (a, b) => a.map((s) => s.userId).sort().join(',') === b.map((s) => s.userId).sort().join(',');
    const unchanged = next.amountCents === bill.amountCents && next.paidBy === bill.paidBy;
    if (unchanged && (key(next.shares) === key(bill.shares) || (next.splitType === 'equal' && bill.splitType === 'equal' && samePeople(next.shares, bill.shares)))) {
      // Same bill, same people: keep the shares exactly as they were (an equal split can shift a cent with the order).
      next.splitType = bill.splitType;
      next.shares = bill.shares.map((s) => ({ userId: s.userId, shareCents: s.shareCents, percent: s.percent, units: s.units }));
    } else {
      const names = (await q.all('SELECT name FROM users WHERE id = ANY(?::int[]) ORDER BY id', gone)).map((u) => u.name).join(' and ');
      throw new ValidationError(`${names} moved out after settling up, so the amount and who owes what on this bill can't change. You can still change its name, note, category or date.`);
    }
  }
  await updateBill(hid(req), req.user.id, id, next);
  // "Use these changes for future bills too": rent went up, the internet plan changed, someone new shares it.
  let futureUpdated = false;
  if (req.body.alsoFuture && bill.recurringId) {
    const rec = await q.get('SELECT * FROM recurring_bills WHERE id = ? AND household_id = ? AND active = 1', bill.recurringId, hid(req));
    if (rec) {
      const old = JSON.parse(rec.template);
      const template = { ...req.body, date: undefined, repeat: undefined, alsoFuture: undefined, amount: undefined, amountCents: next.amountCents, anchorDay: old.anchorDay };
      await q.run('UPDATE recurring_bills SET template = ? WHERE id = ?', JSON.stringify(template), rec.id);
      futureUpdated = true;
    }
  }
  res.json({ bill: await getBill(hid(req), id), futureUpdated });
});

r.delete('/bills/:id', async (req, res) => {
  const bill = await getBill(hid(req), Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (await notCreator(req, res, bill.createdBy, 'delete')) return;
  const gone = await formerOnBill(hid(req), bill);
  if (gone.length) {
    const names = (await q.all('SELECT name FROM users WHERE id = ANY(?::int[]) ORDER BY id', gone)).map((u) => u.name).join(' and ');
    throw new ValidationError(`${names} moved out after settling up, so this bill can't be deleted: it would change what they owed. If it was wrong, record a payment to even things out instead.`);
  }
  await tx(async (t) => {
    await t.run('UPDATE bills SET deleted_at = now_iso() WHERE id = ?', bill.id);
    // Payments made specifically for this bill stay as plain payments, so money already sent isn't lost.
    await t.run('UPDATE payments SET bill_id = NULL WHERE bill_id = ?', bill.id);
  });
  await logActivity(hid(req), req.user.id, 'bill.deleted', `${req.user.name} deleted "${bill.title}" (${fmt(bill.amountCents)})`);
  await notify([bill.paidBy, ...bill.shares.map((s) => s.userId)].filter((u) => u !== req.user.id), {
    type: 'bill',
    title: `${req.user.name} deleted "${bill.title}"`,
    body: `The ${fmt(bill.amountCents)} bill no longer counts toward balances.`,
    link: '/bills',
    householdId: hid(req),
  });
  res.json({ ok: true });
});

/** "I paid my share" — records a payment to the bill's payer for whatever is still outstanding. */
r.post('/bills/:id/pay-share', async (req, res) => {
  const bill = await getBill(hid(req), Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  const userId = req.user.id; // you can only mark your own share as paid
  const share = bill.shares.find((s) => s.userId === userId);
  if (!share) throw new ValidationError('That person is not on this bill');
  if (userId === bill.paidBy) throw new ValidationError('The payer already covered their own share');
  const outstanding = share.shareCents - share.paidCents;
  if (outstanding <= 0) throw new ValidationError('This share is already paid');
  const payment = await recordPayment(req, {
    fromUser: userId,
    toUser: bill.paidBy,
    amountCents: outstanding,
    note: `Share of ${bill.title}`,
    method: req.body.method,
    billId: bill.id,
    date: req.body.date || todayIso(), // the app sends the phone's own date, so evening payments aren't dated tomorrow
  });
  res.status(201).json({ payment, bill: await getBill(hid(req), bill.id) });
});

/* ---------------- Recurring ---------------- */

r.get('/recurring', async (req, res) => {
  const rows = await q.all('SELECT * FROM recurring_bills WHERE household_id = ? AND active = 1 ORDER BY next_date', hid(req));
  res.json({ recurring: rows.map((x) => ({ id: x.id, frequency: x.frequency, nextDate: x.next_date, createdBy: x.created_by, template: JSON.parse(x.template) })) });
});

r.delete('/recurring/:id', async (req, res) => {
  const id = Number(req.params.id);
  const rec = Number.isInteger(id) && (await q.get('SELECT * FROM recurring_bills WHERE id = ? AND household_id = ? AND active = 1', id, hid(req)));
  if (!rec) return res.status(404).json({ error: 'That repeating bill is not running' });
  // Same rule as editing a bill: whoever set it up, or a house admin.
  if (rec.created_by !== req.user.id && !(await isAdmin(hid(req), req.user.id))) {
    const who = await nameOf(rec.created_by);
    return res.status(403).json({ error: `Only ${who} (who set it up) or a house admin can stop this repeating bill.` });
  }
  await q.run('UPDATE recurring_bills SET active = 0 WHERE id = ?', rec.id);
  res.json({ ok: true });
});

/* ---------------- Payments ---------------- */

const METHODS = ['etransfer', 'cash', 'cheque', 'bankdraft', 'card', 'paypal', 'other'];

async function recordPayment(req, p) {
  const h = hid(req);
  if (!(await isMember(h, p.fromUser)) || !(await isMember(h, p.toUser))) throw new ValidationError('Both people must be in the household');
  if (p.fromUser === p.toUser) throw new ValidationError('Pick two different people');
  if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) throw new ValidationError('Amount must be more than $0');
  if (p.amountCents > 100_000_000) throw new ValidationError('Amount is unrealistically large');
  const method = METHODS.includes(p.method) ? p.method : 'other';
  if (p.date && !isIsoDate(p.date)) throw new ValidationError('Invalid date');
  if (p.date && (Number(p.date.slice(0, 4)) < 2000 || Number(p.date.slice(0, 4)) > new Date().getUTCFullYear() + 5)) throw new ValidationError(`Check the date: ${p.date.slice(0, 4)} looks like a typo`);
  // Payments are for money already sent. A day of slack covers time zones (the phone's date can be ahead of UTC's).
  if (p.date && p.date > new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10))
    throw new ValidationError("That date hasn't happened yet. Record a payment once you've sent the money.");
  const date = p.date || todayIso();
  const row = await q.get(
    `INSERT INTO payments (household_id, from_user, to_user, amount_cents, note, method, bill_id, date, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    h, p.fromUser, p.toUser, p.amountCents, String(p.note || '').slice(0, 200), method, p.billId || null, date, req.user.id
  );
  const from = await nameOf(p.fromUser);
  const to = await nameOf(p.toUser);
  await logActivity(h, req.user.id, 'payment.created', `${from} paid ${to} ${fmt(p.amountCents)}${p.note ? ` — ${p.note}` : ''}`);
  await notify([p.fromUser, p.toUser].filter((u) => u !== req.user.id), {
    type: 'payment',
    title: `${from} paid ${to} ${fmt(p.amountCents)}`,
    body: `${p.note ? `${p.note}. ` : ''}Recorded by ${req.user.name}. Balances have been updated.`,
    link: '/ledger',
    householdId: hid(req),
  });
  return { id: row.id };
}

r.get('/payments', async (req, res) => {
  const rows = await q.all(
    'SELECT * FROM payments WHERE household_id = ? AND deleted_at IS NULL ORDER BY date DESC, id DESC LIMIT 500',
    hid(req)
  );
  res.json({
    payments: rows.map((p) => ({
      id: p.id, fromUser: p.from_user, toUser: p.to_user, amountCents: p.amount_cents, note: p.note,
      method: p.method, billId: p.bill_id, date: p.date, createdBy: p.created_by, createdAt: p.created_at,
    })),
  });
});

r.post('/payments', async (req, res) => {
  const payment = await recordPayment(req, {
    fromUser: req.user.id, // the payer is always whoever is signed in; they only choose who they paid
    toUser: Number(req.body.toUser),
    amountCents: req.body.amountCents != null ? Number(req.body.amountCents) : toCents(req.body.amount),
    note: req.body.note,
    method: req.body.method,
    date: req.body.date,
  });
  res.status(201).json({ payment });
});

r.delete('/payments/:id', async (req, res) => {
  const id = Number(req.params.id);
  const p = Number.isInteger(id) && (await q.get('SELECT * FROM payments WHERE id = ? AND household_id = ? AND deleted_at IS NULL', id, hid(req)));
  if (!p) return res.status(404).json({ error: 'Payment not found' });
  // Whoever recorded it, the two people it's between, or a house admin may remove it.
  const involved = [p.created_by, p.from_user, p.to_user].includes(req.user.id);
  if (!involved && !(await isAdmin(hid(req), req.user.id))) {
    return res.status(403).json({ error: 'Only the two people in this payment, whoever recorded it, or a house admin can remove it.' });
  }
  if (!(await isMember(hid(req), p.from_user)) || !(await isMember(hid(req), p.to_user))) {
    const gone = (await isMember(hid(req), p.from_user)) ? p.to_user : p.from_user;
    throw new ValidationError(`${await nameOf(gone)} moved out after settling up, so this payment can't be removed: it would change what they owed.`);
  }
  await q.run('UPDATE payments SET deleted_at = now_iso() WHERE id = ?', p.id);
  const from = await nameOf(p.from_user);
  const to = await nameOf(p.to_user);
  await logActivity(hid(req), req.user.id, 'payment.deleted', `${req.user.name} removed a ${fmt(p.amount_cents)} payment from ${from} to ${to}`);
  await notify([p.from_user, p.to_user].filter((u) => u !== req.user.id), {
    type: 'payment',
    title: `A ${fmt(p.amount_cents)} payment was removed`,
    body: `${req.user.name} removed the payment from ${from} to ${to}. Balances were recalculated.`,
    link: '/ledger',
    householdId: hid(req),
  });
  res.json({ ok: true });
});

/* ---------------- Balances, ledger, nudges ---------------- */

r.get('/balances', async (req, res) => {
  await runRecurringThrottled(); // makes sure due repeating bills exist even between cron runs
  res.json({
    me: await balancesFor(hid(req), req.user.id),
    house: await householdNets(hid(req)),
    simplified: await simplifyDebts(hid(req)),
  });
});

r.get('/ledger', async (req, res) => {
  const perspective = req.query.as ? Number(req.query.as) : req.user.id;
  if (!(await isMember(hid(req), perspective))) return res.status(404).json({ error: 'Not a household member' });
  const withId = req.query.with ? Number(req.query.with) : null;
  // Someone who moved out still has a ledger with you, so only check that it's a real person from this house.
  if (withId != null && !(await q.get('SELECT 1 AS ok FROM household_members WHERE user_id = ? AND household_id = ?', Number.isInteger(withId) ? withId : 0, hid(req))))
    return res.status(404).json({ error: 'Not a household member' });
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  if ((from && !isIsoDate(from)) || (to && !isIsoDate(to))) throw new ValidationError('Dates must look like 2026-10-01');
  if (from && to && from > to) throw new ValidationError('The start date must be on or before the end date');
  res.json({ ...ledgerRange(await ledgerFor(hid(req), perspective, withId), from, to), from, to });
});

r.post('/nudge', async (req, res) => {
  const target = Number(req.body.userId);
  if (!(await isMember(hid(req), target)) || target === req.user.id) throw new ValidationError('Pick a roommate');
  const bal = (await balancesFor(hid(req), req.user.id)).people.find((p) => p.user.id === target);
  if (!bal || bal.balanceCents <= 0) throw new ValidationError("They don't owe you anything right now");
  // One reminder a day is plenty: tapping "Remind" five times shouldn't send five alerts (and emails).
  const recent = await q.get(
    `SELECT 1 AS ok FROM notifications WHERE user_id = ? AND household_id = ? AND type = 'reminder' AND from_user = ?
        AND created_at >= to_char((now() - interval '20 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    target, hid(req), req.user.id
  );
  if (recent) return res.status(429).json({ error: `You already reminded ${bal.user.name} today. Give them a day to pay you back.` });
  await notify([target], {
    type: 'reminder',
    title: `Reminder: you owe ${req.user.name} ${fmt(bal.balanceCents)}`,
    body: `${req.user.name} sent a friendly nudge. Record the payment in Hearth once you've paid.`,
    link: '/settle',
    householdId: hid(req),
    fromUser: req.user.id,
  });
  res.json({ ok: true });
});

r.get('/activity', async (req, res) => {
  const rows = await q.all(
    `SELECT a.*, u.name, u.color FROM activity a JOIN users u ON u.id = a.user_id
      WHERE a.household_id = ? ORDER BY a.id DESC LIMIT 50`,
    hid(req)
  );
  res.json({ activity: rows.map((a) => ({ id: a.id, action: a.action, summary: a.summary, createdAt: a.created_at, user: { id: a.user_id, name: a.name, color: a.color } })) });
});

export default r;
