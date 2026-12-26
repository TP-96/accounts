import nodemailer from 'nodemailer';
import { q } from './db.js';

let transport = null;
if (process.env.SMTP_HOST) {
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === '1',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}
// Tests: collect outgoing mail in memory instead of sending it.
if (process.env.MAIL_TEST === '1' && !transport) transport = nodemailer.createTransport({ jsonTransport: true });
export const mailbox = [];
const FROM = process.env.MAIL_FROM || 'Hearth <no-reply@hearth.local>';
export const APP_URL =
  process.env.APP_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:5173');

export const emailEnabled = () => !!transport;

/** The "Open Hearth" link in an alert email. It names the house, so someone in two houses lands on the right one. */
export function emailLink(link, householdId) {
  const path = link || '/';
  return `${APP_URL}${householdId ? `${path}${path.includes('?') ? '&' : '?'}house=${householdId}` : path}`;
}

/**
 * Save an in-app notification for each recipient and email those who opted in.
 * Email failures never fail the request: the in-app copy is the source of truth.
 * Emails are awaited (with a timeout) because serverless functions freeze once they respond.
 */
export async function notify(userIds, { type, title, body = '', link = null, householdId = null, formerToo = false, fromUser = null }) {
  let unique = [...new Set(userIds)];
  // Someone who moved out shouldn't keep getting alerts (and emails) about the old house's bills and comments.
  if (householdId && !formerToo && unique.length) {
    const here = new Set((await q.all('SELECT id FROM active_members WHERE household_id = ? AND id = ANY(?::int[])', householdId, unique)).map((u) => u.id));
    unique = unique.filter((id) => here.has(id));
  }
  if (!unique.length) return;
  const insert = 'INSERT INTO notifications (user_id, type, title, body, link, household_id, from_user) VALUES (?, ?, ?, ?, ?, ?, ?)';
  for (const uid of unique) await q.run(insert, uid, type, title, body, link, householdId, fromUser);
  const house = householdId ? await q.get('SELECT name FROM households WHERE id = ?', householdId) : null;

  const users = await q.all('SELECT id, email, name, email_notifications FROM users WHERE id = ANY(?::int[])', unique);
  const recipients = users.filter((u) => u.email_notifications);

  const url = emailLink(link, householdId);
  await Promise.allSettled(
    recipients.map((r) => {
      const subject = house ? `[${house.name}] ${title}` : title;
      const text = `Hi ${r.name},\n\n${house ? `${house.name}\n` : ''}${title}\n${body}\n\nOpen Hearth: ${url}`;
      if (!transport) {
        if (process.env.NODE_ENV !== 'test') console.log(`[email:dev] to=${r.email} subject="${subject}"`);
        return null;
      }
      const send = transport.sendMail({ from: FROM, to: r.email, subject, text, html: emailHtml(r.name, title, body, url, house?.name) });
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 4000));
      return Promise.race([send, timeout]).catch((err) => console.error('[email] failed for', r.email, err.message));
    })
  );
}

/** Send one email now (awaited, because serverless functions freeze after responding). Throws on failure. */
export async function sendMail({ to, subject, text, html }, timeoutMs = 8000) {
  if (!transport) throw new Error('email is not set up');
  if (process.env.MAIL_TEST === '1') {
    mailbox.push({ to, subject, text });
    if (process.env.NODE_ENV !== 'test') console.log(`[mail:test] to=${to} subject="${subject}"`); // so a developer can read the code
  }
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), timeoutMs));
  await Promise.race([transport.sendMail({ from: FROM, to, subject, text, html }), timeout]);
}

export async function logActivity(householdId, userId, action, summary) {
  await q.run('INSERT INTO activity (household_id, user_id, action, summary) VALUES (?, ?, ?, ?)', householdId, userId, action, summary);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function emailHtml(name, title, body, url, houseName) {
  return `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px;color:#1d1b26">
  <p style="color:#6b6880;margin:0 0 8px">Hi ${esc(name)},${houseName ? ` here's the latest in <strong>${esc(houseName)}</strong>:` : ''}</p>
  <h2 style="margin:0 0 8px;font-size:20px">${esc(title)}</h2>
  <p style="margin:0 0 20px;line-height:1.5">${esc(body)}</p>
  <a href="${esc(url)}" style="display:inline-block;background:#6d5efc;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:600">Open Hearth</a>
</div>`;
}
