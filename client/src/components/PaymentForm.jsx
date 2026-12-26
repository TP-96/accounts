import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { money, parseCents, today, METHOD_LABELS } from '../lib/format.js';
import { Modal, ErrorNote } from './ui.jsx';

export default function PaymentForm({ initial = {}, onClose }) {
  const { user, household, toast, bump } = useSession();
  const members = household.members;
  const others = members.filter((m) => m.id !== user.id);
  const firstOther = others[0]?.id;
  const { data: bal } = useData('/balances');
  const owedTo = (id) => {
    const b = bal?.me.people.find((p) => p.user.id === id)?.balanceCents || 0;
    return b < 0 ? -b : 0; // what you owe them
  };
  // Start with the first person you owe money to, if you didn't pick someone.
  const [picked, setToUser] = useState(initial.toUser || firstOther);
  const toUser = others.some((m) => m.id === picked) ? picked : ''; // the one picked may move out while this is open
  const [amount, setAmount] = useState(initial.amountCents ? (initial.amountCents / 100).toFixed(2) : '');
  const [amountTouched, setAmountTouched] = useState(false);
  const setTo = (id) => {
    setToUser(id);
    if (!amountTouched) setAmount(owedTo(id) ? (owedTo(id) / 100).toFixed(2) : '');
  };
  const prefilled = useRef(false);
  useEffect(() => {
    // Balances arrive a moment after the form opens: fill in what you owe, unless you've typed something.
    // Only the first time: if balances reload while the form is open, don't switch the person you picked.
    if (!bal || amountTouched || prefilled.current) return;
    prefilled.current = true;
    let id = toUser;
    if (!initial.toUser) {
      const firstOwed = others.find((m) => owedTo(m.id) > 0);
      if (firstOwed) id = firstOwed.id;
      setToUser(id);
    }
    if (owedTo(id)) setAmount((owedTo(id) / 100).toFixed(2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bal]);
  const [method, setMethod] = useState('etransfer');
  const [date, setDate] = useState(today());
  const [note, setNote] = useState(initial.note || '');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  const name = (id) => (id === user.id ? 'You' : members.find((m) => m.id === id)?.name);

  async function submit(e) {
    e.preventDefault();
    const cents = parseCents(amount);
    if (!cents || cents <= 0) return setError(new Error('Enter an amount more than $0'));
    if (!toUser || toUser === user.id) return setError(new Error('Pick who you paid'));
    setSaving(true);
    try {
      await api.post('/payments', { toUser, amountCents: cents, method, date: date || today(), note });
      toast(`Recorded: you paid ${name(toUser)} ${money(cents)}`);
      bump();
      onClose();
    } catch (err) {
      setError(err);
      setSaving(false);
    }
  }

  if (!others.length)
    return (
      <Modal title="Record a payment" onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose}>OK</button>}>
        <p className="muted">Nobody else is in {household.name} yet, so there's nobody to pay. Send your roommates the invite link from Home, and once you've let them in you can record payments to them.</p>
      </Modal>
    );

  return (
    <Modal
      title="Record a payment"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="pay-form" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Record payment'}
          </button>
        </>
      }
    >
      <form id="pay-form" className="form-grid" onSubmit={submit} noValidate>
        <p className="muted">For money you've already sent a roommate. Balances update right away. If someone paid you, they record it, not you.</p>
        <label className="field">
          <span>Who did you pay?</span>
          <select className="select" value={toUser} onChange={(e) => setTo(Number(e.target.value))}>
            {!toUser && <option value="">Pick someone</option>}
            {others.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {toUser && bal && (
          <p className="faint" style={{ margin: '-6px 0 0' }}>
            {owedTo(toUser) ? `You owe ${name(toUser)} ${money(owedTo(toUser))} right now.` : `You don't owe ${name(toUser)} anything right now.`}
          </p>
        )}
        {toUser && (() => {
          const to = members.find((m) => m.id === toUser);
          if (!to) return null;
          return to.etransfer ? (
            <div className="note pay-to">
              <span>
                Send {to.name} an e-Transfer at <strong>{to.etransfer}</strong>
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(to.etransfer);
                    toast('Copied');
                  } catch {
                    toast(to.etransfer);
                  }
                }}
              >
                Copy
              </button>
            </div>
          ) : (
            <p className="faint">{to.name} hasn't saved their e-Transfer email or phone in Hearth yet. Ask them, or they can add it in Settings.</p>
          );
        })()}
        <label className="field">
          <span>Amount</span>
          <div className="input-money amount-hero">
            <input className="input num" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => { setAmountTouched(true); setAmount(e.target.value); }} aria-label="Amount in dollars" />
          </div>
        </label>
        {toUser && bal && parseCents(amount) > owedTo(toUser) && (
          <p className="faint" style={{ margin: '-6px 0 0' }}>
            That's {money(parseCents(amount) - owedTo(toUser))} more than you owe, so {name(toUser)} will owe you that back.
          </p>
        )}
        <div className="row-2">
          <label className="field">
            <span>How did you pay?</span>
            <select className="select" value={method} onChange={(e) => setMethod(e.target.value)}>
              {Object.entries(METHOD_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span>Note (optional)</span>
          <input className="input" placeholder="e.g. Hydro and internet" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        </label>
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}
