import { NavLink } from 'react-router-dom';

/** Settle up and Ledger are two views of the same thing: who owes whom. Shown under the page heading, like every set of tabs. */
export default function MoneyTabs() {
  return (
    <nav className="tabs" aria-label="Money">
      <NavLink to="/settle">Settle up</NavLink>
      <NavLink to="/ledger">Ledger</NavLink>
    </nav>
  );
}
