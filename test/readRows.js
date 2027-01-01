const assert = require("assert");
const fs = require("fs");
const path = require("path");

/**
 * Reads a QVD's rows whole, for the tests to compare with what a page, an export or a
 * profile of the same file gives, and for the rows the tests export and profile
 *
 * The viewer never reads a file this way: it reads pages, fields and chunks. So the rows
 * come straight from qvdjs here. What a cell shows and which fields hold dates are
 * decided by the viewer's own rules, toCellValue() and takeDateValue().
 */

/**
 * Find the columns of rows that hold dates or timestamps, and each of their dates
 * Blank cells don't count either way. A column with no date at all holds none.
 * @param {Array<Array>} rows - qvdjs's rows, read with duals: "both"
 * @param {Array<Array<string>>} tags - Each column's field tags
 * @returns {Promise<Array<Map<*, Date>|null>>} For each column, the Date of each value
 *   it holds, the dual or the serial: a CalendarDate for a date field. Null for a column
 *   that doesn't hold dates
 */
async function findDateColumns(rows, tags) {
  const { countsAsDate, dateColumnOf, takeDateValue } = await import("../src/qvdDates.mjs");
  const { CalendarDate } = await import("../src/cellValue.mjs");
  return tags.map((fieldTags, index) => {
    const column = dateColumnOf(fieldTags);
    const times = new Map();
    for (const row of rows) {
      const value = row[index];
      if (countsAsDate(value) && !times.has(value)) {
        const time = takeDateValue(column, value);
        if (time === null) {
          return null;
        }
        times.set(value, time);
      }
    }
    // The column's kind is known once every value is seen
    const DateOfKind = column.timestamps ? Date : CalendarDate;
    return times.size === 0 ? null : new Map([...times].map(([value, time]) => [value, new DateOfKind(time)]));
  });
}

/**
 * Turn qvdjs's rows into one object per row, keyed by field name
 * @param {Array<Array>} rows - qvdjs's rows, one value per field
 * @param {Array<string>} columns - Field names, in file order
 * @param {Array<Map<*, Date>|null>} [dates] - Each column's dates, as findDateColumns()
 *   gives them
 * @returns {Promise<Array<Object>>} The rows as objects
 */
async function toRowObjects(rows, columns, dates = []) {
  const { toCellValue } = await import("../src/cellValue.mjs");
  const { QvdDual } = await import("qvdjs");
  const shown = (value, index) =>
    dates[index]?.get(value) ?? toCellValue(value instanceof QvdDual ? value.text : value);
  return rows.map((row) => Object.fromEntries(columns.map((column, index) => [column, shown(row[index], index)])));
}

/**
 * Read a QVD's rows, and its header
 * @param {string} filePath - The QVD
 * @param {{maxRows?: number, dates?: boolean}} [options] - maxRows: rows to read, from
 *   the first, 0 for all; dates: whether a field of dates or timestamps reads as Dates,
 *   as an export to a format with date types reads it
 * @returns {Promise<{data: Array<Object>, columns: Array<string>, metadata: object}>} The
 *   rows as objects, the field names in file order, and the metadata the viewer shows
 */
async function readRows(filePath, { maxRows = 0, dates = false } = {}) {
  const { QvdDataFrame } = await import("qvdjs");
  const { default: QvdReader } = await import("../src/qvdReader.mjs");
  const { metadata, columns } = await new QvdReader().readHeader(filePath);
  const df = await QvdDataFrame.fromQvd(filePath, {
    ...(maxRows === 0 ? {} : { maxRows }),
    allowedDir: path.dirname(fs.realpathSync(filePath)),
    duals: dates ? "both" : "text",
  });
  assert.deepStrictEqual(df.columns, columns);
  const tags = new Map(metadata.fields.map((field) => [field.name, field.tags]));
  const dateColumns = dates ? await findDateColumns(df.data, columns.map((name) => tags.get(name) ?? [])) : [];
  return { data: await toRowObjects(df.data, columns, dateColumns), columns, metadata };
}

/**
 * Ask qvdjs for its budget, which the memory guard remembers from then on, as the first
 * read of a file does
 * @param {string} filePath - Any QVD
 * @returns {Promise<{bytes: number, factor: number}>} The budget
 */
async function askBudget(filePath) {
  const { budgetFor, headerOf } = await import("../src/qvdReader.mjs");
  const realFilePath = fs.realpathSync(filePath);
  const allowedDir = path.dirname(realFilePath);
  return await budgetFor(filePath, allowedDir, await headerOf(filePath, realFilePath, allowedDir));
}

module.exports = { askBudget, findDateColumns, readRows, toRowObjects };
