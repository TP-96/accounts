import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useSession } from '../lib/session.jsx';
import { Logo } from '../components/Layout.jsx';
import { ErrorNote, ThemeSwitch } from '../components/ui.jsx';
import { setHouse } from '../lib/house.js';
import { Page } from '../components/page.jsx';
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
        <p className="auth-alt start">
          <button type="button" className="btn-link" onClick={() => setMore(true)}>
            Wrong house? Join or start a different one
          </button>
        </p>
      ) : (
        <>
          <form className="panel form-grid" onSubmit={run(() => api.post('/household/join', { code }))}>
            <h2>Got an invite code from a roommate?</h2>
            <label className="field">
              <span>Invite code</span>
              <input className="input uppercase-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. 7F3A9C21" autoCapitalize="characters" />
            </label>
            <button className="btn btn-primary start" disabled={busy || !code.trim()}>
              Ask to join
            </button>
            <p className="faint">Whoever runs the house lets you in. Until then you can't see or add anything.</p>
          </form>

          <div className="divider-text">or</div>

          <form className="panel form-grid" onSubmit={run(() => api.post('/household', { name }))}>
            <h2>First one here? Start your house</h2>
            <label className="field">
              <span>Give it a name</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 42 Bloor St" maxLength={60} />
            </label>
            <button className={`btn start${code.trim() ? '' : ' btn-primary'}`} disabled={busy}>
              Start a house
            </button>
            <p className="faint">You'll get an invite link to send your roommates.</p>
          </form>
        </>
      )}
      {error && (
        <div className="onboard-error">
          <ErrorNote error={error} />
        </div>
      )}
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
    <div className="panel form-grid pending-joins">
      <h2>Almost in. Waiting to be let in</h2>
      {pendingJoins.map((j) => {
        const who = j.admins?.length ? j.admins.join(' or ') : 'someone in the house';
        return (
          <div key={j.id} className="stack tight">
            <p>
              You asked to join <strong>{j.house.name}</strong>. Ask {who} to open Hearth and let you in.
            </p>
            <p className="faint">This page updates by itself once they do.</p>
            <button type="button" className="btn btn-sm btn-ghost start" onClick={() => cancel(j)}>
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
  const { user, refresh, pendingJoins } = useSession();
  const waiting = pendingJoins?.length > 0;
  // Settings isn't reachable without a house, so this is where someone with no house deletes their account.
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="onboard">
      <div className="bar">
        <span className="brand">
          <Logo />
          <span className="brand-text">
            <strong>Hearth</strong>
          </span>
        </span>
        <div className="cluster">
          <ThemeSwitch />
          <button className="btn btn-sm btn-ghost" onClick={async () => { await api.post('/auth/logout'); refresh(); }}>
            Sign out
          </button>
        </div>
      </div>
      {waiting ? (
        // Already asked to join: don't tell them to "set up a house", which reads like they did something wrong.
        <h1 className="lede">Hi {user.name}, you're nearly in</h1>
      ) : (
        <>
          <h1>Hi {user.name}, let's set up your house</h1>
          <p className="muted lede">
            One person starts the house and sends everyone else an invite link. Everyone else uses the link (or its code) to join.
          </p>
        </>
      )}

      <JoinOrCreate />

      <p className="faint onboard-foot">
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
    <Page title="Add another house" sub="Keep every place you split bills in one account. Use the house menu at the top to switch between them.">
      <div className="narrow">
        <JoinOrCreate onDone={() => nav('/')} />
      </div>
    </Page>
  );
}
