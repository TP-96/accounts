import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Pencil, Trash2, Plus, ReceiptText } from 'lucide-react';
import { api } from '../lib/api.js';
import { useSession } from '../lib/session.jsx';
import { timeAgo } from '../lib/format.js';
import { Loading } from '../components/ui.jsx';
import { useActions } from '../components/Layout.jsx';

/** The house shopping list: one list everybody in the house shares, adds to and ticks off. */
export default function ShoppingList() {
  const { user, toast } = useSession();
  const actions = useActions();
  const [items, setItems] = useState(null);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null); // item id
  const nameRef = useRef(null);

  const load = useCallback(async () => {
    try {
      setItems((await api.get('/groceries')).items);
    } catch (e) {
      setItems((cur) => cur || []);
      toast(e.message);
    }
  }, [toast]);

  // Roommates may be shopping at the same time: pick up their changes every 15 seconds and on focus.
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 15000);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', load);
    };
  }, [load]);

  async function add(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api.post('/groceries', { name, quantity });
      setName('');
      setQuantity('');
      nameRef.current?.focus();
    } catch (err) {
      toast(err.message);
    }
    setBusy(false);
    load();
  }

  async function change(item, patch) {
    // Show the tick straight away; the server's answer replaces it a moment later.
    if ('checked' in patch) setItems((list) => list.map((i) => (i.id === item.id ? { ...i, checked: patch.checked } : i)));
    try {
      await api.patch(`/groceries/${item.id}`, patch);
      return true;
    } catch (err) {
      toast(err.message);
      return false;
    } finally {
      load();
    }
  }

  async function remove(item) {
    setItems((list) => list.filter((i) => i.id !== item.id));
    try {
      await api.del(`/groceries/${item.id}`);
    } catch (err) {
      toast(err.message);
    }
    load();
  }

  async function clearBought() {
    try {
      const { removed } = await api.post('/groceries/clear-checked');
      toast(removed === 1 ? 'Cleared 1 bought item' : `Cleared ${removed} bought items`);
    } catch (err) {
      toast(err.message);
    }
    load();
  }

  const toBuy = items?.filter((i) => !i.checked) || [];
  const bought = items?.filter((i) => i.checked) || [];
  const who = (u) => (u?.id === user.id ? 'you' : u?.name);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Shopping list</h1>
          <p className="muted">One list for the whole house. Add what's running out, and tick things off when you buy them.</p>
        </div>
      </div>

      <form className="grocery-add" onSubmit={add}>
        <input
          ref={nameRef}
          className="input"
          placeholder="Add an item, e.g. milk"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          aria-label="Item"
        />
        <input
          className="input grocery-qty"
          placeholder="How many? e.g. 2 L"
          value={quantity}
          maxLength={30}
          onChange={(e) => setQuantity(e.target.value)}
          aria-label="How many (optional)"
        />
        <button className="btn btn-primary" disabled={busy || !name.trim()}>
          <Plus size={16} /> Add
        </button>
      </form>

      {!items ? (
        <Loading />
      ) : (
        <>
          <section className="section">
            <div className="section-head">
              <h2>To buy{toBuy.length ? ` (${toBuy.length})` : ''}</h2>
            </div>
            {toBuy.length === 0 ? (
              <div className="empty">
                <h3>Nothing on the list</h3>
                <p>Type something above, like milk or dish soap, and everyone in the house will see it.</p>
              </div>
            ) : (
              <ul className="rows grocery-list">
                {toBuy.map((i) =>
                  editing === i.id ? (
                    <EditRow key={i.id} item={i} onCancel={() => setEditing(null)} onSave={async (p) => (await change(i, p)) && setEditing(null)} />
                  ) : (
                    <Row key={i.id} item={i} meta={`Added by ${who(i.addedBy)}, ${timeAgo(i.createdAt)}`} onToggle={() => change(i, { checked: true })} onEdit={() => setEditing(i.id)} onRemove={() => remove(i)} />
                  )
                )}
              </ul>
            )}
          </section>

          {bought.length > 0 && (
            <section className="section">
              <div className="section-head">
                <h2>Bought ({bought.length})</h2>
                <button className="btn-link" onClick={clearBought}>
                  Clear bought items
                </button>
              </div>
              <p className="faint" style={{ margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span>Paid for these? Add the receipt as a bill so everyone pays their part.</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => actions.addBill({ title: 'Groceries', category: 'groceries', description: bought.map((i) => (i.quantity ? `${i.name} (${i.quantity})` : i.name)).join(', ').slice(0, 1000) })}
                >
                  <ReceiptText size={15} /> Add as a bill
                </button>
              </p>
              <ul className="rows grocery-list">
                {bought.map((i) => (
                  <Row key={i.id} item={i} meta={i.checkedBy ? `Picked up by ${who(i.checkedBy)}, ${timeAgo(i.checkedAt)}` : 'Picked up'} onToggle={() => change(i, { checked: false })} onRemove={() => remove(i)} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}

function Row({ item, meta, onToggle, onEdit, onRemove }) {
  return (
    <li className={`grocery-row${item.checked ? ' done' : ''}`}>
      <button
        type="button"
        className="grocery-check"
        role="checkbox"
        aria-checked={item.checked}
        aria-label={item.checked ? `Put ${item.name} back on the list` : `Tick off ${item.name}`}
        onClick={onToggle}
      >
        {item.checked && <Check size={16} strokeWidth={3} />}
      </button>
      <div className="row-main">
        <span className="row-title">
          {item.name}
          {item.quantity && <span className="grocery-amount"> · {item.quantity}</span>}
        </span>
        <span className="row-meta">{meta}</span>
      </div>
      <div className="row-end">
        {onEdit && (
          <button type="button" className="btn btn-ghost icon-btn" onClick={onEdit} aria-label={`Edit ${item.name}`} title="Edit">
            <Pencil size={16} />
          </button>
        )}
        <button type="button" className="btn btn-ghost icon-btn" onClick={onRemove} aria-label={`Remove ${item.name}`} title="Remove">
          <Trash2 size={16} />
        </button>
      </div>
    </li>
  );
}

function EditRow({ item, onSave, onCancel }) {
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(item.quantity);
  return (
    <li className="grocery-row">
      <form
        className="grocery-add grocery-edit"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onSave({ name, quantity });
        }}
        onKeyDown={(e) => e.key === 'Escape' && onCancel()}
      >
        <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-label="Item" autoFocus />
        <input className="input grocery-qty" value={quantity} maxLength={30} placeholder="How many? e.g. 2 L" onChange={(e) => setQuantity(e.target.value)} aria-label="How many (optional)" />
        <div className="inline-actions">
          <button className="btn btn-primary btn-sm" disabled={!name.trim()}>
            Save
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </li>
  );
}
