// Accounts and sign-in, tested on their own with random names, emails and passwords.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { R, client, person, randomName, q } from './harness.js';

// Sign-up is limited to 20 per IP every 15 minutes, so this file stays under that.
const register = (c, body) => c.post('/auth/register', body);
const randEmail = () => `${R.word(6)}.${R.int(1, 1e6)}@${R.word(5)}.ca`;
const randPassword = () => R.word(R.int(8, 24)) + R.int(0, 99);

test('auth 1: sign-up with random details returns the user, a token and a session cookie', async () => {
  const c = client();
  const name = randomName();
  const email = randEmail();
  const r = await register(c, { name, email, password: randPassword() });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.name, name);
  assert.equal(r.data.user.email, email);
  assert.ok(r.data.token);
  assert.match(c.cookie, /^hearth_session=/);
  assert.equal((await c.get('/me')).data.user.email, email);
});

test('auth 2: email is trimmed and lower-cased, and sign-in ignores case', async () => {
  const email = randEmail();
  const shouty = `  ${email.toUpperCase()}  `;
  const password = randPassword();
  const r = await register(client(), { name: randomName(), email: shouty, password });
  assert.equal(r.data.user.email, email);
  const login = await client().post('/auth/login', { email: email.toUpperCase(), password });
  assert.equal(login.status, 200);
});

test('auth 3: the same email cannot sign up twice, whatever the case', async () => {
  const email = randEmail();
  assert.equal((await register(client(), { name: 'A', email, password: randPassword() })).status, 201);
  const again = await register(client(), { name: 'B', email: email.toUpperCase(), password: randPassword() });
  assert.equal(again.status, 409);
});

test('auth 4: passwords under 8 characters are refused', async () => {
  for (let i = 0; i < 3; i++) {
    const r = await register(client(), { name: randomName(), email: randEmail(), password: R.word(R.int(0, 7)) });
    assert.equal(r.status, 400, 'short password should be refused');
    assert.match(r.data.error, /8 characters/);
  }
});

test('auth 5: malformed emails are refused', async () => {
  const bad = ['plainaddress', '@no-user.ca', 'no-at.ca', 'two@@at.ca', 'spaces in@x.ca', 'no@dot', ''];
  for (const email of R.shuffle(bad).slice(0, 3)) {
    const r = await register(client(), { name: randomName(), email, password: randPassword() });
    assert.equal(r.status, 400, `"${email}" should be refused`);
  }
});

test('auth 6: blank names and names over 40 characters are refused', async () => {
  const r1 = await register(client(), { name: '   ', email: randEmail(), password: randPassword() });
  assert.equal(r1.status, 400);
  const r2 = await register(client(), { name: R.word(41), email: randEmail(), password: randPassword() });
  assert.equal(r2.status, 400);
});

test('auth 7: a wrong password and an unknown email get the same answer', async () => {
  const email = randEmail();
  await register(client(), { name: randomName(), email, password: 'correct-horse' });
  const wrong = await client().post('/auth/login', { email, password: 'battery-staple' });
  const unknown = await client().post('/auth/login', { email: randEmail(), password: 'battery-staple' });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.data.error, unknown.data.error);
});

test('auth 8: a tampered or junk token signs nobody in', async () => {
  const p = await person();
  const good = (await p.c.get('/me')).data.user;
  assert.equal(good.id, p.id);
  const { sessionToken } = await import('../src/auth.js');
  const token = sessionToken(p.id);
  const tampered = token.slice(0, -3) + (token.endsWith('aaa') ? 'bbb' : 'aaa');
  for (const t of [tampered, 'not-a-token', R.word(40)]) {
    const c = client(t);
    assert.equal((await c.get('/me')).data.user, null);
    assert.equal((await c.get('/notifications')).status, 401);
  }
});

test('auth 9: signing out clears the session cookie', async () => {
  const c = client();
  await register(c, { name: randomName(), email: randEmail(), password: randPassword() });
  assert.ok((await c.get('/me')).data.user);
  const out = await c.post('/auth/logout');
  assert.equal(out.status, 200);
  assert.match(out.headers.get('set-cookie'), /hearth_session=;/);
});

test('auth 10: changing your password needs the current one, then the new one works', async () => {
  const c = client();
  const email = randEmail();
  const old = randPassword();
  const next = randPassword();
  await register(c, { name: randomName(), email, password: old });
  assert.equal((await c.patch('/me', { currentPassword: 'nope-nope', newPassword: next })).status, 400);
  assert.equal((await c.patch('/me', { currentPassword: old, newPassword: 'short' })).status, 400);
  assert.equal((await c.patch('/me', { currentPassword: old, newPassword: next })).status, 200);
  assert.equal((await client().post('/auth/login', { email, password: old })).status, 401);
  assert.equal((await client().post('/auth/login', { email, password: next })).status, 200);
});

test('auth 11: profile edits keep valid colours, ignore bad ones, and cap the e-Transfer field', async () => {
  const p = await person();
  const before = (await p.c.get('/me')).data.user.color;
  let r = await p.c.patch('/me', { color: 'red; drop table', etransfer: `  ${'x'.repeat(200)}  ` });
  assert.equal(r.data.user.color, before);
  assert.equal(r.data.user.etransfer.length, 120);
  const hex = `#${R.int(0, 0xffffff).toString(16).padStart(6, '0')}`;
  r = await p.c.patch('/me', { color: hex, name: '  New Name  ' });
  assert.equal(r.data.user.color, hex);
  assert.equal(r.data.user.name, 'New Name');
  assert.equal((await p.c.patch('/me', { name: '' })).status, 400);
});

test('auth 12: a 2-minute export link is not a full sign-in', async () => {
  const p = await person();
  await p.c.post('/household', { name: 'Export St' });
  const { path } = (await p.c.post('/export-link')).data;
  const dl = new URL(path, 'http://x').searchParams.get('dl');
  // As a Bearer token it is refused...
  assert.equal((await client(dl).get('/me')).data.user, null);
  // ...and as ?dl= it should only open the export, not the rest of the API.
  const sneaky = await client().get(`/bills?dl=${encodeURIComponent(dl)}`);
  assert.equal(sneaky.status, 401, 'an export link must not unlock other pages');
  const ok = await client().get(path.replace(/^\/api/, ''));
  assert.equal(ok.status, 200);
});

test('auth 13: repeated wrong passwords for one email are slowed down', async () => {
  const email = randEmail();
  let last;
  for (let i = 0; i < 21; i++) last = await client().post('/auth/login', { email, password: `guess${i}xyz` });
  assert.equal(last.status, 429);
});

test('auth 14: protected pages need a sign-in; household pages need a house', async () => {
  const anon = client();
  for (const url of ['/bills', '/payments', '/balances', '/groceries', '/notifications', '/stats']) {
    assert.equal((await anon.get(url)).status, 401, url);
  }
  const homeless = await person();
  for (const url of ['/bills', '/payments', '/balances', '/groceries', '/stats']) {
    assert.equal((await homeless.c.get(url)).status, 409, url);
  }
  const { n } = await q.get('SELECT COUNT(*)::int AS n FROM household_members WHERE user_id = ?', homeless.id);
  assert.equal(n, 0);
});
