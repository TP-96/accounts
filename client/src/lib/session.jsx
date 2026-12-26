import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { setCurrency } from './format.js';
import { getHouse, setHouse } from './house.js';

const SessionCtx = createContext(null);

export function SessionProvider({ children }) {
  const [state, setState] = useState({ loading: true, offline: false, user: null, household: null, households: [], pendingJoins: [], emailEnabled: false });
  const [version, setVersion] = useState(0); // bump to refetch data everywhere
  const [unread, setUnread] = useState(0);
  const [toasts, setToasts] = useState([]);
  const toastId = useRef(0);
  const lastKey = useRef('');

  const latest = useRef(0);
  const shown = useRef(null); // the house on screen
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const data = await api.get('/me');
      if (mine !== latest.current) return; // a newer one is on its way (e.g. you just switched house): don't go back
      setCurrency(data.household?.currency);
      setHouse(data.household?.id || null); // the server's answer wins if our remembered house was stale
      shown.current = data.household?.id || null;
      const root = document.documentElement;
      if (data.household?.color) root.style.setProperty('--house', data.household.color);
      else root.style.removeProperty('--house');
      // Skip the update when nothing changed, so a background refresh never re-renders everything.
      const key = JSON.stringify([data.user, data.household, data.households, data.pendingJoins]);
      if (key === lastKey.current) setState((s) => (s.loading || s.offline ? { ...s, loading: false, offline: false } : s));
      else {
        lastKey.current = key;
        setState({ loading: false, offline: false, user: data.user, household: data.household, households: data.households || [], pendingJoins: data.pendingJoins || [], emailEnabled: data.emailEnabled });
      }
    } catch {
      if (mine !== latest.current) return;
      // A house switch that didn't load: go back to the one on screen, so nothing gets saved to a house you can't see.
      if (shown.current) setHouse(shown.current);
      // Never loaded yet: we don't know who this is, so say we can't connect rather than showing the sign-in page.
      // Already loaded: keep what's on screen.
      setState((s) => (s.loading ? { ...s, loading: false, offline: true } : s));
    }
  }, []);

  useEffect(() => {
    if (!state.offline) return undefined;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [state.offline, refresh]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const lastUnread = useRef(null);
  const pollUnread = useCallback(async () => {
    try {
      const d = await api.get('/notifications');
      setUnread(d.unread);
      // A new alert means a roommate added a bill or a payment: reload what's on screen so balances aren't stale.
      if (lastUnread.current != null && d.unread > lastUnread.current) setVersion((v) => v + 1);
      lastUnread.current = d.unread;
    } catch {
      /* signed out */
    }
  }, []);

  useEffect(() => {
    if (!state.user) return undefined;
    pollUnread();
    // Keep the roster fresh too: a roommate who joined (or left) while this tab was open must show up in bill splits.
    const tick = () => {
      pollUnread();
      refresh();
    };
    const t = setInterval(tick, 20000);
    const onFocus = () => tick();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
    };
  }, [state.user, pollUnread, refresh, version]);

  const toast = useCallback((message) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200);
  }, []);

  /** Look at a different house. Pages remount (keyed by house), so nothing from the old one lingers. */
  const switchHouse = useCallback(
    async (id) => {
      setHouse(id);
      await refresh();
      if (getHouse() !== id) toast("Couldn't switch houses. Check your connection and try again.");
    },
    [refresh, toast]
  );

  const value = useMemo(
    () => ({
      ...state,
      refresh,
      switchHouse,
      version,
      bump: () => setVersion((v) => v + 1),
      unread,
      setUnread,
      toast,
      isAdmin: state.household?.members.find((m) => m.id === state.user?.id)?.role === 'admin',
      memberById: (id) => state.household?.members.find((m) => m.id === id) || state.household?.formerMembers?.find((m) => m.id === id),
    }),
    [state, refresh, switchHouse, version, unread, toast]
  );

  return (
    <SessionCtx.Provider value={value}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.message}
          </div>
        ))}
      </div>
    </SessionCtx.Provider>
  );
}

export const useSession = () => useContext(SessionCtx);

/**
 * Fetch JSON on mount and whenever the global data version (or deps) change. If the connection or server fails,
 * try again (after 2, 4, 8… up to 30 seconds) so a page never sticks on "Loading…". A real "no" isn't retried.
 */
export function useData(url, deps = []) {
  const { version } = useSession();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!url) return undefined;
    let alive = true;
    let timer = null;
    const load = (wait) =>
      api
        .get(url)
        .then((d) => alive && (setData(d), setError(null)))
        .catch((e) => {
          if (!alive) return;
          setError(e);
          if (!e.status || e.status >= 500) timer = setTimeout(() => load(Math.min(wait * 2, 30000)), wait);
        });
    load(2000);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, version, ...deps]);
  return { data, error, loading: !data && !error };
}

export function useTheme() {
  const read = () => {
    try {
      return localStorage.getItem('hearth-theme') || 'system';
    } catch {
      return 'system';
    }
  };
  const [theme, setThemeState] = useState(read);
  const setTheme = (t) => {
    setThemeState(t);
    try {
      if (t === 'system') localStorage.removeItem('hearth-theme');
      else localStorage.setItem('hearth-theme', t);
    } catch {
      /* storage blocked */
    }
    if (t === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
  };
  return [theme, setTheme];
}

export const PALETTES = [
  ['ledger', 'Plain (default)', ['#f6f6f4', '#24493a', '#2b8a55']],
  ['harbour', 'Harbour blue', ['#ecf1f6', '#1d3a57', '#2f6fb0']],
  ['plum', 'Plum', ['#f2edf4', '#4a2a5c', '#7d4a9a']],
  ['ember', 'Ember', ['#f5ede4', '#7a3418', '#b4532a']],
  ['graphite', 'Graphite', ['#eeeeec', '#262626', '#9a9a96']],
];

/** The colour palette, separate from light/dark. Saved per device. */
export function usePalette() {
  const read = () => {
    try {
      return localStorage.getItem('hearth-palette') || 'ledger';
    } catch {
      return 'ledger';
    }
  };
  const [palette, setPaletteState] = useState(read);
  const setPalette = (p) => {
    setPaletteState(p);
    try {
      if (p === 'ledger') localStorage.removeItem('hearth-palette');
      else localStorage.setItem('hearth-palette', p);
    } catch {
      /* storage blocked */
    }
    if (p === 'ledger') delete document.documentElement.dataset.palette;
    else document.documentElement.dataset.palette = p;
  };
  return [palette, setPalette];
}
