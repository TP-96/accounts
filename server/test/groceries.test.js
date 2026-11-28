import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-groceries-'));
process.env.NODE_ENV = 'test';
if (!process.env.DATABASE_URL) process.env.DB_MEMORY = '1';

const { default: app } = await import('../src/app.js');
const { init, close } = await import('../src/db.js');

let server, base;
before(async () => {
  await init();
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}/api`;
});
after(async () => {
  server.close();
  await close();
});

/** Cookie-jar client; `house` is sent as the X-Household header, like the app does. */
function client() {
  let cookie = '';
  let house = null;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'content-type': 'application/json', cookie, ...(house ? { 'x-household': String(house) } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b || {}),
    patch: (u, b) => call('PATCH', u, b),
    put: (u, b) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
    use: (id) => { house = id; },
  };
}
/** The admin lets in everyone waiting to join the house they're looking at (joining needs an admin's OK). */
async function approve(admin) {
  for (const j of (await admin.get('/me')).data.household.joinRequests || []) assert.equal((await admin.post(`/household/requests/${j.id}/approve`)).status, 200);
}
const signUp = async (c, name) => (await c.post('/auth/register', { name, email: `${name.toLowerCase()}@h.test`, password: 'password1' })).data.user;


test('grocery list: shared within a house, private to it', async () => {
  const maya = client(), jon = client(), sam = client();
  await signUp(maya, 'Maya');
  const flat = (await maya.post('/household', { name: 'Flat' })).data.household;
  const J = await signUp(jon, 'Jon');
  await jon.post('/household/join', { code: flat.inviteCode });
  await approve(maya);
  await signUp(sam, 'Sam');
  const other = (await sam.post('/household', { name: 'Elsewhere' })).data.household;

  // Anyone in the house can add; blank and duplicate items are refused.
  const milk = await maya.post('/groceries', { name: '  Milk ', quantity: '2 L' });
  assert.equal(milk.status, 201);
  assert.equal(milk.data.item.name, 'Milk');
  assert.equal(milk.data.item.quantity, '2 L');
  assert.equal((await jon.post('/groceries', { name: 'milk' })).status, 409);
  assert.equal((await jon.post('/groceries', { name: '   ' })).status, 400);
  const eggs = (await jon.post('/groceries', { name: 'Eggs' })).data.item;

  // Both roommates see the same list, oldest first.
  const list = (await maya.get('/groceries')).data.items;
  assert.deepEqual(list.map((i) => i.name), ['Milk', 'Eggs']);
  assert.equal(list[1].addedBy.name, 'Jon');

  // Jon ticks off Maya's item; it moves below what's still to buy and records who got it.
  const ticked = await jon.patch(`/groceries/${milk.data.item.id}`, { checked: true });
  assert.equal(ticked.status, 200);
  assert.equal(ticked.data.item.checked, true);
  assert.equal(ticked.data.item.checkedBy.id, J.id);
  assert.deepEqual((await maya.get('/groceries')).data.items.map((i) => [i.name, i.checked]), [['Eggs', false], ['Milk', true]]);

  // With milk bought, it can go on the list again; unticking the old one would then make a duplicate.
  const milk2 = await maya.post('/groceries', { name: 'Milk' });
  assert.equal(milk2.status, 201);
  assert.equal((await maya.patch(`/groceries/${milk.data.item.id}`, { checked: false })).status, 409);
  assert.equal((await maya.patch(`/groceries/${eggs.id}`, { name: 'milk' })).status, 409);

  // Anyone can edit anyone's item.
  const edited = await maya.patch(`/groceries/${eggs.id}`, { name: 'Free-range eggs', quantity: '1 dozen' });
  assert.equal(edited.data.item.name, 'Free-range eggs');
  assert.equal(edited.data.item.quantity, '1 dozen');

  // Another house can't see, edit, tick or delete them.
  assert.equal((await sam.get('/groceries')).data.items.length, 0);
  assert.equal((await sam.patch(`/groceries/${eggs.id}`, { checked: true })).status, 404);
  assert.equal((await sam.del(`/groceries/${eggs.id}`)).status, 404);
  assert.equal((await sam.post('/groceries/clear-checked')).data.removed, 0);
  sam.use(other.id);
  await sam.post('/groceries', { name: 'Bread' });
  assert.deepEqual((await maya.get('/groceries')).data.items.map((i) => i.name).sort(), ['Free-range eggs', 'Milk', 'Milk']);

  // Clearing bought items only clears this house's ticked items.
  assert.equal((await jon.post('/groceries/clear-checked')).data.removed, 1);
  assert.deepEqual((await jon.get('/groceries')).data.items.map((i) => i.name), ['Free-range eggs', 'Milk']);
  assert.equal((await jon.del(`/groceries/${milk2.data.item.id}`)).status, 200);
  assert.deepEqual((await maya.get('/groceries')).data.items.map((i) => i.name), ['Free-range eggs']);
  assert.equal((await sam.get('/groceries')).data.items.length, 1);

  // Signed out, or not in a house yet: no list.
  assert.equal((await client().get('/groceries')).status, 401);
});
