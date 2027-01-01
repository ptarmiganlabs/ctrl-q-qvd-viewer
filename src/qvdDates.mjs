import { QvdDual, qlikSerialToDate } from "qvdjs";
import { isBlank } from "./cellValue.mjs";

/**
 * A QVD's dates and timestamps, as a read for an export makes them Dates
 *
 * Qlik stores a date or a timestamp as a dual: a serial, the days since 1899-12-30,
 * and the text Qlik shows. A field tagged $date or $timestamp holds them, but Qlik
 * drops its tags from a field with a blank, and doesn't always set them: so a field
 * also holds them when every value is a dual whose text shows the date its number is.
 *
 * A field holds timestamps when it is tagged $timestamp, when its text shows a time
 * of day, even at midnight, or when a value read has one, whatever its tag. Otherwise
 * it holds dates. So for a field Qlik shows as days, the rows a read takes decide:
 * rows that all fall at midnight make dates where the whole field makes timestamps.
 * Telling for the whole field would take every value in its symbol table, which a
 * read of some rows doesn't.
 *
 * A serial is a wall clock with no time zone. Its Date holds that wall clock in its
 * UTC fields, to the millisecond, as the exports write it, and a time of day counts
 * from there: float noise far below a millisecond is none. A date field's Date is a
 * CalendarDate, at midnight.
 */

// The serials of the first day of the year 1 and the last of 9999
const FIRST_SERIAL = -693593;
const LAST_SERIAL = 2958465;

// The serial of the first day of the year 1000, from which a year has four digits
const FOUR_DIGIT_YEARS = -328716;

// Milliseconds in a day
const DAY_MS = 86400000;

/**
 * Take a number out of a list of numbers, if it is there
 * @param {Array<number>} parts - The numbers, changed in place
 * @param {Array<number>} candidates - The number, in each form it may take
 * @returns {boolean} True if one of them was there
 */
function takePart(parts, candidates) {
  for (const candidate of candidates) {
    const at = parts.indexOf(candidate);
    if (at >= 0) {
      parts.splice(at, 1);
      return true;
    }
  }
  return false;
}

/**
 * The numbers text holds: each run of the digits 0 to 9, as a number
 * @param {string} text - The text
 * @returns {Array<number>} The numbers, in the order they come in
 */
function numbersIn(text) {
  const numbers = [];
  let number = -1;
  for (let i = 0; i < text.length; i++) {
    const digit = text.charCodeAt(i) - 48;
    if (digit >= 0 && digit <= 9) {
      number = number < 0 ? digit : number * 10 + digit;
    } else if (number >= 0) {
      numbers.push(number);
      number = -1;
    }
  }
  if (number >= 0) {
    numbers.push(number);
  }
  return numbers;
}

/**
 * What a dual's text shows of the date its number is: its year, month and day, each
 * as a number, and maybe its time, as the hour and minute
 * @param {string} text - The dual's text
 * @param {Date} date - Its number's Date
 * @returns {"date"|"timestamp"|null} Whether the text shows the date, the date and
 *   its time, or neither
 */
function whatTextShows(text, date) {
  const parts = numbersIn(text);
  const day = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
  if (!day.every((part) => takePart(parts, [part]))) {
    return null;
  }
  if (parts.length === 0) {
    return "date";
  }
  // A time of day, on a 24- or a 12-hour clock
  const hour = date.getUTCHours();
  const shown = takePart(parts, [hour, ((hour + 11) % 12) + 1]) && takePart(parts, [date.getUTCMinutes()]);
  return shown ? "timestamp" : null;
}

/**
 * What a column's values say so far about whether it holds dates, and of which kind
 * @typedef {object} DateColumn
 * @property {boolean} tagged - Whether the field is tagged $date or $timestamp
 * @property {boolean} timestamps - Whether they are timestamps rather than dates
 * @property {boolean} holdsDates - Whether every value so far is a date
 */

/**
 * A column of a field with these tags, before any of its values is taken
 * @param {Array<string>} fieldTags - The field's tags
 * @returns {DateColumn} The column
 */
export function dateColumnOf(fieldTags) {
  return {
    tagged: fieldTags.includes("$date") || fieldTags.includes("$timestamp"),
    // A $timestamp tag makes timestamps from the start, the text or a value later
    timestamps: fieldTags.includes("$timestamp"),
    holdsDates: true,
  };
}

/**
 * Whether a value counts either way: a blank cell doesn't
 * @param {*} value - A cell's value as qvdjs reads it with duals: "both"
 * @returns {boolean} True for a value that is a date or ends a column's dates
 */
export function countsAsDate(value) {
  return value !== null && value !== undefined && !isBlank(value);
}

/**
 * The time of the date a value of a column of dates is
 * @param {*} value - A value that counts, as qvdjs reads it with duals: "both"
 * @returns {number} Its wall clock in milliseconds since 1970, as a Date's UTC fields hold it
 */
export function dateTimeOf(value) {
  return qlikSerialToDate(value instanceof QvdDual ? value.number : value).getTime();
}

/**
 * Whether text can show a date, as whatTextShows() reads it: three runs of digits, for
 * the year, month and day, one of them four digits long or more for a year from 1000
 * @param {string} text - The text
 * @param {boolean} longYear - Whether the year has four digits
 * @returns {boolean} True if it can
 */
function canShowDate(text, longYear) {
  let runs = 0;
  let run = 0;
  let longest = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      if (run++ === 0) {
        runs++;
      }
      if (run > longest) {
        longest = run;
      }
    } else {
      run = 0;
    }
  }
  return runs >= 3 && (!longYear || longest >= 4);
}

/**
 * A value as a date of a field, on its own
 * @param {*} value - A value that counts, as qvdjs reads it with duals: "both"
 * @param {boolean} tagged - Whether the field is tagged $date or $timestamp
 * @param {boolean} [timestampsKnown] - Whether the field is known to hold timestamps
 *   already, which spares reading a tagged dual's text for a time of day
 * @returns {{time: number, timestamp: boolean}|null} Its time, as dateTimeOf() gives it,
 *   and whether it has or shows a time of day; null for a value that isn't a date
 */
export function qvdDateOf(value, tagged, timestampsKnown = false) {
  // A field tagged as dates may hold a serial without text
  const serial = value instanceof QvdDual ? value.number : tagged ? value : null;
  if (!(typeof serial === "number" && serial >= FIRST_SERIAL && serial <= LAST_SERIAL)) {
    return null;
  }
  // Untagged, a dual's text must show its date, which takes three numbers and the year's digits
  if (!tagged && !canShowDate(value.text, serial >= FOUR_DIGIT_YEARS)) {
    return null;
  }
  const date = qlikSerialToDate(serial);
  // A time of day in the value itself makes a timestamp, even where the text shows only the day
  let timestamp = date.getTime() % DAY_MS !== 0;
  // Untagged, a dual's text must show its date. Tagged or not, text that shows a time of
  // day makes a timestamp
  if (value instanceof QvdDual && !(tagged && (timestampsKnown || timestamp))) {
    const shows = whatTextShows(value.text, date);
    if (shows === null && !tagged) {
      return null;
    }
    timestamp ||= shows === "timestamp";
  }
  return { time: date.getTime(), timestamp };
}

/**
 * Take one more value of a column: a date of its kind, or the end of its dates
 * The outcome for a column doesn't depend on the order its values come in, nor on a
 * value taken twice.
 * @param {DateColumn} column - The column, changed in place
 * @param {*} value - A value that counts, as qvdjs reads it with duals: "both"
 * @returns {number|null} The date's time, as dateTimeOf() gives it; null once the
 *   column holds no dates
 */
export function takeDateValue(column, value) {
  const date = qvdDateOf(value, column.tagged, column.timestamps);
  if (date === null) {
    column.holdsDates = false;
    return null;
  }
  if (date.timestamp) {
    column.timestamps = true;
  }
  return date.time;
}
