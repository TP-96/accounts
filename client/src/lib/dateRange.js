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

const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

/** Ready-made ranges for the ledger, so nobody has to type dates. `todayIso` is YYYY-MM-DD. */
export const PRESETS = [
  ['all', 'All dates'],
  ['month', 'This month'],
  ['last-month', 'Last month'],
  ['3-months', 'Last 3 months'],
  ['year', 'This year'],
];

export function presetRange(key, todayIso) {
  const [y, m] = todayIso.split('-').map(Number);
  // Ranges that include this month run to its last day (or the year's), not today: rent added early for the
  // 28th is already in the balances, so it belongs in "This month" too, or the total wouldn't match Home.
  const endOfMonth = iso(y, m, 0);
  if (key === 'month') return { from: iso(y, m - 1, 1), to: endOfMonth };
  if (key === 'last-month') return { from: iso(y, m - 2, 1), to: iso(y, m - 1, 0) };
  if (key === '3-months') return { from: iso(y, m - 3, 1), to: endOfMonth }; // this month and the two before
  if (key === 'year') return { from: iso(y, 0, 1), to: iso(y, 12, 0) };
  return { from: '', to: '' };
}

/** Which preset a range matches, or 'custom'. */
export function whichPreset(from, to, todayIso) {
  for (const [key] of PRESETS) {
    const r = presetRange(key, todayIso);
    if (r.from === (from || '') && r.to === (to || '')) return key;
  }
  return 'custom';
}

const longLabel = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', { month: 'long', day: 'numeric', year: 'numeric' });
};

/** "November 1, 2026 to November 28, 2026", with the month spelled out so nobody mixes up day and month. */
export function rangeLabel(from, to) {
  if (from && to) return from === to ? `Only ${longLabel(from)}` : `${longLabel(from)} to ${longLabel(to)}`;
  if (from) return `From ${longLabel(from)} on`;
  if (to) return `Up to ${longLabel(to)}`;
  return 'Every bill and payment, from the start';
}
