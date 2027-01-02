import avro from 'avsc';
import { createWriteStream } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { rowsPerChunk } from '../memoryGuard.mjs';
import { rowMaker, sourceOf } from '../exportSource.mjs';
import { writeFileAtomicallyByPath } from './atomicWrite.mjs';
import { isMissing, isTextColumn } from './columnTypes.mjs';
import { DAY_MS, naiveDateText } from './naiveDates.mjs';
import { zonedTimestampsFor } from './zonedTimestamps.mjs';

// avsc leaves a logical type it doesn't know out of the file's schema. This one keeps
// the annotation, which tells a reader that an int is a date, or a long a timestamp:
// a wall clock with no time zone, or an instant, and passes the values through as they are
class Annotation extends avro.types.LogicalType {
  _fromValue(value) {
    return value;
  }

  _toValue(value) {
    return value;
  }
}
const LOGICAL_TYPES = {
  date: Annotation,
  "local-timestamp-millis": Annotation,
  "timestamp-millis": Annotation,
};

// Rows taken from the source at a time
export const CHUNK_ROWS = 10000;

// Cells taken at a time at most: a QVD with many fields gets fewer rows in a chunk
export const CHUNK_CELLS = CHUNK_ROWS * 20;

/**
 * Heap an Avro export builds from the rows, for the memory guard. It writes as
 * it goes, and added nothing measurable to the V8 heap. Measured by the
 * smallest heap that let 200,000 or 1,000,000 rows of
 * chicago_taxi_rides_2016_03.qvd export, against reading them alone, and 50,000
 * rows of four unique 400-character values for the cost per character. See
 * DataExporter.memoryCost() for the margins.
 */
export const memoryCost = {
  bytesPerCell: 16,
  bytesPerTextChar: 0,
  chunkRows: CHUNK_ROWS,
  chunkCells: CHUNK_CELLS,
};

/**
 * Write records to an Avro object container file
 * It is written next to its destination and takes its place once it is whole, so
 * that an export that fails leaves the file that was there before as it was.
 * @param {Iterable<Object>|AsyncIterable<Object>} records - Records matching the type
 * @param {import('avsc').Type} type - Avro record type
 * @param {string} filePath - Destination file path
 * @returns {Promise<void>} Resolves once the file has been written and closed
 */
function writeAvroFile(records, type, filePath) {
  // Wait for the file stream to close: the encoder's own "finish" event fires
  // before it has flushed its last block. writeHeader: true writes the header
  // even when there are no records.
  return writeFileAtomicallyByPath(filePath, (tempPath) =>
    pipeline(
      Readable.from(records),
      new avro.streams.BlockEncoder(type, { writeHeader: true }),
      createWriteStream(tempPath)
    )
  );
}

// The names Avro allows for a field
const AVRO_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Avro names for the columns (#159). Avro allows only [A-Za-z_][A-Za-z0-9_]* as a name,
 * which ordinary Qlik field names such as Order Date, %Key or 2019 aren't. A name it
 * allows is kept. In any other, each character it doesn't allow is _, and a leading
 * digit gets a _ before it: Order Date is Order_Date, and 2019 is _2019. One taken
 * already, by another column, gets _2, _3 and so on. The names it allows are taken
 * first, so none of them changes.
 * @param {Array<string>} columns - The columns' names
 * @returns {Array<string>} Each column's Avro name, in the same order
 */
export function avroFieldNames(columns) {
  const taken = new Set(columns.filter((name) => AVRO_NAME.test(name)));
  return columns.map((name) => {
    if (AVRO_NAME.test(name)) {
      return name;
    }
    const base = name.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=[0-9]|$)/, "_");
    let candidate = base;
    for (let n = 2; taken.has(candidate); n++) {
      candidate = `${base}_${n}`;
    }
    taken.add(candidate);
    return candidate;
  });
}

/**
 * Export data to Avro format
 * @param {Array<Object>|import("../exportSource.mjs").ExportSource} data - Row objects, or a source of them
 * @param {string} filePath - Destination file path
 * @param {object} [options]
 * @param {number} [options.chunkRows] - Rows taken from the source at a time: a whole number of 1 or more
 * @param {string|null} [options.timeZone] - The time zone the timestamps were read in,
 *   to write each as the instant it was; without one they are wall clocks with no time zone
 * @returns {Promise<import('./zonedTimestamps.mjs').TimeShifts|undefined>} With a time
 *   zone and rows, what reading their timestamps in it did
 */
export async function exportToAvro(data, filePath, options = {}) {
  // Before anything is written, so that a time zone Intl doesn't know leaves the file alone
  const zoned = zonedTimestampsFor(options);
  const source = sourceOf(data);
  try {
    // Infer schema by scanning all rows to determine compatible types. A QVD with no
    // rows still has its fields, so its file has its schema and no records (#161)
    const columnNames = source.columns;
    const avroNames = avroFieldNames(columnNames);
    const chunkRows = rowsPerChunk(memoryCost, columnNames.length, options.chunkRows);

    // Determine the most compatible type for each column, from all rows
    const columnTypes = await source.columnTypes();

    // Determine Avro type for each field based on collected type information
    const fields = columnNames.map((key, c) => {
      const typeInfo = columnTypes[key];
      let avroType;

      // If column has mixed types or strings, use string as most compatible
      if (isTextColumn(typeInfo)) {
        avroType = "string";
      } else if (typeInfo.hasDate) {
        // Days since 1970 for a date, or milliseconds for a timestamp: of its wall clock,
        // or of its instant when read in a time zone
        if (typeInfo.calendarDates) {
          avroType = { type: "int", logicalType: "date" };
        } else {
          avroType = { type: "long", logicalType: zoned ? "timestamp-millis" : "local-timestamp-millis" };
        }
      } else if (typeInfo.hasNumber) {
        // avsc's long stops one short of 2^53 - 1 and its negative, which a double holds
        // exactly (#306)
        avroType = typeInfo.allIntegers && !typeInfo.hasFarthestInteger ? "long" : "double";
      } else if (typeInfo.hasBoolean) {
        avroType = "boolean";
      } else {
        avroType = "string"; // Default fallback
      }

      // Make nullable if the column has null values
      if (typeInfo.hasNull) {
        avroType = ["null", avroType];
      }

      // The QVD's own name, when Avro's is another, is kept as the field's doc
      return avroNames[c] === key ? { name: key, type: avroType } : { name: avroNames[c], type: avroType, doc: key };
    });

    const type = avro.Type.forSchema(
      {
        type: "record",
        name: "QVDRecord",
        fields: fields,
      },
      { logicalTypes: LOGICAL_TYPES }
    );

    const newRecord = rowMaker(avroNames);

    // Rows as the schema expects them, produced as the encoder asks for them
    async function* processedRows() {
      for await (const rows of source.chunks(chunkRows)) {
        for (const row of rows) {
          // Convert dates to timestamps and ensure type compatibility. Use the
          // schema's columns, so a missing value becomes null and an extra one is left out
          const processedRow = newRecord();
          columnNames.forEach((key, c) => {
            const value = row[key];
            const typeInfo = columnTypes[key];
            const name = avroNames[c];

            if (isMissing(value, typeInfo)) {
              processedRow[name] = null;
            } else if (typeInfo.hasString) {
              // If schema expects string, convert everything to string
              processedRow[name] = value instanceof Date ? naiveDateText(value, false) : String(value);
            } else if (value instanceof Date) {
              if (typeInfo.calendarDates) {
                processedRow[name] = Math.round(value.getTime() / DAY_MS);
              } else {
                processedRow[name] = zoned ? zoned.instant(value, key) : value.getTime();
              }
            } else {
              processedRow[name] = value;
            }
          });
          yield processedRow;
        }
      }
    }

    await writeAvroFile(processedRows(), type, filePath);
    return zoned?.summary();
  } catch (error) {
    throw new Error(`Avro export failed: ${error?.message ?? error}`, { cause: error });
  }
}
