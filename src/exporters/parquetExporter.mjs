import { zstdCompressSync } from 'zlib';
import { ByteWriter, ParquetWriter } from 'hyparquet-writer';
import { nextTurn, rowsPerChunk, tryBookHeap } from '../memoryGuard.mjs';
import { sourceOf } from '../exportSource.mjs';
import { writeFileAtomically } from './atomicWrite.mjs';
import { isMissing, isTextColumn } from './columnTypes.mjs';
import { DAY_MS } from './naiveDates.mjs';
import { zonedTimestampsFor } from './zonedTimestamps.mjs';

// Rows taken from the source at a time
export const CHUNK_ROWS = 10000;

// Cells taken at a time at most: a QVD with many fields gets fewer rows in a chunk
export const CHUNK_CELLS = CHUNK_ROWS * 20;

/**
 * The file's layout (#180)
 *
 * A reader takes a row group as a whole, and several side by side, and each group adds to
 * the footer. So a group gets as many rows as its memory allows, up to a size from which
 * more made the test files hardly smaller. Its rows are held until it is full, which the
 * limits on cells and text keep bounded: chicago_taxi_rides_2016_03.qvd, with 20 fields,
 * came out as small with groups of 50,000 rows as with 100,000.
 */
// Rows in a row group at most
export const ROW_GROUP_ROWS = 100000;
// Cells in a row group at most: a QVD with many fields gets fewer rows in a group
export const ROW_GROUP_CELLS = 1000000;
// Characters of text after which a row group is closed
export const ROW_GROUP_CHARS = 2 ** 24;
// Rows in a row group at least, whatever its cells and text, but for the last: with fewer,
// the footer would outgrow what the groups hold. Where memory is short, every group has these
export const ROW_GROUP_MIN_ROWS = 4096;
// What the pages are compressed with. Not Snappy, which hyparquet-writer brings: loading
// such a file crashes the Qlik Sense engine on a processor without the BMI2 instructions,
// as Intel's from before 2013 are. ZSTD loads there, and gives smaller files
const CODEC = "ZSTD";
// Bytes in a page, and in a column's dictionary of a group, before compression
const PAGE_BYTES = 2 ** 20;
const DICTIONARY_BYTES = 2 ** 20;

// Bytes held in memory before they are written to the file
const FLUSH_BYTES = 2 ** 18;

// Heap the footer takes per column of each row group, for its metadata: measured at 978
// bytes with groups of 4,096 rows, and at 1,099 with groups of 100,000, which are few
export const BYTES_PER_COLUMN_CHUNK = 1024;

// Heap a value of a row group takes until the group is written: its place in its column's
// array, and the number or the string's header there. Measured at 9 to 23 bytes, on four
// files with 4 to 500 fields
const ROW_GROUP_BYTES_PER_CELL = 32;

/**
 * Rows in a full row group, where its text doesn't close it earlier
 * @param {number} columnCount - Fields per row
 * @returns {number} Rows
 */
export function rowsPerGroup(columnCount) {
  const rows = Math.min(ROW_GROUP_ROWS, Math.floor(ROW_GROUP_CELLS / Math.max(1, columnCount)));
  return Math.max(ROW_GROUP_MIN_ROWS, rows);
}

/**
 * Heap an export's row groups take, beside a chunk and ROW_GROUP_MIN_ROWS rows of a group,
 * which exportHeapOf() prices with it
 * @param {number} rows - Rows exported
 * @param {number} columnCount - Fields per row
 * @returns {{small: number, full: number}} Bytes: small, with groups of
 *   ROW_GROUP_MIN_ROWS rows, whose footer is all they add; full, with groups of
 *   rowsPerGroup() rows, for the rest of a group and a footer of fewer groups
 */
export function rowGroupHeap(rows, columnCount) {
  const footer = (groupRows) => Math.ceil(rows / groupRows) * columnCount * BYTES_PER_COLUMN_CHUNK;
  const groupRows = rowsPerGroup(columnCount);
  const more = Math.min(rows, groupRows) - Math.min(rows, ROW_GROUP_MIN_ROWS);
  // Two bytes a character at most
  const held = more > 0 ? more * columnCount * ROW_GROUP_BYTES_PER_CELL + ROW_GROUP_CHARS * 2 : 0;
  return { small: footer(ROW_GROUP_MIN_ROWS), full: held + footer(groupRows) };
}

/**
 * Heap a Parquet export builds from the rows, for the memory guard. Beside a chunk it
 * holds a row group's values. What it makes of them is outside the V8 heap, and added
 * nothing measurable to it: the smallest heap that let 50,000 rows of four unique
 * 400-character values and 20,000 rows of 500 fields export was what reading them alone
 * took. The footer is priced for groups of ROW_GROUP_MIN_ROWS rows, however few full ones
 * would be: much text closes a group early, but never with fewer rows, and how much there
 * is shows only as the rows are read. roomForFullGroups() says when there is room for
 * larger groups. See DataExporter.memoryCost() for the margins.
 */
export const memoryCost = {
  bytesPerCell: 16,
  bytesPerTextChar: 0,
  chunkRows: CHUNK_ROWS,
  chunkCells: CHUNK_CELLS,
  rowGroupRows: ROW_GROUP_MIN_ROWS,
  rowGroupBytes: (rows, columnCount) => rowGroupHeap(rows, columnCount).small,
};

/**
 * Whether there is room now for what full row groups need beyond what the export was
 * priced at
 * That isn't booked, so that neither a chunk with more text than the header suggested nor
 * another read is refused for the sake of larger groups. The export asks again with each
 * chunk instead, and gives way once the room is taken: at most some 62 MiB, which the
 * budget's own margin covers for the time a chunk takes.
 * @param {number} rows - Rows exported
 * @param {number} columnCount - Fields per row
 * @returns {boolean} Whether the groups may be full ones
 */
export function roomForFullGroups(rows, columnCount) {
  const { small, full } = rowGroupHeap(rows, columnCount);
  if (full <= small) {
    // Their shorter footer makes up for the rows they hold
    return true;
  }
  const { release } = tryBookHeap(full - small);
  release?.();
  return release !== undefined;
}

/**
 * What hyparquet-writer writes to: memory, emptied into an open file as it fills up
 * ParquetWriter calls flush() between pages, columns and row groups, and waits for the
 * promise it returns, so that the disk sets the pace. It takes every position in the
 * file from the offset, which counts what has been written on.
 */
class FileHandleWriter extends ByteWriter {
  /**
   * @param {import("fs").promises.FileHandle} file - The open file, written from where it is
   */
  constructor(file) {
    super(FLUSH_BYTES);
    this.file = file;
  }

  /**
   * Write what is held to the file once it is enough, and let the event loop run either way
   * @returns {Promise<void>}
   */
  flush() {
    return this.index >= FLUSH_BYTES ? this.finish() : nextTurn();
  }

  /**
   * Write what is held to the file
   * @returns {Promise<void>}
   */
  async finish() {
    await this.file.writeFile(this.getBytes());
    this.index = 0;
  }
}

/**
 * A column of the file: what the schema says of it, and how a value is written in it
 * @typedef {object} ParquetColumn
 * @property {string} name - The field's name
 * @property {import('./columnTypes.mjs').ColumnType} typeInfo - What the column holds
 * @property {object} element - Its schema element, as hyparquet-writer takes it
 * @property {function(*): (string|number|bigint|boolean)} valueOf - The value written for a
 *   cell that isn't missing
 * @property {string} [encoding] - Its encoding, where hyparquet-writer's choice isn't wanted
 */

/**
 * Pick a column's Parquet type, the most compatible one for all of its values
 * @param {string} name - The field's name
 * @param {import('./columnTypes.mjs').ColumnType} typeInfo - What the column holds
 * @param {ReturnType<typeof zonedTimestampsFor>} zoned - Reads timestamps in a time zone, or
 *   null to write them as wall clocks
 * @returns {ParquetColumn} The column
 */
function parquetColumn(name, typeInfo, zoned) {
  const column = (type, valueOf, encoding) => ({
    name,
    typeInfo,
    element: { name, repetition_type: typeInfo.hasNull ? "OPTIONAL" : "REQUIRED", ...type },
    valueOf,
    encoding,
  });
  const text = { type: "BYTE_ARRAY", converted_type: "UTF8" };

  // A column with mixed types or strings is text, the most compatible
  if (isTextColumn(typeInfo)) {
    return column(text, String);
  }
  if (typeInfo.hasDate && typeInfo.calendarDates) {
    const days = (value) => (value instanceof Date ? Math.round(value.getTime() / DAY_MS) : value);
    return column({ type: "INT32", converted_type: "DATE" }, days);
  }
  if (typeInfo.hasDate) {
    // Milliseconds: wall clocks with no time zone, or instants when read in one. Only
    // instants have the older annotation too, which has always meant an instant
    const timestamp = {
      type: "INT64",
      ...(zoned ? { converted_type: "TIMESTAMP_MILLIS" } : {}),
      logical_type: { type: "TIMESTAMP", isAdjustedToUTC: zoned !== null, unit: "MILLIS" },
    };
    const time = (value) => (zoned ? zoned.instant(value, name) : value.getTime());
    return column(timestamp, (value) => BigInt(value instanceof Date ? time(value) : value));
  }
  if (typeInfo.hasNumber) {
    // Added to 0, -0 is 0. hyparquet-writer's dictionary takes the two for one value, so
    // that whichever came first would stand for both
    return typeInfo.allIntegers ? column({ type: "INT64" }, BigInt) : column({ type: "DOUBLE" }, (value) => value + 0);
  }
  if (typeInfo.hasBoolean) {
    // Not the run lengths hyparquet-writer would choose, which older readers don't know
    return column({ type: "BOOLEAN" }, (value) => value, "PLAIN");
  }
  // Nothing but missing values, or no rows, which don't say that a value is never missing.
  // Or objects, which hyparquet-writer refuses to write as text
  return column({ ...text, repetition_type: "OPTIONAL" }, (value) => value);
}

/**
 * Add a row group with no rows, for a QVD with none
 * ParquetWriter's write() adds no group for columns without values, and hyparquet-writer
 * 0.18.10 marks the footer's empty list of groups as one of bytes, not of structs, as it
 * takes a list's type from its first element (getCompactTypeForList() in its thrift.js).
 * arrow-rs refuses such a file. With a group in the list the footer is right. pyarrow
 * writes a table without rows as a group with none too.
 * @param {ParquetWriter} writer - The writer, with nothing written yet
 * @param {Array<ParquetColumn>} columns - The file's columns
 * @returns {void}
 */
function addEmptyRowGroup(writer, columns) {
  const start = BigInt(writer.writer.offset);
  writer.row_groups.push({
    columns: columns.map(({ name, element }) => ({
      file_offset: start,
      meta_data: {
        type: element.type,
        encodings: ["PLAIN"],
        path_in_schema: [name],
        codec: "UNCOMPRESSED",
        num_values: 0n,
        total_uncompressed_size: 0n,
        total_compressed_size: 0n,
        data_page_offset: start,
      },
    })),
    total_byte_size: 0n,
    num_rows: 0n,
  });
}

/**
 * Write a source's rows to an open file
 * @param {import("fs").promises.FileHandle} file - The open file
 * @param {import("../exportSource.mjs").ExportSource} source - The rows
 * @param {Array<ParquetColumn>} columns - The file's columns
 * @param {number} chunkRows - Rows taken from the source at a time
 * @returns {Promise<void>}
 */
async function writeRows(file, source, columns, chunkRows) {
  const writer = new ParquetWriter({
    writer: new FileHandleWriter(file),
    schema: [{ name: "root", num_children: columns.length }, ...columns.map(({ element }) => element)],
    codec: CODEC,
    compressors: { [CODEC]: (page) => zstdCompressSync(page) },
    statistics: true,
    offsetIndex: false,
  });

  // The row group being filled: each column's values, and how many rows and characters
  let group = columns.map(() => []);
  let taken = 0;
  let held = 0;
  let chars = 0;
  const writeGroup = async () => {
    const columnData = columns.map(({ name, encoding }, c) => ({ name, data: group[c], encoding }));
    const rowGroupSize = held;
    group = columns.map(() => []);
    held = 0;
    chars = 0;
    await writer.write({ columnData, rowGroupSize, pageSize: PAGE_BYTES, dictionarySize: DICTIONARY_BYTES });
  };

  // Making a chunk, taking it apart and each step of writing a group hold the event loop
  // up, so it gets a turn between them. The last group is written before the source is asked
  // for more, as it looks once more then whether the export was cancelled
  for await (const rows of source.chunks(chunkRows)) {
    await nextTurn();
    const groupRows = roomForFullGroups(source.length, columns.length) ? rowsPerGroup(columns.length) : ROW_GROUP_MIN_ROWS;
    if (held >= groupRows) {
      await writeGroup();
    }
    for (let from = 0; from < rows.length; ) {
      const to = Math.min(rows.length, from + groupRows - held);
      columns.forEach(({ name, typeInfo, valueOf }, c) => {
        const values = group[c];
        for (let i = from; i < to; i++) {
          const cell = rows[i][name];
          const value = isMissing(cell, typeInfo) ? null : valueOf(cell);
          if (typeof value === "string") {
            chars += value.length;
          }
          values.push(value);
        }
      });
      held += to - from;
      taken += to - from;
      from = to;
      await nextTurn();
      const full = held === groupRows || (chars >= ROW_GROUP_CHARS && held >= ROW_GROUP_MIN_ROWS);
      if (full || taken === source.length) {
        await writeGroup();
      }
    }
  }
  if (held > 0) {
    // The source had fewer rows than its length says
    await writeGroup();
  }
  if (writer.row_groups.length === 0) {
    addEmptyRowGroup(writer, columns);
  }
  await writer.finish();
}

/**
 * Export data to Parquet format
 * The file is written next to its destination and takes its place once it is whole,
 * so that an export that fails leaves the file that was there before as it was.
 * @param {Array<Object>|import("../exportSource.mjs").ExportSource} data - Row objects, or a source of them
 * @param {string} filePath - Destination file path
 * @param {object} [options]
 * @param {number} [options.chunkRows] - Rows taken from the source at a time: a whole number of 1 or more
 * @param {string|null} [options.timeZone] - The time zone the timestamps were read in,
 *   to write each as the instant it was; without one they are wall clocks with no time zone
 * @returns {Promise<import('./zonedTimestamps.mjs').TimeShifts|undefined>} With a time
 *   zone, what reading their timestamps in it did
 */
export async function exportToParquet(data, filePath, options = {}) {
  // Before anything is written, so that a time zone Intl doesn't know leaves the file alone
  const zoned = zonedTimestampsFor(options);
  const source = sourceOf(data);
  try {
    if (source.columns.length === 0) {
      // Not every reader opens a file without columns: DuckDB doesn't
      throw new Error("a QVD with no fields can't be exported to Parquet");
    }
    const chunkRows = rowsPerChunk(memoryCost, source.columns.length, options.chunkRows);
    // The most compatible type for each column, from all rows
    const columnTypes = await source.columnTypes();
    const columns = source.columns.map((name) => parquetColumn(name, columnTypes[name], zoned));
    await writeFileAtomically(filePath, (file) => writeRows(file, source, columns, chunkRows));
    return zoned?.summary();
  } catch (error) {
    throw new Error(`Parquet export failed: ${error?.message ?? error}`, { cause: error });
  }
}
