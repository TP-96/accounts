import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { timeAgo } from '../lib/format.js';
import { Loading } from '../components/ui.jsx';
import { HouseChip } from '../components/HouseSwitcher.jsx';

export default function Notifications() {
  const { setUnread, bump, toast, emailEnabled, user, household, households, switchHouse } = useSession();
  const nav = useNavigate();
  const { data } = useData('/notifications');

  // Mark what's on screen read a moment after the page opens, so unread dots are visible first. Only those: an alert
  // that arrives in the meantime hasn't been seen, so it stays unread for the next visit.
  useEffect(() => {
    if (!data?.unread) return undefined;
    const ids = data.notifications.filter((n) => !n.read).map((n) => n.id);
    if (!ids.length) return undefined;
    const t = setTimeout(async () => {
      try {
        const older = data.notifications.length >= 100; // the page is full: older ones can't be shown, so clear them too
        await api.post('/notifications/read', { ids, olderThan: older ? Math.min(...data.notifications.map((n) => n.id)) : undefined });
        setUnread((u) => Math.max(0, u - (older ? data.unread : ids.length)));
      } catch {
        /* offline: they stay unread and get marked next time */
      }
    }, 1500);
    return () => clearTimeout(t);
  }, [data, setUnread]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Notifications</h1>
          <p className="muted">
            New bills, payments and reminders.{' '}
            {user.emailNotifications
              ? emailEnabled
                ? `Also emailed to ${user.email}.`
                : 'Email delivery is not set up on this server yet.'
              : 'Email copies are off — turn them on in Settings.'}
          </p>
        </div>
        {data?.unread > 0 && (
          <button
            className="btn btn-sm"
            onClick={async () => {
              try {
                await api.post('/notifications/read');
                setUnread(0);
                bump();
              } catch (e) {
                toast(e.message);
              }
            }}
          >
            Mark all read
          </button>
        )}
      </div>
      <section>
        {!data ? (
          <Loading />
        ) : data.notifications.length === 0 ? (
          <div className="empty">
            <h3>You're all caught up</h3>
            <p>When a roommate adds a bill you're on, it lands here.</p>
          </div>
        ) : (
          <div>
            {data.notifications.map((n) => (
              <Link
                key={n.id}
                to={n.link || '/'}
                className={`notif ${n.read ? '' : 'unread'}`}
                onClick={async (e) => {
                  // An alert from another house: switch to it first, so the bill it links to exists.
                  if (n.house && n.house.id !== household.id) {
                    e.preventDefault();
                    await switchHouse(n.house.id);
                    nav(n.link || '/');
                  }
                }}
              >
                <span className="dot" aria-hidden="true" />
                <div className="row-main">
                  {households.length > 1 && n.house && <HouseChip house={n.house} />}
                  <div className="row-title">{n.title}</div>
                  {n.body && <div className="muted" style={{ fontSize: '0.925rem' }}>{n.body}</div>}
                  <div className="row-meta">
                    {timeAgo(n.createdAt)}
                    {!n.read && <span className="sr-only">, unread</span>}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
