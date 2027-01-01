import { dayAndYear } from '../lib/format.js';

/** The date beside a bill or payment in a list. The year, when there is one, sits under the day so it never runs into the name. */
export default function RowDate({ iso, className = 'row-date' }) {
  const { day, year } = dayAndYear(iso);
  return (
    <span className={className}>
      {day}
      {year && <span className="row-year"> {year}</span>}
    </span>
  );
}
