import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useSession } from '../lib/session.jsx';
import { ErrorNote, Modal } from './ui.jsx';

/** Set just before the session ends, so the sign-in page can say the account really was deleted. */
export const DELETED_FLAG = 'hearth-account-deleted';

/** Delete your own account, after typing DELETE (and your password, if you have one). */
export default function DeleteAccountDialog({ onClose }) {
  const { user, households, refresh } = useSession();
  const [confirm, setConfirm] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const ready = confirm.trim().toUpperCase() === 'DELETE' && (!user.hasPassword || password);
  const houses = households || [];

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/me/delete', { confirm: confirm.trim(), password });
      try {
        sessionStorage.setItem(DELETED_FLAG, '1');
      } catch {
        /* private mode: the sign-in page just won't mention it */
      }
      await refresh();
      // Signed out now, so the sign-in page shows; start the next visit from the front page, not this one.
      navigate('/', { replace: true });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Delete your account?"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-danger" form="delete-account" disabled={!ready || busy}>
            {busy ? 'Deleting…' : 'Delete my account'}
          </button>
        </>
      }
    >
      <form id="delete-account" className="form-grid" onSubmit={submit}>
        <p>
          {houses.length ? `You'll move out of ${houses.length === 1 ? houses[0].name : `all ${houses.length} of your houses`} and can't` : "You can't"} sign in as{' '}
          <strong>{user.email}</strong> again. This can't be undone.
        </p>
        {houses.length > 0 && (
          <p className="note">
            Past bills and payments stay with your name on them so your roommates' records still add up, and they can no longer be changed. If you're a house's only
            admin, the roommate who's been there longest takes over.
          </p>
        )}
        {user.hasPassword && (
          <label className="field">
            <span>Your password</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        <label className="field">
          <span>Type DELETE to confirm</span>
          <input className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoCapitalize="characters" autoComplete="off" />
        </label>
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}
