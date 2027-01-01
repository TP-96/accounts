let currency = 'CAD';
export const setCurrency = (c) => {
  currency = c || 'CAD';
};

export function money(cents, { signed = false } = {}) {
  const s = new Intl.NumberFormat('en-CA', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(Math.abs(cents) / 100);
  if (!signed || cents === 0) return s;
  return cents > 0 ? `+${s}` : `−${s}`;
}

export function shortDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  return dt.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The same date in two parts, for narrow date columns. The year is null for dates in the current year, as in shortDate. */
export function dayAndYear(iso) {
  if (!iso) return { day: '', year: null };
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const day = new Date(y, m - 1, d).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  return { day, year: y === new Date().getFullYear() ? null : String(y) };
}

export function timeAgo(ts) {
  if (!ts) return '';
  // Server sends ISO strings ("2026-10-26T22:05:00.000Z"); older SQLite rows were "2026-10-26 22:05:00".
  const t = Date.parse(ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`);
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  // The phone's own calendar day, not UTC's (an evening comment in Toronto is already tomorrow in UTC).
  const d = new Date(t);
  return shortDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
}

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const CATEGORY_LABELS = {
  rent: 'Rent',
  utilities: 'Utilities',
  internet: 'Internet',
  groceries: 'Groceries',
  household: 'Household',
  food: 'Food & takeout',
  transport: 'Transport',
  entertainment: 'Fun',
  other: 'Other',
};

export const METHOD_LABELS = { etransfer: 'e-Transfer', cash: 'Cash', cheque: 'Cheque', bankdraft: 'Bank draft', card: 'Card', paypal: 'PayPal', other: 'Other' };

/**
 * Clean up a typed amount. Quebec-style "12,50" means $12.50 (not $1,250), and so do "1 234,56" and "1.234,56";
 * "1,250" (three digits after the comma) is still one thousand two hundred fifty.
 */
export function amountText(str) {
  let s = String(str).replace(/[$\s ]/g, '');
  if (/^-?\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  return s.replace(/,/g, '');
}

/** Parse a dollar string to cents, or null if invalid. */
export function parseCents(str) {
  if (str === '' || str == null) return null;
  const n = Number(amountText(str));
  if (!Number.isFinite(n)) return null;
  // Trim float drift first: 1.005 * 100 is 100.49999999999999, which would round down to 100.
  return Math.round(Number((n * 100).toPrecision(12)));
}
