// Helpers for the ledger's start/end date filter. Dates are plain YYYY-MM-DD strings.

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Keep a date from the URL only if it is a real calendar day. */
export function cleanDate(s) {
  if (typeof s !== 'string' || !ISO.test(s)) return '';
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? s : '';
}

/** Start and end from the URL, swapped if someone typed them backwards. */
export function readRange(params) {
  let from = cleanDate(params.get('from'));
  let to = cleanDate(params.get('to'));
  if (from && to && from > to) [from, to] = [to, from];
  return { from, to };
}

/** The /ledger request for a viewer, an optional roommate and an optional date range. */
export function ledgerPath({ as, withId = null, from = '', to = '' }) {
  const q = new URLSearchParams({ as: String(as) });
  if (withId) q.set('with', String(withId));
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  return `/ledger?${q}`;
}

const label = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
};

/** The day before an ISO date, for "Balance before Oct 1" style labels. */
export function dayBefore(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** The empty-state sentence for a range with nothing in it. */
export function emptyRangeText(from, to) {
  if (from && to) return from === to ? `No bills or payments on ${label(from)}.` : `No bills or payments between ${label(from)} and ${label(to)}.`;
  if (from) return `No bills or payments since ${label(from)}.`;
  if (to) return `No bills or payments up to ${label(to)}.`;
  return 'No bills or payments yet.';
}
