import { Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { money, METHOD_LABELS } from '../lib/format.js';
import RowDate from '../components/RowDate.jsx';
import { useActions } from '../components/Layout.jsx';
import MoneyTabs from '../components/MoneyTabs.jsx';
import { Avatar, Loading } from '../components/ui.jsx';

export default function Settle() {
  const { user, memberById, toast, bump, isAdmin } = useSession();
  const actions = useActions();
  const { data: bal } = useData('/balances');
  const { data: pay } = useData('/payments');

  if (!bal) return <Loading />;
  const name = (id) => (id === user.id ? 'You' : memberById(id)?.name || 'A former roommate');

  const remove = async (p) => {
    if (!window.confirm(`Remove the ${money(p.amountCents)} payment from ${name(p.fromUser)} to ${name(p.toUser)}?`)) return;
    try {
      await api.del(`/payments/${p.id}`);
      toast('Payment removed, balances recalculated');
      bump();
    } catch (err) {
      toast(err.message);
    }
  };

  return (
    <>
      <MoneyTabs />
      <div className="page-head">
        <div>
          <h1>Settle up</h1>
          <p className="muted">Sent a roommate money? Record it here so everyone's balance updates.</p>
        </div>
        <button className="btn btn-primary" onClick={() => actions.recordPayment()}>
          <Plus size={18} /> Record a payment
        </button>
      </div>

      <div className="two-col">
        <div>
          <section className="section">
            <div className="section-head">
              <h2>You and each roommate</h2>
            </div>
            {bal.me.people.length === 0 && <p className="muted">No roommates here yet. Send them the invite link from Home.</p>}
            <ul className="rows">
              {bal.me.people.map(({ user: u, balanceCents: b }) => (
                <li key={u.id} className="row with-avatar">
                  <Avatar user={u} />
                  <span className="row-main">
                    <span className="row-title">{u.name}</span>
                    <span className={`row-meta ${b > 0 ? 'owed' : b < 0 ? 'owe' : ''}`}>
                      {b === 0 ? 'All square' : b > 0 ? `Owes you ${money(b)}` : `You owe ${money(b)}`}
                    </span>
                  </span>
                  <span className="row-end">
                    {b < 0 && (
                      <button className="btn btn-sm btn-primary" onClick={() => actions.recordPayment({ toUser: u.id, amountCents: -b })}>
                        Pay back {money(b)}
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Payments so far</h2>
            </div>
            {!pay ? (
              <Loading />
            ) : pay.payments.length === 0 ? (
              <p className="muted">No payments recorded yet. When you pay someone back, it shows up here.</p>
            ) : (
              <ul className="rows">
                {pay.payments.map((p) => (
                  <li key={p.id} className="row">
                    <RowDate iso={p.date} />
                    <span className="row-main">
                      <span className="row-title">
                        {name(p.fromUser)} paid {name(p.toUser).replace(/^You$/, 'you')}
                      </span>
                      <span className="row-meta">
                        {METHOD_LABELS[p.method]}
                        {p.note ? `, ${p.note}` : ''}
                      </span>
                    </span>
                    <span className="row-end">
                      <span className="row-amt">{money(p.amountCents)}</span>
                      {(isAdmin || p.fromUser === user.id || p.toUser === user.id) && (
                        <button className="btn btn-sm btn-ghost icon-btn" onClick={() => remove(p)} aria-label="Remove this payment (if it was a mistake)" title="Remove (if it was a mistake)">
                          <Trash2 size={16} />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="aside section">
          <div className="section-head">
            <h2>How settling up works</h2>
          </div>
          <ol className="faint how-to">
            <li>Send the money however you like: e-Transfer, cash, anything.</li>
            <li>Tap <strong>Pay back</strong> next to their name (or <strong>Record a payment</strong>) so Hearth knows.</li>
            <li>Only the person who sent the money records it. If someone paid you, they record it.</li>
          </ol>
        </aside>
      </div>
    </>
  );
}
