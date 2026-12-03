/**
 * A date field's cadence: the calendar unit its dates come in (#169)
 *
 * The units are day, the days of the week a field uses (Monday to Friday, say), week,
 * month, quarter and year. A cadence is a calendar unit, not a number of days: months
 * are 28 to 31 days long, and weekday dates step a day at a time, then three days over
 * each weekend.
 *
 * The cadence is inferred from the field's distinct calendar days, whatever their time
 * of day. A date is a wall clock held in its Date's UTC fields (#158), so a day is its
 * time's whole days since 1970, and a week starts on a Monday.
 *
 * - A unit fits the days when nine in ten of them are alone in their period: the
 *   periods they fall in are at least nine tenths of the days. Day always fits.
 * - The days of the week a field uses are all but those that together hold one in ten
 *   of its days or fewer, the emptiest first. They fit when they are two to six days,
 *   and the field's days step over the others at least twice: from a Friday to the
 *   Monday after it, for Monday to Friday. Once could be chance: four dates on a
 *   Monday, Tuesday, Thursday and Friday step over a Wednesday once.
 * - A unit is regular for the days when at least half the steps between the periods
 *   they fall in are one period.
 * - The cadence is the coarsest unit that fits and is regular. With fewer than
 *   FEWEST_DAYS days, or none such, the field has no cadence.
 */

/** Milliseconds in a day */
export const DAY_MS = 86400000;

/**
 * The fewest distinct days a cadence is inferred from: three steps between them, two
 * of which must be one period for a unit to be regular. With three days, one step of
 * the two would do, which scattered dates often have by chance
 */
export const FEWEST_DAYS = 4;

// The share of the days a unit fits, and the share of its steps that are one period
const FIT_SHARE = 0.9;
const REGULAR_SHARE = 0.5;

// The steps over the days of the week a field doesn't use that tell it doesn't use them
const STEPS_OVER_UNUSED = 2;

/** The days of the week, Monday first, as weekdayOf() numbers them */
export const WEEKDAY_NAMES = Object.freeze(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);

/** Why a field has no cadence, for a person */
const NO_CADENCE = {
  few_dates: "Too few dates to tell",
  irregular: "No regular calendar unit",
};

/**
 * A calendar unit
 * @typedef {object} CalendarUnit
 * @property {string} name - day, weekday, week, month, quarter or year
 * @property {number} rank - Its place among the units, the coarsest first: year 0 to day 5
 * @property {Array<string>} names - Its name for one period and for several
 * @property {string} cadence - Dates that come in it, for a person: "Monthly"
 * @property {Array<string>|null} weekdays - For weekday, the days of the week it is made
 *   of, Monday first
 * @property {function(number): number} period - The period a day falls in: periods are
 *   numbered so that the next period is the next number
 * @property {function(number, number): number} step - A day one period before (-1) or
 *   after (1) another
 */

/**
 * The weekday of a day
 * @param {number} day - Whole days since 1970-01-01, a Thursday
 * @returns {number} Monday 0 to Sunday 6
 */
export function weekdayOf(day) {
  return (((day + 3) % 7) + 7) % 7;
}

/**
 * The week a day falls in
 * @param {number} day - Whole days since 1970
 * @returns {number} Weeks since the one 1970-01-01 is in, each from a Monday
 */
function weekOf(day) {
  return Math.floor((day + 3) / 7);
}

/**
 * The period of months a day falls in
 * @param {number} day - Whole days since 1970
 * @param {number} months - The months in a period: 1, 3 or 12
 * @returns {number} The period, counted from year 0
 */
function monthsPeriod(day, months) {
  const date = new Date(day * DAY_MS);
  return Math.floor((date.getUTCFullYear() * 12 + date.getUTCMonth()) / months);
}

/**
 * A day some months before or after another: the same day of the month, or that
 * month's last day if it is shorter
 * @param {number} day - Whole days since 1970
 * @param {number} months - The months, negative for before
 * @returns {number} The day
 */
function monthsStep(day, months) {
  const date = new Date(day * DAY_MS);
  const target = date.getUTCMonth() + months;
  const first = new Date(0);
  first.setUTCFullYear(date.getUTCFullYear(), target, 1);
  const last = new Date(0);
  last.setUTCFullYear(date.getUTCFullYear(), target + 1, 0);
  return Math.floor(first.getTime() / DAY_MS) + Math.min(date.getUTCDate(), last.getUTCDate()) - 1;
}

/**
 * A calendar unit, made
 * @param {string} name - Its name
 * @param {number} rank - Its place, the coarsest first
 * @param {Array<string>} names - Its name for one period and for several
 * @param {string} cadence - Dates that come in it, for a person
 * @param {function(number): number} period - The period a day falls in
 * @param {function(number, number): number} step - A day a period before or after another
 * @param {Array<string>|null} [weekdays] - The days of the week it is made of
 * @returns {CalendarUnit} The unit
 */
function calendarUnit(name, rank, names, cadence, period, step, weekdays = null) {
  return Object.freeze({ name, rank, names, cadence, weekdays, period, step });
}

/** The units of one calendar period each */
export const UNITS = Object.freeze({
  year: calendarUnit("year", 0, ["year", "years"], "Yearly", (day) => monthsPeriod(day, 12), (day, by) => monthsStep(day, 12 * by)),
  quarter: calendarUnit("quarter", 1, ["quarter", "quarters"], "Quarterly", (day) => monthsPeriod(day, 3), (day, by) => monthsStep(day, 3 * by)),
  month: calendarUnit("month", 2, ["month", "months"], "Monthly", (day) => monthsPeriod(day, 1), (day, by) => monthsStep(day, by)),
  week: calendarUnit("week", 3, ["week", "weeks"], "Weekly", weekOf, (day, by) => day + 7 * by),
  day: calendarUnit("day", 5, ["day", "days"], "Daily", (day) => day, (day, by) => day + by),
});

/**
 * Days of the week, for a person: a run of them as "Monday to Saturday", others listed
 * @param {Array<number>} used - The days, Monday 0, in order
 * @returns {string} The days
 */
function weekdaysText(used) {
  for (const start of used) {
    if (used.every((_, i) => used.includes((start + i) % 7))) {
      return `${WEEKDAY_NAMES[start]} to ${WEEKDAY_NAMES[(start + used.length - 1) % 7]}`;
    }
  }
  const names = used.map((weekday) => WEEKDAY_NAMES[weekday]);
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The unit of the days of the week a field uses: a period is one of those days, and a
 * day it doesn't use falls in the period of the used day before it
 * @param {Array<number>} used - The days of the week used, Monday 0, in order: two to six of them
 * @returns {CalendarUnit} The unit, "weekday"
 */
export function weekdaysUnit(used) {
  const count = used.length;
  // Each day of the week's place among the days used, or -1 for one before them all,
  // which falls in the week before's last
  const place = WEEKDAY_NAMES.map((_, weekday) => used.findLastIndex((day) => day <= weekday));
  const isUsed = (day) => used.includes(weekdayOf(day));
  const workweek = count === 5 && used.every((weekday, i) => weekday === i);
  return calendarUnit(
    "weekday",
    4,
    workweek ? ["weekday", "weekdays"] : ["day", "days"],
    workweek ? "Weekdays (Monday to Friday)" : `Daily, ${weekdaysText(used)}`,
    (day) => weekOf(day) * count + place[weekdayOf(day)],
    (day, by) => {
      let next = day + by;
      while (!isUsed(next)) {
        next += by;
      }
      return next;
    },
    used.map((weekday) => WEEKDAY_NAMES[weekday])
  );
}

/**
 * A count of a unit's periods, for a person
 * @param {CalendarUnit} unit - The unit
 * @param {number} count - The periods
 * @param {string} [adjective] - A word before the unit's name
 * @returns {string} As "1 month", "3 weekdays" or, with "missing", "2 missing months"
 */
export function periodsName(unit, count, adjective = "") {
  const name = unit.names[count === 1 ? 0 : 1];
  return `${count.toLocaleString("en-US")} ${adjective ? `${adjective} ` : ""}${name}`;
}

/**
 * A field's distinct calendar days, from its distinct dates
 * @param {ArrayLike<number>} times - Each distinct date's wall clock, as milliseconds
 *   since 1970 in UTC, in ascending order
 * @param {ArrayLike<number>} counts - How many rows hold each
 * @returns {{days: Array<number>, rows: Array<number>, first: Array<number>, last: Array<number>}}
 *   Each day, as whole days since 1970, in ascending order; its rows; and the time of
 *   its first and its last date
 */
export function calendarDays(times, counts) {
  const days = [];
  const rows = [];
  const first = [];
  const last = [];
  for (let i = 0; i < times.length; i++) {
    const day = Math.floor(times[i] / DAY_MS);
    if (days.length > 0 && days[days.length - 1] === day) {
      rows[rows.length - 1] += counts[i];
      last[last.length - 1] = times[i];
    } else {
      days.push(day);
      rows.push(counts[i]);
      first.push(times[i]);
      last.push(times[i]);
    }
  }
  return { days, rows, first, last };
}

/**
 * The distinct periods of a unit that days fall in
 * @param {CalendarUnit} unit - The unit
 * @param {Array<number>} days - The days, in ascending order
 * @returns {Array<number>} The periods, in ascending order
 */
function periodsOf(unit, days) {
  const periods = [];
  for (const day of days) {
    const period = unit.period(day);
    if (periods.length === 0 || periods[periods.length - 1] !== period) {
      periods.push(period);
    }
  }
  return periods;
}

/**
 * Whether periods come one after another, at least half of their steps one period
 * @param {Array<number>} periods - The periods, distinct and in ascending order
 * @returns {boolean} True if they are regular
 */
function isRegular(periods) {
  if (periods.length < 2) {
    return false;
  }
  let ones = 0;
  for (let i = 1; i < periods.length; i++) {
    if (periods[i] - periods[i - 1] === 1) {
      ones++;
    }
  }
  return ones >= REGULAR_SHARE * (periods.length - 1);
}

/**
 * The days of the week days fall on, leaving out those that together hold one in ten of
 * them or fewer, the emptiest first
 * @param {Array<number>} days - The days
 * @returns {Array<number>} The days of the week used, Monday 0, in order
 */
function usedWeekdays(days) {
  const counts = new Array(7).fill(0);
  for (const day of days) {
    counts[weekdayOf(day)]++;
  }
  const emptiestFirst = [0, 1, 2, 3, 4, 5, 6].sort((a, b) => counts[a] - counts[b] || a - b);
  const unused = new Set();
  let held = 0;
  for (const weekday of emptiestFirst) {
    // In whole numbers: (1 - FIT_SHARE) is a hair under 0.1, which would keep a day
    // holding exactly one in ten
    if ((held + counts[weekday]) * 10 > days.length) {
      break;
    }
    held += counts[weekday];
    unused.add(weekday);
  }
  return [0, 1, 2, 3, 4, 5, 6].filter((weekday) => !unused.has(weekday));
}

/**
 * Whether days step over the days of the week a unit leaves out, STEPS_OVER_UNUSED times
 * @param {CalendarUnit} unit - The days of the week used
 * @param {Array<number>} days - The days, in ascending order
 * @returns {boolean} True if that many days are the unit's next after the one before
 *   them, more than a day on
 */
function skipsUnusedDays(unit, days) {
  let steps = 0;
  for (let i = 1; i < days.length && steps < STEPS_OVER_UNUSED; i++) {
    if (days[i] - days[i - 1] > 1 && unit.step(days[i - 1], 1) === days[i]) {
      steps++;
    }
  }
  return steps >= STEPS_OVER_UNUSED;
}

/**
 * A field's cadence
 * @typedef {object} Cadence
 * @property {string|null} unit - The calendar unit, null for none
 * @property {Array<string>|null} weekdays - For weekday, the days of the week the field
 *   uses, Monday first
 * @property {"few_dates"|"irregular"|null} reason - Why there is none: too few distinct
 *   days, or no unit fits and is regular; null for a cadence
 * @property {string} description - The cadence, or why there is none, for a person
 */

/**
 * Infer a field's cadence from its distinct calendar days
 * @param {Array<number>} days - The days, as whole days since 1970, distinct and in ascending order
 * @returns {Cadence} The cadence
 */
export function inferCadence(days) {
  const cadence = (unit) => ({ unit: unit.name, weekdays: unit.weekdays, reason: null, description: unit.cadence });
  const none = (reason) => ({ unit: null, weekdays: null, reason, description: NO_CADENCE[reason] });
  if (days.length < FEWEST_DAYS) {
    return none("few_dates");
  }
  for (const unit of [UNITS.year, UNITS.quarter, UNITS.month, UNITS.week]) {
    const periods = periodsOf(unit, days);
    if (periods.length >= FIT_SHARE * days.length && isRegular(periods)) {
      return cadence(unit);
    }
  }
  const used = usedWeekdays(days);
  if (used.length >= 2 && used.length < 7) {
    const unit = weekdaysUnit(used);
    if (skipsUnusedDays(unit, days) && isRegular(periodsOf(unit, days))) {
      return cadence(unit);
    }
  }
  return isRegular(days) ? cadence(UNITS.day) : none("irregular");
}

/**
 * The calendar unit of a cadence
 * @param {Cadence} cadence - The cadence
 * @returns {CalendarUnit|null} Its unit, null for no cadence
 */
export function unitOf(cadence) {
  if (cadence.unit === null) {
    return null;
  }
  if (cadence.unit === "weekday") {
    return weekdaysUnit(cadence.weekdays.map((name) => WEEKDAY_NAMES.indexOf(name)));
  }
  return UNITS[cadence.unit];
}
