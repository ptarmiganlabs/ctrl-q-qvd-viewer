const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { parquetAnnotations, parquetFooter, readParquet } = require("./parquetFile.js");

let CalendarDate;
let arraySource;
let guard;
let parquet;
let dir;

/**
 * Export rows to a Parquet file of its own
 * @param {Array<Object>|import("../src/exportSource.mjs").ExportSource} data - The rows
 * @param {object} [options] - As exportToParquet() takes them
 * @returns {Promise<string>} The file written
 */
async function exported(data, options) {
  const file = path.join(fs.mkdtempSync(path.join(dir, "export-")), "rows.parquet");
  await parquet.exportToParquet(data, file, options);
  return file;
}

/**
 * The rows of each row group of a Parquet file
 * @param {string} file - The file
 * @returns {Promise<Array<number>>} The rows, group by group
 */
async function groupsOf(file) {
  return (await parquetFooter(file)).row_groups.map((group) => Number(group.num_rows));
}

suite("Parquet Export Test Suite", function () {
  this.timeout(60000);

  suiteSetup(async () => {
    ({ CalendarDate } = await import("../src/cellValue.mjs"));
    ({ arraySource } = await import("../src/exportSource.mjs"));
    guard = await import("../src/memoryGuard.mjs");
    parquet = await import("../src/exporters/parquetExporter.mjs");
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-parquet-"));
  });

  suiteTeardown(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("Each kind of value comes back as it was, and only a column with missing values can hold nulls", async () => {
    const full = [
      { int: 2 ** 53 - 1, real: 0.1, text: "å 漢 🙂", flag: true, day: new CalendarDate(Date.UTC(1899, 11, 30)), at: new Date(Date.UTC(1800, 0, 1, 0, 0, 0, 1)) },
      { int: -(2 ** 53) + 1, real: -1e300, text: "", flag: false, day: new CalendarDate(Date.UTC(9999, 11, 31)), at: new Date(Date.UTC(2016, 1, 29, 23, 59, 59, 999)) },
      { int: 0, real: 5e-324, text: "x\u0000y\n", flag: true, day: new CalendarDate(0), at: new Date(-1) },
    ];
    const plain = (rows) => rows.map((row) => ({ ...row, day: row.day && new Date(row.day.getTime()) }));
    const types = {
      int: "INT64",
      real: "DOUBLE",
      text: "UTF8",
      flag: "BOOLEAN",
      day: "DATE",
      at: "TIMESTAMP(isAdjustedToUTC=false, MILLIS)",
    };
    assert.deepStrictEqual(await readParquet(await exported(full)), { schema: types, rows: plain(full) });

    const missing = { int: null, real: null, text: null, flag: null, day: null, at: null };
    const some = [missing, ...full, missing];
    assert.deepStrictEqual(await readParquet(await exported(some)), {
      schema: Object.fromEntries(Object.entries(types).map(([name, type]) => [name, `${type}?`])),
      rows: plain(some),
    });
  });

  test("Values at the edges: NaN, infinities, -0, a lone surrogate, long text, and nothing but nulls", async () => {
    const long = "ö".repeat(3000000);
    const file = await exported([
      { real: NaN, zero: -0, text: "\ud800", none: null },
      { real: Infinity, zero: 0, text: long, none: null },
      { real: -Infinity, zero: 0.5, text: "end", none: null },
    ]);
    const { schema, rows } = await readParquet(file);
    assert.deepStrictEqual(schema, { real: "DOUBLE", zero: "DOUBLE", text: "UTF8", none: "UTF8?" });
    assert.deepStrictEqual(rows.map((row) => row.real), [NaN, Infinity, -Infinity]);
    // -0 is written as 0, as both are one value to the writer's dictionary
    assert.ok(rows.map((row) => row.zero).every((value, i) => Object.is(value, [0, 0, 0.5][i])));
    // UTF-8 has no lone surrogates
    assert.deepStrictEqual(rows.map((row) => row.text), ["\ufffd", long, "end"]);
    assert.deepStrictEqual(rows.map((row) => row.none), [null, null, null]);
  });

  test("Field names of any kind keep their order, their case and their columns", async () => {
    const names = ["b", "2019", "7", "a.b", "B", "", "x,y", "constructor", "Å 🙂", " lead", "k".repeat(2000)];
    const rows = [0, 1].map((r) => Object.fromEntries(names.map((name, c) => [name, r * 100 + c])));
    const file = await exported(arraySource(rows, names));
    assert.deepStrictEqual((await parquetFooter(file)).schema.slice(1).map((element) => element.name), names);
    assert.deepStrictEqual((await readParquet(file)).rows, rows);
  });

  test("An instant's older annotation is in the file byte for byte as the format has it", async () => {
    // arrow-rs doesn't tell a file's older annotations, so that hyparquet alone, by the
    // writer's author, reads them in the other tests. These are SchemaElements written out
    // by hand from parquet.thrift, in Thrift's compact protocol
    const at = (utc, annotation) =>
      Buffer.from(
        [
          "1504", // 1, type: INT64 (2)
          "2500", // 3, repetition_type: REQUIRED (0)
          "18026174", // 4, name: "at"
          annotation,
          utc ? "11" : "12", // LogicalType's TIMESTAMP, 1, isAdjustedToUTC
          "1c1c000000", // 2, unit: MILLIS, an empty struct, and the ends of unit, TIMESTAMP
          "0000", // and of LogicalType and SchemaElement
        ].join(""),
        "hex"
      );
    const rows = [{ at: new Date(0) }];
    const wallClocks = await exported(rows);
    const instants = await exported(rows, { timeZone: "UTC" });
    // 10, logicalType, 8, TIMESTAMP: after 4, or after 6, converted_type: TIMESTAMP_MILLIS (9)
    assert.ok(fs.readFileSync(wallClocks).includes(at(false, "6c8c")));
    assert.ok(fs.readFileSync(instants).includes(at(true, "25124c8c")));
    assert.deepStrictEqual(await parquetAnnotations(wallClocks), {});
    assert.deepStrictEqual(await parquetAnnotations(instants), { at: "TIMESTAMP_MILLIS" });
  });

  test("Row groups are cut at their rows and cells, wherever the chunks end, and lose no row", async () => {
    const { ROW_GROUP_CELLS, ROW_GROUP_MIN_ROWS, ROW_GROUP_ROWS, rowsPerGroup } = parquet;
    assert.strictEqual(rowsPerGroup(1), ROW_GROUP_ROWS);
    assert.strictEqual(rowsPerGroup(40), ROW_GROUP_CELLS / 40);
    assert.strictEqual(rowsPerGroup(5000), ROW_GROUP_MIN_ROWS);

    const count = ROW_GROUP_ROWS * 2 + 1;
    const rows = Array.from({ length: count }, (_, id) => ({ id, text: id % 3 === 0 ? null : `v${id % 1000}` }));
    const file = await exported(rows, { chunkRows: 30001 });
    assert.deepStrictEqual(await groupsOf(file), [ROW_GROUP_ROWS, ROW_GROUP_ROWS, 1]);
    const back = await readParquet(file);
    assert.strictEqual(back.rows.length, count);
    assert.ok(back.rows.every((row, id) => row.id === id && row.text === rows[id].text));

    // Nor from a source that has fewer than it says
    const few = { ...arraySource(rows.slice(0, 7)), length: 8 };
    assert.deepStrictEqual((await readParquet(await exported(few))).rows, rows.slice(0, 7));

    const names = Array.from({ length: 40 }, (_, c) => `f${c}`);
    const wide = Array.from({ length: rowsPerGroup(40) + 5 }, (_, r) => Object.fromEntries(names.map((name) => [name, r])));
    assert.deepStrictEqual(await groupsOf(await exported(wide)), [rowsPerGroup(40), 5]);
  });

  test("Much text closes a row group early, but not before it has its fewest rows", async () => {
    const { ROW_GROUP_CHARS, ROW_GROUP_MIN_ROWS } = parquet;
    const count = ROW_GROUP_MIN_ROWS * 3;
    // One text in every row, so that the test holds it once. A group's worth in 5,000 rows
    const text = "x".repeat(Math.ceil(ROW_GROUP_CHARS / 5000));
    const rows = Array.from({ length: count }, () => ({ text }));
    assert.deepStrictEqual(await groupsOf(await exported(rows, { chunkRows: 1000 })), [5000, 5000, count - 10000]);
    // And in 1,000
    const longer = text.repeat(5);
    const few = rows.map(() => ({ text: longer }));
    assert.deepStrictEqual(await groupsOf(await exported(few, { chunkRows: 1 })), [
      ROW_GROUP_MIN_ROWS,
      ROW_GROUP_MIN_ROWS,
      ROW_GROUP_MIN_ROWS,
    ]);
  });

  test("Pages are compressed with ZSTD, and each row group has its smallest and largest values", async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      id: i - 500,
      real: i / 8,
      text: ["b", "Ö", "a", "\u{1f600}", "\uffee"][i % 5],
      day: i % 4 === 0 ? null : new CalendarDate(Date.UTC(1969, 11, 1 + (i % 60))),
    }));
    const [group] = (await parquetFooter(await exported(rows))).row_groups;
    // Never Snappy: loading it crashes the Qlik Sense engine on processors without BMI2
    assert.deepStrictEqual([...new Set(group.columns.map((column) => column.meta_data.codec))], ["ZSTD"]);
    const bounds = Object.fromEntries(
      group.columns.map(({ meta_data: { path_in_schema: at, statistics } }) => [
        at[0],
        [statistics.min_value, statistics.max_value, statistics.null_count],
      ])
    );
    assert.deepStrictEqual(bounds.id, [-500n, 499n, 0n]);
    // In the order of their bytes, which isn't that of JavaScript's strings
    assert.deepStrictEqual(bounds.text, ["a", "\u{1f600}", 0n]);
    // A smallest value of 0 is -0, as the format asks, for a reader that tells the two apart
    assert.deepStrictEqual(bounds.real, [-0, 999 / 8, 0n]);
    assert.deepStrictEqual(bounds.day.slice(0, 2), [new Date(Date.UTC(1969, 11, 2)), new Date(Date.UTC(1970, 0, 29))]);
    assert.strictEqual(bounds.day[2], 250n);
  });

  test("Where memory is short, row groups are small, and nothing is refused for the sake of larger ones", async () => {
    const { ROW_GROUP_MIN_ROWS, ROW_GROUP_ROWS, memoryCost, roomForFullGroups, rowGroupHeap } = parquet;
    const rows = Array.from({ length: ROW_GROUP_MIN_ROWS * 4 }, (_, id) => ({ id }));
    const known = guard.knownBudget();
    const mark = guard.bookingMark();
    // Far from what is booked, as rows that earlier tests booked may be let go meanwhile
    const plenty = { bytes: 2 ** 50, factor: 1 };
    const nothing = { bytes: 0, factor: 1 };
    // Half of the rows in, the room is gone
    const crowded = {
      ...arraySource(rows),
      async *chunks(chunkRows) {
        for (let from = 0; from < rows.length; from += chunkRows) {
          assert.strictEqual(guard.bookedSince(mark), 0, "the export books nothing itself");
          if (from === rows.length / 2) {
            guard.rememberBudget(nothing);
          }
          yield rows.slice(from, from + chunkRows);
        }
      },
    };
    try {
      guard.rememberBudget(plenty);
      assert.deepStrictEqual(await groupsOf(await exported(rows)), [rows.length]);
      // What it holds by then is written at once, and the rest in small groups
      const file = await exported(crowded, { chunkRows: ROW_GROUP_MIN_ROWS / 4 });
      assert.deepStrictEqual(await groupsOf(file), [ROW_GROUP_MIN_ROWS * 2, ROW_GROUP_MIN_ROWS, ROW_GROUP_MIN_ROWS]);
      assert.deepStrictEqual((await readParquet(file)).rows, rows);
      assert.deepStrictEqual(await groupsOf(await exported(rows)), Array(4).fill(ROW_GROUP_MIN_ROWS));

      // Where full groups take less than small ones, they stay, even with more booked than there is
      const release = guard.bookHeap(1);
      try {
        assert.strictEqual(roomForFullGroups(ROW_GROUP_ROWS, 10), false);
        assert.strictEqual(roomForFullGroups(5e8, 20), true);
      } finally {
        release();
      }
    } finally {
      guard.rememberBudget(known);
    }

    // An export is priced with small groups, so it isn't refused for the sake of full ones
    assert.ok(rowGroupHeap(ROW_GROUP_ROWS, 10).small < rowGroupHeap(ROW_GROUP_ROWS, 10).full);
    assert.strictEqual(memoryCost.rowGroupBytes(ROW_GROUP_ROWS, 10), rowGroupHeap(ROW_GROUP_ROWS, 10).small);
    // Nor priced for less where full ones take less, as much text can make every group a small one
    assert.ok(rowGroupHeap(5e8, 20).full < rowGroupHeap(5e8, 20).small);
    assert.strictEqual(memoryCost.rowGroupBytes(5e8, 20), rowGroupHeap(5e8, 20).small);
  });

  test("The last row group is in the file before the source is asked for more, so that a late Cancel counts", async () => {
    const target = path.join(fs.mkdtempSync(path.join(dir, "cancel-")), "rows.parquet");
    fs.writeFileSync(target, "what was there");
    // More than is held in memory before it is written, whatever ZSTD makes of it
    const rows = Array.from({ length: 1000 }, () => ({ text: crypto.randomBytes(500).toString("hex") }));
    const others = () => fs.readdirSync(path.dirname(target)).filter((name) => name !== "rows.parquet");
    const cancelled = {
      ...arraySource(rows),
      async *chunks() {
        yield rows;
        const [temp] = others();
        assert.ok(fs.statSync(path.join(path.dirname(target), temp)).size > 500000);
        throw new Error("cancelled");
      },
    };
    await assert.rejects(parquet.exportToParquet(cancelled, target), /cancelled/);
    assert.strictEqual(fs.readFileSync(target, "utf8"), "what was there");
    assert.deepStrictEqual(others(), []);
  });

  test("An export that can't be written says why", async () => {
    const rows = Array.from({ length: 10000 }, (_, id) => ({ id }));
    const failing = {
      ...arraySource(rows),
      async *chunks() {
        yield rows;
        throw new Error("the source failed");
      },
    };
    await assert.rejects(exported(failing), /^Error: Parquet export failed: the source failed$/);
    await assert.rejects(exported(arraySource([], [])), /a QVD with no fields can't be exported to Parquet/);
    await assert.rejects(exported([{ mixed: { a: 1 } }]), /^Error: Parquet export failed: /);
  });
});
