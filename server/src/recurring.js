import { q } from './db.js';
import { normalizeBill, createBill } from './bills.js';
import { ValidationError } from './money.js';
import { notify } from './notify.js';

/** Next occurrence; monthly clamps to the last day (Jan 31 -> Feb 28 -> Mar 31 keeps original day via template). */
export function advanceDate(isoDate, frequency, anchorDay = null) {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (frequency === 'weekly') {
    const dt = new Date(Date.UTC(y, m - 1, d + 7));
    return dt.toISOString().slice(0, 10);
  }
  const day = anchorDay || d;
  const nextMonth = new Date(Date.UTC(y, m, 1)); // first of next month
  const lastDay = new Date(Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 0)).getUTCDate();
  nextMonth.setUTCDate(Math.min(day, lastDay));
  return nextMonth.toISOString().slice(0, 10);
}

/**
 * Today in Canada's westernmost time zone. UTC is already on tomorrow by mid-afternoon or evening here, which added
 * bills the day before they were due. This way a bill never shows up early anywhere in the country.
 */
export const todayInCanada = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/**
 * Create any recurring bills that have come due (catches up if nothing ran for a while).
 * Each occurrence is claimed with a compare-and-set on next_date in the same transaction that adds the
 * bill (see createBill), so two servers can never create it twice, and a failed one is tried again later.
 */
export async function runRecurring(today = todayInCanada()) {
  const due = await q.all('SELECT * FROM recurring_bills WHERE active = 1 AND next_date <= ?', today);
  let created = 0;
  for (const r of due) {
    const template = JSON.parse(r.template);
    // Older series didn't save their day of the month: take it from the first bill they made, not from
    // next_date, which has already been clamped (Jan 31 -> Feb 28 would otherwise stick at the 28th).
    const firstBill = template.anchorDay ? null : await q.get('SELECT MIN(date) AS d FROM bills WHERE recurring_id = ?', r.id);
    const anchorDay = template.anchorDay || Number((firstBill?.d || r.next_date).slice(8, 10));
    let current = r.next_date;
    let guard = 0;
    while (current <= today && guard++ < 60) {
      const next = advanceDate(current, r.frequency, anchorDay);
      try {
        const bill = await normalizeBill(r.household_id, { ...template, date: current });
        const id = await createBill(r.household_id, r.created_by, bill, { recurringId: r.id, claim: { from: current, to: next } });
        if (id == null) break; // another instance got there first
        created++;
      } catch (err) {
        // Only a bill that can't be made is a reason to stop. A database hiccup isn't: leave it for the next run.
        if (!(err instanceof ValidationError)) {
          console.error(`[recurring] series ${r.id} failed, will try again:`, err.message);
          break;
        }
        // A member left or the template is now invalid: stop the series and tell the creator.
        const stopped = await q.get('UPDATE recurring_bills SET active = 0 WHERE id = ? AND active = 1 RETURNING id', r.id);
        if (!stopped) break;
        await notify([r.created_by], {
          type: 'bill',
          title: `Recurring bill "${template.title}" was paused`,
          body: `It couldn't be created: ${err.message}. Re-add it with the current roommates.`,
          link: '/bills',
          householdId: r.household_id,
        });
        break;
      }
      current = next;
    }
    if (!template.anchorDay) {
      template.anchorDay = anchorDay;
      await q.run('UPDATE recurring_bills SET template = ? WHERE id = ?', JSON.stringify(template), r.id);
    }
  }
  if (created && process.env.NODE_ENV !== 'test') console.log(`[recurring] created ${created} bill(s)`);
  return created;
}

let lastRun = 0;
/** Cheap to call on every request: actually runs at most every 10 minutes per server instance. */
export async function runRecurringThrottled() {
  if (Date.now() - lastRun < 10 * 60 * 1000) return;
  lastRun = Date.now();
  try {
    await runRecurring();
  } catch (err) {
    console.error('[recurring] failed', err);
  }
}
