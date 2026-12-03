/**
 * Date Range Analysis
 * Calculates date ranges and spans
 */

// Milliseconds in a day
const DAY_MS = 1000 * 60 * 60 * 24;

/**
 * A count and a unit's name, as "1 day" or "3 days"
 * @param {number} count - The count
 * @param {string} unit - The unit's name for one
 * @returns {string} Both
 */
function plural(count, unit) {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/**
 * A time some months after another: the same day of the month and time of day, or
 * that month's last day if it is shorter, as a cadence's step is
 * @param {Date} date - The time, a wall clock in its UTC fields
 * @param {number} months - The months
 * @returns {Date} The time
 */
function monthsAfter(date, months) {
  const later = new Date(date.getTime());
  later.setUTCDate(1);
  later.setUTCMonth(later.getUTCMonth() + months);
  const last = new Date(later.getTime());
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  later.setUTCDate(Math.min(date.getUTCDate(), last.getUTCDate()));
  return later;
}

/**
 * The whole calendar months from one time to another: a month is whole a month later,
 * on the same day of the month and time of day, or the month's last day if it is
 * shorter. 15 January to 15 March is two months, to 14 March one; 31 January to
 * 28 February 2023 one, as is 29 January to 28 February
 * @param {Date} from - The first time, a wall clock in its UTC fields
 * @param {Date} to - The last time
 * @returns {number} The months
 */
function fullMonths(from, to) {
  const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
  return monthsAfter(from, months) > to ? months - 1 : months;
}

/**
 * Calculate date range analysis
 * @param {Float64Array} times - Each distinct date's wall clock, as milliseconds since
 *   1970 in UTC, in ascending order
 * @param {object} format - How the dates are written, as the field's summary found it
 * @param {boolean} timestamps - Whether they are timestamps rather than dates
 * @returns {Object} Date range analysis results
 */
export function calculateDateRange(times, format, timestamps) {
  if (times.length === 0) {
    return {
      earliest: null,
      latest: null,
      spanDays: 0,
      spanDescription: 'No valid dates',
      format,
      timestamps,
    };
  }

  const earliest = new Date(times[0]);
  const latest = new Date(times[times.length - 1]);

  // Calculate span
  const spanMs = latest - earliest;
  const spanDays = Math.floor(spanMs / (1000 * 60 * 60 * 24));

  // Describe it in the calendar's months and years, under a month in weeks and days
  // (#169). A date stands for its whole day, so dates span to the end of the last one:
  // 1 January to 31 December is a year, and 1 to 7 January a week. Timestamps span the
  // time from the first to the last
  const end = timestamps ? latest : new Date(latest.getTime() + 1000 * 60 * 60 * 24);
  const days = timestamps ? spanDays : spanDays + 1;
  const months = fullMonths(earliest, end);
  let spanDescription;
  if (Math.floor(earliest.getTime() / DAY_MS) === Math.floor(latest.getTime() / DAY_MS)) {
    spanDescription = 'Single day';
  } else if (spanDays === 0) {
    // Timestamps on two days, less than a day apart
    const hours = Math.floor(spanMs / (1000 * 60 * 60));
    spanDescription = hours > 0 ? plural(hours, 'hour') : 'Under an hour';
  } else if (months === 0 && days < 7) {
    spanDescription = plural(days, 'day');
  } else if (months === 0) {
    const weeks = Math.floor(days / 7);
    const remainingDays = days % 7;
    spanDescription = plural(weeks, 'week');
    if (remainingDays > 0) {
      spanDescription += `, ${plural(remainingDays, 'day')}`;
    }
  } else if (months < 12) {
    spanDescription = plural(months, 'month');
  } else {
    const years = Math.floor(months / 12);
    const remainingMonths = months % 12;
    spanDescription = plural(years, 'year');
    if (remainingMonths > 0) {
      spanDescription += `, ${plural(remainingMonths, 'month')}`;
    }
  }

  return {
    earliest,
    latest,
    spanDays,
    spanDescription,
    format,
    timestamps,
  };
}
