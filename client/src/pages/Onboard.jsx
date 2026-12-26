import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useSession } from '../lib/session.jsx';
import { Logo } from '../components/Layout.jsx';
import { ErrorNote, ThemeSwitch } from '../components/ui.jsx';
import { setHouse } from '../lib/house.js';
import DeleteAccountDialog from '../components/DeleteAccount.jsx';

/** Join a house with its invite code, or start a new one. Used when you have no house yet, and to add another. */
function JoinOrCreate({ onDone }) {
  const { refresh, toast, pendingJoins } = useSession();
  const [params] = useSearchParams();
  const [name, setName] = useState('');
  const [code, setCode] = useState(() => (params.get('invite') || '').toUpperCase()); // from an invite link
  const [more, setMore] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const run = (fn) => async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (res?.pending) {
        // Joining waits for one of the house's admins to let you in.
        toast(`Asked to join ${res.house.name}. Someone there needs to let you in.`);
        setCode('');
        setBusy(false);
        await refresh();
        return;
      }
      if (res?.household?.id) setHouse(res.household.id); // switch to the house you just made or joined
      await refresh();
      onDone?.();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  const waiting = pendingJoins?.length > 0;
  return (
    <>
      <PendingJoins />
      {waiting && !more ? (
        <p className="auth-alt" style={{ justifyContent: 'flex-start' }}>
          <button type="button" className="btn-link" onClick={() => setMore(true)}>
            Wrong house? Join or start a different one
          </button>
        </p>
      ) : (
        <>
          <form className="sheet-box form-grid" onSubmit={run(() => api.post('/household/join', { code }))}>
            <h2>Got an invite code from a roommate?</h2>
            <label className="field">
              <span>Invite code</span>
              <input className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. 7F3A9C21" autoCapitalize="characters" style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }} />
            </label>
            <button className="btn btn-primary" style={{ justifySelf: 'start' }} disabled={busy || !code.trim()}>
              Ask to join
            </button>
            <p className="faint" style={{ margin: 0 }}>Whoever runs the house lets you in. Until then you can't see or add anything.</p>
          </form>

          <div className="divider-text">or</div>

          <form className="sheet-box form-grid" onSubmit={run(() => api.post('/household', { name }))}>
            <h2>First one here? Start your house</h2>
            <label className="field">
              <span>Give it a name</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 42 Bloor St" maxLength={60} />
            </label>
            <button className={`btn${code.trim() ? '' : ' btn-primary'}`} style={{ justifySelf: 'start' }} disabled={busy}>
              Start a house
            </button>
            <p className="faint" style={{ margin: 0 }}>You'll get an invite link to send your roommates.</p>
          </form>
        </>
      )}
      <div style={{ marginTop: 16 }}>
        <ErrorNote error={error} />
      </div>
    </>
  );
}

/** Houses you've asked to join and are still waiting on, with a way to take the request back. */
function PendingJoins() {
  const { pendingJoins, refresh, toast } = useSession();
  if (!pendingJoins?.length) return null;
  const cancel = async (j) => {
    try {
      await api.del(`/join-requests/${j.id}`);
      toast(`Request to join ${j.house.name} taken back`);
    } catch (e) {
      toast(e.message);
    }
    await refresh();
  };
  return (
    <div className="sheet-box form-grid" style={{ marginBottom: 16 }}>
      <h2>Almost in. Waiting to be let in</h2>
      {pendingJoins.map((j) => {
        const who = j.admins?.length ? j.admins.join(' or ') : 'someone in the house';
        return (
          <div key={j.id} className="form-grid" style={{ gap: 8 }}>
            <p style={{ margin: 0 }}>
              You asked to join <strong>{j.house.name}</strong>. Ask {who} to open Hearth and let you in.
            </p>
            <p className="faint" style={{ margin: 0 }}>This page updates by itself once they do.</p>
            <button type="button" className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={() => cancel(j)}>
              Cancel request
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** Shown when you're signed in but not in any house yet. */
export default function Onboard() {
  const { user, refresh, toast, pendingJoins } = useSession();
  const waiting = pendingJoins?.length > 0;
  // Settings isn't reachable without a house, so this is where someone with no house deletes their account.
  const [deleting, setDeleting] = useState(false);
  return (
    <div style={{ maxWidth: 520, margin: '0 auto', padding: '40px 16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 40 }}>
        <span className="brand">
          <Logo />
          <span className="brand-text">
            <strong>Hearth</strong>
          </span>
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ThemeSwitch />
          <button className="btn btn-sm btn-ghost" onClick={() => api.post('/auth/logout').then(refresh, (e) => toast(e.message))}>
            Sign out
          </button>
        </div>
      </div>
      {waiting ? (
        // Already asked to join: don't tell them to "set up a house", which reads like they did something wrong.
        <h1 style={{ marginBottom: 28 }}>Hi {user.name}, you're nearly in</h1>
      ) : (
        <>
          <h1>Hi {user.name}, let's set up your house</h1>
          <p className="muted" style={{ margin: '10px 0 28px' }}>
            One person starts the house and sends everyone else an invite link. Everyone else uses the link (or its code) to join.
          </p>
        </>
      )}

      <JoinOrCreate />

      <p className="faint" style={{ marginTop: 40, fontSize: '0.875rem' }}>
        Not staying?{' '}
        <button type="button" className="btn-link" onClick={() => setDeleting(true)}>
          Delete your account
        </button>
      </p>
      {deleting && <DeleteAccountDialog onClose={() => setDeleting(false)} />}
    </div>
  );
}

/** Add another house, from the house menu. */
export function AddHouse() {
  const nav = useNavigate();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Add another house</h1>
          <p className="muted">Keep every place you split bills in one account. Use the house menu at the top to switch between them.</p>
        </div>
      </div>
      <div style={{ maxWidth: 520 }}>
        <JoinOrCreate onDone={() => nav('/')} />
      </div>
    </>
  );
}
