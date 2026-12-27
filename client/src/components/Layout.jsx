import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { NavLink, Link, Outlet, useLocation } from 'react-router-dom';
import { ReceiptText, ArrowLeftRight, Bell, Home, Plus, BarChart3, ShoppingBasket } from 'lucide-react';
import { useSession } from '../lib/session.jsx';
import BillForm from './BillForm.jsx';
import PaymentForm from './PaymentForm.jsx';
import HouseSwitcher from './HouseSwitcher.jsx';
import AccountMenu from './AccountMenu.jsx';

const ActionsCtx = createContext(null);
export const useActions = () => useContext(ActionsCtx);

/** The Hearth mark: a little house drawn in ink. */
export function Logo({ size = 30 }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="var(--action)" />
      <path d="M8 15.5 16 9l8 6.5V24a1 1 0 0 1-1 1h-4.5v-5h-5v5H9a1 1 0 0 1-1-1z" fill="var(--action-ink)" />
    </svg>
  );
}

const NAV = [
  ['/', 'Home', Home],
  ['/bills', 'Bills', ReceiptText],
  ['/settle', 'Money', ArrowLeftRight, ['/settle', '/ledger']],
  ['/shopping-list', 'Shopping list', ShoppingBasket],
  ['/stats', 'Stats', BarChart3],
];
const isOn = (pathname, to, group) => (to === '/' ? pathname === '/' : (group || [to]).some((g) => pathname === g || pathname.startsWith(g + '/')));

export default function Layout() {
  const { household, unread, refresh, toast } = useSession();
  const { pathname } = useLocation();
  const [billModal, setBillModal] = useState(null);
  const [payModal, setPayModal] = useState(null);

  // The house changed under an open form (you were removed from it, or moved out on another device): close the form,
  // so what you typed for one house is never saved to another.
  const houseId = useRef(household.id);
  const formOpen = !!(billModal || payModal);
  useEffect(() => {
    if (houseId.current === household.id) return;
    houseId.current = household.id;
    if (!formOpen) return;
    setBillModal(null);
    setPayModal(null);
    toast(`You're now looking at ${household.name}, so the form was closed and nothing was saved.`);
  }, [household.id, household.name, formOpen, toast]);

  const actions = {
    // Refresh the roster first so a roommate who just joined is on the form.
    addBill: async (initial) => { await refresh(); setBillModal({ initial: initial?.nativeEvent ? undefined : initial }); },
    editBill: (bill, onSaved) => setBillModal({ bill, onSaved }),
    recordPayment: async (initial = {}) => { await refresh(); setPayModal(initial); },
  };

  return (
    <ActionsCtx.Provider value={actions}>
      <header className="topbar">
        <div className="topbar-in">
          <Link to="/" className="brand" aria-label="Hearth home">
            <Logo />
          </Link>
          <HouseSwitcher />
          <nav className="topnav" aria-label="Main">
            {NAV.map(([to, label, , group]) => (
              <NavLink key={to} to={to} className={isOn(pathname, to, group) ? 'active' : ''}>
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="topbar-end">
            <button className="btn btn-primary btn-sm" onClick={() => actions.addBill()} aria-label="Add a bill">
              <Plus size={16} /> <span className="btn-text">Add a bill</span>
            </button>
            <Link to="/notifications" className={`bell${pathname === '/notifications' ? ' active' : ''}`} aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} title="Notifications">
              <Bell size={20} strokeWidth={1.75} />
              {unread > 0 && <span className="count">{unread > 9 ? '9+' : unread}</span>}
            </Link>
            <AccountMenu />
          </div>
        </div>
      </header>

      <main className="main">
        <Outlet key={household.id} />
      </main>

      <nav className="tabbar" aria-label="Main">
        {NAV.map(([to, label, Icon, group]) => (
          <NavLink key={to} to={to} className={isOn(pathname, to, group) ? 'active' : ''}>
            <Icon size={21} strokeWidth={1.75} />
            {label}
          </NavLink>
        ))}
      </nav>

      {billModal && <BillForm bill={billModal.bill} initial={billModal.initial} onSaved={billModal.onSaved} onClose={() => setBillModal(null)} />}
      {payModal && <PaymentForm initial={payModal} onClose={() => setPayModal(null)} />}
    </ActionsCtx.Provider>
  );
}
