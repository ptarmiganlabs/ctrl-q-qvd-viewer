/**
 * Dates written as text, read strictly (#158)
 *
 * Three forms are read, each with a time of day after it or not:
 * - year first: 2023-03-15, 2023-3-5, 2023-03-15T10:30:00, 2016-1-13 06:15:00
 * - day first, with dots: 15.03.2023, 15.3.2023 10:30
 * - with slashes: 15/03/2023 or 03/15/2023, 3/15/2023 10:30:00 PM
 *
 * A year has four digits, from 0001 to 9999, the years a Qlik date can be. A date
 * that doesn't exist, such as 31.02.2023, isn't a date, rather than one rolled over
 * into March. A number is never a date here: only a QVD can say a number is one
 * (qvdDates.mjs).
 *
 * Slashes don't say which part is the day. A column decides, from a part above 12:
 * see dayMonthOrder(). Where no part is above 12, the order can't be told, and the
 * values aren't read as dates.
 *
 * A date and time is a wall clock, as a Qlik date is: its time is the milliseconds
 * since 1970 of that wall clock in UTC, so a Date of it holds it in its UTC fields.
 * A time zone after the time, Z or +02:00, is allowed, and the date and time are
 * taken as written.
 */

// Milliseconds in a day, and in the 400 years after which the calendar repeats
const DAY_MS = 86400000;
const FOUR_CENTURIES_MS = 146097 * DAY_MS;

// A time of day: h:mm, h:mm:ss or h:mm:ss.fff, on a 24-hour clock or with AM or PM
const TIME = String.raw`(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?(?:\s?([AaPp][Mm]))?`;
const ZONE = String.raw`(?:Z|[+-]\d{2}(?::?\d{2})?)`;

const YEAR_FIRST = new RegExp(String.raw`^(\d{4})-(\d{1,2})-(\d{1,2})(?:(?:T|\s+)${TIME}\s?${ZONE}?)?$`);
const DOTS = new RegExp(String.raw`^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+${TIME})?$`);
const SLASHES = new RegExp(String.raw`^(\d{1,2})/(\d{1,2})/(\d{4})(?:\s+${TIME})?$`);

// A month written out, as in "March 15, 2023": text that looks like a date, but isn't read as one
const LONG_FORMAT = /^\w{3,9}\s+\d{1,2},?\s+\d{4}$/;

/**
 * The forms of a date written as text
 * @readonly
 */
export const TEXT_DATE_FORMS = Object.freeze({
  YEAR_FIRST: "ymd",
  DOTS: "dmy",
  SLASHES: "slashes",
});

/**
 * A date written as text, read
 * @typedef {object} TextDate
 * @property {"ymd"|"dmy"|"slashes"} form - How it is written
 * @property {number} dayFirst - Its time with the day before the month, NaN if that is
 *   no date. For a form that says which comes first, its time
 * @property {number} monthFirst - Its time with the month before the day, NaN if that
 *   is no date. For a form that says which comes first, its time
 * @property {boolean} time - Whether a time of day is written
 */

/**
 * Whether a year is a leap year
 * @param {number} year - The year
 * @returns {boolean} True if February has 29 days
 */
function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/**
 * The days in a month
 * @param {number} year - The year
 * @param {number} month - The month, 1 to 12
 * @returns {number} Its days
 */
function daysIn(year, month) {
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * The time of a wall clock's date, at midnight
 * @param {number} year - The year, 1 to 9999
 * @param {number} month - The month, 1 to 12
 * @param {number} day - The day of the month
 * @returns {number} Milliseconds since 1970, NaN for a date that doesn't exist
 */
function dayTime(year, month, day) {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) {
    return NaN;
  }
  // Date.UTC() takes the years 0 to 99 as 1900 to 1999: 400 years later is the same calendar
  return Date.UTC(year + 400, month - 1, day) - FOUR_CENTURIES_MS;
}

/**
 * The milliseconds into its day a time of day is
 * @param {Array<string|undefined>} parts - The hour, minute, second, fraction and AM or PM, as matched
 * @returns {number} Milliseconds, 0 for no time; NaN for a time that doesn't exist
 */
function timeOfDay([hourText, minuteText, secondText, fraction, half]) {
  if (hourText === undefined) {
    return 0;
  }
  let hour = Number(hourText);
  const minute = Number(minuteText);
  const second = secondText === undefined ? 0 : Number(secondText);
  if (half === undefined) {
    if (hour > 23) {
      return NaN;
    }
  } else {
    if (hour < 1 || hour > 12) {
      return NaN;
    }
    hour = (hour % 12) + (half.toUpperCase() === "PM" ? 12 : 0);
  }
  if (minute > 59 || second > 59) {
    return NaN;
  }
  const ms = fraction === undefined ? 0 : Number(fraction.slice(0, 3).padEnd(3, "0"));
  return ((hour * 60 + minute) * 60 + second) * 1000 + ms;
}

/**
 * Read a date written as text, strictly
 * @param {*} value - The value; only a string can be a date
 * @returns {TextDate|null} The date, null for a value that isn't one in any order
 */
export function readTextDate(value) {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.trim();
  // Every form starts with a digit, and is at least 8 characters long: 1.1.2023
  const first = text.charCodeAt(0);
  if (text.length < 8 || first < 48 || first > 57) {
    return null;
  }

  let match = YEAR_FIRST.exec(text);
  if (match) {
    const time = dayTime(Number(match[1]), Number(match[2]), Number(match[3])) + timeOfDay(match.slice(4, 9));
    return Number.isNaN(time) ? null : { form: TEXT_DATE_FORMS.YEAR_FIRST, dayFirst: time, monthFirst: time, time: match[4] !== undefined };
  }
  match = DOTS.exec(text);
  if (match) {
    const time = dayTime(Number(match[3]), Number(match[2]), Number(match[1])) + timeOfDay(match.slice(4, 9));
    return Number.isNaN(time) ? null : { form: TEXT_DATE_FORMS.DOTS, dayFirst: time, monthFirst: time, time: match[4] !== undefined };
  }
  match = SLASHES.exec(text);
  if (match) {
    const year = Number(match[3]);
    const a = Number(match[1]);
    const b = Number(match[2]);
    const clock = timeOfDay(match.slice(4, 9));
    const dayFirst = dayTime(year, b, a) + clock;
    const monthFirst = dayTime(year, a, b) + clock;
    if (Number.isNaN(dayFirst) && Number.isNaN(monthFirst)) {
      return null;
    }
    return { form: TEXT_DATE_FORMS.SLASHES, dayFirst, monthFirst, time: match[4] !== undefined };
  }
  return null;
}

/**
 * The order a column's dates with slashes are written in
 * A value with a first part above 12 can only be day first, and one with a second part
 * above 12 only month first. The order that makes dates of more rows is the column's;
 * where both make dates of as many, no part tells, and the order can't be told.
 * @param {number} dayFirstRows - Rows whose value is a date read day first
 * @param {number} monthFirstRows - Rows whose value is a date read month first
 * @returns {"dm"|"md"|null} Day first, month first, or null when it can't be told
 */
export function dayMonthOrder(dayFirstRows, monthFirstRows) {
  if (dayFirstRows > monthFirstRows) {
    return "dm";
  }
  return monthFirstRows > dayFirstRows ? "md" : null;
}

/**
 * The time of a date written as text, in a column's order
 * @param {TextDate} date - The date, as readTextDate() reads it
 * @param {"dm"|"md"|null} order - The column's order for dates with slashes
 * @returns {number} Its time, NaN for no date in that order, or for slashes in no order
 */
export function textDateTime(date, order) {
  if (date.form !== TEXT_DATE_FORMS.SLASHES) {
    return date.dayFirst;
  }
  if (order === "dm") {
    return date.dayFirst;
  }
  return order === "md" ? date.monthFirst : NaN;
}

/**
 * How a form of date is written, for a person
 * @param {"ymd"|"dmy"|"slashes"} form - The form
 * @param {"dm"|"md"|null} [order] - For slashes, the column's order
 * @returns {string} The form, as YYYY-MM-DD, D.M.YYYY, D/M/YYYY or M/D/YYYY
 */
export function textDateFormName(form, order = null) {
  if (form === TEXT_DATE_FORMS.YEAR_FIRST) {
    return "YYYY-MM-DD";
  }
  if (form === TEXT_DATE_FORMS.DOTS) {
    return "D.M.YYYY";
  }
  if (order === "dm") {
    return "D/M/YYYY";
  }
  return order === "md" ? "M/D/YYYY" : "D/M/YYYY or M/D/YYYY";
}

/**
 * The form of date text is written in, for string analysis: a date in one of the forms
 * read, or a month written out
 * @param {string} text - The text, trimmed
 * @returns {string|null} The form's name, as textDateFormName() gives it or "Long
 *   format", null for text that isn't a date
 */
export function textDateForm(text) {
  const date = readTextDate(text);
  if (date !== null) {
    return textDateFormName(date.form);
  }
  return LONG_FORMAT.test(text) ? "Long format" : null;
}

/**
 * Whether a date's time has a time of day: not midnight
 * @param {number} time - The time
 * @returns {boolean} True if it isn't at midnight
 */
export function hasTimeOfDay(time) {
  return ((time % DAY_MS) + DAY_MS) % DAY_MS !== 0;
}
