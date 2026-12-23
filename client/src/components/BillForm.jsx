import { useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { money, parseCents, today, shortDate, CATEGORY_LABELS } from '../lib/format.js';
import { Avatar, Modal, ErrorNote } from './ui.jsx';
import ReceiptScanner from './ReceiptScanner.jsx';
import { missedRepeats } from '../lib/repeat.js';

const SPLIT_HELP = {
  equal: 'Everyone ticked pays the same.',
  exact: 'Type how many dollars each person pays.',
  percent: 'Give each person a percentage. They need to add up to 100.',
  shares: 'Give someone 2 shares to pay double, e.g. a couple.',
};

const SPLITS = [
  ['equal', 'Equally'],
  ['exact', 'Amounts'],
  ['percent', 'Percent'],
  ['shares', 'Shares'],
];

/** A typed percent or share count; "33,3" (decimal comma) counts as 33.3 rather than nothing. */
const num = (v) => Number(String(v ?? '').trim().replace(',', '.'));

/** Split cents in proportion to weights; leftover cents go to the biggest fractions (as on the server). */
function largestRemainder(totalCents, rows, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = rows.map((r, i) => {
    const exact = (totalCents * weights[i]) / sum;
    return { id: r.userId, c: Math.floor(exact), f: exact - Math.floor(exact), i };
  });
  let rem = totalCents - raw.reduce((a, x) => a + x.c, 0);
  [...raw].sort((a, b) => b.f - a.f || a.i - b.i).forEach((x) => {
    if (rem > 0) {
      x.c += 1;
      rem -= 1;
    }
  });
  return Object.fromEntries(raw.map((x) => [x.id, x.c]));
}

/** Mirror of the server's split maths so people see exactly what each person will owe. */
function preview(splitType, totalCents, rows) {
  const on = rows.filter((r) => r.on);
  if (!on.length || !totalCents) return { shares: {}, ok: false, msg: on.length ? 'Enter an amount' : 'Pick at least one person' };
  if (splitType === 'equal') {
    const base = Math.floor(totalCents / on.length);
    let rem = totalCents - base * on.length;
    const shares = {};
    on.forEach((r) => {
      shares[r.userId] = base + (rem-- > 0 ? 1 : 0);
    });
    return { shares, ok: true, msg: `${money(base)} each${totalCents % on.length ? ' (a cent or two extra for some)' : ''}` };
  }
  if (splitType === 'exact') {
    const shares = {};
    let sum = 0;
    for (const r of on) {
      const c = parseCents(r.value) ?? 0;
      shares[r.userId] = c;
      sum += c;
    }
    const left = totalCents - sum;
    if (left === 0) return { shares, ok: true, msg: 'Adds up to the total' };
    return { shares, ok: false, msg: left > 0 ? `${money(left)} left to assign` : `${money(-left)} over the total` };
  }
  if (splitType === 'shares') {
    // Mirrors the server's largest-remainder split so the preview matches to the cent.
    const units = on.map((r) => Math.max(0, num(r.value) || 0));
    const sum = units.reduce((a, b) => a + b, 0);
    if (sum <= 0) return { shares: {}, ok: false, msg: 'Give at least one person a share' };
    const shares = largestRemainder(totalCents, on, units);
    return { shares, ok: true, msg: `${sum} ${sum === 1 ? 'share' : 'shares'} in total, ${money(Math.round(totalCents / sum))} per share` };
  }
  const pcts = on.map((r) => Math.max(0, num(r.value) || 0));
  const pctSum = pcts.reduce((a, b) => a + b, 0);
  const left = Math.round((100 - pctSum) * 1000) / 1000;
  // Same largest-remainder rounding as the server, so the preview matches to the cent.
  const shares = pctSum > 0 ? largestRemainder(totalCents, on, pcts) : {};
  // Same tolerance as the server (0.001), so a split the preview passes is never refused on save.
  if (Math.abs(pctSum - 100) <= 0.001) return { shares, ok: true, msg: 'Adds up to 100%' };
  return { shares, ok: false, msg: left > 0 ? `${left}% left to assign` : `${-left}% over 100%` };
}

export default function BillForm({ bill, initial = {}, onClose, onSaved }) {
  const { user, household, toast, bump } = useSession();
  const editing = !!bill;
  // Someone on an old bill may have moved out since: keep them on it, so fixing a typo doesn't drop their share.
  const formerOnBill = editing ? (household.formerMembers || []).filter((f) => f.id === bill.paidBy || bill.shares.some((s) => s.userId === f.id)) : [];
  const members = [...household.members, ...formerOnBill.map((f) => ({ ...f, former: true }))];
  const label = (m) => (m.id === user.id ? 'You' : m.former ? `${m.name} (moved out)` : m.name);

  const [amount, setAmount] = useState(bill ? (bill.amountCents / 100).toFixed(2) : '');
  const [title, setTitle] = useState(bill?.title || initial.title || '');
  const [description, setDescription] = useState(bill?.description || initial.description || '');
  const [category, setCategory] = useState(bill?.category || initial.category || 'other');
  const [date, setDate] = useState(bill?.date || today());
  const [paidBy, setPaidBy] = useState(bill?.paidBy || user.id);
  const [splitType, setSplitType] = useState(bill?.splitType || 'equal');
  const [repeat, setRepeat] = useState('none');
  // Editing a bill from a series that's still repeating: offer to change the bills still to come, too.
  const { data: rec } = useData(editing && bill.recurringId ? '/recurring' : null);
  const series = editing && bill.recurringId ? rec?.recurring.find((r) => r.id === bill.recurringId) : null;
  const [alsoFuture, setAlsoFuture] = useState(false);
  const [savedRows, setRows] = useState(() =>
    members.map((m) => {
      const s = bill?.shares.find((x) => x.userId === m.id);
      return {
        userId: m.id,
        on: bill ? !!s : true,
        value: s ? (bill.splitType === 'percent' ? String(s.percent ?? '') : bill.splitType === 'shares' ? String(s.units ?? 1) : (s.shareCents / 100).toFixed(2)) : '',
      };
    })
  );
  // The house's roster refreshes in the background while this form is open (every 20 seconds, and when you come back to
  // the tab). Keep one row per person on it now: someone just let in starts unticked, so nobody's share changes behind your
  // back, and someone who just moved out is dropped instead of staying on the split where you can't see or untick them.
  const memberKey = members.map((m) => m.id).join(',');
  const rows = useMemo(
    () => members.map((m) => savedRows.find((r) => r.userId === m.id) || { userId: m.id, on: false, value: '' }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [savedRows, memberKey]
  );
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  // Fields filled from a scanned receipt -> confidence; cleared as soon as the person edits that field.
  const [filled, setFilled] = useState({});
  const touched = useRef(new Set());

  const edit = (field, setter) => (e) => {
    touched.current.add(field);
    setFilled((f) => {
      if (!(field in f)) return f;
      const n = { ...f };
      delete n[field];
      return n;
    });
    setter(e.target.value);
  };

  function applyScan(r) {
    const next = {};
    const put = (field, value, confidence, setter) => {
      if (value == null || value === '') return;
      if (touched.current.has(field)) return; // never overwrite something the person typed
      setter(value);
      next[field] = confidence;
    };
    put('amount', r.totalCents != null ? (r.totalCents / 100).toFixed(2) : null, r.confidence.total, setAmount);
    put('title', r.title, r.confidence.merchant, setTitle);
    put('date', r.date, r.confidence.date, setDate);
    put('category', r.category, 'medium', setCategory);
    put('description', r.description, 'medium', setDescription);
    setFilled(next);
    const n = Object.keys(next).length;
    toast(n ? `Filled ${n} field${n === 1 ? '' : 's'} from the receipt — give them a quick check` : 'Nothing new to fill in');
  }

  const fillNote = (field) =>
    filled[field] ? (
      <small className={`fill-note ${filled[field] === 'low' ? 'warn' : ''}`}>
        {filled[field] === 'low' ? 'From receipt, please double-check' : 'From receipt'}
      </small>
    ) : null;
  const fc = (field) => (filled[field] ? (filled[field] === 'low' ? 'autofilled low' : 'autofilled') : '');

  const totalCents = parseCents(amount) || 0;
  const pv = useMemo(() => preview(splitType, totalCents, rows), [splitType, totalCents, rows]);

  const setRow = (id, patch) =>
    setRows((rs) => (rs.some((r) => r.userId === id) ? rs.map((r) => (r.userId === id ? { ...r, ...patch } : r)) : [...rs, { userId: id, on: false, value: '', ...patch }]));

  const switchSplit = (t) => {
    setSplitType(t);
    const on = rows.filter((r) => r.on);
    if (t === 'percent') {
      const each = on.length ? Math.floor((10000 / on.length)) / 100 : 0;
      const last = Math.round((100 - each * (on.length - 1)) * 100) / 100;
      let i = 0;
      setRows(rows.map((r) => (r.on ? { ...r, value: String(++i === on.length ? last : each) } : r)));
    } else if (t === 'exact') {
      const p = preview('equal', totalCents, rows).shares;
      setRows(rows.map((r) => (r.on ? { ...r, value: p[r.userId] != null ? (p[r.userId] / 100).toFixed(2) : '' } : r)));
    } else if (t === 'shares') {
      setRows(rows.map((r) => (r.on ? { ...r, value: '1' } : r)));
    }
  };

  async function submit(e) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) return setError(new Error('Give the bill a name'));
    if (!totalCents || totalCents <= 0) return setError(new Error('Enter an amount more than $0'));
    if (!pv.ok) return setError(new Error(pv.msg));
    setSaving(true);
    const body = {
      title,
      description,
      category,
      date: date || today(), // a cleared date field would otherwise get the server's UTC date (tomorrow, some evenings)
      paidBy,
      splitType,
      amountCents: totalCents,
      repeat: editing ? undefined : repeat,
      catchUp: !editing && repeat !== 'none' ? true : undefined, // add any already-due repeats now (the form says so)
      alsoFuture: series ? alsoFuture : undefined,
      participants: rows
        .filter((r) => r.on)
        .map((r) =>
          splitType === 'exact' ? { userId: r.userId, amount: r.value || '0' } : splitType === 'percent' ? { userId: r.userId, percent: num(r.value) || 0 } : splitType === 'shares' ? { userId: r.userId, shares: num(r.value) || 0 } : { userId: r.userId }
        ),
    };
    try {
      const res = editing ? await api.put(`/bills/${bill.id}`, body) : await api.post('/bills', body);
      toast(editing ? (res.futureUpdated ? 'Bill updated, and the next ones will match' : 'Bill updated') : `Added ${title} — roommates notified`);
      bump();
      onSaved?.(res.bill);
      onClose();
    } catch (err) {
      setError(err);
      setSaving(false);
    }
  }

  return (
    <Modal
      title={editing ? 'Edit bill' : 'Add a bill'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="bill-form" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Add bill'}
          </button>
        </>
      }
    >
      <form id="bill-form" className="form-grid" onSubmit={submit} noValidate>
        {!editing && <ReceiptScanner onResult={applyScan} />}
        <label className={`field ${fc('amount')}`}>
          <span>Total amount {fillNote('amount')}</span>
          <div className="input-money amount-hero">
            <input className="input num" inputMode="decimal" placeholder="0.00" value={amount} onChange={edit('amount', setAmount)} aria-label="Total amount in dollars" />
          </div>
        </label>
        <div className="row-2">
          <label className={`field ${fc('title')}`}>
            <span>What was it for? {fillNote('title')}</span>
            <input className="input" placeholder="e.g. Hydro, November" value={title} onChange={edit('title', setTitle)} maxLength={120} />
          </label>
          <label className={`field ${fc('category')}`}>
            <span>Category {fillNote('category')}</span>
            <select className="select" value={category} onChange={edit('category', setCategory)}>
              {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className={`field ${fc('description')}`}>
          <span>Notes (optional) {fillNote('description')}</span>
          <textarea className="textarea" placeholder="Billing period, account number, anything roommates should know" value={description} onChange={edit('description', setDescription)} maxLength={1000} rows={filled.description ? 5 : undefined} />
        </label>
        <div className="row-2">
          <label className="field">
            <span>Who paid?</span>
            <select className="select" value={paidBy} onChange={(e) => setPaidBy(Number(e.target.value))}>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === user.id ? `${m.name} (you)` : label(m)}
                </option>
              ))}
            </select>
          </label>
          <label className={`field ${fc('date')}`}>
            <span>Date {fillNote('date')}</span>
            <input className="input" type="date" value={date} onChange={edit('date', setDate)} />
          </label>
        </div>

        <div className="field">
          <span id="split-label">How to split it</span>
          <div className="segmented" role="group" aria-labelledby="split-label" style={{ alignSelf: 'flex-start', marginBottom: 6 }}>
            {SPLITS.map(([k, label]) => (
              <button key={k} type="button" aria-pressed={splitType === k} onClick={() => switchSplit(k)}>
                {label}
              </button>
            ))}
          </div>
          <p className="faint" style={{ margin: '0 0 6px' }}>{SPLIT_HELP[splitType]} Untick anyone who isn't sharing this bill.</p>
          <div className="people-pick">
            {members.map((m) => {
              const r = rows.find((x) => x.userId === m.id);
              const share = pv.shares[m.id];
              return (
                <div key={m.id} className={`person-row ${r.on ? '' : 'off'}`}>
                  <label className="check">
                    <input type="checkbox" checked={r.on} onChange={(e) => setRow(m.id, { on: e.target.checked })} />
                    <Avatar user={m} size="sm" />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label(m)}</span>
                  </label>
                  {r.on && splitType === 'exact' && (
                    <div className="input-money share-input">
                      <input className="input num" inputMode="decimal" placeholder="0.00" value={r.value} onChange={(e) => setRow(m.id, { value: e.target.value })} aria-label={`${m.name}'s amount`} />
                    </div>
                  )}
                  {r.on && splitType === 'percent' && (
                    <div className="pct-input share-input">
                      <input className="input num" inputMode="decimal" placeholder="0" value={r.value} onChange={(e) => setRow(m.id, { value: e.target.value })} aria-label={`${m.name}'s percent`} />
                    </div>
                  )}
                  {r.on && splitType === 'shares' && (
                    <div className="share-input units-input">
                      <button type="button" className="btn btn-sm icon-btn" aria-label={`One fewer share for ${m.name}`} onClick={() => setRow(m.id, { value: String(Math.max(0, (num(r.value) || 0) - 1)) })}>
                        −
                      </button>
                      <input className="input" inputMode="decimal" value={r.value} onChange={(e) => setRow(m.id, { value: e.target.value })} aria-label={`${m.name}'s shares`} />
                      <button type="button" className="btn btn-sm icon-btn" aria-label={`One more share for ${m.name}`} onClick={() => setRow(m.id, { value: String((num(r.value) || 0) + 1) })}>
                        +
                      </button>
                    </div>
                  )}
                  {r.on && splitType !== 'exact' && <span className="share-calc">{share != null ? money(share) : '—'}</span>}
                </div>
              );
            })}
            <div className="split-status" aria-live="polite">
              <span className={pv.ok ? 'owed' : 'owe'}>{pv.msg}</span>
              <span className="num muted">{money(totalCents)}</span>
            </div>
          </div>
        </div>

        {!editing && (
          <label className="field">
            <span>Repeats</span>
            <select className="select" value={repeat} onChange={(e) => setRepeat(e.target.value)}>
              <option value="none">Just once</option>
              <option value="monthly">Every month</option>
              <option value="weekly">Every week</option>
            </select>
            {(() => {
              const missed = missedRepeats(date, repeat, today());
              if (!missed.length) return null;
              const list = missed.length <= 3 ? missed.map(shortDate).join(', ').replace(/, ([^,]*)$/, ' and $1') : `${shortDate(missed[0])} to ${shortDate(missed[missed.length - 1])}`;
              return (
                <small className="faint" role="note">
                  Heads up: that date has passed, so {missed.length === 1 ? 'the bill' : `${missed.length} bills`} for {list} will be added right away too, and everyone on it is told. To start fresh, set the date to the next one due.
                </small>
              );
            })()}
          </label>
        )}
        {series && (
          <label className="check also-future">
            <input type="checkbox" checked={alsoFuture} onChange={(e) => setAlsoFuture(e.target.checked)} />
            <span>
              Use these changes for future bills too
              <small className="faint"> (this repeats {series.frequency === 'weekly' ? 'every week' : 'every month'}, next on {shortDate(series.nextDate)})</small>
            </span>
          </label>
        )}
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}
