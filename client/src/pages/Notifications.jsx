import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { timeAgo } from '../lib/format.js';
import { Loading } from '../components/ui.jsx';
import { Page, Row, Empty } from '../components/page.jsx';
import { HouseChip } from '../components/HouseSwitcher.jsx';

export default function Notifications() {
  const { setUnread, bump, emailEnabled, user, household, households, switchHouse, toast } = useSession();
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
        await api.post('/notifications/read', { ids });
        setUnread((u) => Math.max(0, u - ids.length));
      } catch {
        /* offline: they stay unread and get marked next time */
      }
    }, 1500);
    return () => clearTimeout(t);
  }, [data, setUnread]);

  return (
    <Page
      title="Notifications"
      sub={
        <>
          New bills, payments and reminders.{' '}
          {user.emailNotifications
            ? emailEnabled
              ? `Also emailed to ${user.email}.`
              : 'Email delivery is not set up on this server yet.'
            : 'Email copies are off — turn them on in Settings.'}
        </>
      }
      actions={
        data?.unread > 0 && (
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
        )
      }
    >
      {!data ? (
        <Loading />
      ) : data.notifications.length === 0 ? (
        <Empty title="You're all caught up">When a roommate adds a bill you're on, it lands here.</Empty>
      ) : (
        <ul className="rows">
          {data.notifications.map((n) => (
            <Row
              key={n.id}
              to={n.link || '/'}
              className={`quiet${n.read ? '' : ' unread'}`}
              onClick={async (e) => {
                // An alert from another house: switch to it first, so the bill it links to exists.
                if (n.house && n.house.id !== household.id) {
                  e.preventDefault();
                  await switchHouse(n.house.id);
                  nav(n.link || '/');
                }
              }}
              lead={<span className="dot" aria-hidden="true" />}
              title={
                <>
                  {households.length > 1 && n.house && <HouseChip house={n.house} />}
                  {n.title}
                  {n.body && <span className="body">{n.body}</span>}
                </>
              }
              meta={
                <>
                  {timeAgo(n.createdAt)}
                  {!n.read && <span className="sr-only">, unread</span>}
                </>
              }
            />
          ))}
        </ul>
      )}
    </Page>
  );
}
