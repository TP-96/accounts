// The shared grocery list, with random items and amounts in metric units.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, house, person, client } from './harness.js';

const ITEMS = ['Milk', 'Eggs', 'Bread', 'Apples', 'Rice', 'Butter', 'Coffee', 'Bananas', 'Cheddar', 'Oats', 'Tofu', 'Spinach'];
const QTY = ['2 L', '1 dozen', '500 g', '1 kg', '750 mL', '3', '250 g', '1.5 kg', ''];
const add = (p, name, quantity = R.pick(QTY)) => p.c.post('/groceries', { name, quantity });

test('groceries 1: items added by different roommates show oldest first, with who added them', async () => {
  const { people } = await house(3);
  const names = R.shuffle(ITEMS).slice(0, 6);
  const who = [];
  for (const n of names) {
    const p = R.pick(people);
    who.push(p.id);
    assert.equal((await add(p, n)).status, 201);
  }
  const items = (await people[0].c.get('/groceries')).data.items;
  assert.deepEqual(items.map((i) => i.name), names);
  assert.deepEqual(items.map((i) => i.addedBy.id), who);
});

test('groceries 2: the same item cannot be on the list twice, whatever the case or spacing', async () => {
  const { people } = await house(2);
  const name = R.pick(ITEMS);
  await add(people[0], name);
  for (const v of [name.toUpperCase(), name.toLowerCase(), ` ${name} `]) {
    assert.equal((await add(people[1], v)).status, 409, v);
  }
  const r = await add(people[0], `Oat   milk  2%`);
  assert.equal(r.data.item.name, 'Oat milk 2%', 'extra spaces are collapsed');
});

test('groceries 3: blank names, names over 80 and amounts over 30 characters are refused', async () => {
  const { people } = await house(1);
  const p = people[0];
  assert.equal((await add(p, '   ')).status, 400);
  assert.equal((await add(p, R.word(81))).status, 400);
  assert.equal((await add(p, R.word(80))).status, 201);
  assert.equal((await add(p, 'Flour', `${'1'.repeat(28)} kg`)).status, 400);
});

test('groceries 4: ticking off records who did it; a second tick keeps the first person', async () => {
  const { people } = await house(3);
  const [a, b, c] = people;
  const id = (await add(a, R.pick(ITEMS))).data.item.id;
  const r = await b.c.patch(`/groceries/${id}`, { checked: true });
  assert.equal(r.data.item.checked, true);
  assert.equal(r.data.item.checkedBy.id, b.id);
  const again = await c.c.patch(`/groceries/${id}`, { checked: true });
  assert.equal(again.data.item.checkedBy.id, b.id);
  const un = await c.c.patch(`/groceries/${id}`, { checked: false });
  assert.equal(un.data.item.checked, false);
  assert.equal(un.data.item.checkedBy, null);
});

test('groceries 5: bought items can be added again; unticking an old copy then clashes', async () => {
  const { people } = await house(2);
  const name = R.pick(ITEMS);
  const old = (await add(people[0], name)).data.item.id;
  await people[0].c.patch(`/groceries/${old}`, { checked: true });
  assert.equal((await add(people[1], name)).status, 201, 'allowed once the first is bought');
  assert.equal((await people[0].c.patch(`/groceries/${old}`, { checked: false })).status, 409);
});

test('groceries 6: renaming into something already on the list is refused; changing case is fine', async () => {
  const { people } = await house(1);
  const [x, y] = R.shuffle(ITEMS);
  await add(people[0], x);
  const id = (await add(people[0], y)).data.item.id;
  assert.equal((await people[0].c.patch(`/groceries/${id}`, { name: x })).status, 409);
  const r = await people[0].c.patch(`/groceries/${id}`, { name: y.toUpperCase(), quantity: '2 kg' });
  assert.equal(r.status, 200);
  assert.equal(r.data.item.quantity, '2 kg');
});

test('groceries 7: bought items sink to the bottom, most recently bought first', async () => {
  const { people } = await house(2);
  const names = R.shuffle(ITEMS).slice(0, 5);
  const ids = [];
  for (const n of names) ids.push((await add(people[0], n)).data.item.id);
  const toTick = R.shuffle(ids).slice(0, 3);
  for (const id of toTick) {
    await people[1].c.patch(`/groceries/${id}`, { checked: true });
    await new Promise((r) => setTimeout(r, 5)); // distinct timestamps
  }
  const items = (await people[0].c.get('/groceries')).data.items;
  const open = items.filter((i) => !i.checked).map((i) => i.id);
  const done = items.filter((i) => i.checked).map((i) => i.id);
  assert.deepEqual(items.map((i) => i.id), [...open, ...done], 'unbought first');
  assert.deepEqual(open, ids.filter((id) => !toTick.includes(id)));
  assert.deepEqual(done, [...toTick].reverse());
});

test('groceries 8: "clear bought items" removes only the ticked ones and says how many', async () => {
  const { people } = await house(2);
  const names = R.shuffle(ITEMS).slice(0, R.int(3, 8));
  const ids = [];
  for (const n of names) ids.push((await add(people[0], n)).data.item.id);
  const ticked = R.subset(ids);
  for (const id of ticked) await people[1].c.patch(`/groceries/${id}`, { checked: true });
  const r = await people[1].c.post('/groceries/clear-checked');
  assert.equal(r.data.removed, ticked.length);
  assert.equal((await people[0].c.get('/groceries')).data.items.length, ids.length - ticked.length);
});

test('groceries 9: another house cannot see, edit or delete your list', async () => {
  const mine = await house(1);
  const theirs = await house(1);
  const id = (await add(mine.admin, 'Secret sauce')).data.item.id;
  assert.equal((await theirs.admin.c.get('/groceries')).data.items.length, 0);
  assert.equal((await theirs.admin.c.patch(`/groceries/${id}`, { checked: true })).status, 404);
  assert.equal((await theirs.admin.c.del(`/groceries/${id}`)).status, 404);
  assert.equal((await theirs.admin.c.post('/groceries/clear-checked')).data.removed, 0);
  assert.equal((await mine.admin.c.get('/groceries')).data.items.length, 1);
});

test('groceries 10: any roommate can remove any item', async () => {
  const { people } = await house(3);
  const id = (await add(people[0], R.pick(ITEMS))).data.item.id;
  assert.equal((await R.pick(people.slice(1)).c.del(`/groceries/${id}`)).status, 200);
  assert.equal((await people[0].c.get('/groceries')).data.items.length, 0);
  assert.equal((await people[0].c.del(`/groceries/${id}`)).status, 404);
  assert.equal((await people[0].c.del('/groceries/abc')).status, 404);
});

test('groceries 11: the list stops at 300 items', async () => {
  const { people } = await house(1);
  for (let i = 0; i < 300; i++) await add(people[0], `Item ${i}`, '');
  const r = await add(people[0], 'One too many');
  assert.equal(r.status, 400);
  assert.match(r.data.error, /full/);
});

test('groceries 12: you need to be signed in and in a house', async () => {
  assert.equal((await client().get('/groceries')).status, 401);
  const loner = await person();
  assert.equal((await loner.c.post('/groceries', { name: 'Milk' })).status, 409);
});

test('groceries 13: someone who moved out loses access to the list', async () => {
  const { people } = await house(2);
  const [a, b] = people;
  const id = (await add(a, 'Yogurt', '750 g')).data.item.id;
  await b.c.post(`/household/members/${b.id}/remove`);
  assert.equal((await b.c.get('/groceries')).status, 409);
  assert.equal((await b.c.patch(`/groceries/${id}`, { checked: true })).status, 409);
});
