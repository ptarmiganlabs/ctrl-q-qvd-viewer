import { rowsPerChunk } from "../memoryGuard.mjs";
import { writeChunks, writeFileAtomically } from "./atomicWrite.mjs";
import { rowsInColumnOrder, sourceOf } from "../exportSource.mjs";

// Rows turned into JSON text at a time, so a large export never holds the whole
// file as one string, which V8 caps at about 537 million characters
export const CHUNK_ROWS = 10000;

// At most as many cells as CHUNK_ROWS rows of chicago_taxi_rides_2016_03.qvd's 20
// fields, on which a chunk's stall was measured, so a wider QVD has fewer rows a chunk
export const CHUNK_CELLS = CHUNK_ROWS * 20;

// What JSON.stringify writes around a chunk's rows, given them as an object's data
const CHUNK_HEAD = '{\n  "data": [';
const CHUNK_TAIL = "\n  ]\n}";

/**
 * A chunk's rows as JSON.stringify(…, null, 2) writes them in the file's data array,
 * without its brackets: each row an object at a depth of two, its members at three.
 * A row's values are written in the order of the columns, not of Object.keys(), which
 * would put integer-like names first (#161). Keys a row has beyond the columns follow
 * them, and a value JSON.stringify() has no text for, such as undefined, is left out,
 * as it leaves it out of an object.
 * @param {Array<Object>} rows - The chunk's rows
 * @param {Array<string>} columns - The order to write their values in
 * @param {boolean} uneven - Whether a row may have keys beyond the columns
 * @returns {string} The text, starting with a line break before the first row
 */
export function rowsText(rows, columns, uneven) {
  const member = (key) => `      ${JSON.stringify(key)}: `;
  const heads = columns.map(member);
  const known = new Set(columns);
  let text = "";
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const members = [];
    for (let c = 0; c < columns.length; c++) {
      const value = JSON.stringify(row[columns[c]]);
      if (value !== undefined) {
        members.push(heads[c] + value);
      }
    }
    if (uneven) {
      for (const key of Object.keys(row)) {
        const value = known.has(key) ? undefined : JSON.stringify(row[key]);
        if (value !== undefined) {
          members.push(member(key) + value);
        }
      }
    }
    text += `${r === 0 ? "" : ","}${members.length === 0 ? "\n    {}" : `\n    {\n${members.join(",\n")}\n    }`}`;
  }
  return text;
}

/**
 * Heap a JSON export builds, a chunk of rows at a time, for the memory guard.
 * With every row in one chunk it needed 19 bytes per cell, and in its own
 * chunks 2.1 per character of a chunk's text. Only its largest chunk is priced.
 * Measured by the smallest heap that let 200,000 rows of
 * chicago_taxi_rides_2016_03.qvd export in one chunk, against reading them alone
 * (a million in one chunk make a string longer than V8's longest), and 50,000
 * rows of four unique 400-character values for the cost per character. All of a
 * million rows, in its own chunks, needed nothing measurable beyond reading
 * them. See DataExporter.memoryCost() for the margins.
 */
export const memoryCost = {
  bytesPerCell: 30,
  bytesPerTextChar: 5,
  chunkRows: CHUNK_ROWS,
  chunkCells: CHUNK_CELLS,
};

/**
 * Export data to JSON format
 *
 * The file is what JSON.stringify gives for the metadata and every row, indented
 * by two spaces, written a chunk of rows at a time.
 * @param {Array<Object>|import("../exportSource.mjs").ExportSource} data - Row objects, or a source of them
 * @param {string} filePath - Destination file path
 * @param {object} [options]
 * @param {number} [options.chunkRows] - Rows turned into text at a time: a whole number
 *   of 1 or more. By default CHUNK_ROWS, or fewer for a QVD of more than 20 fields
 * @returns {Promise<void>}
 */
export async function exportToJSON(data, filePath, { chunkRows: rowsOption } = {}) {
  const source = sourceOf(data);
  try {
    const chunkRows = rowsPerChunk(memoryCost, source.length > 0 ? source.columns.length : 0, rowsOption);
    const metadata = {
      description: "JSON Data Export",
      createdBy: "Ctrl-Q QVD Viewer for VS Code",
      extension:
        "https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer",
      github: "https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer",
      generated: new Date().toISOString(),
      rows: source.length,
    };

    await writeFileAtomically(filePath, async (file) => {
      // The file with no rows, up to the data array's opening bracket
      const empty = JSON.stringify({ _metadata: metadata, data: [] }, null, 2);
      await file.writeFile(empty.slice(0, -"]\n}".length));
      if (source.length === 0) {
        await file.writeFile("]\n}");
        return;
      }
      // JSON.stringify(), much the faster, wherever a row's own order is the columns'
      const rowsOf = rowsInColumnOrder(source)
        ? (chunk) => JSON.stringify({ data: chunk }, null, 2).slice(CHUNK_HEAD.length, -CHUNK_TAIL.length)
        : (chunk) => rowsText(chunk, source.columns, !source.rowsHoldColumns);
      await writeChunks(file, source, chunkRows, (chunk, start) => {
        const rows = rowsOf(chunk);
        return start === 0 ? rows : `,${rows}`;
      });
      await file.writeFile("\n  ]\n}");
    });
  } catch (error) {
    throw new Error(`JSON export failed: ${error?.message ?? error}`, { cause: error });
  }
}
