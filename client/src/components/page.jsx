import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

/*
 * The building blocks every screen is made of, so each page has the same shape:
 *
 *   <Page title sub actions back tabs>      the heading block at the top of a screen
 *     <Section title action note>           a titled part of the page, with a rule above it
 *       <ul className="rows"><Row … /></ul> a list of bills, people, payments, items…
 *     <div className="split"> … <aside className="split-aside"> …   main column + side column
 */

/** The top of a screen: optional back link, the title with a line under it, buttons on the right, then tabs. */
export function Page({ title, sub, actions, back, tabs, children }) {
  return (
    <>
      <header className="page-head">
        {back && (
          <Link to={back.to} className="back">
            <ArrowLeft size={16} /> {back.label}
          </Link>
        )}
        <div className="page-head-row">
          <div className="page-title">
            <h1>{title}</h1>
            {sub && <p className="muted">{sub}</p>}
          </div>
          {actions && <div className="page-actions">{actions}</div>}
        </div>
      </header>
      {tabs}
      {children}
    </>
  );
}

/** A titled part of a page. `action` sits at the right of the heading (a link or small button). */
export function Section({ title, action, note, children, className = '', as: Tag = 'section', ...rest }) {
  return (
    <Tag className={`section ${className}`.trim()} {...rest}>
      {(title || action) && (
        <div className="section-head">
          {title && <h2>{title}</h2>}
          {action}
        </div>
      )}
      {note && <p className="section-note faint">{note}</p>}
      {children}
    </Tag>
  );
}

/**
 * One line in a list. Every list in Hearth uses it, so rows line up the same everywhere.
 *   lead:   what sits on the left (a date, an avatar, a tick box, a dot, an icon)
 *   title / meta: the two lines in the middle
 *   amount / amountSub: the figure on the right; `end` for buttons or tags on the right
 *   to:     makes the whole row a link
 */
export function Row({ to, onClick, lead, date, title, meta, amount, amountSub, end, className = '', as: Tag = 'li', ...rest }) {
  const leadNode = date != null ? <span className="row-date">{date}</span> : lead;
  const inner = (
    <>
      {leadNode != null && leadNode !== false && <span className="row-lead">{leadNode}</span>}
      <span className="row-main">
        {title != null && <span className="row-title">{title}</span>}
        {meta != null && meta !== false && <span className="row-meta">{meta}</span>}
      </span>
      {(amount != null || end) && (
        <span className="row-end">
          {amount != null && (
            <span className="row-amt">
              {amount}
              {amountSub && <small>{amountSub}</small>}
            </span>
          )}
          {end}
        </span>
      )}
    </>
  );
  const cls = `row${leadNode != null && leadNode !== false ? '' : ' no-lead'}${to || onClick ? ' is-link' : ''} ${className}`.trim();
  if (to)
    return (
      <Tag {...rest}>
        <Link to={to} className={cls} onClick={onClick}>
          {inner}
        </Link>
      </Tag>
    );
  return (
    <Tag className={cls} {...rest}>
      {inner}
    </Tag>
  );
}

/** What a list or page shows when there's nothing in it yet. */
export function Empty({ title, children, action }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
