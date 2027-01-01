import os from "os";
import { pagesFirst } from "./pagesFirst.mjs";

/**
 * Keeps QVD reads, and what is made from their rows, inside the extension host's
 * memory, which every extension shares.
 *
 * qvdjs refuses a read that won't fit with a catchable error, but it prices only its
 * own read, and checks it against the whole heap. What the viewer builds from the rows
 * costs more than that: a page's values, a view's order of rows, an export's chunks and
 * dictionaries, and profiling's distinct values. Work qvdjs approved could then abort
 * the extension host, taking every extension with it.
 *
 * So each piece of work books the heap it needs here first, against qvdjs's budget less
 * what others have booked, and is refused, catchably, when it won't fit. qvdjs's budget
 * itself comes from qvdjs (see budgetFor() in qvdReader.mjs), so that a container's
 * memory limit binds here as it binds there. What an export builds is declared by its
 * exporter.
 */

/**
 * Heap the rows hold once read, per cell: the row objects and their values.
 * Measured at 16.7 to 25 bytes per cell on the taxi, lego and orders files.
 * The text the rows keep alive is booked on top, from the file's header.
 */
export const HELD_BYTES_PER_CELL = 32;

// Cells an export's pricing looks at between yields to the event loop: a few milliseconds
export const CELLS_PER_YIELD = 1000000;

/**
 * Give the event loop a turn, as work over every row does between its slices, and hold
 * while a page of the Data tab is under way
 * @param {AbortSignal} [signal] - Ends the hold, as the work is given up
 * @returns {Promise<void>} Resolves on the next turn, or once the page is done
 */
export function nextTurn(signal) {
  return pagesFirst.nextTurn(signal);
}

// Heap booked and still held
let booked = 0;
// The bookings still held, by the number each was given when it was made
const bookings = new Map();
let lastBooking = 0;
// qvdjs's budget, once a read has asked it: the heap limit and any container limit don't change
let qvdjsBudget = null;

/**
 * qvdjs's budget, as a read found it
 * @typedef {{bytes: number, factor: number}} Budget
 *   bytes: what qvdjs budgets against, the heap or a container limit, whichever binds;
 *   factor: the share of it qvdjs lets a read use when it is given no factor
 */

/**
 * qvdjs's budget, from the budget a check of a read reports
 * Since qvdjs 4.1.0 the allowance is net of what the reads in progress hold, and
 * reservedBytes says how much that is: it is added back, as the budget is the
 * limit, not what was free when it was asked. qvdjs reports no allowance below 0,
 * so when the reads in progress hold all of it the limit can't be told from it.
 * @param {{allowedBytes: number, reservedBytes?: number, safetyFactor: number}} budget -
 *   The budget half of qvdjs's answer
 * @returns {{budget: Budget, whole: boolean}} budget: qvdjs's budget, or as much
 *   of it as could be told; whole: whether it is the whole limit, to remember
 */
export function budgetOfCheck({ allowedBytes, reservedBytes = 0, safetyFactor }) {
  return {
    budget: { bytes: (allowedBytes + reservedBytes) / safetyFactor, factor: safetyFactor },
    whole: allowedBytes > 0 || reservedBytes === 0,
  };
}

/**
 * Remember qvdjs's budget
 * @param {Budget} budget - As qvdjs reported it
 */
export function rememberBudget(budget) {
  qvdjsBudget = budget;
}

/**
 * qvdjs's budget, if a read has asked for it yet
 * @returns {Budget|null} The budget
 */
export function knownBudget() {
  return qvdjsBudget;
}

/**
 * Heap booked and still held
 * @returns {number} Bytes
 */
export function bookedBytes() {
  return booked;
}

/**
 * Where the bookings made from now on begin, for bookedSince()
 * @returns {number} The mark
 */
export function bookingMark() {
  return lastBooking;
}

/**
 * Heap booked since a mark and still held
 * A booking made before the mark doesn't count, even when it is let go meanwhile:
 * whatever a caller does after taking the mark is all that moves it.
 * @param {number} mark - As bookingMark() gave it
 * @returns {number} Bytes
 */
export function bookedSince(mark) {
  let bytes = 0;
  for (const [number, booking] of bookings) {
    if (number > mark) {
      bytes += booking;
    }
  }
  return bytes;
}

/**
 * Book heap for what a caller holds, until release() is called
 * @param {number} bytes - Heap to book
 * @returns {function(): void} release: ends the booking; calling it again does nothing
 */
export function bookHeap(bytes) {
  let released = false;
  booked += bytes;
  const number = ++lastBooking;
  bookings.set(number, bytes);
  const release = () => {
    if (!released) {
      released = true;
      booked -= bytes;
      bookings.delete(number);
    }
  };
  return release;
}

/**
 * Book heap for work a caller is about to do, if it fits in qvdjs's budget less what is booked
 * @param {number} bytes - Heap the work needs
 * @param {Budget} [budget] - qvdjs's budget; without one there is nothing to check against
 * @returns {{release: function(): void}|{leftBytes: number}} release ends the
 *   booking; leftBytes, when the work doesn't fit, is what is left
 */
export function tryBookHeap(bytes, budget = knownBudget()) {
  const left = budget ? budget.factor * budget.bytes - booked : Infinity;
  if (bytes > left) {
    return { leftBytes: Math.max(0, left) };
  }
  return { release: bookHeap(bytes) };
}

/**
 * What an export builds on the heap from the rows, as its exporter declares it
 * @typedef {object} ExportCost
 * @property {number} bytesPerCell - Heap per cell
 * @property {number} bytesPerTextChar - Heap per character of the rows' text, on top
 * @property {number} [chunkRows] - Rows it builds from at a time, so that only its largest chunk is priced
 * @property {number} [chunkCells] - Cells it builds from at a time, at most, so that a chunk of a QVD
 *   with many fields has fewer rows
 * @property {function(Object<string, object>, Array<string>): Array<string>} [dictionaryColumns] -
 *   The columns, of these types, whose distinct values it holds from before its first
 *   chunk to the end, as a dictionary of them
 * @property {number} [bytesPerDistinctText] - Heap per distinct value of such a column
 * @property {number} [bytesPerSymbolByte] - Memory per byte of such a field's symbols in the
 *   QVD: the text of its distinct values, which is held to the end too, if outside the heap
 * @property {number} [rowGroupRows] - Rows it holds beside a chunk's before it writes them,
 *   as Parquet's row groups, at least
 * @property {function(number, number): number} [rowGroupBytes] - Heap its row groups take
 *   besides, given the rows and the fields per row: what they add to the footer, which it
 *   holds to the end
 */

/**
 * Refuse a chunk size that isn't a whole number of 1 or more, which would never end a
 * chunk loop or would cut rows in two
 * @param {number} chunkRows - Rows a chunk
 * @returns {number} The same rows
 * @throws {RangeError} For any other value
 */
export function requireChunkRows(chunkRows) {
  if (!Number.isInteger(chunkRows) || chunkRows < 1) {
    throw new RangeError(`chunkRows must be a whole number of 1 or more, not ${String(chunkRows)}`);
  }
  return chunkRows;
}

/**
 * Rows an export that writes as it goes builds from at a time
 * At most its chunkRows and, where it declares chunkCells, at most that many cells, so
 * that a chunk of a QVD with many fields holds the event loop up no longer than one with
 * few. At least one row.
 * @param {ExportCost} cost - What the export builds, as its exporter declares it
 * @param {number} columnCount - Fields per row
 * @param {number} [chunkRows] - Rows a chunk instead, such as a test's
 * @returns {number} Rows
 * @throws {RangeError} For a chunkRows that isn't a whole number of 1 or more
 */
export function rowsPerChunk(cost, columnCount, chunkRows) {
  if (chunkRows !== undefined) {
    return requireChunkRows(chunkRows);
  }
  if (!(cost.chunkCells > 0)) {
    return cost.chunkRows;
  }
  return Math.max(1, Math.min(cost.chunkRows, Math.floor(cost.chunkCells / Math.max(1, columnCount))));
}

/**
 * Memory an export's dictionaries hold to the end
 * For each field whose distinct values it holds, as many as the QVD has symbols in
 * it, at most one a row, and their text, at most the bytes of its symbols: a text
 * symbol holds its text and two bytes besides.
 * @param {ExportCost} cost - What the export builds, as its exporter declares it
 * @param {Array<{symbols: number, bytes: number}>} fields - Each such field's symbols
 *   and the bytes they take, from the QVD's header
 * @param {number} rows - Rows exported
 * @returns {number} Bytes
 */
export function dictionaryBytes(cost, fields, rows) {
  let bytes = 0;
  for (const field of fields) {
    bytes += Math.min(rows, field.symbols) * (cost.bytesPerDistinctText ?? 0) + field.bytes * (cost.bytesPerSymbolByte ?? 0);
  }
  return bytes;
}

/**
 * Memory left on this computer for work outside the heap, such as a database built in
 * memory: the computer's memory, or a container's limit where it is less, less what
 * the extension host already uses
 * @returns {number} Bytes, 0 at least
 */
export function memoryLeftOutsideHeap() {
  const total = os.totalmem();
  const constrained = typeof process.constrainedMemory === "function" ? process.constrainedMemory() : 0;
  const limit = constrained > 0 && constrained < total ? constrained : total;
  return Math.max(0, limit - process.memoryUsage().rss);
}

/**
 * Bytes, the way the messages below give them
 * @param {number} bytes - Bytes
 * @returns {string} Such as "1.4 GiB" or "380 MiB"
 */
function size(bytes) {
  const mib = bytes / 2 ** 20;
  return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${Math.max(1, Math.round(mib))} MiB`;
}

/**
 * Say why an export is refused for memory
 * @param {string} formatLabel - The format, as the user sees it
 * @param {number} rows - Rows to export
 * @param {number} neededBytes - Memory the export needs
 * @param {number} leftBytes - Memory left for it
 * @param {{onComputer?: boolean}} [options] - onComputer: whether what is left is the
 *   computer's memory, outside the heap, not VS Code's heap
 * @returns {string} The message
 */
export function describeExportRefusal(formatLabel, rows, neededBytes, leftBytes, { onComputer = false } = {}) {
  return (
    `Exporting ${rows.toLocaleString()} rows to ${formatLabel} needs about ${size(neededBytes)} ` +
    `of memory, and about ${size(leftBytes)} is left ` +
    `${onComputer ? "on this computer" : "in what VS Code gives its extensions"}.`
  );
}

/**
 * A read refused for memory
 * @typedef {object} Refusal
 * @property {number} rows - Rows asked for
 * @property {number} totalRows - Rows in the file
 * @property {number} fitRows - Rows qvdjs says would fit, or 0 when none does
 * @property {boolean} forCaller - Whether what is made from the rows, such as a sort of
 *   them, is what doesn't fit, rather than the rows themselves
 * @property {boolean} othersHold - Whether what other reads in progress hold is why:
 *   the read fits once they finish
 */

/**
 * The refusal in an error, if it refused a read for memory
 * @param {Error} error - What qvdjs threw, or the viewer's own refusal, whose pricing says forCaller
 * @returns {Refusal|null} The refusal, or null when this isn't a memory refusal
 */
export function memoryRefusalOf(error) {
  const context = error?.context;
  if (error?.name !== "QvdValidationError" || context?.reason !== "memory") {
    return null;
  }
  const totalRows = Number(context.totalRows) || 0;
  return {
    rows: Number(context.maxRows) || totalRows,
    totalRows,
    fitRows: Number(context.recommendedMaxRows) || 0,
    forCaller: error.pricing?.forCaller === true,
    // qvdjs 4.1 counts the reads in progress against each other, and says when they are why
    othersHold: context.reservationsAreTheReason === true,
  };
}

/**
 * Whether a read qvdjs's check refused would fit if no other read were in progress
 * The check's answer doesn't say, as the error qvdjs throws does: what the reads in
 * progress hold of its allowance is added back to it instead.
 * @param {object} check - qvdjs's check of the read
 * @param {number} neededBytes - What the read needs
 * @returns {boolean} Whether the read fits once the others finish
 */
export function othersHoldFor(check, neededBytes) {
  const allowedBytes = Number(check?.budget?.allowedBytes);
  const reservedBytes = Number(check?.budget?.reservedBytes) || 0;
  return check?.fits === false && reservedBytes > 0 && neededBytes <= allowedBytes + reservedBytes;
}

// What a user can do when other reads hold the memory a read needs
const WAIT_FOR_OTHERS =
  "doesn't fit while an export, profiling or another read in this window holds memory. It fits once that has finished.";

/**
 * Say why a read was refused for memory, in terms a VS Code user can act on
 * qvdjs's own message suggests a limit option and --max-old-space-size, which
 * the viewer's user can't set.
 * @param {Refusal} refusal - The refusal
 * @param {{offerRows?: boolean}} [options] - offerRows: say how many rows would
 *   fit; false for an action that reads every row whatever it is given, as
 *   Export and Profile do
 * @returns {string} The message
 */
export function describeReadRefusal(refusal, { offerRows = true } = {}) {
  const count = (rows) => rows.toLocaleString();
  const what =
    refusal.rows >= refusal.totalRows
      ? `Reading all ${count(refusal.totalRows)} rows of this QVD`
      : `Reading ${count(refusal.rows)} of this QVD's ${count(refusal.totalRows)} rows`;
  if (refusal.othersHold) {
    return `${what} ${WAIT_FOR_OTHERS}`;
  }
  // qvdjs's row count is for the budget this read was given, so it fits. When
  // there is none, the budget may be gone to rows other reads hold, or to the
  // file's distinct values: neither is known here, so neither is named
  const instead =
    refusal.fitRows > 0
      ? offerRows
        ? ` About ${count(refusal.fitRows)} rows would fit.`
        : ""
      : " It doesn't fit in the memory that is left.";
  return `${what} needs more memory than VS Code gives its extensions.${instead}`;
}

/**
 * Say why a page of the viewer's grid was refused for memory
 * @param {{offset: number, rows: number, neededBytes: number, leftBytes: number, othersHold?: boolean}} page -
 *   offset: the page's first row, counted from 0; rows: its rows; neededBytes: what
 *   showing it needs, the columns the file's open copy holds included; leftBytes: what
 *   is left for that; othersHold: whether it fits once the other reads in progress finish
 * @returns {string} The message
 */
export function describePageRefusal({ offset, rows, neededBytes, leftBytes, othersHold = false }) {
  const first = (offset + 1).toLocaleString();
  const last = (offset + rows).toLocaleString();
  if (othersHold) {
    return `Showing rows ${first} to ${last} ${WAIT_FOR_OTHERS}`;
  }
  return (
    `Showing rows ${first} to ${last} needs about ${size(neededBytes)} of memory, and about ` +
    `${size(leftBytes)} is left in what VS Code gives its extensions.`
  );
}

/**
 * Say why a whole-file search or sort for the viewer's grid was refused for memory
 * @param {{what: string, neededBytes: number, leftBytes: number}} view - what: what
 *   was asked, such as "Sorting all 30,000,000 rows by OrderID"; neededBytes: what it
 *   needs; leftBytes: what is left for it
 * @returns {string} The message
 */
export function describeViewRefusal({ what, neededBytes, leftBytes }, { onComputer = false } = {}) {
  return (
    `${what} needs about ${size(neededBytes)} of memory, and about ${size(leftBytes)} is left ` +
    `${onComputer ? "on this computer" : "in what VS Code gives its extensions"}.`
  );
}
