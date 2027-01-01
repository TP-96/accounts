import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { useSession, useData } from '../lib/session.jsx';
import { downloadExport } from '../lib/api.js';
import { money, shortDate, today } from '../lib/format.js';
import RowDate from '../components/RowDate.jsx';
import { readRange, ledgerPath, dayBefore, emptyRangeText, PRESETS, presetRange, whichPreset, rangeLabel } from '../lib/dateRange.js';
import MoneyTabs from '../components/MoneyTabs.jsx';
import { Avatar, Loading } from '../components/ui.jsx';

export default function Ledger() {
  const { user, household, memberById, toast } = useSession();
  const [params, setParams] = useSearchParams();
  // The address can name someone from another house (you switched houses with this page open): fall back to you and everyone.
  const asked = Number(params.get('as'));
  const as = household.members.some((m) => m.id === asked) ? asked : user.id;
  const askedWith = Number(params.get('with'));
  const withId = askedWith && askedWith !== as && memberById(askedWith) ? askedWith : null;
  const viewer = memberById(as);
  const others = household.members.filter((m) => m.id !== as);

  const { from, to } = readRange(params);
  const filtered = !!(from || to);
  const preset = whichPreset(from, to, today());
  const [picking, setPicking] = useState(preset === 'custom');
  const choose = (key) => {
    if (key === 'custom') return setPicking(true);
    setPicking(false);
    set(presetRange(key, today()));
  };

  const { data } = useData(ledgerPath({ as, withId, from, to }));
  // Balances for the pair tabs, computed from the viewer's full ledger.
  const { data: all } = useData(`/ledger?as=${as}`);

  const pairTotals = new Map();
  for (const r of all?.rows || []) pairTotals.set(r.counterpart.id, (pairTotals.get(r.counterpart.id) || 0) + r.effectCents);

  const set = (patch) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };

  const you = as === user.id;
  const rows = data?.rows || [];
  const opening = data?.openingCents || 0;
  const final = data?.closingCents ?? rows.at(-1)?.runningCents ?? 0;
  const counterpart = withId ? memberById(withId) : null;
  const runningLabel = 'Balance after';

  return (
    <>
      <MoneyTabs />
      <div className="page-head">
        <div>
          <h1>Ledger</h1>
          <p className="muted">Every bill and payment, and how each one changed what you owe or are owed.</p>
        </div>
        <button className="btn" onClick={() => downloadExport().catch((e) => toast(e.message))}>
          <Download size={18} /> Export to Excel
        </button>
      </div>

      <section>
        <div className="toolbar" style={{ alignItems: 'center' }}>
          <label htmlFor="viewas" className="muted" style={{ fontWeight: 600 }}>
            Whose balance
          </label>
          <select id="viewas" className="select" style={{ width: 'auto', maxWidth: '100%' }} value={as} onChange={(e) => set({ as: e.target.value, with: '' })}>
            {household.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id === user.id ? `${m.name} (you)` : m.name}
              </option>
            ))}
          </select>
        </div>

        <fieldset className="date-range">
          <legend className="sr-only">Dates to show</legend>
          <label className="field">
            <span>Show</span>
            <select className="select" value={picking ? 'custom' : preset} onChange={(e) => choose(e.target.value)}>
              {PRESETS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
              <option value="custom">Pick dates…</option>
            </select>
          </label>
          {picking && (
            <>
              <label className="field">
                <span>From</span>
                <input type="date" className="input" value={from} max={to || undefined} onChange={(e) => set({ from: e.target.value })} />
              </label>
              <label className="field">
                <span>To</span>
                <input type="date" className="input" value={to} min={from || undefined} onChange={(e) => set({ to: e.target.value })} />
              </label>
            </>
          )}
        </fieldset>
        <p className="faint" style={{ margin: '-4px 0 14px' }}>{rangeLabel(from, to)}</p>

        <div className="pair-tabs" role="group" aria-label="Filter by roommate">
          <button className="pair-tab" aria-pressed={!withId} onClick={() => set({ with: '' })}>
            Everyone
          </button>
          {others.map((m) => {
            const t = pairTotals.get(m.id) || 0;
            return (
              <button key={m.id} className="pair-tab" aria-pressed={withId === m.id} onClick={() => set({ with: m.id })}>
                <Avatar user={m} size="sm" />
                {m.name}
                <span className={`sub ${t > 0 ? 'owed' : t < 0 ? 'owe' : 'faint'}`}>{t === 0 ? 'even' : t > 0 ? `owes ${you ? 'you' : viewer.name} ${money(t)}` : `${you ? 'you owe' : `${viewer.name} owes`} ${money(t)}`}</span>
              </button>
            );
          })}
        </div>

        <p className="faint" style={{ margin: '0 0 10px' }}>
          <span className="owed">Green +</span> means the balance moved {you ? 'your' : `${viewer.name}'s`} way. <span className="owe">Red −</span> means it moved the other way, for example {you ? 'your share of a bill, or a roommate paying you back' : `${viewer.name}'s share of a bill, or someone paying ${viewer.name} back`}.
        </p>
        {!data ? (
          <Loading />
        ) : rows.length === 0 ? (
          <div className="empty">
            <h3>{filtered ? 'Nothing in these dates' : 'Nothing here yet'}</h3>
            <p>
              {filtered
                ? `${emptyRangeText(from, to)}${from ? ` The balance going in was ${money(opening, { signed: true })}.` : ''}`
                : `Bills and payments between ${counterpart ? `${you ? 'you' : viewer.name} and ${counterpart.name}` : 'roommates'} will show up here.`}
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Item</th>
                  {!withId && <th className="col-with">With</th>}
                  <th className="r">Change</th>
                  <th className="r col-run">{runningLabel}</th>
                </tr>
              </thead>
              <tbody>
                {from && (
                  <tr className="opening">
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      <RowDate iso={dayBefore(from)} className="" />
                    </td>
                    <td>
                      <span>Balance going in</span>
                      <div className="faint">Everything before {shortDate(from)}</div>
                    </td>
                    {!withId && <td className="col-with" />}
                    <td className={`r ${opening > 0 ? 'owed' : opening < 0 ? 'owe' : ''}`}>
                      <span className="show-sm-inline">{money(opening, { signed: true })}</span>
                    </td>
                    <td className="r col-run">{money(opening, { signed: true })}</td>
                  </tr>
                )}
                {rows.map((r) => (
                  <tr key={`${r.kind}-${r.refId}-${r.counterpart.id}`}>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      <RowDate iso={r.date} className="" />
                    </td>
                    <td>
                      <span className="kind">{r.kind === 'bill' ? 'Bill' : 'Payment'}</span>
                      {r.kind === 'bill' ? <Link to={`/bills/${r.refId}`}>{r.title}</Link> : r.title !== 'Payment' && <span>{r.title}</span>}
                      <div className="faint">{you ? r.detail : r.detail.replace(/\byou\b/gi, viewer.name).replace(/\bYour\b/, `${viewer.name}'s`)}</div>
                    </td>
                    {!withId && <td className="col-with">{r.counterpart.name}</td>}
                    <td className={`r ${r.effectCents > 0 ? 'owed' : r.effectCents < 0 ? 'owe' : ''}`}>
                      {money(r.effectCents, { signed: true })}
                      <div className="faint show-sm run-sm">Balance {money(r.runningCents, { signed: true })}</div>
                    </td>
                    <td className="r col-run">{money(r.runningCents, { signed: true })}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2} className="foot-label">
                    {to && <div className="faint foot-asof">On {shortDate(to)}</div>}
                    {final === 0
                      ? 'All square'
                      : counterpart
                        ? final > 0
                          ? `${counterpart.name} owes ${you ? 'you' : viewer.name} ${money(final)}`
                          : `${you ? 'You owe' : `${viewer.name} owes`} ${counterpart.name} ${money(final)}`
                        : final > 0
                          ? `The house owes ${you ? 'you' : viewer.name} ${money(final)}`
                          : `${you ? 'You owe' : `${viewer.name} owes`} the house ${money(final)}`}
                  </td>
                  {!withId && <td className="col-with" />}
                  <td className={`r ${final > 0 ? 'owed' : final < 0 ? 'owe' : ''}`}>
                    <span className="show-sm-inline">{money(final, { signed: true })}</span>
                  </td>
                  <td className={`r col-run ${final > 0 ? 'owed' : final < 0 ? 'owe' : ''}`}>
                    <span>{money(final, { signed: true })}</span>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
