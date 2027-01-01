const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { findDateColumns } = require("./readRows");

let QvdReader;
let openPager;
let openQvdSource;
let QvdDataFrame;
let QvdDual;
let CalendarDate;
let qvdProfiler;
let outputDir;
let fileCount = 0;

const testData = path.join(__dirname, "..", "test-data");

/**
 * Read the first rows of a QVD as the Data tab does
 * @param {string} filePath - The QVD
 * @returns {Promise<Array<Array<*>>>} Up to 1,000 rows, one value per field in file order
 */
async function pageOf(filePath) {
  const pager = await openPager(filePath);
  try {
    return (await pager.page({ offset: 0, limit: 1000 })).rows;
  } finally {
    await pager.close();
  }
}

/**
 * Read a QVD's rows as an export does
 * @param {string} filePath - The QVD
 * @param {{rows?: number, dates?: boolean}} [options] - rows: rows to read, 0 for all;
 *   dates: whether a field of dates or timestamps reads as Dates
 * @returns {Promise<Array<Object>>} The rows
 */
async function exportedRows(filePath, options) {
  const source = await openQvdSource(filePath, options);
  try {
    const rows = [];
    for await (const chunk of source.chunks(10000)) {
      for (const row of chunk) {
        rows.push(row);
      }
    }
    return rows;
  } finally {
    await source.close();
  }
}

/**
 * Check what the reader gives for each text, stored in a QVD as plain text by qvdjs's
 * own writer
 * @param {Array<[string, *]>} cases - Each text, and the value the reader should give for it
 * @returns {Promise<void>}
 */
async function assertReadsAs(cases) {
  const filePath = path.join(outputDir, `values-${++fileCount}.qvd`);
  const rows = cases.map(([text]) => [text]);
  await new QvdDataFrame(rows, ["value"]).toQvd(filePath, { allowedDir: outputDir });

  const shown = await pageOf(filePath);
  const exported = await exportedRows(filePath);

  assert.deepStrictEqual(
    cases.map(([text], index) => [text, shown[index][0]]),
    cases
  );
  assert.deepStrictEqual(
    cases.map(([text], index) => [text, exported[index].value]),
    cases
  );
}

/**
 * Read a QVD in the test data, as an export does
 * @param {string} name - File path within test-data
 * @param {{rows?: number, dates?: boolean}} [options] - As exportedRows() takes them
 * @returns {Promise<Array<Object>>} The rows
 */
async function readTestData(name, options) {
  return await exportedRows(path.join(testData, name), options);
}

/**
 * Run a check on a QVD that lies directly in the root of the temp directory's drive
 * Skips the test for an account that may not write there. An administrator on Windows
 * may, as CI's account is, and so may root on Linux.
 * @param {object} context - The test's context, to skip it with
 * @param {function(string): Promise<void>} check - Given the file's path
 * @returns {Promise<void>}
 */
async function withQvdInRoot(context, check) {
  const { root } = path.parse(os.tmpdir());
  const filePath = path.join(root, `qvd-viewer-test-${process.pid}-${Date.now()}.qvd`);
  try {
    fs.copyFileSync(path.join(testData, "lego", "colors.qvd"), filePath, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    if (["EACCES", "EPERM", "EROFS"].includes(error.code)) {
      context.skip();
    }
    throw error;
  }
  try {
    await check(filePath);
  } finally {
    fs.rmSync(filePath, { force: true });
  }
}

/**
 * Check that a QVD in a root, a copy of lego/colors.qvd, reads in each way the viewer reads one
 * @param {string} filePath - The copy's path
 * @returns {Promise<void>}
 */
async function assertReadsFromRoot(filePath) {
  // The directory the reader lets qvdjs read in: a root, or this would test nothing
  const directory = path.dirname(await fs.promises.realpath(filePath));
  assert.strictEqual(directory, path.parse(directory).root, `${directory} is not a root`);

  const reader = new QvdReader();
  const rows = await readTestData("lego/colors.qvd");
  const { columns } = await reader.readHeader(filePath);
  assert.deepStrictEqual(columns, Object.keys(rows[0]));
  assert.strictEqual(await reader.rowCount(filePath), rows.length);
  assert.deepStrictEqual(await pageOf(filePath), rows.map((row) => columns.map((column) => row[column])));
  assert.deepStrictEqual(await exportedRows(filePath), rows);
  const { fields } = await qvdProfiler.profileFile(filePath, ["id"]);
  assert.strictEqual(fields[0].uniqueValues, rows.length);
}

suite("QVD Reader Test Suite", () => {
  suiteSetup(async () => {
    ({ default: QvdReader } = await import("../src/qvdReader.mjs"));
    ({ openPager } = await import("../src/qvdPager.mjs"));
    ({ openQvdSource } = await import("../src/exportSource.mjs"));
    ({ QvdDataFrame, QvdDual } = await import("qvdjs"));
    ({ CalendarDate } = await import("../src/cellValue.mjs"));
    qvdProfiler = await import("../src/qvdProfiler.mjs");
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-reader-"));
  });

  suiteTeardown(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  test("Reader - text with a leading zero stays text, and 0 and 0.5 are numbers", async () => {
    await assertReadsAs([
      ["0901", "0901"],
      ["000000", "000000"],
      ["00.5", "00.5"],
      ["-07", "-07"],
      ["0", 0],
      ["0.5", 0.5],
      ["-0.5", -0.5],
      ["901", 901],
    ]);
  });

  test("Reader - text with an exponent stays text", async () => {
    await assertReadsAs([
      ["1e3", "1e3"],
      ["9391E4", "9391E4"],
      ["845E84", "845E84"],
      ["2E-5", "2E-5"],
      ["1000", 1000],
    ]);
  });

  test("Reader - text with a hex, octal or binary prefix stays text", async () => {
    await assertReadsAs([
      ["0x1F", "0x1F"],
      ["0X1f", "0X1f"],
      ["0o17", "0o17"],
      ["0b101", "0b101"],
      ["31", 31],
    ]);
  });

  test("Reader - text with spaces around it stays text", async () => {
    await assertReadsAs([
      [" 42", " 42"],
      ["42 ", "42 "],
      ["\t42\n", "\t42\n"],
      ["42", 42],
    ]);
  });

  test("Reader - text with more than 15 significant digits stays text", async () => {
    await assertReadsAs([
      ["12345678901234567891", "12345678901234567891"],
      ["1234567890123456", "1234567890123456"],
      ["0.1234567890123456", "0.1234567890123456"],
      // 2^53 + 1, which a double can't hold
      ["9007199254740993", "9007199254740993"],
      ["123456789012345", 123456789012345],
      ["0.123456789012345", 0.123456789012345],
      // Zeros before the first digit and after the last don't count
      ["0.000123", 0.000123],
      ["1000000000000000", 1e15],
      ["1.000000000000000", 1],
      ["123456789012345000000", 123456789012345000000],
    ]);
  });

  test("Reader - text that converts to a number that isn't finite stays text", async () => {
    const huge = `1${"0".repeat(400)}`;
    await assertReadsAs([
      ["8E5597", "8E5597"],
      [huge, huge],
      ["Infinity", "Infinity"],
      ["-Infinity", "-Infinity"],
      ["NaN", "NaN"],
      ["5597", 5597],
    ]);
  });

  test("Reader - text too small for a double to hold stays text, and zeros are 0", async () => {
    const zeros = (count) => `0.${"0".repeat(count)}`;
    await assertReadsAs([
      // Below 2^-1022 a double holds fewer digits: these would be 1.2345678901233e-311,
      // 0 and -0
      [`${zeros(310)}123456789012345`, `${zeros(310)}123456789012345`],
      [`${zeros(400)}1`, `${zeros(400)}1`],
      [`-${zeros(400)}1`, `-${zeros(400)}1`],
      // Just below 2^-1022
      [`${zeros(307)}222507385850720`, `${zeros(307)}222507385850720`],
      ["0", 0],
      ["0.00", 0],
    ]);
  });

  test("Reader - a plain decimal is a number whatever its size, as 0.0000001 is 1e-7", async () => {
    await assertReadsAs([
      ["0.0000001", 1e-7],
      ["-0.00000012", -1.2e-7],
      ["1000000000000000000000", 1e21],
      ["0.000001", 0.000001],
      ["-0.0000010", -0.000001],
      ["100000000000000000000", 1e20],
      // The smallest with 15 digits above 2^-1022, the smallest normal double
      [`0.${"0".repeat(307)}222507385850721`, 2.22507385850721e-308],
    ]);
  });

  test("Reader - NaN and Infinity stored in a QVD are empty cells", async () => {
    // qvdjs refuses to write them, so write stand-ins and replace their bytes
    const filePath = path.join(outputDir, "non-finite.qvd");
    const stored = [Math.PI, Math.E, Math.SQRT2, 42.25];
    await new QvdDataFrame(stored.map((number) => [number]), ["value"]).toQvd(filePath, {
      allowedDir: outputDir,
    });
    const bytes = fs.readFileSync(filePath);
    const doubleBytes = (number) => {
      const buffer = Buffer.alloc(8);
      buffer.writeDoubleLE(number);
      return buffer;
    };
    for (const [standIn, number] of [
      [Math.PI, NaN],
      [Math.E, Infinity],
      [Math.SQRT2, -Infinity],
    ]) {
      const at = bytes.indexOf(doubleBytes(standIn));
      assert.ok(at > 0 && bytes.lastIndexOf(doubleBytes(standIn)) === at, `${standIn} once`);
      doubleBytes(number).copy(bytes, at);
    }
    fs.writeFileSync(filePath, bytes);

    assert.deepStrictEqual(await pageOf(filePath), [[null], [null], [null], [42.25]]);
    assert.deepStrictEqual(
      (await exportedRows(filePath)).map((row) => row.value),
      [null, null, null, 42.25]
    );
  });

  test("Reader - blank text stays text", async () => {
    await assertReadsAs([
      ["", ""],
      [" ", " "],
      ["  ", "  "],
      ["\t", "\t"],
      ["7", 7],
    ]);
  });

  test("Reader - a minus makes a negative number, and other signs and points stay text", async () => {
    await assertReadsAs([
      ["-42", -42],
      ["-3.5", -3.5],
      // A trailing zero after the point is formatting, as in a price
      ["3.50", 3.5],
      ["12.0", 12],
      ["+42", "+42"],
      [".5", ".5"],
      ["5.", "5."],
      ["-.5", "-.5"],
      ["1,000", "1,000"],
      // -0 would show as 0
      ["-0", "-0"],
      ["-0.0", "-0.0"],
      ["- 42", "- 42"],
      ["--42", "--42"],
    ]);
  });

  test("Reader - colour codes in lego/colors.qvd keep their text", async () => {
    const rgbById = new Map(
      (await readTestData("lego/colors.qvd")).map((row) => [row.id, row.rgb])
    );

    assert.deepStrictEqual(
      [75, 132, 133, 373, 1001, 1007, 2, 308].map((id) => [id, rgbById.get(id)]),
      [
        [75, "000000"],
        [132, "000000"],
        [133, "000000"],
        [373, "845E84"],
        [1001, "9391E4"],
        [1007, "8E5597"],
        // A dual whose text is a plain decimal is a number, as in any other field
        [2, 237841],
        [308, 352100],
      ]
    );
  });

  test("Reader - part numbers in lego/parts.qvd keep their leading zero", async () => {
    const partNums = (await readTestData("lego/parts.qvd")).map((row) => row.part_num);

    assert.deepStrictEqual(
      partNums.filter((partNum) => /^090[1-4]$/.test(String(partNum))),
      ["0901", "0902", "0903", "0904"]
    );
    assert.ok(partNums.includes(3001), "3001 should be a number");
    assert.ok(partNums.includes("3001a"), "3001a should be text");
  });

  test("Reader - for an export, a field of dates or timestamps reads as Dates of Qlik's wall clock", async () => {
    const taxi = "chicago_taxi_rides/chicago_taxi_rides_2016_01.qvd";
    const [asText] = await readTestData(taxi, { rows: 1 });
    const [asDates] = await readTestData(taxi, { rows: 1, dates: true });

    assert.strictEqual(asText.trip_start_timestamp, "2016-1-13 06:15:00");
    // Tagged $timestamp, and with no tags at all
    const start = new Date(Date.UTC(2016, 0, 13, 6, 15));
    assert.deepStrictEqual(asDates.trip_start_timestamp, start);
    assert.deepStrictEqual(asDates.trip_end_timestamp, start);
    // The other fields read as they do without dates
    const without = (row) => ({ ...row, trip_start_timestamp: null, trip_end_timestamp: null });
    assert.deepStrictEqual(without(asDates), without(asText));

    // Tagged $numeric and $integer, with a day's serial and its date in every dual
    const [day] = await readTestData("stockholm_temp/stockholm_temp.qvd", { rows: 1, dates: true });
    assert.deepStrictEqual(day.date, new CalendarDate(Date.UTC(1756, 0, 1)));

    // As serials, the years 1950 to 2017 are days in 1905, which their text doesn't show
    const sets = await readTestData("lego/sets.qvd", { dates: true });
    assert.ok(sets.every((row) => typeof row.year === "number"));
  });

  test("Reader - a field of duals reads as dates only if every value's text shows its date", async () => {
    const filePath = path.join(outputDir, "dates.qvd");
    const columns = ["timestamp", "dayFirst", "year", "mixed", "wrongDay", "serial"];
    const stored = [
      [
        new QvdDual(42382.25, "2016-1-13 06:00:00"),
        new QvdDual(42382, "13/1/2016"),
        new QvdDual(1950, "1950"),
        new QvdDual(42382, "2016-1-13"),
        new QvdDual(42382, "2016-1-14"),
        42382,
      ],
      [
        "",
        new QvdDual(42383, "1/14/2016"),
        new QvdDual(2017, "2017"),
        "unknown",
        new QvdDual(42383, "2016-1-15"),
        42383,
      ],
    ];
    await new QvdDataFrame(stored, columns).toQvd(filePath, { allowedDir: outputDir });

    const rows = await exportedRows(filePath, { dates: true });

    // A blank is no date either way; a serial without text, untagged, is a number
    assert.deepStrictEqual(rows, [
      {
        timestamp: new Date(Date.UTC(2016, 0, 13, 6)),
        dayFirst: new CalendarDate(Date.UTC(2016, 0, 13)),
        year: 1950,
        mixed: "2016-1-13",
        wrongDay: "2016-1-14",
        serial: 42382,
      },
      {
        timestamp: "",
        dayFirst: new CalendarDate(Date.UTC(2016, 0, 14)),
        year: 2017,
        mixed: "unknown",
        wrongDay: "2016-1-15",
        serial: 42383,
      },
    ]);
  });

  test("Reader - a field holds timestamps if tagged so, or if its text or a value has a time of day", async () => {
    const filePath = path.join(outputDir, "date-kinds.qvd");
    const columns = ["shownAsDates", "midnights", "twelveHour"];
    const stored = [
      [
        new QvdDual(42382.75, "2016-1-13"),
        new QvdDual(42382, "2016-1-13 00:00:00"),
        new QvdDual(42382.75, "1/13/2016 6:00 PM"),
      ],
      [
        new QvdDual(42383.25, "2016-1-14"),
        new QvdDual(42383, "2016-1-14 00:00:00"),
        new QvdDual(42383.25, "1/14/2016 6:00 AM"),
      ],
    ];
    await new QvdDataFrame(stored, columns).toQvd(filePath, { allowedDir: outputDir });

    const rows = await exportedRows(filePath, { dates: true });

    assert.deepStrictEqual(rows, [
      {
        // Timestamps Qlik shows as days keep their time
        shownAsDates: new Date(Date.UTC(2016, 0, 13, 18)),
        // Text with a time makes timestamps, even at midnight
        midnights: new Date(Date.UTC(2016, 0, 13)),
        twelveHour: new Date(Date.UTC(2016, 0, 13, 18)),
      },
      {
        shownAsDates: new Date(Date.UTC(2016, 0, 14, 6)),
        midnights: new Date(Date.UTC(2016, 0, 14)),
        twelveHour: new Date(Date.UTC(2016, 0, 14, 6)),
      },
    ]);
    assert.ok(!(rows[0].midnights instanceof CalendarDate), "A timestamp isn't a date");
  });

  test("Reader - a time of day counts to the millisecond an export writes, whatever the field's tag", async () => {
    const rows = [
      [
        // Float noise far below a millisecond, either side of midnight
        new QvdDual(42383 - 1e-11, "2016-1-14"),
        // A millisecond past midnight
        new QvdDual(42383 + 1 / 86400000, "2016-1-14"),
        new QvdDual(42382.75, "2016-1-13"),
        new QvdDual(42382, "2016-1-13 00:00:00"),
        new QvdDual(42382, "Wed"),
      ],
      [
        new QvdDual(42384 + 1e-11, "2016-1-15"),
        new QvdDual(42384, "2016-1-15"),
        // A serial without text
        42383,
        new QvdDual(42383, "2016-1-14 00:00:00"),
        new QvdDual(42383, "Thu"),
      ],
    ];
    const tags = [[], [], ["$date"], ["$date"], ["$date"]];

    const columns = await findDateColumns(rows, tags);

    assert.deepStrictEqual(
      columns.map((dates) => [...dates.values()]),
      [
        [new CalendarDate(Date.UTC(2016, 0, 14)), new CalendarDate(Date.UTC(2016, 0, 15))],
        [new Date(Date.UTC(2016, 0, 14, 0, 0, 0, 1)), new Date(Date.UTC(2016, 0, 15))],
        // A $date tag doesn't make dates of values with a time, or of text that shows one
        [new Date(Date.UTC(2016, 0, 13, 18)), new Date(Date.UTC(2016, 0, 14))],
        [new Date(Date.UTC(2016, 0, 13)), new Date(Date.UTC(2016, 0, 14))],
        // Text that doesn't show the date doesn't stop a tagged field holding dates
        [new CalendarDate(Date.UTC(2016, 0, 13)), new CalendarDate(Date.UTC(2016, 0, 14))],
      ]
    );
  });

  // qvdjs 0.6.2 took every file in the root of a drive or share for one outside it, and
  // refused it as path traversal (#166). It did so before it looked for the file, so a
  // file that isn't there shows the difference, whatever the account may write.
  test("Reader - a file in the root of a drive is looked for, not refused", async () => {
    const { root } = path.parse(os.tmpdir());
    const missing = path.join(root, `qvd-viewer-test-missing-${process.pid}.qvd`);
    const reader = new QvdReader();

    const notFound = (error) => error.context?.code === "ENOENT";
    await assert.rejects(openPager(missing), notFound);
    await assert.rejects(openQvdSource(missing), (error) => notFound(error.cause));
    await assert.rejects(qvdProfiler.profileFile(missing, ["id"]), notFound);
    await assert.rejects(reader.rowCount(missing), notFound);
    await assert.rejects(reader.readHeader(missing), notFound);
  });

  test("Reader - a QVD in the root of a drive opens", async function () {
    await withQvdInRoot(this, assertReadsFromRoot);
  });

  test("Reader - a QVD in the root of a share opens", async function () {
    if (process.platform !== "win32") {
      this.skip();
    }
    await withQvdInRoot(this, async (filePath) => {
      // The share Windows makes of each drive for administrators, such as \\localhost\C$
      const share = `\\\\localhost\\${filePath[0]}$\\${path.basename(filePath)}`;
      // VS Code reads from a server only once the user has allowed it
      const allowed = process.uncHostAllowlist;
      const added = allowed && !allowed.has("localhost");
      if (added) {
        allowed.add("localhost");
      }
      try {
        if (!fs.existsSync(share)) {
          this.skip();
        }
        await assertReadsFromRoot(share);
      } finally {
        if (added) {
          allowed.delete("localhost");
        }
      }
    });
  });

  test("Profiling - an all-blank field in the taxi data is neither a date nor a number", async () => {
    const data = await readTestData(
      "chicago_taxi_rides/chicago_taxi_rides_2016_01.qvd",
      { rows: 1000 }
    );

    const [field] = qvdProfiler.profileFields(data, ["pickup_census_tract"]).fields;

    assert.strictEqual(field.isDate, false, "A blank isn't the date 2000-01-01");
    assert.strictEqual(field.temporalAnalysis, null);
    assert.strictEqual(field.isNumeric, false, "A blank isn't the number 0");
    assert.strictEqual(field.statistics, null);
    assert.strictEqual(field.nullCount, 1000, "Every row should be blank");
  });
});
