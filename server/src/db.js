// Postgres everywhere:
//  - DATABASE_URL / POSTGRES_URL set (Vercel + Neon)  -> node-postgres connection pool
//  - otherwise (local dev, tests)                      -> PGlite, an embedded Postgres stored in DATA_DIR
// Queries are written with `?` placeholders and converted to $1, $2… here.
import fs from 'node:fs';
import path from 'node:path';

/**
 * A row id from the address or a query string: a whole number that fits Postgres's integer column, or 0
 * (which matches nothing). "abc", 1.5 or 99999999999 would otherwise make Postgres throw and the app show a 500.
 */
export function toId(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : 0;
}

export const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
export const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');

const SCHEMA = `
CREATE OR REPLACE FUNCTION now_iso() RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

CREATE TABLE IF NOT EXISTS households (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  currency TEXT NOT NULL DEFAULT 'CAD',
  created_at TEXT NOT NULL DEFAULT now_iso()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  household_id INTEGER REFERENCES households(id),
  color TEXT NOT NULL DEFAULT '#6d5efc',
  email_notifications INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT now_iso()
);

CREATE TABLE IF NOT EXISTS recurring_bills (
  id SERIAL PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES households(id),
  template TEXT NOT NULL,
  frequency TEXT NOT NULL CHECK (frequency IN ('weekly','monthly')),
  next_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT now_iso()
);

CREATE TABLE IF NOT EXISTS bills (
  id SERIAL PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES households(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'other',
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_by INTEGER NOT NULL REFERENCES users(id),
  split_type TEXT NOT NULL CHECK (split_type IN ('equal','exact','percent')),
  date TEXT NOT NULL,
  recurring_id INTEGER REFERENCES recurring_bills(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT now_iso(),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS bill_shares (
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  share_cents INTEGER NOT NULL CHECK (share_cents >= 0),
  percent DOUBLE PRECISION,
  PRIMARY KEY (bill_id, user_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES households(id),
  from_user INTEGER NOT NULL REFERENCES users(id),
  to_user INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  note TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT 'other',
  bill_id INTEGER REFERENCES bills(id),
  date TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT now_iso(),
  deleted_at TEXT,
  CHECK (from_user <> to_user)
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT now_iso()
);

CREATE TABLE IF NOT EXISTS activity (
  id SERIAL PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES households(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT now_iso()
);

CREATE INDEX IF NOT EXISTS idx_bills_household ON bills(household_id, date);
CREATE INDEX IF NOT EXISTS idx_payments_household ON payments(household_id, date);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_activity_household ON activity(household_id, id);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT now_iso()
);
`;

/*
 * One-time changes to an existing database, applied in order and recorded in
 * schema_migrations so each runs exactly once. To change the schema later, add a
 * new entry at the end; never edit or reorder old ones.
 */
const MIGRATIONS = [
  [1, `ALTER TABLE users ADD COLUMN IF NOT EXISTS former_household_id INTEGER REFERENCES households(id)`],
  [
    2,
    // "Split by shares" (e.g. 2 shares for a couple, 1 for everyone else).
    `ALTER TABLE bills DROP CONSTRAINT IF EXISTS bills_split_type_check;
     ALTER TABLE bills ADD CONSTRAINT bills_split_type_check CHECK (split_type IN ('equal','exact','percent','shares'));
     ALTER TABLE bill_shares ADD COLUMN IF NOT EXISTS units DOUBLE PRECISION`,
  ],
  [
    3,
    // Comments on bills, and where each person likes to be paid (e-Transfer email/phone).
    `CREATE TABLE IF NOT EXISTS bill_comments (
       id SERIAL PRIMARY KEY,
       bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
       user_id INTEGER NOT NULL REFERENCES users(id),
       body TEXT NOT NULL,
       created_at TEXT NOT NULL DEFAULT now_iso()
     );
     CREATE INDEX IF NOT EXISTS idx_bill_comments_bill ON bill_comments(bill_id, id);
     ALTER TABLE users ADD COLUMN IF NOT EXISTS etransfer TEXT NOT NULL DEFAULT ''`,
  ],
  [
    4,
    // Sign in with a code emailed to you (passwords become optional), and password resets by email.
    `CREATE TABLE IF NOT EXISTS login_codes (
       id SERIAL PRIMARY KEY,
       email TEXT NOT NULL,
       purpose TEXT NOT NULL CHECK (purpose IN ('login','register','reset')),
       salt TEXT NOT NULL,
       code_hash TEXT NOT NULL,
       payload TEXT NOT NULL DEFAULT '{}',
       attempts INTEGER NOT NULL DEFAULT 0,
       used INTEGER NOT NULL DEFAULT 0,
       expires_at TEXT NOT NULL,
       created_at TEXT NOT NULL
     );
     CREATE INDEX IF NOT EXISTS idx_login_codes_email ON login_codes(email, id);
     ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`,
  ],
  [
    5,
    // Belonging to more than one house. Each house gets its own accent colour, and each notification
    // remembers which house it came from. users.household_id stays as "the house you last used".
    `CREATE TABLE IF NOT EXISTS household_members (
       user_id INTEGER NOT NULL REFERENCES users(id),
       household_id INTEGER NOT NULL REFERENCES households(id),
       joined_at TEXT NOT NULL DEFAULT now_iso(),
       left_at TEXT,
       PRIMARY KEY (user_id, household_id)
     );
     CREATE INDEX IF NOT EXISTS idx_household_members_house ON household_members(household_id);
     INSERT INTO household_members (user_id, household_id) SELECT id, household_id FROM users WHERE household_id IS NOT NULL ON CONFLICT DO NOTHING;
     INSERT INTO household_members (user_id, household_id, left_at) SELECT id, former_household_id, now_iso() FROM users WHERE former_household_id IS NOT NULL AND household_id IS DISTINCT FROM former_household_id ON CONFLICT DO NOTHING;
     ALTER TABLE households ADD COLUMN IF NOT EXISTS color TEXT;
     UPDATE households SET color = (ARRAY['#2f7a55','#3b5b92','#9a3d63','#9a6a1c','#2b7f8f','#6a4c93','#a8452d','#5a6b2e'])[1 + (id % 8)] WHERE color IS NULL;
     ALTER TABLE notifications ADD COLUMN IF NOT EXISTS household_id INTEGER;
     CREATE OR REPLACE VIEW active_members AS
       SELECT m.household_id AS household_id, u.id, u.name, u.email, u.color, u.etransfer
         FROM household_members m JOIN users u ON u.id = m.user_id WHERE m.left_at IS NULL;
     CREATE OR REPLACE VIEW former_members AS
       SELECT m.household_id AS household_id, u.id, u.name, u.color
         FROM household_members m JOIN users u ON u.id = m.user_id WHERE m.left_at IS NOT NULL`,
  ],
  [
    6,
    // House admins: can edit or delete any bill, remove roommates and manage the house's settings.
    // Each existing house's first member (the person who created it) becomes its admin.
    `ALTER TABLE household_members ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member';
     UPDATE household_members m SET role = 'admin'
      WHERE m.left_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM household_members o WHERE o.household_id = m.household_id AND o.left_at IS NULL
           AND (o.joined_at < m.joined_at OR (o.joined_at = m.joined_at AND o.user_id < m.user_id)));
     CREATE OR REPLACE VIEW active_members AS
       SELECT m.household_id AS household_id, u.id, u.name, u.email, u.color, u.etransfer, m.role
         FROM household_members m JOIN users u ON u.id = m.user_id WHERE m.left_at IS NULL`,
  ],
  [
    7,
    // The house grocery list: every roommate can add, edit, tick off and remove items.
    `CREATE TABLE IF NOT EXISTS grocery_items (
       id SERIAL PRIMARY KEY,
       household_id INTEGER NOT NULL REFERENCES households(id),
       name TEXT NOT NULL,
       quantity TEXT NOT NULL DEFAULT '',
       added_by INTEGER NOT NULL REFERENCES users(id),
       checked_by INTEGER REFERENCES users(id),
       checked_at TEXT,
       created_at TEXT NOT NULL DEFAULT now_iso(),
       updated_at TEXT
     );
     CREATE INDEX IF NOT EXISTS idx_grocery_items_household ON grocery_items(household_id, checked_at)`,
  ],
  [
    8,
    // Joining a house with its invite code asks to join; a house admin approves or turns the request down.
    `CREATE TABLE IF NOT EXISTS join_requests (
       id SERIAL PRIMARY KEY,
       household_id INTEGER NOT NULL REFERENCES households(id),
       user_id INTEGER NOT NULL REFERENCES users(id),
       status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
       created_at TEXT NOT NULL DEFAULT now_iso(),
       decided_at TEXT,
       decided_by INTEGER REFERENCES users(id)
     );
     CREATE UNIQUE INDEX IF NOT EXISTS idx_join_requests_pending ON join_requests(household_id, user_id) WHERE status = 'pending';
     CREATE INDEX IF NOT EXISTS idx_join_requests_user ON join_requests(user_id, status)`,
  ],
  [
    9,
    // Changing or resetting your password signs out every other phone and browser: sessions made before this are refused.
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_after TEXT`,
  ],
  [
    10,
    // Deleting your account: the row stays so old bills keep their names, but it can't be signed into again.
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TEXT`,
  ],
  [
    11,
    // Who an alert is about (who sent the reminder, who wants to join). Names can't tell: two people can share one.
    `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS from_user INTEGER REFERENCES users(id)`,
  ],
];

/** "a = ? AND b = ?" -> "a = $1 AND b = $2" (skips ? inside quoted strings). */
function toPg(sql) {
  let n = 0;
  let out = '';
  let quote = null;
  for (const ch of sql) {
    if (quote) {
      if (ch === quote) quote = null;
      out += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === '?') out += `$${++n}`;
    else out += ch;
  }
  return out;
}

let driver = null; // { query(text, params) -> {rows, affectedRows}, transaction(fn) }
let ready = null;

async function connect() {
  if (DATABASE_URL) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({
      connectionString: DATABASE_URL,
      max: Number(process.env.PG_POOL_MAX || 3), // serverless: keep per-instance pools small
      ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
      idleTimeoutMillis: 10_000,
    });
    // Neon closes idle connections; without this listener that would crash the process.
    pool.on('error', (err) => console.warn('[db] idle connection closed:', err.message));
    const wrap = (c) => async (text, params) => {
      const r = await c.query(text, params);
      return { rows: r.rows, affectedRows: r.rowCount };
    };
    const transient = (e) => /terminated|ECONNRESET|Connection ended|timeout/i.test(e?.message || '');
    const poolQuery = wrap(pool);
    return {
      // Read-only queries are retried once on a dropped connection (safe: they change nothing).
      async query(text, params) {
        try {
          return await poolQuery(text, params);
        } catch (e) {
          if (transient(e) && /^\s*SELECT\b/i.test(text)) return poolQuery(text, params);
          throw e;
        }
      },
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(wrap(client));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }

  if (process.env.VERCEL) throw new Error('DATABASE_URL is not set (Vercel needs a hosted Postgres such as Neon)');
  const { PGlite } = await import('@electric-sql/pglite');
  const dir = process.env.DB_MEMORY === '1' ? undefined : path.join(DATA_DIR, 'pg');
  if (dir) fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = await PGlite.create(dir);
  const wrap = (c) => async (text, params) => {
    const r = await c.query(text, params);
    return { rows: r.rows, affectedRows: r.affectedRows ?? 0 };
  };
  return {
    query: wrap(db),
    transaction: (fn) => db.transaction((t) => fn(wrap(t))),
    close: () => db.close(),
  };
}

/** Connect and create tables once per process (safe to call from every request). */
export function init() {
  if (!ready) {
    ready = (async () => {
      driver = await connect();
      // One transaction on one connection, holding a lock that's released at commit,
      // so two servers starting at once can't both apply the same change.
      await driver.transaction(async (run) => {
        await run('SELECT pg_advisory_xact_lock(424242)', []);
        for (const stmt of SCHEMA.split(/;\s*\n(?=\s*(?:CREATE|ALTER))/)) await run(stmt, []);
        const done = new Set((await run('SELECT version FROM schema_migrations', [])).rows.map((r) => r.version));
        for (const [version, sql] of MIGRATIONS) {
          if (done.has(version)) continue;
          for (const stmt of sql.split(/;\s*\n/)) if (stmt.trim()) await run(stmt, []);
          await run('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
        }
      });
    })();
    ready.catch(() => (ready = null));
  }
  return ready;
}

export async function close() {
  if (driver) await driver.close();
  driver = null;
  ready = null;
}

function makeQ(run) {
  return {
    get: async (sql, ...params) => (await run(toPg(sql), params)).rows[0],
    all: async (sql, ...params) => (await run(toPg(sql), params)).rows,
    run: async (sql, ...params) => run(toPg(sql), params),
  };
}

/** q.get/all/run(sql, ...params). Use `INSERT ... RETURNING id` to get new ids. */
export const q = makeQ(async (text, params) => {
  await init();
  return driver.query(text, params);
});

/** Run fn(tq) in a transaction; tq has the same get/all/run API. */
export async function tx(fn) {
  await init();
  return driver.transaction((run) => fn(makeQ(run)));
}
