import { useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { Pencil, Trash2, Check, Repeat } from 'lucide-react';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { money, shortDate, CATEGORY_LABELS, timeAgo, today } from '../lib/format.js';
import { useActions } from '../components/Layout.jsx';
import { Avatar, Loading, Modal } from '../components/ui.jsx';
import { Page, Section, Row, Empty } from '../components/page.jsx';

const SPLIT_LABEL = { equal: 'Split equally', exact: 'Split by amount', percent: 'Split by percent', shares: 'Split by shares' };

export default function BillDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { user, household, memberById, toast, bump, isAdmin } = useSession();
  const actions = useActions();
  const { data, error } = useData(`/bills/${id}`);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(null);

  if (error)
    return (
      <Empty
        title="That bill doesn't exist anymore"
        action={
          <Link to="/bills" className="btn">
            Back to bills
          </Link>
        }
      >
        It may have been deleted.
      </Empty>
    );
  if (!data) return <Loading />;
  const b = data.bill;
  const payer = memberById(b.paidBy);
  const creator = memberById(b.createdBy);

  const payShare = async (userId) => {
    setBusy(userId);
    try {
      await api.post(`/bills/${b.id}/pay-share`, { method: 'etransfer', date: today() });
      toast('Your share is marked as paid');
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
    <Page
      back={{ to: '/bills', label: 'Bills' }}
      title={b.title}
      sub={
        <>
          {CATEGORY_LABELS[b.category]}, {shortDate(b.date)}
          {b.recurringId && (
            <>
              {', '}
              <Repeat size={13} className="inline-icon" /> repeats
            </>
          )}
        </>
      }
      actions={
        b.createdBy === user.id || isAdmin ? (
          <>
            <button className="btn btn-sm" onClick={() => actions.editBill(b)}>
              <Pencil size={15} /> Edit
            </button>
            <button className="btn btn-sm btn-danger" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={15} /> Delete
            </button>
          </>
        ) : (
          <p className="faint">
            {household.members.some((m) => m.id === b.createdBy)
              ? `Only ${creator?.name || 'the person who added it'} or a house admin can edit or delete this bill.`
              : `${creator?.name || 'Whoever added it'} has moved out, so only a house admin can edit or delete this bill now.`}{' '}
            Leave a comment below to ask for a change.
          </p>
        )
      }
    >
      <div className="split">
        <div>
          <div className="bill-amt">{money(b.amountCents)}</div>
          <p className="muted bill-paid">
            Paid by <strong>{b.paidBy === user.id ? 'you' : payer?.name || 'a former roommate'}</strong>. {SPLIT_LABEL[b.splitType]} between {b.shares.length}.
          </p>
          {b.description && <p className="desc">{b.description}</p>}

          <Section title="Who still owes what">
            <ul className="rows">
              {b.shares.map((s) => {
                const isPayer = s.userId === b.paidBy;
                const outstanding = s.shareCents - s.paidCents;
                const settled = isPayer || outstanding <= 0;
                const canPay = !settled && s.userId === user.id;
                return (
                  <Row
                    key={s.userId}
                    lead={<Avatar user={{ name: s.name, color: s.color }} />}
                    title={s.userId === user.id ? `${s.name} (you)` : s.name}
                    meta={`Share ${money(s.shareCents)}${s.percent != null ? `, ${s.percent}%` : ''}${s.units != null ? `, ${s.units} ${s.units === 1 ? 'share' : 'shares'}` : ''}`}
                    end={
                      isPayer ? (
                        <span className="tag tag-neutral">Paid the bill</span>
                      ) : settled ? (
                        <span className="tag tag-paid">
                          <Check size={14} /> Settled
                        </span>
                      ) : canPay ? (
                        <button className="btn btn-sm btn-primary" disabled={busy === s.userId} onClick={() => payShare(s.userId)}>
                          {`I paid ${money(outstanding)}`}
                        </button>
                      ) : (
                        <span className="tag tag-due">Owes {money(outstanding)}</span>
                      )
                    }
                  />
                );
              })}
            </ul>
          </Section>

          <Comments billId={b.id} />
        </div>
        <Section as="aside" className="split-aside" title="About this bill">
          <div className="stack tight">
            <p className="faint">
              Added by {creator?.name || 'a former roommate'} {timeAgo(b.createdAt)}
              {b.updatedAt && `, edited ${timeAgo(b.updatedAt)}`}.
            </p>
            <p className="faint">
              {b.paidBy === user.id
                ? 'A roommate\'s share shows as settled once they\'ve paid you back, however they did it ("I paid" on this bill, "Pay back" on the home page, or a recorded payment), or once it\'s cancelled out by money you owe them for other bills.'
                : `Tap "I paid" once you've sent ${payer?.name || 'them'} your share. Paid them back some other way, like "Pay back" on the home page? That counts here too, oldest bills first. Money ${payer?.name || 'they'} owes you for other bills cancels out your share as well.`}
            </p>
          </div>
        </Section>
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
    </Page>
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
    <Section title="Comments">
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
        <p className="faint">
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
    </Section>
  );
}
