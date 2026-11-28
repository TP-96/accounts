import { useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { ArrowLeft, Pencil, Trash2, Check, Repeat } from 'lucide-react';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { money, shortDate, CATEGORY_LABELS, timeAgo, today } from '../lib/format.js';
import { useActions } from '../components/Layout.jsx';
import { Avatar, Loading, Modal } from '../components/ui.jsx';
import { burstFromToast, confetti } from '../lib/fx.js';

const SPLIT_LABEL = { equal: 'Split equally', exact: 'Split by amount', percent: 'Split by percent', shares: 'Split by shares' };

export default function BillDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { user, memberById, toast, bump, isAdmin } = useSession();
  const actions = useActions();
  const { data, error } = useData(`/bills/${id}`);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(null);

  if (error)
    return (
      <div className="empty">
        <h3>That bill doesn't exist anymore</h3>
        <p>It may have been deleted.</p>
        <Link to="/bills" className="btn">
          Back to bills
        </Link>
      </div>
    );
  if (!data) return <Loading />;
  const b = data.bill;
  const payer = memberById(b.paidBy);
  const creator = memberById(b.createdBy);

  const payShare = async (userId) => {
    setBusy(userId);
    try {
      await api.post(`/bills/${b.id}/pay-share`, { method: 'etransfer', date: today() });
      // If that brought you to exactly $0 with whoever paid, celebrate like any other settle-up.
      const bal = await api.get('/balances').catch(() => null);
      const left = bal?.me.people.find((p) => p.user.id === b.paidBy)?.balanceCents;
      if (left === 0) {
        toast(`All square with ${payer?.name || 'them'}`, { kind: 'square' });
        confetti();
      } else {
        toast('Your share is marked as paid', { kind: 'paid' });
        burstFromToast(null, { count: 12, spread: 0.7 });
      }
      bump();
    } catch (e) {
      toast(e.message);
    }
    setBusy(null);
  };

  const remove = async () => {
    try {
      await api.del(`/bills/${b.id}`);
    } catch (e) {
      setConfirmDelete(false);
      return toast(e.message);
    }
    toast(`Deleted "${b.title}"`);
    bump();
    nav('/bills');
  };

  return (
    <>
      <Link to="/bills" className="btn btn-ghost btn-sm" style={{ marginBottom: 16, paddingLeft: 4 }}>
        <ArrowLeft size={16} /> Bills
      </Link>

      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <h1>{b.title}</h1>
          <p className="muted">
            {CATEGORY_LABELS[b.category]}, {shortDate(b.date)}
            {b.recurringId && (
              <>
                {', '}
                <Repeat size={13} style={{ verticalAlign: '-1px' }} /> repeats
              </>
            )}
          </p>
        </div>
        {b.createdBy === user.id || isAdmin ? (
          <div className="inline-actions">
            <button className="btn btn-sm" onClick={() => actions.editBill(b)}>
              <Pencil size={15} /> Edit
            </button>
            <button className="btn btn-sm btn-danger" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={15} /> Delete
            </button>
          </div>
        ) : (
          <p className="faint" style={{ maxWidth: '26ch', fontSize: '0.875rem', margin: 0 }}>
            Only {creator?.name || 'the person who added it'} or a house admin can edit or delete this bill. Leave a comment below to ask for a change.
          </p>
        )}
      </div>

      <div className="two-col">
        <section>
          <div className="bill-amt">{money(b.amountCents)}</div>
          <p className="muted" style={{ margin: '6px 0 20px' }}>
            Paid by <strong>{b.paidBy === user.id ? 'you' : payer?.name || 'a former roommate'}</strong>. {SPLIT_LABEL[b.splitType]} between {b.shares.length}.
          </p>
          {b.description && <p className="desc" style={{ marginBottom: 24 }}>{b.description}</p>}

          <div className="month-label">Who still owes what</div>
          <ul className="rows">
            {b.shares.map((s) => {
              const isPayer = s.userId === b.paidBy;
              const outstanding = s.shareCents - s.paidCents;
              const settled = isPayer || outstanding <= 0;
              const canPay = !settled && s.userId === user.id;
              return (
                <li key={s.userId} className="row with-avatar">
                  <Avatar user={{ name: s.name, color: s.color }} />
                  <span className="row-main">
                    <span className="row-title">{s.userId === user.id ? `${s.name} (you)` : s.name}</span>
                    <span className="row-meta">
                      Share {money(s.shareCents)}
                      {s.percent != null ? `, ${s.percent}%` : ''}
                      {s.units != null ? `, ${s.units} ${s.units === 1 ? 'share' : 'shares'}` : ''}
                    </span>
                  </span>
                  <span className="row-end">
                    {isPayer ? (
                      <span className="tag tag-neutral">Paid the bill</span>
                    ) : settled ? (
                      <span className="tag tag-paid">
                        <Check size={14} /> Paid back
                      </span>
                    ) : canPay ? (
                      <button className="btn btn-sm btn-primary" disabled={busy === s.userId} onClick={() => payShare(s.userId)}>
                        {`I paid ${money(outstanding)}`}
                      </button>
                    ) : (
                      <span className="tag tag-due">Owes {money(outstanding)}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>

          <Comments billId={b.id} />
        </section>
        <aside className="aside">
          <h3 style={{ marginBottom: 8 }}>About this bill</h3>
          <p className="faint">
            Added by {creator?.name || 'a former roommate'} {timeAgo(b.createdAt)}
            {b.updatedAt && `, edited ${timeAgo(b.updatedAt)}`}.
          </p>
          <p className="faint" style={{ marginTop: 10 }}>
            {b.paidBy === user.id
              ? 'When roommates pay you back, their share shows as paid back here, however they paid you: "I paid" on this bill, "Pay back" on the home page, or a recorded payment.'
              : `Tap "I paid" once you've sent ${payer?.name || 'them'} your share. Paid them back some other way, like "Pay back" on the home page? That counts here too, oldest bills first.`}
          </p>
        </aside>
      </div>

      {confirmDelete && (
        <Modal
          title="Delete this bill?"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>
                Keep it
              </button>
              <button className="btn btn-danger" onClick={remove}>
                Delete bill
              </button>
            </>
          }
        >
          <p>
            "{b.title}" ({money(b.amountCents)}) will stop counting toward balances. Everyone on it gets notified. Payments already recorded stay in the ledger.
          </p>
        </Modal>
      )}
    </>
  );
}

/** Comments thread: everyone on the bill is notified of new comments. */
function Comments({ billId }) {
  const { user, toast, bump } = useSession();
  const { data } = useData(`/bills/${billId}/comments`);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  async function post(e) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api.post(`/bills/${billId}/comments`, { body: text });
      setText('');
      bump();
    } catch (err) {
      toast(err.message);
    }
    setBusy(false);
  }

  async function remove(c) {
    try {
      await api.del(`/comments/${c.id}`);
      toast('Comment deleted');
    } catch (e) {
      toast(e.message);
    }
    bump();
  }

  return (
    <div style={{ marginTop: 30 }}>
      <div className="month-label">Comments</div>
      {data?.comments.length ? (
        <ul className="comments">
          {data.comments.map((c) => (
            <li key={c.id}>
              <Avatar user={c.user} size="sm" />
              <div className="comment-main">
                <div className="comment-meta">
                  <strong>{c.user.id === user.id ? 'You' : c.user.name}</strong> {timeAgo(c.createdAt)}
                  {c.user.id === user.id && (
                    <button className="btn-link comment-del" onClick={() => remove(c)}>
                      Delete
                    </button>
                  )}
                </div>
                <p>{c.body}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="faint" style={{ padding: '12px 0' }}>
          No comments yet. Ask a question or leave a note; everyone on this bill gets notified.
        </p>
      )}
      <form className="comment-form" onSubmit={post}>
        <textarea
          className="textarea"
          rows={2}
          placeholder="Write a comment"
          value={text}
          maxLength={1000}
          onChange={(e) => setText(e.target.value)}
          aria-label="Write a comment"
        />
        <button className="btn" disabled={busy || !text.trim()}>
          Post comment
        </button>
      </form>
    </div>
  );
}
