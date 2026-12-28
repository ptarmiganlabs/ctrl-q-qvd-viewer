import { QvdDataFrame, QvdDual } from "qvdjs";
import { toCellValue } from "./cellValue.mjs";
import { pagesFirst } from "./pagesFirst.mjs";

/**
 * Every row of one field of a QVD, a chunk at a time, for whole-file search and sort
 *
 * A chunk comes from qvdjs's columnar page of an open file: one code per row,
 * and the values those codes stand for. A code is the field's own symbol index,
 * the same in every chunk, so that a caller can work out what it needs once per
 * distinct value rather than once per row.
 *
 * qvdjs keeps the values it decodes, for later chunks, until the file is closed.
 * The scan keeps count of what that holds, and once it is more than heldBytes it
 * closes the file and opens it again, which lets them go: a field of 30 million
 * distinct values is scanned in bounded memory, at the cost of walking its
 * symbols again.
 */

/**
 * Most rows a chunk holds
 */
export const CHUNK_ROWS = 1_000_000;

/**
 * Most values a chunk decodes that the scan's open file doesn't hold yet. What
 * qvdjs builds while it decodes them is the larger part of what a scan of a field
 * of distinct values holds: chunks of a million such values took a scan of 47
 * million to about 900 MiB of heap, and chunks of a quarter of that to about 550.
 */
export const FRESH_VALUES_PER_CHUNK = 250_000;

/**
 * Heap the scan's open file may hold before it is opened afresh. Opening it again
 * walks the field's symbols again, which took 0.3 s for 47 million of them.
 */
export const SCAN_HELD_BYTES = 512 * 1024 * 1024;

// Heap a decoded value takes, held and while it is decoded: qvdjs's cache entry,
// its index and its value object, beside its text
const BYTES_PER_VALUE = 400;

/**
 * The most heap a scan holds: what its open file may hold, what a chunk's new
 * values take while they are decoded, and a chunk's codes
 */
export const SCAN_PEAK_BYTES = SCAN_HELD_BYTES + FRESH_VALUES_PER_CHUNK * BYTES_PER_VALUE + 16 * CHUNK_ROWS;

/**
 * The most heap a scan of some fields' rows holds, at most SCAN_PEAK_BYTES: no more
 * than all their distinct values decoded, if that is less
 * @param {Array<{symbols: number, bytes: number}>} fields - Each field's distinct values,
 *   and the bytes they take in the file
 * @param {number} rows - Rows scanned
 * @returns {number} Bytes
 */
export function scanBytesFor(fields, rows) {
  let values = 0;
  let held = 0;
  for (const { symbols, bytes } of fields) {
    const decoded = Math.min(Math.max(0, symbols), rows);
    values += decoded;
    // Each decoded value, and its text at two bytes a character at most
    held += decoded * BYTES_PER_VALUE + (symbols > 0 ? 2 * bytes * (decoded / symbols) : 0);
  }
  const fresh = Math.min(FRESH_VALUES_PER_CHUNK, values) * BYTES_PER_VALUE;
  return Math.ceil(Math.min(SCAN_HELD_BYTES, held) + fresh);
}

/**
 * Rows a chunk of a field holds: fewer where most rows hold a value of their own
 * @param {number} symbols - The field's distinct values
 * @param {number} totalRows - Rows in the file
 * @param {number} [freshValues] - New values a chunk decodes at most, FRESH_VALUES_PER_CHUNK unless said
 * @returns {number} Rows
 */
export function chunkRowsFor(symbols, totalRows, freshValues = FRESH_VALUES_PER_CHUNK) {
  // Rows per new value, at worst: a field of distinct values has one in each row
  const freshPerRow = Math.min(1, Math.max(0, symbols) / Math.max(1, totalRows));
  if (freshPerRow === 0) {
    return CHUNK_ROWS;
  }
  return Math.max(freshValues, Math.min(CHUNK_ROWS, Math.floor(freshValues / freshPerRow)));
}

/**
 * Most codes a page of several fields holds, over all of them: 4 bytes each
 */
export const PAGE_CODES = 4_000_000;

/**
 * Rows a page of several fields holds: fewer where their rows hold many values of
 * their own, and where there are many fields
 * @param {Array<{symbols: number}>} fields - Each field's distinct values
 * @param {number} totalRows - Rows in the file
 * @param {number} [freshValues] - New values a page decodes at most, FRESH_VALUES_PER_CHUNK unless said
 * @returns {number} Rows, 1 at least
 */
export function pageRowsFor(fields, totalRows, freshValues = FRESH_VALUES_PER_CHUNK) {
  let freshPerRow = 0;
  for (const { symbols } of fields) {
    freshPerRow += Math.min(1, Math.max(0, symbols) / Math.max(1, totalRows));
  }
  const byCodes = Math.floor(PAGE_CODES / Math.max(1, fields.length));
  const byFresh = freshPerRow === 0 ? CHUNK_ROWS : Math.floor(freshValues / freshPerRow);
  return Math.max(1, Math.min(CHUNK_ROWS, byCodes, byFresh));
}

/**
 * New values one of a page's calls decodes, about, before the next takes the rest
 */
export const CALL_VALUES = 50_000;

/**
 * The calls that read a page's fields: as many as fit in one by the new values they are
 * expected to give, and a field that gives more in a call of its own
 * qvdjs reads a call's fields one after another, and other work can't go ahead of a call
 * that is under way, so a page read in one call would keep the Data tab's pages waiting
 * for all of its fields. Fewer rows a call wouldn't do: a field's values are read in
 * stretches of the file, which the next call would read again. A call opens the file and
 * reads its header and the page's records again, so there are as many calls as there are
 * values to decode, however many fields there are: a field whose values the open file
 * holds already never takes a call more.
 * @param {Array<{name: string, unseen: number, newPerRow?: number}>} fields - The fields:
 *   how many of their distinct values the open file doesn't hold yet, and how many new
 *   ones a row of the field's last page gave, if it has had one
 * @param {number} rows - Rows the page holds
 * @param {number} [callValues] - New values a call decodes, CALL_VALUES unless a test says otherwise
 * @returns {Array<Array<string>>} Each call's field names, in the order of the fields
 */
export function callsFor(fields, rows, callValues = CALL_VALUES) {
  const calls = [[]];
  let room = callValues;
  for (const { name, unseen, newPerRow = 1 } of fields) {
    // A row gives one new value at most. After a field's first page, expect about as many
    // as the page before gave: every row's in a field of keys, but only a few where like
    // rows are together, as in a table in date order, or where the unseen values are rare
    const values = Math.min(unseen, rows * newPerRow);
    if (values > room && calls.at(-1).length > 0) {
      calls.push([]);
      room = callValues;
    }
    calls.at(-1).push(name);
    room = Math.max(0, room - values);
  }
  return calls;
}

/**
 * The value a cell shows in the viewer's grid: a dual's text, and text that is a
 * plain number as that number, as toCellValue() makes it
 * @param {*} value - The value, as qvdjs reads it with duals: "both"
 * @returns {*} The value shown, null for none
 */
export function shownValue(value) {
  return toCellValue(value instanceof QvdDual ? value.text : value);
}

/**
 * The text a cell shows in the viewer's grid, which a search matches
 * @param {*} value - The value, as qvdjs reads it with duals: "both"
 * @returns {string|null} Its text, null for none
 */
export function shownText(value) {
  const shown = shownValue(value);
  return shown === null || shown === undefined ? null : String(shown);
}

/**
 * Heap a decoded value holds in qvdjs's cache
 * @param {*} value - The value
 * @returns {number} Bytes, roughly
 */
function heldBytesOf(value) {
  const text = value instanceof QvdDual ? value.text : typeof value === "string" ? value : null;
  return BYTES_PER_VALUE + (text === null ? 0 : 2 * text.length);
}

/**
 * Scan one field, every row of it, a chunk at a time
 * @param {object} options
 * @param {string} options.filePath - The QVD file
 * @param {string} options.allowedDir - The directory qvdjs may read in
 * @param {string} options.field - The field's name
 * @param {number} options.symbols - Its distinct values, as its header says
 * @param {number} options.totalRows - Rows in the file
 * @param {function({codes: Int32Array, symbols: ReadonlyArray<*>, offset: number}): (void|Promise<void>)} options.onChunk -
 *   Takes each chunk, in file order: codes, one per row of the chunk, a negative
 *   one for null; symbols, the values the codes stand for, indexed by code; offset,
 *   the chunk's first row. The arrays are qvdjs's, and are reused for the next chunk,
 *   once a promise onChunk returns has settled.
 * @param {function(number): void} [options.onRows] - Told the rows scanned so far, after each chunk
 * @param {AbortSignal} [options.signal] - Gives the scan up between chunks, and within one
 * @param {number} [options.chunkRows] - Rows a chunk holds, as chunkRowsFor() says unless a test says otherwise
 * @param {number} [options.heldBytes] - What the open file may hold, SCAN_HELD_BYTES unless a test says otherwise
 * @returns {Promise<{reopened: number}>} How often the file was opened afresh
 * @throws {Error} What qvdjs throws, and an AbortError when the scan is given up
 */
export async function scanColumn({ filePath, allowedDir, heldBytes, ...scan }) {
  const scanner = openColumnScanner({ filePath, allowedDir, heldBytes });
  try {
    return await scanner.scan(scan);
  } finally {
    // A failure to close mustn't hide what went wrong, or spoil a scan that is done
    await scanner.close().catch(() => {});
  }
}

/**
 * Open a QVD for scanning its fields, once or more, one after another
 * The file stays open between scans, so that a field scanned again, as profiling
 * does, doesn't decode the values its open file still holds. What the open file
 * holds is counted across scans: past heldBytes it is opened afresh.
 * @param {object} options
 * @param {string} options.filePath - The QVD file
 * @param {string} options.allowedDir - The directory qvdjs may read in
 * @param {number} [options.heldBytes] - What the open file may hold, SCAN_HELD_BYTES unless a test says otherwise
 * @returns {{scan: function(object): Promise<{reopened: number}>, scanFields: function(object): Promise<{reopened: number}>, pages: function(object): AsyncGenerator<object>, reopened: number, close: function(): Promise<void>}}
 *   scan(): scans a field, taking scanColumn()'s options but filePath, allowedDir and
 *   heldBytes. scanFields(): scans several fields' rows from..to together, taking
 *   fields, a list of {name, symbols}; from, the first row, 0 unless said; to, the
 *   row after the last; chunkRows; callValues, as callsFor() takes it; onChunk, given
 *   {columns, offset} with each field's {codes, symbols} as scan() gives them, in the
 *   order of fields; onRows, told the rows scanned so far; signal; and beforeOpen,
 *   awaited before the file is opened, first or afresh. pages(): the same pages as an
 *   async iterable of {columns, offset}, taking scanFields()'s options but onChunk and
 *   onRows, and freshCodes: whether each column also gives fresh, the codes seen first
 *   in its page since the file was opened, which it then opens afresh to begin with.
 *   reopened: times the file was opened afresh so far. close(): closes the file, once
 *   every scan is done
 */
export function openColumnScanner({ filePath, allowedDir, heldBytes = SCAN_HELD_BYTES }) {
  let file = null;
  let held = 0;
  // Each field's codes whose values the open file holds already, as far as the scans have
  // seen, how many of its values are left, and how many new ones a row its last page gave
  let seenByField = new Map();
  let busy = false;
  // Times the file was opened afresh, over every scan
  let reopened = 0;
  // Files whose close failed, tried again when the scanner is closed: an open handle
  // keeps Windows from replacing the file
  const unclosed = [];

  const reopen = async () => {
    const closing = file;
    file = null;
    held = 0;
    seenByField = new Map();
    try {
      await closing?.close();
    } catch (error) {
      unclosed.push(closing);
      throw error;
    }
  };

  /**
   * Some fields of rows from..to, a page at a time, as an async iterable
   * @param {object} options - As pages() of the scanner takes them
   * @returns {AsyncGenerator<{columns: Array<{codes: Int32Array, symbols: ReadonlyArray<*>, fresh?: Array<number>}>, offset: number}>} The pages
   */
  async function* pages({ fields, from = 0, to, signal, chunkRows, callValues = CALL_VALUES, beforeOpen, freshCodes = false }) {
    if (busy) {
      throw new Error("A scan of this file is already running");
    }
    busy = true;
    try {
      // Fresh codes are those the pass hasn't seen: none is seen yet in a file opened afresh
      if (freshCodes && file) {
        await reopen();
        reopened++;
      }
      for (let offset = from; offset < to; offset += chunkRows) {
        signal?.throwIfAborted();
        if (file && held > heldBytes) {
          await reopen();
          reopened++;
        }
        if (!file) {
          await beforeOpen?.();
          // Both halves of a dual: its text, which the grid shows, and its number, which sorts it
          file = await QvdDataFrame.open(filePath, { allowedDir, duals: "both" });
        }
        const seens = fields.map(({ name, symbols }) => {
          let seen = seenByField.get(name);
          if (!seen) {
            seen = { codes: new Uint8Array(Math.max(0, symbols)), unseen: Math.max(0, symbols) };
            seenByField.set(name, seen);
          }
          return seen;
        });
        const limit = Math.min(chunkRows, to - offset);
        const read = new Map();
        const unread = fields.map(({ name }, index) => ({ name, unseen: seens[index].unseen, newPerRow: seens[index].newPerRow }));
        for (const names of callsFor(unread, limit, callValues)) {
          if (read.size > 0) {
            await pagesFirst.nextTurn(signal);
            signal?.throwIfAborted();
          }
          const table = await file.columns({ fields: names, offset, limit, signal });
          names.forEach((name) => read.set(name, table.column(name)));
        }
        const columns = fields.map(({ name }, index) => {
          const column = read.get(name);
          const codes = column.codes;
          const values = column.symbols;
          const seen = seens[index];
          const fresh = freshCodes ? [] : null;
          const unseenBefore = seen.unseen;
          for (let i = 0; i < codes.length; i++) {
            const code = codes[i];
            if (code >= 0 && code < seen.codes.length && seen.codes[code] === 0) {
              seen.codes[code] = 1;
              seen.unseen--;
              held += heldBytesOf(values[code]);
              fresh?.push(code);
            }
          }
          seen.newPerRow = (unseenBefore - seen.unseen) / Math.max(1, codes.length);
          return fresh ? { codes, symbols: values, fresh } : { codes, symbols: values };
        });
        // A page may be taken a slice at a time: the arrays are reused for the next
        yield { columns, offset };
        // Other extensions run between pages
        await pagesFirst.nextTurn(signal);
      }
      signal?.throwIfAborted();
    } catch (error) {
      // A scan given up may have left the file in the middle of a page. Closing it
      // may fail too, which mustn't hide why the scan stopped
      await reopen().catch(() => {});
      throw error;
    } finally {
      busy = false;
    }
  }

  /**
   * Scan some fields of rows from..to, a chunk at a time
   * @param {object} options - As scanFields() of the scanner takes them
   * @returns {Promise<{reopened: number}>} How often the file was opened afresh
   */
  const scanFields = async ({ onChunk, onRows, from = 0, ...options }) => {
    const before = reopened;
    for await (const page of pages({ ...options, from })) {
      await onChunk(page);
      onRows?.(page.offset + (page.columns[0]?.codes.length ?? 0) - from);
    }
    return { reopened: reopened - before };
  };

  return {
    get reopened() {
      return reopened;
    },
    pages,
    scan: ({ field, symbols, totalRows, onChunk, signal, onRows, chunkRows = chunkRowsFor(symbols, totalRows) }) =>
      scanFields({
        fields: [{ name: field, symbols }],
        to: totalRows,
        chunkRows,
        signal,
        onRows,
        onChunk: ({ columns, offset }) => onChunk({ codes: columns[0].codes, symbols: columns[0].symbols, offset }),
      }),
    scanFields,
    async close() {
      await reopen();
      while (unclosed.length > 0) {
        await unclosed.shift().close();
      }
    },
  };
}
