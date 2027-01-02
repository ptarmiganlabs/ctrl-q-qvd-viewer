import { CalendarDate, isBlank } from "../cellValue.mjs";
import { CELLS_PER_YIELD, nextTurn } from "../memoryGuard.mjs";

/**
 * What a column holds, from which a typed exporter picks the column's type
 * @typedef {object} ColumnType
 * @property {boolean} hasNull - Some value is null or missing
 * @property {boolean} hasBlank - Some value is blank text
 * @property {boolean} hasNumber - Some value is a number
 * @property {boolean} allIntegers - Every number is a safe integer
 * @property {boolean} fitsAvroLong - Every safe integer is one that avsc writes as a long
 *   exactly: from -2^52 to 2^53 - 2
 * @property {boolean} hasString - Some value is text, counting blank text unless it is null
 * @property {boolean} hasBoolean - Some value is a boolean
 * @property {boolean} hasDate - Some value is a Date
 * @property {boolean} calendarDates - Every Date is a CalendarDate: a date without a time
 * @property {number} earliestTime - The earliest Date's time in milliseconds, Infinity with none
 * @property {boolean} hasMilliseconds - Some Date's time isn't a whole second
 * @property {boolean} hasObject - Some value is an object other than a Date
 * @property {boolean} blanksAreNull - The column's blank text is a missing value
 */

// The whole numbers avsc writes as a long exactly. It doesn't take 2^53 - 1 or its negative,
// and a number below -2^52 it writes as a positive one: it works out 2 * |n| - 1, an odd
// number past 2^53, which a double rounds to an even one (avsc 5.7.9, #306)
const AVRO_LONG_MIN = -(2 ** 52);
const AVRO_LONG_MAX = Number.MAX_SAFE_INTEGER - 1;

/**
 * Whether a typed exporter writes a column as text: one with text in it, or with
 * numbers and booleans both. Arrow also writes a column with objects in it as text,
 * their JSON, where the others take an object as its column's type takes it
 * @param {ColumnType} typeInfo - The column's type information, from scanColumnTypes()
 * @returns {boolean} True for a column written as text
 */
export function isTextColumn(typeInfo) {
  return typeInfo.hasString || (typeInfo.hasNumber && typeInfo.hasBoolean);
}

/**
 * A column's type information before any value is taken
 * @returns {ColumnType} Nothing seen yet
 */
export function emptyColumnType() {
  return {
    hasNull: false,
    hasBlank: false,
    hasNumber: false,
    allIntegers: true,
    fitsAvroLong: true,
    hasString: false,
    hasBoolean: false,
    hasDate: false,
    calendarDates: true,
    earliestTime: Infinity,
    hasMilliseconds: false,
    hasObject: false,
    blanksAreNull: false,
  };
}

/**
 * Take one value of a column into its type information. Taking a value again changes
 * nothing, so a source may take each distinct value once rather than every cell.
 * @param {ColumnType} typeInfo - The column's type information, changed in place
 * @param {*} value - A cell's value
 * @returns {void}
 */
export function takeColumnValue(typeInfo, value) {
  if (value === null || value === undefined) {
    typeInfo.hasNull = true;
  } else if (isBlank(value)) {
    typeInfo.hasBlank = true;
  } else if (typeof value === "number") {
    typeInfo.hasNumber = true;
    // Beyond 2^53 an integer may already be rounded, and beyond 2^63 it overflows 64 bits
    if (!Number.isSafeInteger(value)) {
      typeInfo.allIntegers = false;
    } else if (value < AVRO_LONG_MIN || value > AVRO_LONG_MAX) {
      typeInfo.fitsAvroLong = false;
    }
  } else if (typeof value === "string") {
    typeInfo.hasString = true;
  } else if (typeof value === "boolean") {
    typeInfo.hasBoolean = true;
  } else if (value instanceof Date) {
    takeColumnDate(typeInfo, value.getTime(), value instanceof CalendarDate);
  } else if (typeof value === "object") {
    typeInfo.hasObject = true;
  }
}

/**
 * Take one date of a column into its type information, by its time
 * @param {ColumnType} typeInfo - The column's type information, changed in place
 * @param {number} time - The Date's time, in milliseconds since 1970
 * @param {boolean} calendarDate - Whether it is a CalendarDate, a date without a time
 * @returns {void}
 */
export function takeColumnDate(typeInfo, time, calendarDate) {
  typeInfo.hasDate = true;
  if (!calendarDate) {
    typeInfo.calendarDates = false;
  }
  if (time < typeInfo.earliestTime) {
    typeInfo.earliestTime = time;
  }
  if (time % 1000 !== 0) {
    typeInfo.hasMilliseconds = true;
  }
}

/**
 * Decide what a column's blank text is, once every value is taken. Next to numbers,
 * booleans or dates it is a missing value: the column keeps their type, becomes
 * nullable, and its blanks are to be written as null. In a column of text, or of
 * nothing but blanks, blank text is text like any other.
 * @param {ColumnType} typeInfo - The column's type information, changed in place
 * @returns {ColumnType} The same
 */
export function finishColumnType(typeInfo) {
  if (typeInfo.hasBlank) {
    typeInfo.blanksAreNull =
      !isTextColumn(typeInfo) &&
      !typeInfo.hasObject &&
      (typeInfo.hasNumber || typeInfo.hasBoolean || typeInfo.hasDate);
    if (typeInfo.blanksAreNull) {
      typeInfo.hasNull = true;
    } else {
      typeInfo.hasString = true;
    }
  }
  return typeInfo;
}

/**
 * Scan every row for what each column holds, as finishColumnType() decides it
 * Every value is looked at, so this yields to the event loop as it goes.
 * @param {Array<Object>} rows - Array of row objects
 * @param {Array<string>} columnNames - Columns to scan
 * @returns {Promise<Object<string, ColumnType>>} Each column's type information
 */
export async function scanColumnTypes(rows, columnNames) {
  // Not set one by one, as setting a column named __proto__ would set none (#306)
  const columnTypes = Object.fromEntries(columnNames.map((key) => [key, emptyColumnType()]));

  const rowsPerYield = Math.max(1, Math.floor(CELLS_PER_YIELD / Math.max(1, columnNames.length)));
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && i % rowsPerYield === 0) {
      await nextTurn();
    }
    const row = rows[i];
    for (const key of columnNames) {
      takeColumnValue(columnTypes[key], row[key]);
    }
  }

  for (const key of columnNames) {
    finishColumnType(columnTypes[key]);
  }
  return columnTypes;
}

/**
 * Check whether a value is to be written as null: it is null or missing, or blank
 * text that its column treats as missing
 * @param {*} value - Cell value
 * @param {ColumnType} typeInfo - Its column's type information
 * @returns {boolean} True if the value is to be written as null
 */
export function isMissing(value, typeInfo) {
  return value === null || value === undefined || (typeInfo.blanksAreNull && isBlank(value));
}
