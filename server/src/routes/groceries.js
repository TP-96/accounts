// The house grocery list. It's shared: every current roommate can add, edit, tick off and remove items,
// the same way anyone in the house can comment on a bill. Items never leave their house.
import { Router } from 'express';
import { q } from '../db.js';
import { requireHousehold } from '../auth.js';
import { ValidationError } from '../money.js';

const r = Router();
const hid = (req) => req.user.household_id;
const MAX_ITEMS = 300; // keeps a forgotten list from growing forever

const SELECT = `SELECT g.*, a.name AS added_name, a.color AS added_color, c.name AS checked_name, c.color AS checked_color
                  FROM grocery_items g
                  JOIN users a ON a.id = g.added_by
             LEFT JOIN users c ON c.id = g.checked_by`;

const shape = (g) => ({
  id: g.id,
  name: g.name,
  quantity: g.quantity,
  checked: !!g.checked_at,
  checkedAt: g.checked_at,
  checkedBy: g.checked_by ? { id: g.checked_by, name: g.checked_name, color: g.checked_color } : null,
  addedBy: { id: g.added_by, name: g.added_name, color: g.added_color },
  createdAt: g.created_at,
});

function cleanName(v) {
  const name = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new ValidationError('Name the item first');
  if (name.length > 80) throw new ValidationError('Keep item names under 80 characters');
  return name;
}
function cleanQty(v) {
  const qty = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (qty.length > 30) throw new ValidationError('Keep the amount under 30 characters, e.g. "2 L" or "1 dozen"');
  return qty;
}

const itemInHouse = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return null;
  return q.get(`${SELECT} WHERE g.id = ? AND g.household_id = ?`, id, hid(req));
};

/** Still to buy (oldest first, so the list reads top to bottom), then what's been picked up (latest first). */
r.get('/groceries', requireHousehold, async (req, res) => {
  const rows = await q.all(
    `${SELECT} WHERE g.household_id = ?
      ORDER BY (g.checked_at IS NOT NULL), CASE WHEN g.checked_at IS NULL THEN g.id END, g.checked_at DESC, g.id DESC`,
    hid(req)
  );
  res.json({ items: rows.map(shape) });
});

r.post('/groceries', requireHousehold, async (req, res) => {
  const name = cleanName(req.body.name);
  const quantity = cleanQty(req.body.quantity);
  const h = hid(req);
  // Someone already put it on the list: don't add it twice.
  const dupe = await q.get('SELECT id FROM grocery_items WHERE household_id = ? AND checked_at IS NULL AND lower(name) = lower(?)', h, name);
  if (dupe) return res.status(409).json({ error: `"${name}" is already on the list` });
  const { n } = await q.get('SELECT COUNT(*)::int AS n FROM grocery_items WHERE household_id = ?', h);
  if (n >= MAX_ITEMS) throw new ValidationError('The list is full. Clear the items you have already bought first.');
  const row = await q.get('INSERT INTO grocery_items (household_id, name, quantity, added_by) VALUES (?, ?, ?, ?) RETURNING id', h, name, quantity, req.user.id);
  const item = await q.get(`${SELECT} WHERE g.id = ?`, row.id);
  res.status(201).json({ item: shape(item) });
});

/** Rename, change the amount, or tick off / untick. Any roommate can do any of these. */
r.patch('/groceries/:id', requireHousehold, async (req, res) => {
  const item = await itemInHouse(req);
  if (!item) return res.status(404).json({ error: 'That item is not on the list anymore' });
  const name = req.body.name !== undefined ? cleanName(req.body.name) : item.name;
  const quantity = req.body.quantity !== undefined ? cleanQty(req.body.quantity) : item.quantity;
  let checkedBy = item.checked_by;
  let checkedAt = item.checked_at;
  if (req.body.checked !== undefined) {
    if (req.body.checked && !item.checked_at) {
      checkedBy = req.user.id;
      checkedAt = new Date().toISOString();
    } else if (!req.body.checked) {
      checkedBy = null;
      checkedAt = null;
    }
  }
  // Renaming an item, or unticking one, mustn't leave the same thing on the list twice.
  const nowOnList = !checkedAt && (item.checked_at || name.toLowerCase() !== item.name.toLowerCase());
  if (nowOnList) {
    const dupe = await q.get(
      'SELECT id FROM grocery_items WHERE household_id = ? AND checked_at IS NULL AND lower(name) = lower(?) AND id <> ?',
      hid(req), name, item.id
    );
    if (dupe) return res.status(409).json({ error: `"${name}" is already on the list` });
  }
  await q.run(
    'UPDATE grocery_items SET name = ?, quantity = ?, checked_by = ?, checked_at = ?, updated_at = now_iso() WHERE id = ?',
    name, quantity, checkedBy, checkedAt, item.id
  );
  res.json({ item: shape(await q.get(`${SELECT} WHERE g.id = ?`, item.id)) });
});

r.delete('/groceries/:id', requireHousehold, async (req, res) => {
  const item = await itemInHouse(req);
  if (!item) return res.status(404).json({ error: 'That item is not on the list anymore' });
  await q.run('DELETE FROM grocery_items WHERE id = ?', item.id);
  res.json({ ok: true });
});

/** Clear everything that's been ticked off. */
r.post('/groceries/clear-checked', requireHousehold, async (req, res) => {
  const r2 = await q.run('DELETE FROM grocery_items WHERE household_id = ? AND checked_at IS NOT NULL', hid(req));
  res.json({ removed: r2.affectedRows });
});

export default r;
