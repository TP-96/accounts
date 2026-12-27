// All money is integer cents. Splits always sum exactly to the bill total.

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/**
 * Dollars to whole cents without float drift: 1.005 * 100 is 100.49999999999999 in floating point,
 * so trim to 12 significant digits before rounding (gives 101, not 100).
 */
/** A real calendar day written as YYYY-MM-DD (so 2026-02-30 and 2026-13-01 are refused). */
export function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const dollarsToCents = (n) => Math.round(Number((n * 100).toPrecision(12)));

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

/** Parse "12.34" / 12.34 into 1234 cents. */
export function toCents(value) {
  const n = typeof value === 'string' ? Number(amountText(value)) : Number(value);
  if (!Number.isFinite(n)) throw new ValidationError('Amount must be a number');
  return dollarsToCents(n);
}

/** A percent or share count, allowing a decimal comma ("33,3"). Blank is not zero: it's refused. */
const decimal = (v) => (typeof v === 'string' ? (v.trim() ? Number(v.trim().replace(',', '.')) : NaN) : Number(v));

/** Equal split; leftover cents go to the first participants (deterministic). */
export function splitEqual(totalCents, userIds) {
  if (!userIds.length) throw new ValidationError('Pick at least one person for this bill');
  const n = userIds.length;
  const base = Math.floor(totalCents / n);
  let remainder = totalCents - base * n;
  return userIds.map((userId) => {
    const extra = remainder > 0 ? 1 : 0;
    remainder -= extra;
    return { userId, shareCents: base + extra, percent: null };
  });
}

/** Exact amounts; must add up to the total. */
export function splitExact(totalCents, entries) {
  if (!entries.length) throw new ValidationError('Pick at least one person for this bill');
  const shares = entries.map((e) => ({ userId: e.userId, shareCents: toCents(e.amount), percent: null }));
  if (shares.some((s) => s.shareCents < 0)) throw new ValidationError('Amounts cannot be negative');
  const sum = shares.reduce((a, s) => a + s.shareCents, 0);
  if (sum !== totalCents) {
    throw new ValidationError(
      `Amounts add up to ${fmt(sum)} but the bill is ${fmt(totalCents)} (off by ${fmt(Math.abs(totalCents - sum))})`
    );
  }
  return shares;
}

/** Percentages; must total 100. Uses largest-remainder rounding so cents sum exactly. */
export function splitPercent(totalCents, entries) {
  if (!entries.length) throw new ValidationError('Pick at least one person for this bill');
  const pcts = entries.map((e) => decimal(e.percent));
  if (pcts.some((p) => !Number.isFinite(p) || p < 0)) throw new ValidationError('Percentages must be positive numbers');
  const total = pcts.reduce((a, b) => a + b, 0);
  if (Math.abs(total - 100) > 0.001) throw new ValidationError(`Percentages add up to ${round3(total)}%, not 100%`);

  // Scale by the actual total (not 100), so 33.333 + 33.333 + 33.334 or a tiny rounding slip still splits the whole bill.
  const raw = entries.map((e, i) => {
    const exact = (totalCents * pcts[i]) / total;
    return { userId: e.userId, percent: pcts[i], floor: Math.floor(exact), frac: exact - Math.floor(exact), i };
  });
  let remainder = totalCents - raw.reduce((a, r) => a + r.floor, 0);
  [...raw]
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
    .forEach((r) => {
      if (remainder > 0) {
        r.floor += 1;
        remainder -= 1;
      }
    });
  return raw.map((r) => ({ userId: r.userId, shareCents: r.floor, percent: r.percent }));
}

/**
 * Shares: each person gets a number of "shares" (e.g. 2 for a couple, 1 for everyone else).
 * Largest-remainder rounding so the cents always add up to the total.
 */
export function splitShares(totalCents, entries) {
  if (!entries.length) throw new ValidationError('Pick at least one person for this bill');
  const units = entries.map((e) => decimal(e.shares));
  if (units.some((u) => !Number.isFinite(u) || u < 0)) throw new ValidationError('Shares must be zero or more');
  if (units.some((u) => u > 1000)) throw new ValidationError('That is a lot of shares — use a smaller number');
  const sum = units.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new ValidationError('Give at least one person a share');
  const raw = entries.map((e, i) => {
    const exact = (totalCents * units[i]) / sum;
    return { userId: e.userId, units: units[i], floor: Math.floor(exact), frac: exact - Math.floor(exact), i };
  });
  let remainder = totalCents - raw.reduce((a, r) => a + r.floor, 0);
  [...raw]
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
    .forEach((r) => {
      if (remainder > 0) {
        r.floor += 1;
        remainder -= 1;
      }
    });
  return raw.map((r) => ({ userId: r.userId, shareCents: r.floor, percent: null, units: r.units }));
}

export function computeShares(splitType, totalCents, participants) {
  switch (splitType) {
    case 'equal':
      return splitEqual(totalCents, participants.map((p) => p.userId));
    case 'exact':
      return splitExact(totalCents, participants);
    case 'percent':
      return splitPercent(totalCents, participants);
    case 'shares':
      return splitShares(totalCents, participants);
    default:
      throw new ValidationError('Unknown split type');
  }
}

export function fmt(cents, currency = 'CAD') {
  return new Intl.NumberFormat('en-CA', { style: 'currency', currency }).format(cents / 100);
}

const round3 = (n) => Math.round(n * 1000) / 1000; // fine enough that a total we refuse never reads as 100
