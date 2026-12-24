import { useMemo, useState } from 'react';
import { Plus, Repeat } from 'lucide-react';
import { api } from '../lib/api.js';
import { useSession, useData } from '../lib/session.jsx';
import { money, shortDate, timeAgo, CATEGORY_LABELS } from '../lib/format.js';
import { useActions } from '../components/Layout.jsx';
import { CategoryTag, Loading } from '../components/ui.jsx';
import { Page, Section, Row, Empty } from '../components/page.jsx';

export default function Bills() {
  const { user, household, memberById, toast, bump, isAdmin } = useSession();
  const actions = useActions();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [mine, setMine] = useState(false);
  const qs = new URLSearchParams({ search, category, mine: mine ? '1' : '' }).toString();
  const { data } = useData(`/bills?${qs}`);
  const { data: rec } = useData('/recurring');
  const { data: deleted } = useData('/bills-deleted');

  const grouped = useMemo(() => {
    const g = new Map();
    for (const b of data?.bills || []) {
      const key = b.date.slice(0, 7);
      if (!g.has(key)) g.set(key, []);
      g.get(key).push(b);
    }
    return [...g.entries()];
  }, [data]);

  const monthName = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
  };
  const monthTotal = (bills) => bills.reduce((s, b) => s + b.amountCents, 0);

  const restore = async (b) => {
    try {
      await api.post(`/bills/${b.id}/restore`);
      toast(`"${b.title}" is back`);
      bump();
    } catch (e) {
      toast(e.message);
    }
  };

  const stopRecurring = async (r) => {
    // Stopping can't be undone (you'd have to add the bill again), so check first.
    if (!window.confirm(`Stop "${r.template.title}" repeating? Bills already added stay. To start it again you'd add it as a new repeating bill.`)) return;
    try {
      await api.del(`/recurring/${r.id}`);
      toast(`"${r.template.title}" will no longer repeat`);
      bump();
    } catch (e) {
      toast(e.message);
    }
  };

  return (
    <Page
      title="Bills"
      sub="Everything the house has split, newest first."
      actions={
        <button className="btn btn-primary" onClick={actions.addBill}>
          <Plus size={18} /> Add a bill
        </button>
      }
    >
      {rec?.recurring.length > 0 && (
        <Section title="Repeating bills" note="Price changed? Open the latest one, tap Edit, and tick “Use these changes for future bills too”.">
          <ul className="rows">
            {rec.recurring.map((r) => (
              <Row
                key={r.id}
                lead={<Repeat size={15} aria-label="Repeats" />}
                title={r.template.title}
                meta={`${r.frequency === 'monthly' ? 'Every month' : 'Every week'}, next on ${shortDate(r.nextDate)}`}
                amount={money(r.template.amountCents)}
                end={
                  /* Same rule as the server: whoever set it up, or a house admin. */
                  (r.createdBy === user.id || isAdmin) && (
                    <button className="btn btn-sm btn-ghost" onClick={() => stopRecurring(r)}>
                      Stop
                    </button>
                  )
                }
              />
            ))}
          </ul>
        </Section>
      )}

      <section className="section">
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Search bills" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search bills" />
          <select className="select auto" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <div className="segmented" role="group" aria-label="Show">
            <button type="button" aria-pressed={!mine} onClick={() => setMine(false)}>
              Everyone's
            </button>
            <button type="button" aria-pressed={mine} onClick={() => setMine(true)}>
              Just mine
            </button>
          </div>
        </div>

        {!data ? (
          <Loading />
        ) : data.bills.length === 0 ? (
          <Empty title={search || category ? 'No bills match' : 'No bills yet'}>
            {search || category ? 'Try a different search or category.' : 'Add your first shared expense to get started.'}
          </Empty>
        ) : (
          <>
            {grouped.map(([ym, bills]) => (
              <div key={ym} className="month-group">
                <h3 className="group-label">
                  <span>{monthName(ym)}</span>
                  <span className="muted">{money(monthTotal(bills))}</span>
                </h3>
                <ul className="rows">
                  {bills.map((b) => {
                    const myShare = b.shares.find((s) => s.userId === user.id)?.shareCents;
                    const payer = memberById(b.paidBy);
                    return (
                      <Row
                        key={b.id}
                        to={`/bills/${b.id}`}
                        className="has-date"
                        date={shortDate(b.date)}
                        title={
                          <>
                            {b.title}
                            {b.recurringId && <Repeat size={13} className="inline-icon" aria-label="repeating" />}
                            <CategoryTag category={b.category} />
                          </>
                        }
                        meta={`${b.paidBy === user.id ? 'You paid' : `${payer?.name || 'Someone'} paid`}, split between ${b.shares.length}`}
                        amount={money(b.amountCents)}
                        amountSub={myShare != null ? `yours ${money(myShare)}` : 'not on it'}
                      />
                    );
                  })}
                </ul>
              </div>
            ))}
            {data.more && <p className="faint list-foot">Showing the newest {data.bills.length} bills. Search or pick a category to find older ones.</p>}
          </>
        )}
      </section>

      {deleted?.bills.length > 0 && (
        <section className="section">
          <details className="deleted">
            <summary>
              Recently deleted ({deleted.bills.length})
              <span className="faint">Deleted something by mistake? You can bring it back for 90 days.</span>
            </summary>
            <ul className="rows">
              {deleted.bills.map((b) => (
                <Row
                  key={b.id}
                  className="has-date"
                  date={shortDate(b.date)}
                  title={b.title}
                  meta={`Deleted ${timeAgo(b.deletedAt)}`}
                  amount={money(b.amountCents)}
                  end={
                    b.createdBy === user.id || isAdmin ? (
                      <button className="btn btn-sm" onClick={() => restore(b)}>
                        Restore
                      </button>
                    ) : (
                      <span className="faint small-note">
                        {household.members.some((m) => m.id === b.createdBy) ? `Only ${memberById(b.createdBy)?.name || 'whoever added it'} or an admin can restore` : 'Only an admin can restore'}
                      </span>
                    )
                  }
                />
              ))}
            </ul>
          </details>
        </section>
      )}
    </Page>
  );
}
