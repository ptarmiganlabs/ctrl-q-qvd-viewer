const fs = require("fs");

/**
 * Reads back the Parquet files the tests write
 *
 * The types, nullability and values come from arrow-rs, through parquet-wasm: another
 * project's reader, so that a mistake hyparquet-writer and its sibling hyparquet share
 * shows. hyparquet reads only what arrow-rs doesn't tell: the older annotations and how
 * the file is laid out.
 */

/**
 * A column's Parquet type, from the Arrow type arrow-rs gives it
 * @param {import("apache-arrow").Field} field - The column
 * @returns {string} Such as INT64, or UTF8? for a column that can hold nulls
 */
function parquetTypeOf({ type, nullable }) {
  const names = { Utf8: "UTF8", Int64: "INT64", Float64: "DOUBLE", Bool: "BOOLEAN", "Date32<DAY>": "DATE" };
  const name = String(type).startsWith("Timestamp<")
    ? `TIMESTAMP(isAdjustedToUTC=${type.timezone === "UTC"}, ${["SECONDS", "MILLIS", "MICROS", "NANOS"][type.unit]})`
    : names[String(type)] ?? String(type);
  return `${name}${nullable ? "?" : ""}`;
}

/**
 * Read a Parquet file's schema and rows, as arrow-rs has them
 * @param {string} filePath - File path
 * @returns {Promise<{schema: Object<string, string>, rows: Array<Object>}>} Each column's
 *   type, ending in ? if the column is optional, and the rows, with an INT64 as a number,
 *   and a date or a timestamp as a Date
 */
async function readParquet(filePath) {
  const { readParquet: read } = await import("parquet-wasm");
  const { tableFromIPC } = await import("apache-arrow");
  const table = tableFromIPC(read(fs.readFileSync(filePath)).intoIPCStream());
  const columns = table.schema.fields.map((field, index) => {
    const type = parquetTypeOf(field);
    const valueOf = /^(DATE|TIMESTAMP)/.test(type)
      ? (value) => new Date(value)
      : (value) => (typeof value === "bigint" ? Number(value) : value);
    return { name: field.name, type, vector: table.getChildAt(index), valueOf };
  });
  const rows = Array.from({ length: table.numRows }, (_, row) =>
    Object.fromEntries(
      columns.map(({ name, vector, valueOf }) => {
        const value = vector.get(row);
        return [name, value === null ? null : valueOf(value)];
      })
    )
  );
  return { schema: Object.fromEntries(columns.map(({ name, type }) => [name, type])), rows };
}

/**
 * A Parquet file's footer, as hyparquet reads it
 * @param {string} filePath - File path
 * @returns {Promise<import("hyparquet").FileMetaData>} The footer
 */
async function parquetFooter(filePath) {
  const { parquetMetadata } = await import("hyparquet");
  const bytes = fs.readFileSync(filePath);
  return parquetMetadata(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}

/**
 * The older annotation of each Parquet column that has one, for readers that don't know
 * the logical types that came after
 * @param {string} filePath - File path
 * @returns {Promise<Object<string, string>>} Such as {day: "DATE", at: "TIMESTAMP_MILLIS"}
 */
async function parquetAnnotations(filePath) {
  const { schema } = await parquetFooter(filePath);
  return Object.fromEntries(schema.filter((element) => element.converted_type).map((element) => [element.name, element.converted_type]));
}

module.exports = { parquetAnnotations, parquetFooter, readParquet };
