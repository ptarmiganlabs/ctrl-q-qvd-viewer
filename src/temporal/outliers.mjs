/**
 * Dates far from the rest (#169)
 *
 * Qlik data holds dates that stand for no date: 9999-12-31 for a record still valid,
 * 1899-12-30 or 1900-01-01 for a date stored as zero. Counted with the rest, they make
 * millions of missing days and decades of empty periods. They are found by how far they
 * are from the rest, not by how many rows hold them: 9999-12-31 often holds most of a
 * ValidTo field's rows.
 *
 * A date, or a few dates, at either end is far from the rest when the step to the rest
 * is longer than twice the rest's whole span, and longer than a year: nearer, it might
 * be one of them. Twice, as a regular series' steps vary with the calendar: a year
 * after 1 January 2020 is 366 days, a year after 1 January 2021 365, so the first of
 * three such dates is a little further from the other two than they are apart. Longer
 * than a year, as a field of a few weeks may well have a date a month or two after
 * them: that is a gap, the kind of thing gaps are counted to show. A date that stands
 * for no date is decades or centuries away.
 *
 * The dates left out are at most one in ten of the field's distinct days, or one, so
 * that a real part of the data, such as a year of it long before the rest, isn't left
 * out. The ends are looked at again after each cut, as one far date at one end, such
 * as 9999-12-31, makes the rest look near to one at the other, such as 1899-12-30.
 * Each cut leaves less than a third of the span, so few rounds are needed.
 *
 * The cadence, gaps and trends leave them out; the range and the distribution don't.
 */

// The share of the distinct days that may be left out
const MOST_LEFT_OUT = 0.1;

// How many times the rest's span the step to a date far from it is longer than, and
// the days it is longer than at least: a leap year's
const FAR = 2;
const A_YEAR = 366;

// The dates left out listed in their description
const LISTED = 3;

/**
 * A field's distinct calendar days, as calendarDays() gives them
 * @typedef {{days: Array<number>, rows: Array<number>, first: Array<number>, last: Array<number>}} CalendarDays
 */

/**
 * The days far from the rest, and the rest
 * @param {CalendarDays} calendar - The field's distinct days, in ascending order
 * @returns {{rest: CalendarDays, outliers: {dates: Array<{date: Date, rows: number}>, rows: number,
 *   description: string}|null}} The days the cadence, gaps and trends take; and those left out,
 *   each with its first date and its rows, null for none
 */
export function leaveOutFarDates(calendar) {
  const { days } = calendar;
  const most = Math.max(1, Math.floor(MOST_LEFT_OUT * days.length));
  let low = 0;
  let high = days.length - 1;

  /**
   * How many days at one end are far from the rest
   * @param {number} direction - 1 from the low end, -1 from the high end
   * @returns {number} The days, 0 for none
   */
  const farAt = (direction) => {
    for (let count = 1; count <= most - (low + days.length - 1 - high); count++) {
      // The rest, from its first day to its last, after count days at this end
      const first = direction > 0 ? low + count : low;
      const last = direction > 0 ? high : high - count;
      if (last - first < 1) {
        return 0;
      }
      const step = direction > 0 ? days[first] - days[first - 1] : days[last + 1] - days[last];
      if (step > Math.max(FAR * (days[last] - days[first]), A_YEAR)) {
        return count;
      }
    }
    return 0;
  };

  for (;;) {
    const atHigh = farAt(-1);
    if (atHigh > 0) {
      high -= atHigh;
      continue;
    }
    const atLow = farAt(1);
    if (atLow > 0) {
      low += atLow;
      continue;
    }
    break;
  }

  if (low === 0 && high === days.length - 1) {
    return { rest: calendar, outliers: null };
  }
  const slice = (values) => values.slice(low, high + 1);
  const rest = { days: slice(days), rows: slice(calendar.rows), first: slice(calendar.first), last: slice(calendar.last) };
  const leftOut = (from, to) => {
    const dates = [];
    for (let i = from; i < to; i++) {
      dates.push({ date: new Date(calendar.first[i]), rows: calendar.rows[i] });
    }
    return dates;
  };
  return { rest, outliers: describe(leftOut(0, low), leftOut(high + 1, days.length)) };
}

/**
 * The dates left out, described
 * The dates named are those with the most rows, one from each end at least, so that
 * 9999-12-31 on most of a field's rows isn't hidden by a few zero dates
 * @param {Array<{date: Date, rows: number}>} below - Each day left out before the rest,
 *   with its first date and its rows
 * @param {Array<{date: Date, rows: number}>} above - Each one after the rest
 * @returns {{dates: Array<{date: Date, rows: number}>, rows: number, description: string}} The
 *   dates, their rows, and both for a person: "1 date far from the rest: 9999-12-31 (1,234 rows)"
 */
function describe(below, above) {
  const dates = [...below, ...above];
  const rows = dates.reduce((sum, date) => sum + date.rows, 0);
  const mostRowsFirst = (a, b) => b.rows - a.rows || a.date - b.date;
  const ends = [below, above].filter((end) => end.length > 0).map((end) => [...end].sort(mostRowsFirst)[0]);
  const named = [...ends, ...[...dates].sort(mostRowsFirst).filter((date) => !ends.includes(date))]
    .slice(0, LISTED)
    .sort((a, b) => a.date - b.date);
  const shown = named.map(({ date }) => date.toISOString().slice(0, 10));
  if (dates.length > LISTED) {
    shown.push(`${(dates.length - LISTED).toLocaleString("en-US")} more`);
  }
  const listed = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
  const count = dates.length === 1 ? "1 date" : `${dates.length.toLocaleString("en-US")} dates`;
  const rowCount = rows === 1 ? "1 row" : `${rows.toLocaleString("en-US")} rows`;
  return { dates, rows, description: `${count} far from the rest: ${listed} (${rowCount})` };
}
