// Shared setup for the feature-*.test.js files: a fresh in-memory Hearth server per file,
// quick-to-make roommates, and a seeded random generator so every run tries new inputs
// but a failure can be replayed exactly with TEST_SEED=<seed printed at the top>.
import { before, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-feature-'));
process.env.NODE_ENV = 'test';
if (!process.env.DATABASE_URL) process.env.DB_MEMORY = '1';

const { default: app } = await import('../src/app.js');
const db = await import('../src/db.js');
const auth = await import('../src/auth.js');
export const { q } = db;

export const SEED = Number(process.env.TEST_SEED) || Math.floor(Math.random() * 2 ** 31);
console.log(`# random seed ${SEED} (replay with TEST_SEED=${SEED})`);

/** mulberry32: small, fast, seedable. */
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
export const R = {
  float: rand,
  int: (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1)), // inclusive
  pick: (arr) => arr[Math.floor(rand() * arr.length)],
  bool: () => rand() < 0.5,
  shuffle: (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  },
  subset: (arr, min = 1) => {
    const s = R.shuffle(arr);
    return s.slice(0, R.int(Math.min(min, s.length), s.length));
  },
  word: (len = R.int(3, 10)) => Array.from({ length: len }, () => 'abcdefghijklmnopqrstuvwxyz'[R.int(0, 25)]).join(''),
  cents: (lo = 1, hi = 50_000) => R.int(lo, hi),
  date: (y0 = 2025, y1 = 2026) => {
    // Never in the future: payments can only be recorded for money already sent.
    const d = new Date(Math.min(Date.UTC(R.int(y0, y1), R.int(0, 11), R.int(1, 28)), Date.now()));
    return d.toISOString().slice(0, 10);
  },
};
const FIRST = ['Alex', 'Bea', 'Cam', 'Dev', 'Emi', 'Finn', 'Gus', 'Hana', 'Ira', 'Jun', 'Kai', 'Lou', 'Mo', 'Noor', 'Oli', 'Pia'];
export const randomName = () => `${R.pick(FIRST)} ${R.word(4)}`;
export const dollars = (cents) => (cents / 100).toFixed(2);

let server;
export let base = '';
before(async () => {
  await db.init();
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}/api`;
});
after(async () => {
  server.close();
  await db.close();
});

/**
 * HTTP client. Signs in with a Bearer token if given, else keeps the session cookie it is handed.
 * `use(id)` sets the X-Household header, like the app does when you switch house.
 */
export function client(token = null) {
  let cookie = '';
  let house = null;
  const call = async (method, url, body, extraHeaders = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(house ? { 'x-household': String(house) } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  };
  return {
    get: (u, h) => call('GET', u, undefined, h),
    post: (u, b = {}, h) => call('POST', u, b, h),
    put: (u, b, h) => call('PUT', u, b, h),
    patch: (u, b, h) => call('PATCH', u, b, h),
    del: (u, h) => call('DELETE', u, undefined, h),
    raw: call,
    use: (id) => { house = id; },
    get cookie() { return cookie; },
  };
}

let uniq = 0;
/**
 * A signed-in person, made straight in the database (the sign-up form is rate limited per IP,
 * and is covered on its own in feature-auth). Returns { id, name, email, c } where c is their client.
 */
export async function person(name = randomName()) {
  const email = `${name.toLowerCase().replace(/[^a-z]/g, '')}.${SEED}.${++uniq}@feature.test`;
  const row = await q.get("INSERT INTO users (name, email, password_hash, email_notifications) VALUES (?, ?, NULL, 0) RETURNING id", name, email);
  return { id: row.id, name, email, c: client(auth.sessionToken(row.id)) };
}

/** A house of `n` people: the first creates it (and is admin), the rest join with the code. */
export async function house(n = 3, name = `${R.word(5)} St`) {
  const people = [];
  for (let i = 0; i < n; i++) people.push(await person());
  const h = (await people[0].c.post('/household', { name })).data.household;
  for (const p of people.slice(1)) await p.c.post('/household/join', { code: h.inviteCode });
  people[0].c.use(h.id);
  await approveAll(people[0]);
  for (const p of people) p.c.use(h.id);
  return { h, people, admin: people[0] };
}

/** Use an invite code and have an admin let them in (joining waits for an admin's OK). */
export async function joinAndApprove(p, code, admin) {
  const r = await p.c.post('/household/join', { code });
  if (r.status !== 202) return r;
  await approveAll(admin);
  return r;
}

/** The admin approves everyone waiting to join the house they're looking at. */
export async function approveAll(admin) {
  const waiting = (await admin.c.get('/me')).data.household?.joinRequests || [];
  for (const j of waiting) {
    const r = await admin.c.post(`/household/requests/${j.id}/approve`);
    if (r.status !== 200) throw new Error(`approve refused (${r.status}): ${r.data.error}`);
  }
}

/** Add a bill via the API; throws with the server's message if it is refused. */
export async function addBill(by, body) {
  const r = await by.c.post('/bills', body);
  if (r.status !== 201) throw new Error(`bill refused (${r.status}): ${r.data.error}`);
  return r.data.bill;
}

export const sum = (xs) => xs.reduce((a, b) => a + b, 0);
