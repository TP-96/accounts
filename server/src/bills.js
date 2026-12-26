import { q, tx } from './db.js';
import { computeShares, toCents, fmt, ValidationError, isIsoDate } from './money.js';
import { notify, logActivity } from './notify.js';
import { pairwiseBalances } from './balances.js';

const isoDaysFromNow = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

const monthDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export const CATEGORIES = ['rent', 'utilities', 'internet', 'groceries', 'household', 'food', 'transport', 'entertainment', 'other'];

/** Validate raw input and return a normalized bill (cents + shares). */
export async function normalizeBill(householdId, input, { alsoAllow = [] } = {}) {
  const title = String(input.title || '').trim();
  if (!title) throw new ValidationError('Give the bill a name');
  if (title.length > 120) throw new ValidationError('Name is too long');
  const description = String(input.description || '').trim().slice(0, 1000);
  const category = CATEGORIES.includes(input.category) ? input.category : 'other';
  const amountCents = input.amountCents != null ? Number(input.amountCents) : toCents(input.amount);
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new ValidationError('Amount must be more than $0');
  if (amountCents > 100_000_000) throw new ValidationError('Amount is unrealistically large');
  const date = input.date || new Date().toISOString().slice(0, 10);
  if (!isIsoDate(date)) throw new ValidationError('Invalid date');
  // A typo like 2062 or 1926 would otherwise stretch the stats charts across decades.
  const year = Number(date.slice(0, 4));
  const thisYear = new Date().getUTCFullYear();
  if (year < 2000 || year > thisYear + 5) throw new ValidationError(`Check the date: ${date.slice(0, 4)} looks like a typo`);
  // A bill more than a year away is almost always the wrong year (2027 for 2026), and it would sit in the
  // balances and stats as if it were real. Repeating bills make future ones on their own, so nobody needs this.
  if (year <= thisYear + 5 && date > isoDaysFromNow(366)) throw new ValidationError(`That date is more than a year away. Check the year: did you mean ${thisYear}?`);

  // alsoAllow: people who moved out but are already on a bill being edited (see PUT /bills/:id).
  const memberIds = new Set([...(await q.all('SELECT id FROM active_members WHERE household_id = ?', householdId)).map((u) => u.id), ...alsoAllow]);
  const paidBy = Number(input.paidBy);
  if (!memberIds.has(paidBy)) throw new ValidationError('Whoever paid must be in the household');

  if (input.participants != null && !Array.isArray(input.participants)) throw new ValidationError('Pick who this bill is split between');
  const participants = (input.participants || []).map((p) => {
    if (!p || typeof p !== 'object') throw new ValidationError('Pick who this bill is split between');
    return { ...p, userId: Number(p.userId) };
  });
  if (new Set(participants.map((p) => p.userId)).size !== participants.length) throw new ValidationError('Someone is listed twice');
  for (const p of participants) if (!memberIds.has(p.userId)) throw new ValidationError('Everyone on the bill must be in the household');

  const splitType = input.splitType || 'equal';
  const shares = computeShares(splitType, amountCents, participants);
  return { title, description, category, amountCents, paidBy, splitType, date, shares };
}

async function insertShares(t, billId, shares) {
  for (const s of shares) {
    await t.run('INSERT INTO bill_shares (bill_id, user_id, share_cents, percent, units) VALUES (?, ?, ?, ?, ?)', billId, s.userId, s.shareCents, s.percent ?? null, s.units ?? null);
  }
}

export async function createBill(householdId, actorId, bill, { recurringId = null, silent = false, claim = null } = {}) {
  const id = await tx(async (t) => {
    // A repeating bill moves its series on to the next date in the same step as adding the bill: either both
    // happen or neither does, and two servers running at once can't add it twice. Returns null if already claimed.
    if (claim) {
      const mine = await t.get(
        'UPDATE recurring_bills SET next_date = ? WHERE id = ? AND next_date = ? AND active = 1 RETURNING id',
        claim.to, recurringId, claim.from
      );
      if (!mine) return null;
    }
    const r = await t.get(
      `INSERT INTO bills (household_id, title, description, category, amount_cents, paid_by, split_type, date, recurring_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      householdId, bill.title, bill.description, bill.category, bill.amountCents, bill.paidBy, bill.splitType, bill.date, recurringId, actorId
    );
    await insertShares(t, r.id, bill.shares);
    return r.id;
  });
  if (id == null) return null;

  const actor = await q.get('SELECT name FROM users WHERE id = ?', actorId);
  const payer = await q.get('SELECT name FROM users WHERE id = ?', bill.paidBy);
  await logActivity(householdId, actorId, 'bill.created', `${actor.name} added "${bill.title}" (${fmt(bill.amountCents)})`);

  if (!silent) {
    for (const s of bill.shares) {
      if (s.userId === bill.paidBy || s.shareCents === 0) continue;
      await notify([s.userId], {
        type: 'bill',
        // Repeating bills share a name month after month, so say which one this is.
        title: `You owe ${payer.name} ${fmt(s.shareCents)} for ${bill.title}${recurringId ? `, ${monthDay(bill.date)}` : ''}`,
        body: `${actor.name} added "${bill.title}" — ${fmt(bill.amountCents)} total, paid by ${payer.name}.${bill.description ? ` Note: ${bill.description}` : ''}`,
        link: `/bills/${id}`,
        householdId,
      });
    }
    // Someone else said they paid: their balance moved too, so tell them.
    if (bill.paidBy !== actorId) {
      const owed = bill.shares.filter((s) => s.userId !== bill.paidBy).reduce((a, s) => a + s.shareCents, 0);
      await notify([bill.paidBy], {
        type: 'bill',
        title: `${actor.name} added "${bill.title}" as paid by you${recurringId ? `, ${monthDay(bill.date)}` : ''}`,
        body: `${fmt(bill.amountCents)} total${owed ? `, and your roommates owe you ${fmt(owed)} of it` : ''}. If you didn't pay this, ask ${actor.name} to fix it.`,
        link: `/bills/${id}`,
        householdId,
      });
    }
  }
  return id;
}

export async function updateBill(householdId, actorId, billId, bill) {
  const before = await tx(async (t) => {
    // Everyone whose balance this bill touched until now, including anyone about to be taken off it.
    const was = await t.all('SELECT user_id AS id FROM bill_shares WHERE bill_id = ? UNION SELECT paid_by FROM bills WHERE id = ?', billId, billId);
    await t.run(
      `UPDATE bills SET title=?, description=?, category=?, amount_cents=?, paid_by=?, split_type=?, date=?, updated_at=now_iso()
        WHERE id=? AND household_id=?`,
      bill.title, bill.description, bill.category, bill.amountCents, bill.paidBy, bill.splitType, bill.date, billId, householdId
    );
    await t.run('DELETE FROM bill_shares WHERE bill_id = ?', billId);
    await insertShares(t, billId, bill.shares);
    return was.map((w) => w.id);
  });
  const actor = await q.get('SELECT name FROM users WHERE id = ?', actorId);
  await logActivity(householdId, actorId, 'bill.updated', `${actor.name} edited "${bill.title}"`);
  const now = [bill.paidBy, ...bill.shares.map((s) => s.userId)];
  const removed = before.filter((id) => !now.includes(id) && id !== actorId);
  await notify(removed, { type: 'bill', title: `${actor.name} took you off "${bill.title}"`, body: 'This bill no longer counts toward your balance.', link: `/bills/${billId}`, householdId });
  await notify(now.filter((id) => id !== actorId), { type: 'bill', title: `${actor.name} edited "${bill.title}"`, body: 'Your balance may have changed.', link: `/bills/${billId}`, householdId });
}

export async function getBill(householdId, billId) {
  if (!Number.isInteger(billId)) return null;
  const bill = await q.get('SELECT * FROM bills WHERE id = ? AND household_id = ? AND deleted_at IS NULL', billId, householdId);
  if (!bill) return null;
  const shares = await q.all(
    `SELECT s.user_id, s.share_cents, s.percent, s.units, u.name, u.color FROM bill_shares s JOIN users u ON u.id = s.user_id
      WHERE s.bill_id = ? ORDER BY u.id`,
    billId
  );
  const paid = await paidBackCents(householdId, bill, shares);
  return serializeBill(bill, shares.map((s) => ({
    userId: s.user_id,
    name: s.name,
    color: s.color,
    shareCents: s.share_cents,
    percent: s.percent,
    units: s.units,
    paidCents: s.user_id === bill.paid_by ? s.share_cents : paid.get(s.user_id) || 0,
  })));
}

/**
 * How much of each person's share of this bill has been paid back to the payer.
 *
 * A share counts as paid back however the money moved: "I paid" on this bill, "Pay back" on the
 * home page, a payment recorded by hand, or the payer owing them for other bills. So the bill page
 * always agrees with the balances: if you're all square with the payer, every bill they paid for
 * you shows as paid back.
 *
 * Per person: what you still owe the payer overall is spread over the bills they paid for you,
 * newest first, so older bills are the ones marked paid. Payments made with "I paid" on a bill
 * count toward that bill first.
 */
async function paidBackCents(householdId, bill, shares) {
  const net = await pairwiseBalances(householdId);
  const result = new Map();
  for (const s of shares) {
    if (s.user_id === bill.paid_by) continue;
    let owed = net.get(`${s.user_id}|${bill.paid_by}`) || 0;
    if (owed <= 0) {
      result.set(s.user_id, s.share_cents);
      continue;
    }
    const theirs = await q.all(
      `SELECT b.id, s.share_cents FROM bills b JOIN bill_shares s ON s.bill_id = b.id
        WHERE b.household_id = ? AND b.deleted_at IS NULL AND b.paid_by = ? AND s.user_id = ?
        ORDER BY b.date DESC, b.id DESC`,
      householdId, bill.paid_by, s.user_id
    );
    const linked = await q.all(
      `SELECT bill_id, SUM(amount_cents)::int AS paid FROM payments
        WHERE household_id = ? AND from_user = ? AND bill_id IS NOT NULL AND deleted_at IS NULL GROUP BY bill_id`,
      householdId, s.user_id
    );
    const linkedMap = new Map(linked.map((l) => [l.bill_id, l.paid]));
    let mine = 0;
    for (const b of theirs) {
      const open = Math.max(0, b.share_cents - (linkedMap.get(b.id) || 0));
      const due = Math.min(open, owed);
      owed -= due;
      if (b.id === bill.id) {
        mine = due;
        break;
      }
    }
    result.set(s.user_id, s.share_cents - mine);
  }
  return result;
}

export function serializeBill(b, shares) {
  return {
    id: b.id,
    title: b.title,
    description: b.description,
    category: b.category,
    amountCents: b.amount_cents,
    paidBy: b.paid_by,
    splitType: b.split_type,
    date: b.date,
    recurringId: b.recurring_id,
    createdBy: b.created_by,
    createdAt: b.created_at,
    updatedAt: b.updated_at,
    shares,
  };
}

/** People on this bill (payer or sharer) who have since moved out of the house. */
export async function formerOnBill(householdId, bill) {
  const ids = [...new Set([bill.paidBy, ...bill.shares.map((s) => s.userId)])];
  const active = new Set((await q.all('SELECT id FROM active_members WHERE household_id = ?', householdId)).map((u) => u.id));
  return ids.filter((id) => !active.has(id));
}
