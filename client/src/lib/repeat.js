// Repeating bills, worked out on the phone the same way the server does it (server/src/recurring.js).

/** Same rule as the server: monthly keeps the day of the month, using the last day in shorter months. */
function nextDate(iso, frequency, anchorDay) {
  const [y, m, d] = iso.split('-').map(Number);
  if (frequency === 'weekly') return new Date(Date.UTC(y, m - 1, d + 7)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(anchorDay, last))).toISOString().slice(0, 10);
}

/** A repeating bill dated in the past also adds the ones it has already missed, right away. List them. */
export function missedRepeats(date, frequency, todayIso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !['weekly', 'monthly'].includes(frequency)) return [];
  const out = [];
  let d = nextDate(date, frequency, Number(date.slice(8, 10)));
  while (d <= todayIso && out.length < 60) {
    out.push(d);
    d = nextDate(d, frequency, Number(date.slice(8, 10)));
  }
  return out;
}
