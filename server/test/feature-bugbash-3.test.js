// Bug bash, round 3: repeating bills on the 31st, and the Excel export with awkward names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { house, q } from './harness.js';

const { runRecurring } = await import('../src/recurring.js');
const datesOf = async (p, title) => (await p.c.get('/bills')).data.bills.filter((b) => b.title === title).map((b) => b.date).sort();

test('bugbash 3: a monthly bill on the 31st goes back to the 31st after February', async () => {
  const { people } = await house(2);
  const all = people.map((p) => ({ userId: p.id }));
  await people[0].c.post('/bills', { title: 'rent31', amountCents: 1000, paidBy: people[0].id, participants: all, date: '2026-01-31', repeat: 'monthly' });
  await runRecurring('2026-05-31');
  assert.deepEqual(await datesOf(people[0], 'rent31'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
});

test('bugbash 3: a series saved before the fix finds its day from its first bill', async () => {
  const { people } = await house(2);
  const all = people.map((p) => ({ userId: p.id }));
  const r = await people[0].c.post('/bills', { title: 'old30', amountCents: 1000, paidBy: people[0].id, participants: all, date: '2026-01-30', repeat: 'monthly' });
  // What an older series looks like: no anchorDay, next_date already clamped to Feb 28.
  const rec = await q.get('SELECT * FROM recurring_bills WHERE id = ?', r.data.bill.recurringId);
  const t = JSON.parse(rec.template);
  delete t.anchorDay;
  await q.run('UPDATE recurring_bills SET template = ? WHERE id = ?', JSON.stringify(t), rec.id);
  await runRecurring('2026-03-30');
  assert.deepEqual(await datesOf(people[0], 'old30'), ['2026-01-30', '2026-02-28', '2026-03-30']);
});

test('bugbash 3: the Excel export works with slashes in names, and roommates who share a name', async () => {
  const { people } = await house(3);
  for (const [p, name] of [[people[0], 'Maya/Me? [M]'], [people[1], 'Alex'], [people[2], 'Alex']]) await p.c.patch('/me', { name });
  let r = await people[0].c.get('/export.xlsx');
  assert.equal(r.status, 200);
  for (const [p, name] of [[people[0], 'A very long name for a person xx'], [people[1], 'Bob the first long name'], [people[2], 'Bob the first long name 2']]) await p.c.patch('/me', { name });
  r = await people[0].c.get('/export.xlsx');
  assert.equal(r.status, 200);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.data);
  const names = wb.worksheets.map((w) => w.name);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length, 'sheet names are unique');
  assert.ok(names.every((n) => n.length <= 31));
});
