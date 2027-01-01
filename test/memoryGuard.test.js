const assert = require("assert");
const os = require("os");
const path = require("path");
const { askBudget } = require("./readRows");

// Import the guard, the reader, the exporters, the profiler and the message handler
let guard;
let failedRead;
let readLanes;
let openPager;
let QvdReader;
let DataExporter;
let QvdDataFrame;
let profileReadFailure;
let exportRun;
let arraySource;

const root = path.join(__dirname, "..");
const colors = path.join(root, "test-data", "lego", "colors.qvd");
const sets = path.join(root, "test-data", "lego", "sets.qvd");
const inventoryParts = path.join(root, "test-data", "lego", "inventory_parts.qvd");

/**
 * An error shaped like qvdjs's memory refusal
 * @param {object} context - Context fields besides the reason
 * @returns {Error} The refusal
 */
function memoryRefusal(context) {
  return Object.assign(new Error("Insufficient memory to load file safely."), {
    name: "QvdValidationError",
    context: { reason: "memory", ...context },
  });
}

/**
 * Hold a lane busy until free() is called
 * @param {object} lane - One of the reader's lanes
 * @returns {{free: function(): void, done: Promise<void>}} free ends the hold
 */
function holdLane(lane) {
  let free;
  const done = lane.run(() => new Promise((resolve) => (free = resolve)));
  return { free: () => free(), done };
}

/**
 * Wait for a promise, or report that it is still waiting after a while
 * @param {Promise<any>} promise - The promise
 * @param {number} ms - How long to give it
 * @returns {Promise<string>} "settled" or "waiting"
 */
function settledWithin(promise, ms) {
  return Promise.race([
    promise.then(() => "settled"),
    new Promise((resolve) => setTimeout(() => resolve("waiting"), ms)),
  ]);
}

suite("Memory Guard Test Suite", () => {
  // Load the modules before running tests
  suiteSetup(async () => {
    // Import the ESM modules
    guard = await import("../src/memoryGuard.mjs");
    ({ failedRead, readLanes, default: QvdReader } = await import("../src/qvdReader.mjs"));
    ({ default: DataExporter } = await import("../src/exporters/index.mjs"));
    ({ QvdDataFrame } = await import("qvdjs"));
    ({ profileReadFailure } = await import("../src/webview/messageHandler.mjs"));
    ({ openPager } = await import("../src/qvdPager.mjs"));
    exportRun = await import("../src/exportRun.mjs");
    ({ arraySource } = await import("../src/exportSource.mjs"));
  });

  test("qvdjs's own budget is what reads are priced against", async () => {
    const budget = await askBudget(colors);
    assert.deepStrictEqual(guard.knownBudget(), budget);
    // Its default factor, and the heap or container limit it budgets against
    assert.strictEqual(budget.factor, 0.8);
    assert.ok(budget.bytes > 64 * 1024 * 1024);
  });

  test("The budget is qvdjs's whole limit, whatever other reads hold when it is asked", () => {
    // qvdjs 4.0 reports no reservations
    assert.deepStrictEqual(guard.budgetOfCheck({ allowedBytes: 3.2e9, safetyFactor: 0.8 }), {
      budget: { bytes: 4e9, factor: 0.8 },
      whole: true,
    });
    // qvdjs 4.1 takes what the reads in progress hold off the allowance, and says how much
    assert.deepStrictEqual(guard.budgetOfCheck({ allowedBytes: 2.2e9, reservedBytes: 1e9, safetyFactor: 0.8 }), {
      budget: { bytes: 4e9, factor: 0.8 },
      whole: true,
    });
  });

  test("A budget the reads in progress hold all of isn't the whole limit, so it isn't remembered", () => {
    // qvdjs reports no allowance below 0, so the limit can't be told from it
    const { whole } = guard.budgetOfCheck({ allowedBytes: 0, reservedBytes: 5e9, safetyFactor: 0.8 });
    assert.strictEqual(whole, false);
  });

  test("A file open for paging doesn't make the budget smaller", async () => {
    const dir = path.dirname(colors);
    const ask = async () =>
      (await QvdDataFrame.checkRead(colors, { allowedDir: dir, maxRows: 1, fields: ["id"] })).budget;
    const alone = await ask();
    const file = await QvdDataFrame.open(inventoryParts, { allowedDir: dir });
    try {
      await file.rows({ offset: 0, limit: 1000 });
      const beside = await ask();
      // qvdjs holds the open file's decoded columns, and takes them off what it allows
      assert.ok(beside.reservedBytes > 0);
      assert.ok(beside.allowedBytes < alone.allowedBytes);
      assert.deepStrictEqual(guard.budgetOfCheck(beside).budget, guard.budgetOfCheck(alone).budget);
    } finally {
      await file.close();
    }
  });

  test("A read refused for what other reads hold says it fits once they finish", () => {
    const error = Object.assign(new Error("Insufficient memory"), {
      name: "QvdValidationError",
      context: { reason: "memory", maxRows: 100, totalRows: 1000, reservationsAreTheReason: true },
      pricing: { forCaller: true, neededBytes: 1e6, leftBytes: 0 },
    });
    const refusal = guard.memoryRefusalOf(error);
    assert.strictEqual(refusal.othersHold, true);
    const message = failedRead(error).error;
    assert.ok(message.startsWith("Reading 100 of this QVD's 1,000 rows doesn't fit while an export"), message);
    assert.ok(message.endsWith("It fits once that has finished."), message);
    // Without the flag, it is about the memory VS Code gives its extensions
    delete error.context.reservationsAreTheReason;
    assert.strictEqual(guard.memoryRefusalOf(error).othersHold, false);
    assert.ok(failedRead(error).error.includes("rows needs more memory than VS Code gives its extensions"));
  });

  test("A page check refused only for what other reads hold is told from its answer", () => {
    const check = { fits: false, budget: { allowedBytes: 1e6, reservedBytes: 5e6 } };
    // Fits the 6 MB qvdjs allows with nothing else in progress
    assert.strictEqual(guard.othersHoldFor(check, 3e6), true);
    // Doesn't fit even then
    assert.strictEqual(guard.othersHoldFor(check, 7e6), false);
    // Nothing held by others, or not refused by qvdjs at all
    assert.strictEqual(guard.othersHoldFor({ ...check, budget: { allowedBytes: 1e6, reservedBytes: 0 } }, 3e6), false);
    assert.strictEqual(guard.othersHoldFor({ ...check, fits: true }, 3e6), false);
    assert.strictEqual(
      guard.describePageRefusal({ offset: 0, rows: 1000, neededBytes: 3e6, leftBytes: 1e6, othersHold: true }),
      "Showing rows 1 to 1,000 doesn't fit while an export, profiling or another read in this window holds memory. " +
        "It fits once that has finished."
    );
  });

  test("The costs cover what was measured, with room to spare", () => {
    // Read rows held up to 25 bytes per cell
    assert.ok(guard.HELD_BYTES_PER_CELL >= 25 * 1.25);
    // An Excel export needed 0.84 per cell in one chunk, and 10.5 per character of the
    // chunks it writes
    const excel = DataExporter.memoryCost("excel");
    assert.ok(excel.bytesPerCell >= 0.84 * 1.5);
    assert.ok(excel.bytesPerTextChar >= 10.5 * 2);
    // A CSV export needed 108 per cell with every row in one chunk, and 1.8 per
    // character of the chunk it writes at a time
    const csv = DataExporter.memoryCost("csv");
    assert.ok(csv.bytesPerCell >= 108 * 1.5);
    assert.ok(csv.bytesPerTextChar >= 1.8 * 2);
    // JSON, YAML and XML needed 19, 222 and 92 per cell in one chunk, and 2.1, at
    // most 4.2 and at most 10.5 per character of the chunks they write
    const json = DataExporter.memoryCost("json");
    assert.ok(json.bytesPerCell >= 19 * 1.5);
    assert.ok(json.bytesPerTextChar >= 2.1 * 2);
    const yamlCost = DataExporter.memoryCost("yaml");
    assert.ok(yamlCost.bytesPerCell >= 222 * 1.5);
    assert.ok(yamlCost.bytesPerTextChar >= 4.2 * 2);
    const xml = DataExporter.memoryCost("xml");
    assert.ok(xml.bytesPerCell >= 92 * 1.5);
    assert.ok(xml.bytesPerTextChar >= 10.5 * 2);
    // PostgreSQL and Qlik inline needed 20 and 9.2 per cell in one chunk, and at most
    // 3.1 and 5.2 per character of the chunks they write
    const postgres = DataExporter.memoryCost("postgres");
    assert.ok(postgres.bytesPerCell >= 20 * 1.5);
    assert.ok(postgres.bytesPerTextChar >= 3.1 * 2);
    const qlik = DataExporter.memoryCost("qlik");
    assert.ok(qlik.bytesPerCell >= 9.2 * 1.5);
    assert.ok(qlik.bytesPerTextChar >= 5.2 * 2);
    // An Arrow export needed nothing measurable per cell or character of a batch, and
    // up to 55 per distinct value of a text column, which its dictionaries hold to the end
    const arrowCost = DataExporter.memoryCost("arrow");
    assert.ok(arrowCost.bytesPerCell >= 0.4 * 1.5);
    assert.ok(arrowCost.bytesPerDistinctText >= 55 * 1.5);
    // Its dictionaries' text took at most 97% of its fields' symbols' bytes
    assert.ok(arrowCost.bytesPerSymbolByte >= 0.97);
    assert.ok(arrowCost.chunkRows > 0 && arrowCost.chunkCells > 0);
    // A SQLite export, which writes its database to the file a chunk at a time, needed
    // nothing measurable beyond the rows: under 0.4 per cell and 0.1 per character
    const sqliteCost = DataExporter.memoryCost("sqlite");
    assert.ok(sqliteCost.bytesPerCell >= 0.4 * 1.5);
    assert.ok(sqliteCost.bytesPerTextChar >= 0.1 * 2);
    assert.ok(sqliteCost.chunkRows > 0 && sqliteCost.chunkCells > 0);
  });

  test("Every export format's exporter declares what it costs", () => {
    for (const { name } of DataExporter.getExportFormats()) {
      const cost = DataExporter.memoryCost(name);
      assert.ok(cost, name);
      assert.ok(Number.isFinite(cost.bytesPerCell) && cost.bytesPerCell >= 0, name);
      assert.ok(Number.isFinite(cost.bytesPerTextChar) && cost.bytesPerTextChar >= 0, name);
      if (cost.chunkRows !== undefined) {
        assert.ok(Number.isInteger(cost.chunkRows) && cost.chunkRows > 0, name);
      }
      if (cost.chunkCells !== undefined) {
        assert.ok(Number.isInteger(cost.chunkCells) && cost.chunkCells > 0 && cost.chunkRows > 0, name);
      }
    }
    // Every format takes its rows a chunk at a time
    for (const { name } of DataExporter.getExportFormats()) {
      const cost = DataExporter.memoryCost(name);
      assert.ok(cost.chunkRows > 0, name);
    }
  });

  test("A name that isn't a format has no cost, not a function", () => {
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "nope", undefined]) {
      assert.strictEqual(DataExporter.memoryCost(name), null);
    }
    assert.strictEqual(DataExporter.memoryCost("excel").bytesPerTextChar, 21);
  });

  test("Booked heap is held until released, once", () => {
    const before = guard.bookedBytes();
    const release = guard.bookHeap(1000);
    assert.strictEqual(guard.bookedBytes(), before + 1000);
    release();
    release();
    assert.strictEqual(guard.bookedBytes(), before);
  });

  test("What is booked since a mark doesn't move when an earlier booking is let go", () => {
    const earlier = guard.bookHeap(500);
    const mark = guard.bookingMark();
    assert.strictEqual(guard.bookedSince(mark), 0);
    const later = guard.bookHeap(1000);
    assert.strictEqual(guard.bookedSince(mark), 1000);
    earlier();
    assert.strictEqual(guard.bookedSince(mark), 1000);
    later();
    later();
    assert.strictEqual(guard.bookedSince(mark), 0);
  });

  test("Work that doesn't fit in the budget left isn't booked", () => {
    const budget = { bytes: 1e9, factor: 0.8 };
    const before = guard.bookedBytes();
    const refused = guard.tryBookHeap(0.9e9, budget);
    assert.strictEqual(refused.release, undefined);
    assert.strictEqual(refused.leftBytes, 0.8e9 - before);
    assert.strictEqual(guard.bookedBytes(), before);

    const booked = guard.tryBookHeap(1000, budget);
    assert.strictEqual(guard.bookedBytes(), before + 1000);
    booked.release();
    assert.strictEqual(guard.bookedBytes(), before);
  });

  test("An export is priced by a chunk's cells and text, and what its reader holds", () => {
    const excel = DataExporter.memoryCost("excel");
    const fields = [
      { name: "id", symbols: 3, bytes: 12 },
      { name: "note", symbols: 3, bytes: 4006 },
    ];
    const heap = exportRun.exportHeapOf({ cost: excel, fields, rows: 3 });
    // Every row is one chunk, whose text the header puts at a third of the symbols' bytes a row
    assert.strictEqual(heap.chunkRows, 3);
    assert.strictEqual(heap.estimatedChars, Math.ceil(3 * (12 / 3 + 4006 / 3)));
    // A chunk costs its cells and text, as the row objects hold them and the exporter
    // builds from them, and more text costs more
    const cells = 3 * 2;
    assert.ok(heap.chunkBytes(3, 4000) >= cells * excel.bytesPerCell + 4000 * excel.bytesPerTextChar);
    assert.ok(heap.chunkBytes(3, 8000) > heap.chunkBytes(3, 4000));
    // The reader holds no more than every distinct value decoded
    assert.ok(heap.fixedBytes > 0 && heap.fixedBytes < 64 * 1024);
    // A large file's reader is held to what its open file may hold
    const big = exportRun.exportHeapOf({ cost: excel, fields: [{ name: "id", symbols: 1e8, bytes: 9e8 }], rows: 1e8 });
    assert.ok(big.fixedBytes <= 640 * 2 ** 20, `${big.fixedBytes}`);
    assert.strictEqual(big.chunkRows, guard.rowsPerChunk(excel, 1));
  });

  test("A chunk of a QVD with many fields has fewer rows", () => {
    const yamlCost = DataExporter.memoryCost("yaml");
    assert.strictEqual(guard.rowsPerChunk(yamlCost, 2), yamlCost.chunkRows);
    assert.strictEqual(guard.rowsPerChunk(yamlCost, 20), yamlCost.chunkRows);
    assert.strictEqual(guard.rowsPerChunk(yamlCost, 300), Math.floor(yamlCost.chunkCells / 300));
    assert.strictEqual(guard.rowsPerChunk(yamlCost, 10 * yamlCost.chunkCells), 1);
    // Without chunkCells a chunk is chunkRows, whatever the fields
    const csv = DataExporter.memoryCost("csv");
    assert.strictEqual(guard.rowsPerChunk(csv, 300), csv.chunkRows);
    // And an export is priced by its chunk
    const fields = Array.from({ length: 300 }, (_, i) => ({ name: `f${i}`, symbols: 1, bytes: 2 }));
    assert.strictEqual(exportRun.exportHeapOf({ cost: yamlCost, fields, rows: 1e6 }).chunkRows, Math.floor(yamlCost.chunkCells / 300));
  });

  test("An export that holds some columns' distinct values is priced for them and their text, as the QVD has them", async () => {
    const arrowCost = DataExporter.memoryCost("arrow");
    const { bytesPerDistinctText, bytesPerSymbolByte } = arrowCost;
    // code has two distinct texts and note five. blank's numbers with blank text, and
    // at's timestamps, Arrow writes as they are, not as text
    const rows = Array.from({ length: 5 }, (_, i) => ({
      id: i,
      code: `c${i % 2}`,
      note: `n${i}`,
      blank: i % 2 ? "" : i,
      at: new Date(i),
    }));
    const types = await arraySource(rows).columnTypes();
    assert.deepStrictEqual(arrowCost.dictionaryColumns(types, Object.keys(rows[0])), ["code", "note"]);
    // Objects, as JSON, and numbers next to booleans are text to Arrow too
    const mixed = [{ object: { a: 1 }, mixed: 1 }, { object: null, mixed: true }];
    assert.deepStrictEqual(arrowCost.dictionaryColumns(await arraySource(mixed).columnTypes(), ["object", "mixed"]), [
      "object",
      "mixed",
    ]);

    const fields = [
      { name: "id", symbols: 5, bytes: 25 },
      { name: "code", symbols: 2, bytes: 8 },
      { name: "note", symbols: 5, bytes: 20 },
      { name: "blank", symbols: 4, bytes: 20 },
      { name: "at", symbols: 5, bytes: 45 },
    ];
    const without = exportRun.exportHeapOf({ cost: arrowCost, fields, rows: 5 });
    const priced = exportRun.exportHeapOf({ cost: arrowCost, fields, rows: 5, dictionaryKeys: ["code", "note"] });
    assert.strictEqual(priced.fixedBytes - without.fixedBytes, (2 + 5) * bytesPerDistinctText + (8 + 20) * bytesPerSymbolByte);
    // A row limit counts at most one a row exported
    const limited = exportRun.exportHeapOf({ cost: arrowCost, fields, rows: 3, dictionaryKeys: ["code", "note"] });
    const limitedWithout = exportRun.exportHeapOf({ cost: arrowCost, fields, rows: 3 });
    assert.strictEqual(limited.fixedBytes - limitedWithout.fixedBytes, (2 + 3) * bytesPerDistinctText + (8 + 20) * bytesPerSymbolByte);
    // Parquet is priced for its footer, a column chunk of each row group
    const parquetCost = DataExporter.memoryCost("parquet");
    const one = exportRun.exportHeapOf({ cost: parquetCost, fields, rows: parquetCost.rowGroupRows });
    const two = exportRun.exportHeapOf({ cost: parquetCost, fields, rows: parquetCost.rowGroupRows + 1 });
    const { BYTES_PER_COLUMN_CHUNK } = await import("../src/exporters/parquetExporter.mjs");
    assert.ok(two.fixedBytes - one.fixedBytes >= fields.length * BYTES_PER_COLUMN_CHUNK);
  });

  test("An export's passes are priced outside the heap, against the computer's memory", () => {
    // A byte a distinct value of each field, for the census and for the reader
    assert.strictEqual(exportRun.exportOutsideBytesOf([{ symbols: 10 }, { symbols: 5 }]), 30);
    // What is left for it is the computer's memory, less what the extension host uses
    const left = guard.memoryLeftOutsideHeap();
    assert.ok(left > 0 && left < os.totalmem());
    const message = guard.describeExportRefusal("SQLite", 10, 2 ** 30, 2 ** 20, { onComputer: true });
    assert.ok(message.endsWith("needs about 1.0 GiB of memory, and about 1 MiB is left on this computer."));
  });

  test("A chunk size that isn't a whole number of 1 or more is refused", () => {
    const json = DataExporter.memoryCost("json");
    assert.strictEqual(guard.rowsPerChunk(json, 20, 3), 3);
    for (const chunkRows of [0, -1, 2.5, NaN, Infinity, "3", null]) {
      assert.throws(() => guard.rowsPerChunk(json, 20, chunkRows), RangeError, String(chunkRows));
    }
  });

  test("Scanning column types lets the event loop run as it looks at the rows", async () => {
    const { scanColumnTypes } = await import("../src/exporters/columnTypes.mjs");
    const rows = Array.from({ length: 300000 }, (_, i) => ({ a: i, b: "x", c: "", d: i % 2 === 0 }));
    let ran = false;
    setImmediate(() => {
      ran = true;
    });
    const scanned = scanColumnTypes(rows, ["a", "b", "c", "d"]);
    assert.strictEqual(ran, false);
    const types = await scanned;
    assert.strictEqual(ran, true);
    assert.strictEqual(types.a.allIntegers, true);
    assert.strictEqual(types.c.hasString, true);
    assert.strictEqual(types.d.hasBoolean, true);
  });

  test("Scanning column types records each date column's earliest time and whether one has milliseconds", async () => {
    const { scanColumnTypes } = await import("../src/exporters/columnTypes.mjs");
    const rows = [
      { a: new Date(Date.UTC(2016, 2, 1)), b: new Date(Date.UTC(1899, 11, 31)), c: 1 },
      { a: new Date(Date.UTC(2016, 2, 1, 0, 0, 0, 250)), b: new Date(Date.UTC(2020, 0, 1)), c: 2 },
    ];
    const types = await scanColumnTypes(rows, ["a", "b", "c"]);
    assert.deepStrictEqual(
      ["a", "b", "c"].map((key) => [types[key].earliestTime, types[key].hasMilliseconds]),
      [
        [Date.UTC(2016, 2, 1), true],
        [Date.UTC(1899, 11, 31), false],
        [Infinity, false],
      ]
    );
  });

  test("Writing chunks refuses a chunk size that would never end or would cut rows", async () => {
    const { writeChunks } = await import("../src/exporters/atomicWrite.mjs");
    const written = [];
    const file = { writeFile: async (text) => written.push(text) };
    const source = arraySource([1, 2, 3, 4, 5].map((n) => ({ n })));
    await writeChunks(file, source, 2, (rows, start) => `${start}-${start + rows.length}`);
    assert.deepStrictEqual(written, ["0-2", "2-4", "4-5"]);
    for (const chunkRows of [0, -1, 2.5, NaN]) {
      await assert.rejects(writeChunks(file, source, chunkRows, () => ""), RangeError, String(chunkRows));
    }
    assert.strictEqual(written.length, 3);
  });

  test("A refused export says what it needs and what is left", () => {
    const message = guard.describeExportRefusal("SQLite", 300000, 6.5 * 2 ** 30, 380 * 2 ** 20);
    assert.strictEqual(
      message,
      `Exporting ${(300000).toLocaleString()} rows to SQLite needs about 6.5 GiB of memory, and about 380 MiB ` +
        "is left in what VS Code gives its extensions."
    );
  });

  test("Profile says what didn't fit, and offers no rows", () => {
    const refusal = { rows: 1975108, totalRows: 1975108, fitRows: 800000, forCaller: false };
    assert.ok(profileReadFailure({ error: "x", refusal }).startsWith("Failed to read QVD: Reading all"));
    assert.ok(!profileReadFailure({ error: "x", refusal }).includes("would fit"));
  });

  test("A refused read of every row says how many rows would fit", () => {
    const { error: message } = failedRead(
      memoryRefusal({ totalRows: 1975108, maxRows: 1975108, recommendedMaxRows: 836950 })
    );
    assert.ok(message.startsWith(`Reading all ${(1975108).toLocaleString()} rows`));
    assert.ok(message.includes(`About ${(836950).toLocaleString()} rows would fit.`));
    assert.ok(!message.includes("max-old-space-size"));
  });

  test("A refused window names the rows asked for", () => {
    const { error: message } = failedRead(
      memoryRefusal({ totalRows: 30000000, maxRows: 100000, recommendedMaxRows: 20000 })
    );
    assert.ok(message.startsWith(`Reading ${(100000).toLocaleString()} of this QVD's`));
  });

  test("When no row count fits, none is offered", () => {
    const { error: message } = failedRead(
      memoryRefusal({ totalRows: 30000000, maxRows: 5000, recommendedMaxRows: 0 })
    );
    assert.ok(message.includes("It doesn't fit in the memory that is left."));
    assert.ok(!message.includes("would fit"));
  });

  test("Other errors aren't memory refusals", () => {
    assert.strictEqual(guard.memoryRefusalOf(new Error("ENOENT")), null);
    const option = Object.assign(new Error("maxRows must be a non-negative integer"), {
      name: "QvdValidationError",
      context: { reason: "option" },
    });
    assert.strictEqual(guard.memoryRefusalOf(option), null);
    assert.strictEqual(guard.memoryRefusalOf(undefined), null);
  });

  test("A file's row count comes from its header", async () => {
    assert.strictEqual(await new QvdReader().rowCount(sets), 11673);
    await assert.rejects(new QvdReader().rowCount(path.join(root, "test-data", "missing.qvd")));
  });

  test("A page doesn't wait for the large lane, and a sort does", async () => {
    const pager = await openPager(sets);
    const lane = holdLane(readLanes.large);
    let sorted;
    try {
      assert.strictEqual((await pager.page({ offset: 0, limit: 10 })).rows.length, 10);
      sorted = pager.page({ offset: 0, limit: 10, sort: { fieldIndex: 2, descending: true } });
      assert.strictEqual(await settledWithin(sorted, 300), "waiting");
    } finally {
      lane.free();
    }
    try {
      assert.strictEqual((await sorted).rows[0][2], 2017);
    } finally {
      await pager.close();
    }
    await lane.done;
  });

  test("A page waiting for its lane is given up at once", async () => {
    const pager = await openPager(colors);
    const lane = holdLane(readLanes.small);
    try {
      const controller = new AbortController();
      const page = pager.page({ offset: 0, limit: 10, signal: controller.signal });
      assert.strictEqual(readLanes.small.size, 2);
      controller.abort();
      await assert.rejects(page, { name: "AbortError" });
      // Given up while it waited, it leaves the lane at once
      assert.strictEqual(readLanes.small.size, 1);
    } finally {
      lane.free();
      await pager.close();
    }
    await lane.done;
  });
});
