import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { q, tx, toId } from '../db.js';
import { setSession, clearSession, publicUser, requireUser, requireHousehold, endOtherSessions } from '../auth.js';
import { balancesFor } from '../balances.js';
import { runRecurring } from '../recurring.js';
import { notify, logActivity, emailEnabled } from '../notify.js';

const r = Router();
// Ink tones that read on the ledger-paper background (kept in sync with client INK_COLORS).
export const HOUSE_COLORS = ['#2f7a55', '#3b5b92', '#9a3d63', '#9a6a1c', '#2b7f8f', '#6a4c93', '#a8452d', '#5a6b2e'];
export const COLORS = ['#3b5b92', '#9a3d63', '#2f7a55', '#9a6a1c', '#2b7f8f', '#6a4c93', '#a8452d', '#5a6b2e'];
const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Best-effort in-memory rate limit (per server instance) for auth endpoints.
const attempts = new Map();
function limited(key) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  list.push(now);
  attempts.set(key, list);
  return list.length > 20;
}

const getUser = (id) => q.get('SELECT * FROM users WHERE id = ?', id);

r.post('/auth/register', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  // With email set up, new accounts are made with an emailed code (see routes/codes.js) so every address is verified.
  if (emailEnabled()) return res.status(400).json({ error: 'Create your account with the email code option' });
  if (limited(`reg:${req.ip}`)) return res.status(429).json({ error: 'Too many attempts — try again in a few minutes' });
  if (!name || name.length > 40) return res.status(400).json({ error: 'Enter your name (up to 40 characters)' });
  if (!emailRe.test(email)) return res.status(400).json({ error: 'Enter a valid email' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (await q.get('SELECT id FROM users WHERE email = ?', email)) return res.status(409).json({ error: 'An account with that email already exists' });
  if (req.body.inviteCode && !(await houseForCode(req.body.inviteCode))) return res.status(400).json({ error: inviteMiss });

  const hash = await bcrypt.hash(password, 10);
  const { n } = await q.get('SELECT COUNT(*)::int AS n FROM users');
  let user;
  try {
    user = await q.get('INSERT INTO users (name, email, password_hash, color) VALUES (?, ?, ?, ?) RETURNING *', name, email, hash, COLORS[n % COLORS.length]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'An account with that email already exists' });
    throw e;
  }

  if (req.body.inviteCode) await joinHousehold(user, String(req.body.inviteCode)); // optional at signup
  const token = setSession(res, user.id);
  res.status(201).json({ user: publicUser(await getUser(user.id)), token });
});

r.post('/auth/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (limited(`login:${req.ip}:${email}`)) return res.status(429).json({ error: 'Too many attempts — try again in a few minutes' });
  const user = await q.get('SELECT * FROM users WHERE email = ?', email);
  const ok = user && user.password_hash && (await bcrypt.compare(String(req.body.password || ''), user.password_hash));
  if (!ok) return res.status(401).json({ error: 'Email or password is incorrect' });
  const token = setSession(res, user.id);
  res.json({ user: publicUser(user), token });
});

r.post('/auth/logout', (_req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

r.get('/me', async (req, res) => {
  if (!req.user) return res.json({ user: null, household: null, emailEnabled: emailEnabled() });
  res.json({
    user: publicUser(req.user),
    household: await householdPayload(req.user.household_id, req.user.id),
    households: await myHouseholds(req.user.id),
    pendingJoins: await myPendingJoins(req.user.id),
    emailEnabled: emailEnabled(),
  });
});

r.patch('/me', requireUser, async (req, res) => {
  const u = req.user;
  const name = req.body.name != null ? String(req.body.name).trim() : u.name;
  if (!name || name.length > 40) return res.status(400).json({ error: 'Enter your name (up to 40 characters)' });
  let hash = u.password_hash;
  if (req.body.newPassword) {
    if (String(req.body.newPassword).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    // Accounts made with an emailed code have no password yet, so they can add one without a "current" one.
    if (u.password_hash && !(await bcrypt.compare(String(req.body.currentPassword || ''), u.password_hash)))
      return res.status(400).json({ error: 'Current password is incorrect' });
    hash = await bcrypt.hash(String(req.body.newPassword), 10);
  }
  const color = /^#[0-9a-f]{6}$/i.test(req.body.color || '') ? req.body.color : u.color;
  const emailNotifications = req.body.emailNotifications != null ? (req.body.emailNotifications ? 1 : 0) : u.email_notifications;
  // Where roommates should send money (Interac e-Transfer email or phone). Shown to housemates only.
  const etransfer = req.body.etransfer != null ? String(req.body.etransfer).trim().slice(0, 120) : u.etransfer || '';
  await q.run('UPDATE users SET name=?, color=?, email_notifications=?, password_hash=?, etransfer=? WHERE id=?', name, color, emailNotifications, hash, etransfer, u.id);
  if (hash !== u.password_hash) {
    // New password: sign out every other device, and give this one a fresh session so it stays signed in.
    await endOtherSessions(u.id);
    const token = setSession(res, u.id);
    return res.json({ user: publicUser(await getUser(u.id)), token });
  }
  res.json({ user: publicUser(await getUser(u.id)) });
});

/* ---------- Moving out: leave, or remove someone who has left (only when settled up) ---------- */

/** "you owe Sam $12.00, Cam owes you $4.50": what's left between this person and their roommates, or '' if all square. */
async function owingText(hid, target, isMe) {
  const owing = (await balancesFor(hid, target.id)).people.filter((p) => p.balanceCents !== 0);
  // Say it plainly, from the right side: "you owe Sam $12.00", "Cam owes Alex $44.73".
  const amt = (c) => `$${(Math.abs(c) / 100).toFixed(2)}`;
  return owing
    .map((p) =>
      p.balanceCents > 0
        ? `${p.user.name} owes ${isMe ? 'you' : target.name} ${amt(p.balanceCents)}`
        : `${isMe ? 'you owe' : `${target.name} owes`} ${p.user.name} ${amt(p.balanceCents)}`
    )
    .join(', ');
}

r.post('/household/members/:id/remove', requireHousehold, async (req, res) => {
  const hid = req.user.household_id;
  const target = await q.get(
    'SELECT u.* FROM users u JOIN household_members m ON m.user_id = u.id WHERE u.id = ? AND m.household_id = ? AND m.left_at IS NULL',
    toId(req.params.id), hid
  );
  if (!target) return res.status(404).json({ error: 'That person is not in your house' });
  if (target.id !== req.user.id && !(await isAdmin(hid, req.user.id))) return adminOnly(res, 'remove a roommate');
  const isMe = target.id === req.user.id;
  // A repeating bill that's already due (rent on the 1st) but not made yet still counts: make it before checking.
  await runRecurring();
  const list = await owingText(hid, target, isMe);
  if (list) return res.status(409).json({ error: `${isMe ? 'You need' : `${target.name} needs`} to be all square with everyone before moving out: ${list}.` });
  await moveOut(hid, target, req.user, isMe ? 'self' : 'removed');
  res.json({ ok: true, household: isMe ? null : await householdPayload(hid, req.user.id) });
});

/**
 * Take someone out of a house (they're already all square there). Their past bills stay, and since they're no longer
 * a member, bills involving them lock (see formerOnBill) so nobody else's balance can shift.
 * how: 'self' (moved out), 'removed' (by an admin) or 'deleted' (they deleted their account).
 */
async function moveOut(hid, target, actor, how) {
  await q.run("UPDATE household_members SET left_at = now_iso(), role = 'member' WHERE user_id = ? AND household_id = ?", target.id, hid);
  const promoted = await ensureAdmin(hid);
  // Nobody lives there any more, so nobody can answer requests to join: close them and say how to get in.
  if (!(await q.get('SELECT 1 AS ok FROM household_members WHERE household_id = ? AND left_at IS NULL', hid))) {
    const house = await q.get('SELECT name FROM households WHERE id = ?', hid);
    const waiting = await q.all("UPDATE join_requests SET status = 'cancelled', decided_at = now_iso() WHERE household_id = ? AND status = 'pending' RETURNING user_id", hid);
    if (waiting.length)
      await notify(waiting.map((w) => w.user_id), {
        type: 'member',
        title: `Everyone has moved out of ${house.name}`,
        body: 'There is nobody left to approve your request. Use the invite code again and you will go straight in.',
        link: null,
      });
  }
  if (promoted) {
    const who = await q.get('SELECT name FROM users WHERE id = ?', promoted);
    await logActivity(hid, promoted, 'member.admin', `${who.name} is now the house admin`);
    await notify([promoted], { type: 'member', title: `You're now an admin of this house`, body: `${target.name} ${how === 'deleted' ? 'deleted their account' : 'left'}, so you can now manage the house's settings and fix anyone's bills.`, link: '/settings?s=house', householdId: hid });
  }
  // If that was the house they last used, point them at another one they still belong to (or none).
  await q.run(
    `UPDATE users SET household_id = (SELECT household_id FROM household_members WHERE user_id = ? AND left_at IS NULL ORDER BY joined_at LIMIT 1)
      WHERE id = ? AND household_id IS NOT DISTINCT FROM ?`,
    target.id, target.id, hid
  );
  // Stop repeating bills that include them (they'd fail anyway once they've left). Ones they set up for the others
  // keep going, but pass to whoever pays them, so someone still living here can change or stop them.
  for (const rb of await q.all('SELECT id, template, created_by FROM recurring_bills WHERE household_id = ? AND active = 1', hid)) {
    const t = JSON.parse(rb.template);
    if (Number(t.paidBy) === target.id || (t.participants || []).some((x) => Number(x.userId) === target.id)) {
      await q.run('UPDATE recurring_bills SET active = 0 WHERE id = ?', rb.id);
    } else if (rb.created_by === target.id) {
      await q.run('UPDATE recurring_bills SET created_by = ? WHERE id = ?', Number(t.paidBy), rb.id);
    }
  }
  const removed = how === 'removed';
  const summary = { self: `${target.name} moved out`, removed: `${actor.name} removed ${target.name} from the house`, deleted: `${target.name} deleted their account` }[how];
  await logActivity(hid, actor.id, 'member.left', summary);
  const others = (await q.all('SELECT id FROM active_members WHERE household_id = ?', hid)).map((u) => u.id).filter((id) => id !== actor.id);
  await notify(removed ? [...others, target.id] : others, {
    type: 'member',
    title: removed ? `${target.name} was removed from the house` : summary,
    body: 'Their past bills stay in the ledger. Repeating bills that included them were stopped, so re-add those for the people still living there.',
    link: '/bills',
    householdId: hid,
    formerToo: true, // the person just removed is told too
  });
}


/* ---------- Deleting your account ---------- */

/**
 * Delete your own account. Bills and payments are shared history, so they stay and your roommates' balances don't move:
 * you have to be all square in every house first, then you move out of each one (bills involving you lock, and the
 * longest-standing roommate becomes admin if you were the only one). Your name stays on those old bills; everything
 * that identifies or reaches you (email, password, e-Transfer details, alerts, sign-ins) is removed.
 */
r.post('/me/delete', requireUser, async (req, res) => {
  const u = req.user;
  if (String(req.body.confirm || '').trim().toUpperCase() !== 'DELETE') return res.status(400).json({ error: 'Type DELETE to confirm' });
  if (u.password_hash) {
    if (limited(`delete:${u.id}`)) return res.status(429).json({ error: 'Too many attempts — try again in a few minutes' });
    if (!(await bcrypt.compare(String(req.body.password || ''), u.password_hash))) return res.status(400).json({ error: 'Password is incorrect' });
  }

  const houses = await q.all(
    'SELECT h.id, h.name FROM household_members m JOIN households h ON h.id = m.household_id WHERE m.user_id = ? AND m.left_at IS NULL ORDER BY m.joined_at, h.id',
    u.id
  );
  // Make any repeating bills that are already due first, so nobody leaves owing this month's rent.
  if (houses.length) await runRecurring();
  const unsettled = [];
  for (const h of houses) {
    const list = await owingText(h.id, u, true);
    if (list) unsettled.push(`in ${h.name}, ${list}`);
  }
  if (unsettled.length)
    return res.status(409).json({ error: `You need to be all square with everyone before deleting your account: ${unsettled.join('; ')}.` });

  for (const h of houses) await moveOut(h.id, u, u, 'deleted');

  // Houses they were waiting to get into: take the requests back, and the admins' "wants to join" alerts with them.
  const waiting = await q.all("UPDATE join_requests SET status = 'cancelled', decided_at = now_iso() WHERE user_id = ? AND status = 'pending' RETURNING household_id", u.id);
  for (const w of waiting) await clearJoinAlerts(w.household_id, u);
  await q.run('DELETE FROM notifications WHERE user_id = ?', u.id);
  await q.run('DELETE FROM login_codes WHERE email = ?', u.email);
  // The row stays (old bills point at it) but can never be signed into, emailed or found by email again.
  await q.run(
    `UPDATE users SET email = ?, password_hash = NULL, etransfer = '', email_notifications = 0, household_id = NULL,
            deleted_at = now_iso(), sessions_after = ? WHERE id = ?`,
    `deleted-${u.id}@deleted.invalid`, new Date(Date.now() + 1000).toISOString(), u.id
  );
  clearSession(res);
  res.json({ ok: true });
});

/** Is this person an admin of this house? */
export async function isAdmin(householdId, userId) {
  return !!(await q.get("SELECT 1 AS ok FROM household_members WHERE household_id = ? AND user_id = ? AND left_at IS NULL AND role = 'admin'", householdId, userId));
}

/** A house always has an admin: if the last one left, the longest-standing roommate takes over. Returns the new admin, if any. */
export async function ensureAdmin(householdId) {
  if (await q.get("SELECT 1 AS ok FROM household_members WHERE household_id = ? AND left_at IS NULL AND role = 'admin'", householdId)) return null;
  const next = await q.get('SELECT user_id FROM household_members WHERE household_id = ? AND left_at IS NULL ORDER BY joined_at, user_id LIMIT 1', householdId);
  if (!next) return null;
  await q.run("UPDATE household_members SET role = 'admin' WHERE household_id = ? AND user_id = ?", householdId, next.user_id);
  return next.user_id;
}

const adminOnly = (res, what) => res.status(403).json({ error: `Only a house admin can ${what}. Ask an admin (shown in Settings → House).` });

const newCode = () => crypto.randomBytes(4).toString('hex').toUpperCase();

/** Every house this person belongs to, for the house switcher (with unread alerts per house). */
async function myHouseholds(userId) {
  return (
    await q.all(
      `SELECT h.id, h.name, h.color,
              (SELECT COUNT(*) FROM household_members x WHERE x.household_id = h.id AND x.left_at IS NULL)::int AS members,
              (SELECT COUNT(*) FROM notifications n WHERE n.user_id = ? AND n.household_id = h.id AND n.read_at IS NULL)::int AS unread
         FROM household_members m JOIN households h ON h.id = m.household_id
        WHERE m.user_id = ? AND m.left_at IS NULL ORDER BY m.joined_at, h.id`,
      userId, userId
    )
  ).map((h) => ({ id: h.id, name: h.name, color: h.color || COLORS[0], members: h.members, unread: h.unread }));
}

async function householdPayload(id, viewerId = null) {
  if (!id) return null;
  const h = await q.get('SELECT * FROM households WHERE id = ?', id);
  const members = await q.all('SELECT id, name, email, color, etransfer, role FROM active_members WHERE household_id = ? ORDER BY id', id);
  // People who moved out: kept so old bills and the ledger still show their names.
  const formerMembers = await q.all('SELECT id, name, color FROM former_members WHERE household_id = ? ORDER BY id', id);
  const payload = { id: h.id, name: h.name, color: h.color || COLORS[0], inviteCode: h.invite_code, currency: h.currency, members, formerMembers };
  // Only admins see who is waiting to be let in (they're the ones who decide).
  if (viewerId && members.some((m) => m.id === viewerId && m.role === 'admin')) payload.joinRequests = await pendingRequests(id);
  return payload;
}

/** People waiting for an admin to let them into this house, oldest first. */
async function pendingRequests(householdId) {
  return (
    await q.all(
      `SELECT j.id, j.created_at, u.id AS user_id, u.name, u.email, u.color FROM join_requests j JOIN users u ON u.id = j.user_id
        WHERE j.household_id = ? AND j.status = 'pending' ORDER BY j.id`,
      householdId
    )
  ).map((j) => ({ id: j.id, requestedAt: j.created_at, user: { id: j.user_id, name: j.name, email: j.email, color: j.color } }));
}

/** Houses this person has asked to join and is still waiting on. */
async function myPendingJoins(userId) {
  const rows = (
    await q.all(
      `SELECT j.id, j.created_at, h.id AS house_id, h.name, h.color FROM join_requests j JOIN households h ON h.id = j.household_id
        WHERE j.user_id = ? AND j.status = 'pending' ORDER BY j.id`,
      userId
    )
  ).map((j) => ({ id: j.id, requestedAt: j.created_at, house: { id: j.house_id, name: j.name, color: j.color || COLORS[0] } }));
  // Name who can let them in, so the waiting screen can say who to nudge.
  for (const j of rows) {
    const admins = await q.all(
      "SELECT u.name FROM household_members m JOIN users u ON u.id = m.user_id WHERE m.household_id = ? AND m.left_at IS NULL AND m.role = 'admin' ORDER BY u.id",
      j.house.id
    );
    j.admins = admins.map((a) => a.name);
  }
  return rows;
}

const activeAdmins = async (householdId) =>
  (await q.all("SELECT user_id FROM household_members WHERE household_id = ? AND left_at IS NULL AND role = 'admin'", householdId)).map((m) => m.user_id);

/**
 * Use an invite code. Returns null if no house has it, otherwise the house with one of:
 *  - already: they're in it already
 *  - pending: they now have (or already had) a request waiting for an admin
 *  - neither: they joined straight away, which only happens when nobody lives there any more
 *    (no admin is left to approve, e.g. rejoining a house everyone else has moved out of)
 */
// Codes are 8 characters of 0-9 and A-F. Forgive what people do when typing one from a text: spaces, dashes,
// lowercase, and the letter O for a zero.
export const cleanInviteCode = (code) => String(code).toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0');
export const houseForCode = (code) => q.get('SELECT * FROM households WHERE invite_code = ?', cleanInviteCode(code));
export const inviteMiss = "That invite code doesn't match any house. Check it with whoever sent it, or leave it blank and join later.";

export async function joinHousehold(user, code) {
  const h = await houseForCode(code);
  if (!h) return null;
  const already = await q.get('SELECT 1 AS ok FROM household_members WHERE user_id = ? AND household_id = ? AND left_at IS NULL', user.id, h.id);
  if (already) return { ...h, already: true };
  const anyone = await q.get('SELECT 1 AS ok FROM household_members WHERE household_id = ? AND left_at IS NULL', h.id);
  if (!anyone) {
    await addMember(user, h);
    return h;
  }
  const req = await q.get(
    `INSERT INTO join_requests (household_id, user_id) VALUES (?, ?)
     ON CONFLICT (household_id, user_id) WHERE status = 'pending' DO NOTHING RETURNING id`,
    h.id, user.id
  );
  if (req) {
    await notify(await activeAdmins(h.id), {
      type: 'member',
      title: `${user.name} wants to join ${h.name}`,
      body: "They used your invite code. Open Hearth to let them in, or turn them down. They can't see anything until you do.",
      link: '/',
      householdId: h.id,
      fromUser: user.id,
    });
  }
  return { ...h, pending: true };
}

/** Make someone a member (after approval, or straight away into an empty house). The approver isn't told what they just did. */
async function addMember(user, h, approverId = null) {
  const others = (await q.all('SELECT id FROM active_members WHERE household_id = ?', h.id)).map((m) => m.id).filter((id) => id !== approverId);
  await q.run(
    `INSERT INTO household_members (user_id, household_id) VALUES (?, ?)
     ON CONFLICT (user_id, household_id) DO UPDATE SET left_at = NULL, joined_at = now_iso(), role = 'member'`,
    user.id, h.id
  );
  await q.run('UPDATE users SET household_id = ? WHERE id = ?', h.id, user.id);
  // They're in, so any request of theirs still waiting for this house is done with.
  await q.run("UPDATE join_requests SET status = 'approved', decided_at = now_iso() WHERE user_id = ? AND household_id = ? AND status = 'pending'", user.id, h.id);
  await ensureAdmin(h.id); // e.g. rejoining a house everyone else has left
  await logActivity(h.id, user.id, 'member.joined', `${user.name} joined the house`);
  await notify(others, { type: 'member', title: `${user.name} joined ${h.name}`, body: 'You can now split bills with them.', link: '/', householdId: h.id });
}

// You can belong to several houses. Each new one gets its own accent colour so they're easy to tell apart.
r.post('/household', requireUser, async (req, res) => {
  const name = String(req.body.name || '').trim() || 'Our place';
  const currency = /^[A-Z]{3}$/.test(req.body.currency || '') ? req.body.currency : 'CAD';
  const used = new Set((await myHouseholds(req.user.id)).map((h) => h.color));
  const color = HOUSE_COLORS.find((c) => !used.has(c)) || HOUSE_COLORS[used.size % HOUSE_COLORS.length];
  const h = await q.get('INSERT INTO households (name, invite_code, currency, color) VALUES (?, ?, ?, ?) RETURNING id', name.slice(0, 60), newCode(), currency, color);
  await q.run("INSERT INTO household_members (user_id, household_id, role) VALUES (?, ?, 'admin')", req.user.id, h.id);
  await q.run('UPDATE users SET household_id = ? WHERE id = ?', h.id, req.user.id);
  await logActivity(h.id, req.user.id, 'household.created', `${req.user.name} created ${name}`);
  res.status(201).json({ household: await householdPayload(h.id, req.user.id) });
});

r.post('/household/join', requireUser, async (req, res) => {
  const h = await joinHousehold(req.user, String(req.body.code || ''));
  if (!h) return res.status(404).json({ error: "That invite code doesn't match any house. Check it with whoever sent it." });
  if (h.already) return res.status(409).json({ error: `You're already in ${h.name}` });
  if (h.pending) return res.status(202).json({ pending: true, house: { id: h.id, name: h.name }, pendingJoins: await myPendingJoins(req.user.id) });
  res.json({ household: await householdPayload(h.id, req.user.id) });
});

/* ---------- Join requests: an admin lets people in (or doesn't) ---------- */

async function decide(req, res, approve) {
  const hid = req.user.household_id;
  if (!(await isAdmin(hid, req.user.id))) return adminOnly(res, approve ? 'let someone into the house' : 'turn down a request to join');
  const id = toId(req.params.id);
  // Claim the request in one step so two admins clicking at once can't both act on it.
  const jr = await q.get(
    "UPDATE join_requests SET status = ?, decided_at = now_iso(), decided_by = ? WHERE id = ? AND household_id = ? AND status = 'pending' RETURNING user_id",
    approve ? 'approved' : 'rejected', req.user.id, id, hid
  );
  if (!jr) return res.status(404).json({ error: 'That request is no longer waiting. Someone may have already answered it.' });
  const [h, who] = [await q.get('SELECT * FROM households WHERE id = ?', hid), await getUser(jr.user_id)];
  await clearJoinAlerts(hid, who);
  if (approve) {
    await addMember(who, h, req.user.id);
    await notify([who.id], { type: 'member', title: `You're in ${h.name}`, body: `${req.user.name} approved your request to join.`, link: '/', householdId: hid });
  } else {
    await notify([who.id], { type: 'member', title: `Your request to join ${h.name} was turned down`, body: 'Ask a roommate there if you think this was a mistake.', link: null });
  }
  res.json({ household: await householdPayload(hid, req.user.id) });
}
r.post('/household/requests/:id/approve', requireHousehold, (req, res) => decide(req, res, true));
r.post('/household/requests/:id/reject', requireHousehold, (req, res) => decide(req, res, false));

/** Once a request is answered (or taken back), the "X wants to join" alerts no longer need anyone: mark them read. */
async function clearJoinAlerts(householdId, user) {
  const h = await q.get('SELECT name FROM households WHERE id = ?', householdId);
  // Their "wants to join" alert is the only 'member' alert that names who it's from. Older ones didn't, so match those by title.
  await q.run(
    `UPDATE notifications SET read_at = now_iso() WHERE household_id = ? AND type = 'member' AND read_at IS NULL
        AND (from_user = ? OR (from_user IS NULL AND title = ?))`,
    householdId, user.id, `${user.name} wants to join ${h.name}`
  );
}

/** Take back your own request to join. */
r.delete('/join-requests/:id', requireUser, async (req, res) => {
  const id = toId(req.params.id);
  const done = await q.get(
    "UPDATE join_requests SET status = 'cancelled', decided_at = now_iso(), decided_by = ? WHERE id = ? AND user_id = ? AND status = 'pending' RETURNING household_id",
    req.user.id, id, req.user.id
  );
  if (!done) return res.status(404).json({ error: 'That request is no longer waiting' });
  await clearJoinAlerts(done.household_id, req.user);
  res.json({ pendingJoins: await myPendingJoins(req.user.id) });
});

r.patch('/household', requireHousehold, async (req, res) => {
  if (!(await isAdmin(req.user.household_id, req.user.id))) return adminOnly(res, "change the house's name, colour or invite code");
  const name = String(req.body.name || '').trim();
  if (name) await q.run('UPDATE households SET name = ? WHERE id = ?', name.slice(0, 60), req.user.household_id);
  if (HOUSE_COLORS.includes(req.body.color)) await q.run('UPDATE households SET color = ? WHERE id = ?', req.body.color, req.user.household_id);
  if (req.body.regenerateCode) await q.run('UPDATE households SET invite_code = ? WHERE id = ?', newCode(), req.user.household_id);
  res.json({ household: await householdPayload(req.user.household_id, req.user.id) });
});

/** Admins can make other roommates admins, or step someone back down (a house always keeps at least one). */
r.post('/household/members/:id/role', requireHousehold, async (req, res) => {
  const hid = req.user.household_id;
  if (!(await isAdmin(hid, req.user.id))) return adminOnly(res, 'change who is an admin');
  const role = req.body.role === 'admin' ? 'admin' : 'member';
  const target = await q.get('SELECT u.id, u.name, m.role FROM users u JOIN household_members m ON m.user_id = u.id WHERE u.id = ? AND m.household_id = ? AND m.left_at IS NULL', toId(req.params.id), hid);
  if (!target) return res.status(404).json({ error: 'That person is not in your house' });
  // Lock the house while checking, so two admins stepping each other down at the same moment can't leave it with none.
  const changed = await tx(async (t) => {
    await t.get('SELECT id FROM households WHERE id = ? FOR UPDATE', hid);
    if (role === 'member') {
      const others = await t.get("SELECT COUNT(*)::int AS n FROM household_members WHERE household_id = ? AND left_at IS NULL AND role = 'admin' AND user_id <> ?", hid, target.id);
      if (others.n < 1) return false;
    }
    await t.run('UPDATE household_members SET role = ? WHERE household_id = ? AND user_id = ?', role, hid, target.id);
    return true;
  });
  if (!changed) return res.status(409).json({ error: 'A house needs at least one admin. Make someone else an admin first.' });
  if (role !== target.role) {
    await logActivity(hid, req.user.id, 'member.role', role === 'admin' ? `${req.user.name} made ${target.name} an admin` : `${target.name} is no longer an admin`);
    if (target.id !== req.user.id)
      await notify([target.id], {
        type: 'member',
        title: role === 'admin' ? `${req.user.name} made you an admin` : `You're no longer an admin`,
        body: role === 'admin' ? "You can now manage the house's settings, remove roommates and fix anyone's bills." : '',
        link: '/settings?s=house',
        householdId: hid,
      });
  }
  res.json({ household: await householdPayload(hid, req.user.id) });
});

export default r;
