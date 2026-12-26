import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, DATABASE_URL, q } from './db.js';

/**
 * Signing secret, in order of preference:
 *  1. JWT_SECRET env var
 *  2. derived from DATABASE_URL (already secret, unique per deployment, so Vercel needs no extra setup)
 *  3. random secret saved under DATA_DIR (local dev)
 */
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (DATABASE_URL) return crypto.createHash('sha256').update(`hearth-session:${DATABASE_URL}`).digest('hex');
  const file = path.join(DATA_DIR, '.jwt-secret');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}
const SECRET = loadSecret();
const COOKIE = 'hearth_session';
const MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30;

export const sessionToken = (userId) => jwt.sign({ uid: userId }, SECRET, { expiresIn: '30d' });

/**
 * Web: httpOnly cookie. Native apps: they read the returned token and send it as
 * `Authorization: Bearer <token>` (cookies don't work across the app/API origins).
 */
export function setSession(res, userId) {
  const token = sessionToken(userId);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: !!res.req?.secure, // true behind HTTPS (Vercel), false on http://<LAN-IP> at home
    maxAge: MAX_AGE_MS,
  });
  return token;
}

export function clearSession(res) {
  res.clearCookie(COOKIE);
}

/** Short-lived token for a one-off download link (Excel export from the mobile app). */
export const downloadToken = (userId) => jwt.sign({ uid: userId, purpose: 'export' }, SECRET, { expiresIn: '2m' });

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    color: u.color,
    householdId: u.household_id,
    hasPassword: !!u.password_hash,
    emailNotifications: !!u.email_notifications,
    etransfer: u.etransfer || '',
  };
}

/** Sign out every other device: sessions (and download links) made before now stop working. */
export async function endOtherSessions(userId) {
  // This server's clock, the same one that stamps session tokens, so the new session made right after still works.
  await q.run('UPDATE users SET sessions_after = ? WHERE id = ?', new Date().toISOString(), userId);
}

/** Attaches req.user from a Bearer token, a ?dl= download token, or the session cookie. */
export async function loadUser(req, res, next) {
  req.user = null;
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
  // A download link only opens the export itself, never the rest of the API.
  const download = typeof req.query?.dl === 'string' && req.path === '/export.xlsx' ? req.query.dl : null;
  const token = bearer || req.cookies?.[COOKIE];
  let uid = null;
  try {
    if (download) {
      const p = jwt.verify(download, SECRET);
      if (p.purpose === 'export') uid = p.uid;
    } else if (token) {
      const p = jwt.verify(token, SECRET);
      if (!p.purpose) uid = p.uid;
    }
  } catch {
    uid = null; // expired or tampered with: signed out
  }
  try {
    if (uid) {
      let user = await q.get('SELECT * FROM users WHERE id = ?', uid);
      // A password change or reset ends sessions started before it (same-second tokens, like the new one, still count).
      const iat = jwt.decode(download || token)?.iat || 0;
      if (user?.deleted_at) user = null;
      else if (user?.sessions_after && iat < Math.floor(Date.parse(user.sessions_after) / 1000)) user = null;
      if (user) {
        // Which house this request is about: the one the app asks for (X-Household header, or ?house= for
        // plain downloads), if the person belongs to it; otherwise the house they last used.
        const mine = (await q.all('SELECT household_id FROM household_members WHERE user_id = ? AND left_at IS NULL ORDER BY joined_at, household_id', uid)).map((m) => m.household_id);
        const want = Number(req.headers['x-household'] || req.query.house || 0);
        const active = mine.includes(want) ? want : mine.includes(user.household_id) ? user.household_id : (mine[0] ?? null);
        req.user = { ...user, household_id: active };
        // The app asked for a house they're no longer in (removed, or moved out on another device).
        // Don't quietly act on a different house: requireHousehold refuses so the app can reload.
        if (want && !mine.includes(want)) req.houseGone = true;
      }
    }
  } catch (err) {
    // The database didn't answer. That says nothing about whether they're signed in, so don't answer as if they
    // weren't: the app would drop them on the sign-in page and lose whatever they were typing.
    console.error('[auth] could not load the user:', err.message);
    return res.status(503).json({ error: "Can't reach the database right now. Try again in a moment." });
  }
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  next();
}

export function requireHousehold(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  if (req.houseGone && req.method !== 'GET') return res.status(409).json({ error: "You're no longer in that house, so nothing was saved. Reload to see your houses.", code: 'house-gone' });
  if (!req.user.household_id) return res.status(409).json({ error: 'Join or create a household first' });
  next();
}
