import { Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { money, shortDate, METHOD_LABELS } from '../lib/format.js';
import { useActions } from '../components/Layout.jsx';
import MoneyTabs from '../components/MoneyTabs.jsx';
import { Avatar, Loading } from '../components/ui.jsx';
import { Page, Section, Row } from '../components/page.jsx';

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
    <Page
      title="Settle up"
      sub="Sent a roommate money? Record it here so everyone's balance updates."
      actions={
        <button className="btn btn-primary" onClick={() => actions.recordPayment()}>
          <Plus size={18} /> Record a payment
        </button>
      }
      tabs={<MoneyTabs />}
    >
      <div className="split">
        <div>
          <Section title="You and each roommate">
            {bal.me.people.length === 0 && <p className="muted">No roommates here yet. Send them the invite link from Home.</p>}
            <ul className="rows">
              {bal.me.people.map(({ user: u, balanceCents: b }) => (
                <Row
                  key={u.id}
                  lead={<Avatar user={u} />}
                  title={u.name}
                  meta={<span className={b > 0 ? 'owed' : b < 0 ? 'owe' : ''}>{b === 0 ? 'All square' : b > 0 ? `Owes you ${money(b)}` : `You owe ${money(b)}`}</span>}
                  end={
                    b < 0 && (
                      <button className="btn btn-sm btn-primary" onClick={() => actions.recordPayment({ toUser: u.id, amountCents: -b })}>
                        Pay back {money(b)}
                      </button>
                    )
                  }
                />
              ))}
            </ul>
          </Section>

          <Section title="Payments so far">
            {!pay ? (
              <Loading />
            ) : pay.payments.length === 0 ? (
              <p className="muted">No payments recorded yet. When you pay someone back, it shows up here.</p>
            ) : (
              <ul className="rows">
                {pay.payments.map((p) => (
                  <Row
                    key={p.id}
                    className="has-date"
                    date={shortDate(p.date)}
                    title={`${name(p.fromUser)} paid ${name(p.toUser).replace(/^You$/, 'you')}`}
                    meta={`${METHOD_LABELS[p.method]}${p.note ? `, ${p.note}` : ''}`}
                    amount={money(p.amountCents)}
                    end={
                      (isAdmin || p.fromUser === user.id || p.toUser === user.id) && (
                        <button className="btn btn-sm btn-ghost icon-btn" onClick={() => remove(p)} aria-label="Remove this payment (if it was a mistake)" title="Remove (if it was a mistake)">
                          <Trash2 size={16} />
                        </button>
                      )
                    }
                  />
                ))}
              </ul>
            )}
          </Section>
        </div>

        <Section as="aside" className="split-aside" title="How settling up works">
          <ol className="faint how-to">
            <li>Send the money however you like: e-Transfer, cash, anything.</li>
            <li>
              Tap <strong>Pay back</strong> next to their name (or <strong>Record a payment</strong>) so Hearth knows.
            </li>
            <li>Only the person who sent the money records it. If someone paid you, they record it.</li>
          </ol>
        </Section>
      </div>
    </Page>
  );
}
