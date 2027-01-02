const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const avro = require("avsc");
const esbuild = require("esbuild");
const ExcelJS = require("exceljs");
const Papa = require("papaparse");
const { DatabaseSync } = require("node:sqlite");
const zlib = require("node:zlib");
const yaml = require("js-yaml");
// ExcelJS's own parser, which treats line ends and references as XML 1.0 says, where
// xml-js's keeps a plain carriage return
const { SaxesParser } = require("saxes");
const xmljs = require("xml-js");
const { buildOptions } = require("../esbuild.js");
const { parquetAnnotations, parquetFooter, readParquet } = require("./parquetFile.js");
const { findDateColumns, readRows, toRowObjects } = require("./readRows");

// Import exporter modules
let arrow;
let arrowExporter;
let avroExporter;
let csvExporter;
let excelExporter;
let jsonExporter;
let parquetExporter;
let postgresExporter;
let qlikInlineExporter;
let sqliteExporter;
let atomicWrite;
let xmlExporter;
let yamlExporter;
let DataExporter;
let QvdDataFrame;
let QvdDual;
let dateToQlikSerial;
let qlikSerialToDate;
let CalendarDate;
let columnTypes;
let outputDir;

/**
 * Enough of the VS Code API for an export that asks only for where to save, with
 * every setting at its default
 * @param {string} filePath - What the save dialog answers
 * @returns {object} The API
 */
function saveDialogTo(filePath) {
  return {
    Uri: { file: (fsPath) => ({ fsPath }) },
    window: { showSaveDialog: async () => ({ fsPath: filePath }) },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
  };
}

/**
 * Enough of the VS Code API for an export that may ask for its timestamps' time zone
 * @param {string} filePath - What the save dialog answers
 * @param {function(Array, object): *} pick - Answers a QuickPick, given its items and options
 * @param {string} [timeZone] - What the exportTimeZone setting holds; every other
 *   setting is at its default
 * @returns {{vscode: object, picks: Array<{items: Array, options: object}>}} The API,
 *   and the QuickPicks it showed
 */
function zoneDialogsTo(filePath, pick, timeZone = "") {
  const picks = [];
  const vscode = {
    Uri: { file: (fsPath) => ({ fsPath }) },
    window: {
      showSaveDialog: async () => ({ fsPath: filePath }),
      showQuickPick: async (items, options) => {
        picks.push({ items, options });
        return pick(items, options);
      },
    },
    workspace: {
      getConfiguration: () => ({ get: (key, fallback) => (key === "exportTimeZone" ? timeZone : fallback) }),
    },
  };
  return { vscode, picks };
}

/**
 * Run a query on an exported SQLite database, opened to read only, and closed again so
 * that Windows lets the file be replaced or removed
 * @param {string} filePath - Database file path
 * @param {string} sql - The query
 * @returns {Array<Array>} The rows it gives, each an array of its values
 */
function querySqlite(filePath, sql) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const statement = db.prepare(sql);
    statement.setReturnArrays(true);
    return statement.all();
  } finally {
    db.close();
  }
}

/**
 * The rows of a PostgreSQL export's first INSERT, as the script has them
 * @param {string} filePath - Script file path
 * @returns {Array<string>} Such as "  ('2016-03-13', '2016-03-13 01:45:00-06'),"
 */
function sqlValueLines(filePath) {
  const lines = fs.readFileSync(filePath, "utf8").split("\n");
  const start = lines.indexOf("VALUES") + 1;
  const end = lines.findIndex((line, index) => index >= start && !line.startsWith("  ("));
  return lines.slice(start, end);
}

/**
 * Build rows with integer, decimal, string, boolean, null and date values
 * @param {number} count - Number of rows
 * @returns {Array<Object>} Array of row objects
 */
function makeRows(count) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      id: i,
      price: i + 0.25,
      name: `Item ${i}`,
      active: i % 2 === 0,
      note: i % 3 === 0 ? null : `Note ${i}`,
      created: new Date(Date.UTC(2024, 0, 1) + i * 60000),
    });
  }
  return rows;
}

/**
 * Build two rows with the field names and values that CSV has to quote or escape:
 * spaces and % in names, a comma, quotes, a line break and non-ASCII text in a value,
 * and a number, a boolean, a null and a date
 * @returns {Array<Object>} Array of row objects
 */
function makeAwkwardRows() {
  return [
    {
      "Order Date": new Date(Date.UTC(2024, 0, 2)),
      "%CustomerKey": 'Å, "quoted"\nvalue',
      Amount: 12.5,
      Active: true,
      Note: null,
    },
    {
      "Order Date": new Date(Date.UTC(2024, 0, 3)),
      "%CustomerKey": "Ölstuga",
      Amount: -3,
      Active: false,
      Note: "x",
    },
  ];
}

/**
 * Build rows with blank text next to integers, next to booleans, among text, and on its own
 * @returns {Array<Object>} Array of row objects
 */
function makeBlankRows() {
  return [
    { parent_id: 3, flag: true, code: "a", note: "" },
    { parent_id: "", flag: " ", code: "", note: " " },
    { parent_id: " \t", flag: false, code: "c", note: null },
  ];
}

/**
 * Build rows with an integer column, and a column of integers a double holds but a
 * 64-bit integer column might not: 2^53, the first a double can't tell from the next,
 * and 10^19, which is past 2^63
 * @returns {Array<Object>} Array of row objects
 */
function makeBigIntegerRows() {
  return [
    { id: 1, big: 2 ** 53 },
    { id: 2, big: 1e19 },
  ];
}

// makeBlankRows() as a typed format should store it: the blanks next to integers and
// booleans as nulls, and the others as the text they are
const BLANK_ROWS_STORED = [
  { parent_id: 3, flag: true, code: "a", note: "" },
  { parent_id: null, flag: null, code: "", note: " " },
  { parent_id: null, flag: false, code: "c", note: null },
];

/**
 * Decode an Avro object container file held in memory
 * @param {Buffer} bytes - File contents
 * @returns {Promise<{header: boolean, schema: Object, fileSchema: Object, records: Array<Object>}>}
 *   Whether the file had a header, its schema as avsc reads it, its schema as the file
 *   stores it, logical types included, and its records
 */
function decodeAvro(bytes) {
  return new Promise((resolve, reject) => {
    let header = false;
    let schema;
    let fileSchema;
    const records = [];
    const decoder = new avro.streams.BlockDecoder();
    decoder.on("metadata", (type, codec, fileHeader) => {
      header = true;
      schema = type.schema();
      fileSchema = JSON.parse(fileHeader.meta["avro.schema"].toString());
    });
    decoder.on("data", (record) => records.push(record));
    decoder.on("error", reject);
    decoder.on("end", () => resolve({ header, schema, fileSchema, records }));
    decoder.end(bytes);
  });
}

/**
 * Build rows with a column of dates without a time, from before 1900 on, and one of timestamps
 * @returns {Array<Object>} Array of row objects
 */
function makeDateRows() {
  return [
    { day: new CalendarDate(Date.UTC(1756, 0, 1)), at: new Date(Date.UTC(2016, 0, 13, 6, 15)) },
    // Midnight, in a column whose other values have a time
    { day: new CalendarDate(Date.UTC(2016, 0, 14)), at: new Date(Date.UTC(2016, 0, 14)) },
  ];
}

/**
 * A cell's value as Excel shows it. An Excel export writes text as inline strings,
 * which ExcelJS reads back as rich text
 * @param {object} cell - An ExcelJS cell
 * @returns {*} The value, with text as a string
 */
function excelValue(cell) {
  const value = cell.value;
  return value?.richText ? value.richText.map((run) => run.text).join("") : value;
}

/**
 * The XML of an Excel file's first sheet as it was written, which ExcelJS gives decoded
 * @param {string} filePath - File path
 * @returns {string} The XML
 */
function sheetXml(filePath) {
  const zip = fs.readFileSync(filePath);
  // The entry's name follows the 30 bytes of its header, and its data the name and extra field
  const name = zip.indexOf("xl/worksheets/sheet1.xml");
  const header = name - 30;
  const data = name + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
  return zlib.inflateRawSync(zip.subarray(data)).toString("utf8");
}

/**
 * Read back what an Excel export holds: each sheet's name and size, its columns'
 * widths, and each cell's value, number format, boldness and fill
 * @param {string} filePath - File path
 * @returns {Promise<Array<Object>>} The sheets
 */
async function readExcel(filePath) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheets = [];
  workbook.eachSheet((sheet) => {
    const rows = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const cells = [];
      row.eachCell({ includeEmpty: true }, (cell) => {
        cells.push([excelValue(cell), cell.numFmt ?? null, cell.font?.bold ?? null, cell.fill?.fgColor?.argb ?? null]);
      });
      rows.push(cells);
    });
    const widths = Array.from({ length: sheet.columnCount }, (_, i) => sheet.getColumn(i + 1).width);
    sheets.push({ name: sheet.name, rowCount: sheet.rowCount, widths, rows });
  });
  return sheets;
}

/**
 * Read an Arrow file's schema and rows
 * @param {string} filePath - File path
 * @returns {{schema: Object<string, string>, rows: Array<Object>}} Each column's type, and the rows
 */
function readArrow(filePath) {
  const table = arrow.tableFromIPC(fs.readFileSync(filePath));
  return {
    schema: Object.fromEntries(table.schema.fields.map((field) => [field.name, String(field.type)])),
    rows: table.toArray().map((row) => ({ ...row.toJSON() })),
  };
}

/**
 * Export rows to CSV in the output directory and read the file back
 * @param {Array<Object>} rows - Array of row objects
 * @param {string} name - File name in the output directory
 * @param {object} [options] - CSV options
 * @returns {Promise<string>} The file's text
 */
async function exportCsvText(rows, name, options) {
  const filePath = path.join(outputDir, name);
  await csvExporter.exportToCSV(rows, filePath, options);
  return fs.readFileSync(filePath, "utf8");
}

/**
 * Export rows with an exporter in the output directory and read the file back
 * @param {function(Array<Object>, string, object=): Promise<*>} exporter - The export function
 * @param {Array<Object>} rows - Array of row objects
 * @param {string} name - File name in the output directory
 * @param {object} [options] - The exporter's options
 * @returns {Promise<string>} The file's text
 */
async function exportText(exporter, rows, name, options) {
  const filePath = path.join(outputDir, name);
  await exporter(rows, filePath, options);
  return fs.readFileSync(filePath, "utf8");
}

/**
 * A text export with the time it was made blanked out, which differs between runs
 * @param {string} text - The file's text
 * @returns {string} The text
 */
function withoutTimestamp(text) {
  return text.replace(/Generated: \S+/g, "Generated: -").replace(/"generated": "[^"]*"/g, '"generated": "-"');
}

// What a Qlik script sets Verbatim to 1 with before its INLINE table, so that Qlik keeps
// the blanks at either end of a quoted field, and puts it back with after it (#253)
const VERBATIM_ON = [
  "// Verbatim keeps the blanks at either end of the values below. It is put back after them",
  "LET vCtrlQVerbatim = Verbatim;",
  "SET Verbatim = 1;",
];
const VERBATIM_BACK = ["LET Verbatim = vCtrlQVerbatim;", "LET vCtrlQVerbatim = Null();"];

/**
 * Build rows of values that text formats write in a way of their own: text that YAML
 * writes as a block ending in an empty line, which ends its document with "...", line
 * and paragraph separators, markup, an emoji, and a value that looks like a number
 * @param {number} count - Number of rows
 * @returns {Array<Object>} Array of row objects
 */
function makeTextEdgeRows(count) {
  const texts = ["a & b <c>", "line\u2028separator", "😀 ok", "8E5597", "  spaced  ", "", "two\nlines"];
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    text: texts[i % texts.length],
    none: null,
    // Last in the row, so that a chunk's document ends with it
    para: `para ${i}\n\n`,
  }));
}

/**
 * Count the rows in the data table of an exported SQLite database
 * @param {string} filePath - Database file path
 * @returns {number} Number of rows
 */
function countSqliteRows(filePath) {
  return querySqlite(filePath, "SELECT COUNT(*) FROM data")[0][0];
}

/**
 * Bundle the SQLite exporter with esbuild.js's options, into a folder of its own
 * with no node_modules above it, as in the installed extension
 * @param {string} name - Folder name in the output directory
 * @returns {Promise<{exportToSQLite: Function}>} The bundled exporter
 */
async function bundleSqliteExporter(name) {
  const outfile = path.join(outputDir, name, "dist", "sqliteExporter.js");
  await esbuild.build({
    ...buildOptions,
    entryPoints: [
      path.join(__dirname, "..", "src", "exporters", "sqliteExporter.mjs"),
    ],
    outfile,
    sourcemap: false,
    logLevel: "silent",
  });
  return { exportToSQLite: require(outfile).exportToSQLite };
}

suite("Exporter Test Suite", () => {
  // Load the modules and create an output directory before running tests
  suiteSetup(async () => {
    // Import the ESM modules
    arrow = await import("apache-arrow");
    arrowExporter = await import("../src/exporters/arrowExporter.mjs");
    avroExporter = await import("../src/exporters/avroExporter.mjs");
    csvExporter = await import("../src/exporters/csvExporter.mjs");
    excelExporter = await import("../src/exporters/excelExporter.mjs");
    jsonExporter = await import("../src/exporters/jsonExporter.mjs");
    parquetExporter = await import("../src/exporters/parquetExporter.mjs");
    columnTypes = await import("../src/exporters/columnTypes.mjs");
    postgresExporter = await import("../src/exporters/postgresExporter.mjs");
    qlikInlineExporter = await import("../src/exporters/qlikInlineExporter.mjs");
    sqliteExporter = await import("../src/exporters/sqliteExporter.mjs");
    atomicWrite = await import("../src/exporters/atomicWrite.mjs");
    xmlExporter = await import("../src/exporters/xmlExporter.mjs");
    yamlExporter = await import("../src/exporters/yamlExporter.mjs");
    ({ default: DataExporter } = await import("../src/exporters/index.mjs"));
    ({ QvdDataFrame, QvdDual, dateToQlikSerial, qlikSerialToDate } = await import("qvdjs"));
    ({ CalendarDate } = await import("../src/cellValue.mjs"));
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-export-"));
  });

  suiteTeardown(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  test("An export its reserve refuses writes nothing", async () => {
    const filePath = path.join(outputDir, "refused.csv");
    let reserved;
    await assert.rejects(
      DataExporter.exportData(makeRows(10), "csv", "refused", saveDialogTo(filePath), outputDir, 0, ["id"], {
        reserve: (rows, limit) => {
          reserved = { rows: rows.length, limit };
          throw new Error("Exporting 10 rows to CSV needs about 1 MiB of memory");
        },
      }),
      /needs about 1 MiB/
    );
    // Asked once the dialog was answered, for every row
    assert.deepStrictEqual(reserved, { rows: 10, limit: 0 });
    assert.ok(!fs.existsSync(filePath));
  });

  test("An export's reservation is released once it is written", async () => {
    const filePath = path.join(outputDir, "reserved.csv");
    let released = 0;
    const saved = await DataExporter.exportData(makeRows(10), "csv", "reserved", saveDialogTo(filePath), outputDir, 0, ["name", "id"], {
      reserve: () => () => released++,
    });
    assert.strictEqual(saved, filePath);
    // The fields reach the CSV exporter, in their order, as the header row
    assert.strictEqual(fs.readFileSync(filePath, "utf8").split("\n")[0], '"name","id"');
    assert.strictEqual(released, 1);
  });

  test("An export waits for a reserve that answers later", async () => {
    const filePath = path.join(outputDir, "reserved-later.csv");
    const events = [];
    await DataExporter.exportData(makeRows(10), "csv", "later", saveDialogTo(filePath), outputDir, 0, ["id"], {
      reserve: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        events.push(fs.existsSync(filePath) ? "written" : "reserved");
        return () => events.push("released");
      },
    });
    assert.deepStrictEqual(events, ["reserved", "released"]);
    assert.ok(fs.existsSync(filePath));
  });

  test("Arrow export - blank text next to numbers or booleans is null, and text elsewhere", async () => {
    const filePath = path.join(outputDir, "blanks.arrow");

    await arrowExporter.exportToArrow(makeBlankRows(), filePath);
    const { schema, rows } = readArrow(filePath);

    assert.deepStrictEqual(schema, {
      parent_id: "Float64",
      flag: "Bool",
      code: "Dictionary<Int32, Utf8>",
      note: "Dictionary<Int32, Utf8>",
    });
    assert.deepStrictEqual(rows, BLANK_ROWS_STORED);
  });

  test("Arrow export - writing in batches gives the same table as in one go", async () => {
    for (const [name, rows] of [
      ["rows", makeRows(25)],
      ["dates", makeDateRows()],
      ["blanks", makeBlankRows()],
      ["big", makeBigIntegerRows()],
      ["awkward", makeAwkwardRows()],
    ]) {
      for (const timeZone of [null, "America/Chicago"]) {
        const label = `${name}, ${timeZone ?? "no time zone"}`;
        const batches = path.join(outputDir, `batches-${name}.arrow`);
        const oneBatch = path.join(outputDir, `one-batch-${name}.arrow`);
        const shifts = await arrowExporter.exportToArrow(rows, batches, { timeZone, chunkRows: 2 });

        assert.deepStrictEqual(
          shifts,
          await arrowExporter.exportToArrow(rows, oneBatch, { timeZone, chunkRows: rows.length }),
          label
        );
        assert.deepStrictEqual(readArrow(batches), readArrow(oneBatch), label);
        assert.strictEqual(arrow.tableFromIPC(fs.readFileSync(batches)).batches.length, Math.ceil(rows.length / 2), label);
      }
    }
  });

  test("Arrow export - every field is typed and nullable as when Arrow built the table at once", async () => {
    const filePath = path.join(outputDir, "fields.arrow");

    await arrowExporter.exportToArrow(makeRows(5), filePath, { chunkRows: 2 });
    const { schema } = arrow.tableFromIPC(fs.readFileSync(filePath));

    // Nullable whether a column has a null or not, as a table made of vectors makes them
    assert.deepStrictEqual(
      schema.fields.map((field) => [field.name, String(field.type), field.nullable]),
      [
        ["id", "Float64", true],
        ["price", "Float64", true],
        ["name", "Dictionary<Int32, Utf8>", true],
        ["active", "Bool", true],
        ["note", "Dictionary<Int32, Utf8>", true],
        ["created", "Timestamp<MILLISECOND>", true],
      ]
    );
  });

  test("Arrow export - a text column's dictionary is written once and whole, for every batch", async () => {
    const filePath = path.join(outputDir, "dictionaries.arrow");
    const rows = makeRows(25);

    await arrowExporter.exportToArrow(rows, filePath, { chunkRows: 2 });
    const bytes = fs.readFileSync(filePath);
    const reader = arrow.RecordBatchReader.from(bytes);
    reader.open();

    // One dictionary for each text column, name and note: a dictionary that grew from
    // batch to batch would add a delta of it for each batch, which polars can't read
    assert.strictEqual(reader.footer.numDictionaries, 2);
    assert.strictEqual(reader.footer.numRecordBatches, 13);
    for (const batch of arrow.tableFromIPC(bytes).batches) {
      assert.strictEqual(batch.getChild("name").data[0].dictionary.length, rows.length);
    }
  });

  test("Arrow export - a QVD with many fields is written in smaller batches, the same table", async () => {
    const fields = Array.from({ length: 300 }, (_, i) => `field${i}`);
    const rows = Array.from({ length: 1500 }, (_, i) =>
      Object.fromEntries(fields.map((field, j) => [field, j % 2 ? `${field} ${i % 7}` : i * j]))
    );
    const wide = path.join(outputDir, "wide.arrow");
    const oneBatch = path.join(outputDir, "wide-one-batch.arrow");

    await arrowExporter.exportToArrow(rows, wide);
    await arrowExporter.exportToArrow(rows, oneBatch, { chunkRows: rows.length });

    // 200,000 cells a batch: 666 rows of 300 fields, not 10,000
    const batchRows = Math.floor(arrowExporter.memoryCost.chunkCells / fields.length);
    assert.deepStrictEqual(
      arrow.tableFromIPC(fs.readFileSync(wide)).batches.map((batch) => batch.numRows),
      [batchRows, batchRows, rows.length - 2 * batchRows]
    );
    assert.deepStrictEqual(readArrow(wide), readArrow(oneBatch));
  });

  test("Arrow export - a batch size it can't use fails before writing", async () => {
    const filePath = path.join(outputDir, "bad-sizes.arrow");
    fs.writeFileSync(filePath, "previous export");
    for (const [rows, chunkRows] of [[makeRows(5), 0], [makeRows(5), -1], [makeRows(5), 2.5], [makeRows(5), NaN], [[], 0]]) {
      await assert.rejects(
        arrowExporter.exportToArrow(rows, filePath, { chunkRows }),
        /^Error: Arrow export failed: chunkRows must be a whole number of 1 or more/,
        `${rows.length} rows, ${chunkRows}`
      );
    }
    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export");
  });

  test("Arrow export - making the dictionaries lets the event loop run", async () => {
    const count = 250000;
    const perYield = arrowExporter.DICTIONARY_CELLS_PER_YIELD;
    const filePath = path.join(outputDir, "dictionary-turns.arrow");
    // The turn of the event loop each read of a row's text is in
    let turn = 0;
    let ticking = true;
    const tick = () => {
      turn++;
      if (ticking) {
        setImmediate(tick);
      }
    };
    setImmediate(tick);
    const readTurns = [];
    const rows = Array.from({ length: count }, (_, i) =>
      Object.defineProperty({}, "note", {
        enumerable: true,
        get() {
          readTurns.push(turn);
          return `note ${i}`;
        },
      })
    );
    // The turn each of the dictionary vector's values is sized in, then written in
    const sizedTurns = [];
    const writtenTurns = [];
    const { byteLength } = Buffer;
    const { write } = Buffer.prototype;
    Buffer.byteLength = function (value, ...rest) {
      if (typeof value === "string" && value.startsWith("note ")) {
        sizedTurns.push(turn);
      }
      return byteLength.call(this, value, ...rest);
    };
    Buffer.prototype.write = function (value, ...rest) {
      if (typeof value === "string" && value.startsWith("note ")) {
        writtenTurns.push(turn);
      }
      return write.call(this, value, ...rest);
    };
    try {
      await arrowExporter.exportToArrow(rows, filePath);
    } finally {
      ticking = false;
      Buffer.byteLength = byteLength;
      Buffer.prototype.write = write;
    }

    // The type scan reads every row, then the dictionary, then the batches
    assert.strictEqual(readTurns.length, 3 * count);
    const readsPerTurn = (turns) => {
      const reads = [];
      for (let i = 0; i < turns.length; i++) {
        if (i === 0 || turns[i] !== turns[i - 1]) {
          reads.push(0);
        }
        reads[reads.length - 1]++;
      }
      return reads;
    };
    // The dictionary's pass reads a batch's rows a turn
    const batch = arrowExporter.CHUNK_ROWS;
    assert.deepStrictEqual(
      readsPerTurn(readTurns.slice(count, 2 * count)),
      Array.from({ length: count / batch }, () => batch)
    );
    // Its vector looks at each of its values twice, a slice a turn
    const slices = [perYield, perYield, count - 2 * perYield];
    assert.deepStrictEqual(readsPerTurn(sizedTurns), slices);
    assert.deepStrictEqual(readsPerTurn(writtenTurns), slices);
    const { rows: written } = readArrow(filePath);
    assert.deepStrictEqual([written.length, written[0], written.at(-1)], [count, { note: "note 0" }, { note: `note ${count - 1}` }]);
  });

  test("Arrow export - rows with no columns give a file with no fields and no rows", async () => {
    const filePath = path.join(outputDir, "empty.arrow");

    await arrowExporter.exportToArrow([], filePath);
    const { schema, rows } = readArrow(filePath);

    // No made-up column: a QVD with no rows keeps its own fields (#161)
    assert.deepStrictEqual(schema, {});
    assert.deepStrictEqual(rows, []);
  });

  test("Arrow export - a failed export leaves the file it would replace as it was", async () => {
    const filePath = path.join(outputDir, "keep.arrow");
    fs.writeFileSync(filePath, "previous export");
    // A value that reads for the type scan and the dictionary, and fails in the second
    // batch, once the first is in the file
    let reads = 0;
    const failing = Object.defineProperty({}, "a", {
      enumerable: true,
      get() {
        reads++;
        if (reads > 2) {
          throw new Error("value can't be read");
        }
        return "x";
      },
    });

    await assert.rejects(
      arrowExporter.exportToArrow([{ a: "first" }, failing], filePath, { chunkRows: 1 }),
      (error) => {
        assert.strictEqual(error.message, "Arrow export failed: value can't be read");
        assert.strictEqual(error.cause.message, "value can't be read");
        return true;
      }
    );

    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export");
    assert.deepStrictEqual(
      fs.readdirSync(outputDir).filter((name) => name.endsWith(".tmp")),
      [],
      "The temporary file should be removed"
    );
  });

  test("Arrow export - a value that changes after its dictionary is made fails the export", async () => {
    const filePath = path.join(outputDir, "changed.arrow");
    // Read by the type scan and the dictionary as one value, and by its batch as another
    let reads = 0;
    const changing = Object.defineProperty({}, "a", {
      enumerable: true,
      get: () => (++reads > 2 ? "changed" : "x"),
    });

    await assert.rejects(
      arrowExporter.exportToArrow([{ a: "first" }, changing], filePath),
      /^Error: Arrow export failed: row 2's "a" changed during the export$/
    );
    assert.strictEqual(fs.existsSync(filePath), false);
  });

  test("Avro export - file is complete when the export resolves", async () => {
    // Enough rows for the file to span several 64 KB blocks
    const rows = makeRows(20000);
    const filePath = path.join(outputDir, "rows.avro");

    await avroExporter.exportToAvro(rows, filePath);
    // Read synchronously, so this is the file as it was when the export resolved
    const { header, records } = await decodeAvro(fs.readFileSync(filePath));

    assert.ok(header, "File should start with an Avro header");
    // The decoder silently drops a truncated last block, so count the records
    assert.strictEqual(records.length, rows.length, "Every row should be in the file");
    const last = rows[rows.length - 1];
    assert.deepStrictEqual(
      { ...records[records.length - 1] },
      { ...last, created: last.created.getTime() },
      "Last row should round-trip, with dates as timestamps"
    );
  });

  test("Avro export - empty data gives a valid file", async () => {
    const filePath = path.join(outputDir, "empty.avro");

    await avroExporter.exportToAvro([], filePath);
    const { header, records } = await decodeAvro(fs.readFileSync(filePath));

    assert.ok(header, "File should have an Avro header");
    assert.strictEqual(records.length, 0, "File should have no records");
  });

  test("Avro export - columns come from the first row", async () => {
    // A later row may lack a column, or have one the first row does not
    const rows = [{ a: 1, b: "x" }, { a: 2 }, { a: 3, b: "z", c: true }];
    const filePath = path.join(outputDir, "uneven.avro");

    await avroExporter.exportToAvro(rows, filePath);
    const { records } = await decodeAvro(fs.readFileSync(filePath));

    assert.deepStrictEqual(
      records.map((record) => ({ ...record })),
      [
        { a: 1, b: "x" },
        { a: 2, b: null },
        { a: 3, b: "z" },
      ],
      "Missing values should be null, and extra columns left out"
    );
  });

  test("Avro export - blank text next to numbers or booleans is null, and text elsewhere", async () => {
    const filePath = path.join(outputDir, "blanks.avro");

    await avroExporter.exportToAvro(makeBlankRows(), filePath);
    const { schema, records } = await decodeAvro(fs.readFileSync(filePath));

    assert.deepStrictEqual(
      schema.fields.map((field) => [field.name, field.type]),
      [
        ["parent_id", ["null", "long"]],
        ["flag", ["null", "boolean"]],
        ["code", "string"],
        ["note", ["null", "string"]],
      ]
    );
    assert.deepStrictEqual(
      records.map((record) => ({ ...record })),
      BLANK_ROWS_STORED
    );
  });

  test("Avro export - integers beyond 2^53 go in a double column", async () => {
    const filePath = path.join(outputDir, "big.avro");

    await avroExporter.exportToAvro(makeBigIntegerRows(), filePath);
    const { schema, records } = await decodeAvro(fs.readFileSync(filePath));

    assert.deepStrictEqual(
      schema.fields.map((field) => [field.name, field.type]),
      [
        ["id", "long"],
        ["big", "double"],
      ]
    );
    assert.deepStrictEqual(
      records.map((record) => ({ ...record })),
      makeBigIntegerRows()
    );
  });

  test("CSV export - the file starts with the header row", async () => {
    const text = await exportCsvText(makeAwkwardRows(), "awkward.csv");

    // Written out by hand rather than by a CSV library, so a quoting mistake shared by
    // the writer and a reader can't hide. Every value is quoted, dates as ISO text,
    // nulls are empty, and quotes inside a value are doubled. No BOM, no trailing newline.
    assert.strictEqual(
      text,
      [
        '"Order Date","%CustomerKey","Amount","Active","Note"',
        '"2024-01-02T00:00:00.000Z","Å, ""quoted""\nvalue","12.5","true",',
        '"2024-01-03T00:00:00.000Z","Ölstuga","-3","false","x"',
      ].join("\n")
    );
  });

  test("CSV export - a reader takes the column names from the first line", async () => {
    const rows = makeAwkwardRows();
    const parsed = Papa.parse(await exportCsvText(rows, "header.csv"), { header: true });

    assert.deepStrictEqual(parsed.errors, []);
    assert.deepStrictEqual(parsed.meta.fields, Object.keys(rows[0]));
    assert.deepStrictEqual(
      parsed.data.map((row) => row["%CustomerKey"]),
      rows.map((row) => row["%CustomerKey"]),
      "Values with a comma, quotes and a line break should come back unchanged"
    );
  });

  test("CSV export - exporting the same rows twice gives the same file", async () => {
    const first = await exportCsvText(makeAwkwardRows(), "first.csv");
    // Let the clock move on, so a timestamp in the file would differ
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await exportCsvText(makeAwkwardRows(), "second.csv");

    assert.strictEqual(
      second,
      first,
      "Nothing that changes between runs, such as a timestamp, should be in the file"
    );
  });

  test("CSV export - columns follow the given fields, not the rows' keys", async () => {
    // JavaScript puts integer-like keys first, so Object.keys gives 2019, 2020, Name
    const rows = [
      { Name: "a", 2019: 1, 2020: 2 },
      { Name: "b", 2020: 4, Extra: "x" },
    ];

    assert.strictEqual(
      await exportCsvText(rows, "fields.csv", { fields: ["Name", "2019", "2020"] }),
      ['"Name","2019","2020"', '"a","1","2"', '"b",,"4"'].join("\n"),
      "A missing value should be empty, and a key that isn't a field left out"
    );
  });

  test("CSV export - without fields, columns are every row's keys", async () => {
    // A later row may have a column the first row does not
    const rows = [{ a: 1 }, { a: 2, b: "y" }];

    assert.strictEqual(
      await exportCsvText(rows, "keys.csv"),
      ['"a","b"', '"1",', '"2","y"'].join("\n")
    );
  });

  test("CSV export - with no rows, the header row is still written", async () => {
    assert.strictEqual(
      await exportCsvText([], "no-rows.csv", { fields: ["id", "name"] }),
      '"id","name"'
    );
    // With neither rows nor field names there is nothing to write
    assert.strictEqual(await exportCsvText([], "nothing.csv"), "");
  });

  test("CSV export - a QVD comes out as the CSV it was made from", async () => {
    const legoDir = path.join(__dirname, "..", "test-data", "lego");
    const result = await readRows(path.join(legoDir, "colors.qvd"));

    const exported = Papa.parse(
      await exportCsvText(result.data, "colors.csv", { fields: result.columns }),
      { header: true }
    );
    const source = Papa.parse(
      fs.readFileSync(path.join(legoDir, "colors.csv"), "utf8").trimEnd(),
      { header: true }
    );

    assert.deepStrictEqual(exported.errors, []);
    assert.deepStrictEqual(exported.meta.fields, source.meta.fields);
    assert.strictEqual(exported.data.length, result.metadata.noOfRecords);
    assert.deepStrictEqual(exported.data, source.data);
  });

  test("CSV export - text a spreadsheet would run as a formula gets an apostrophe", async () => {
    const values = ["=1+1", "@SUM(A1)", "+A1", "-2+3", "\tx", "-5", "-1,234.50", "+46 70 123 45 67", "x=1"];
    const rows = [Object.fromEntries(values.map((value, i) => [`f${i}`, value]))];
    rows[0].number = -5;
    const fields = [...Object.keys(rows[0]), "=Total"];

    const [header, line] = (await exportCsvText(rows, "formulas.csv", { fields })).split("\n");

    assert.ok(header.endsWith(`"'=Total"`), "A field name is a cell too");
    assert.deepStrictEqual(
      Papa.parse(line).data[0],
      ["'=1+1", "'@SUM(A1)", "'+A1", "'-2+3", "'\tx", "-5", "-1,234.50", "+46 70 123 45 67", "x=1", "-5", ""],
      "Numbers, and text that only looks like one, should be left alone"
    );
  });

  test("CSV export - formula escaping can be turned off", async () => {
    const text = await exportCsvText([{ a: "=1+1", b: "+A1" }], "raw.csv", {
      escapeFormulas: false,
    });

    assert.strictEqual(text, ['"a","b"', '"=1+1","+A1"'].join("\n"));
  });

  test("CSV export - a byte order mark comes first when asked for", async () => {
    const text = await exportCsvText([{ name: "Ölstuga" }], "bom.csv", {
      byteOrderMark: true,
    });

    assert.strictEqual(text, '\uFEFF"name"\n"Ölstuga"');
    // Papa Parse, like Excel and Qlik, reads the mark as the encoding, not as text
    assert.deepStrictEqual(Papa.parse(text, { header: true }).meta.fields, ["name"]);
  });

  test("CSV export - an invalid date is an empty cell, and a one-column null isn't a blank line", async () => {
    assert.strictEqual(
      await exportCsvText([{ d: new Date(NaN), n: 1 }], "bad-date.csv"),
      ['"d","n"', ',"1"'].join("\n")
    );
    // Readers skip blank lines, which would drop the row
    assert.strictEqual(
      await exportCsvText([{ only: "a" }, { only: null }, { only: "c" }], "one-column.csv"),
      ['"only"', '"a"', '""', '"c"'].join("\n")
    );
  });

  test("CSV export - writing in chunks gives the same file as in one go", async () => {
    const rows = makeRows(25);

    assert.strictEqual(
      await exportCsvText(rows, "chunks.csv", { chunkRows: 4 }),
      await exportCsvText(rows, "one-chunk.csv", { chunkRows: rows.length })
    );
  });

  test("CSV export - a failed export leaves the file it would replace as it was", async () => {
    const filePath = path.join(outputDir, "keep.csv");
    fs.writeFileSync(filePath, "previous export");
    const failing = {
      toString() {
        throw new Error("value can't be written");
      },
    };

    // The first chunk is written before the second fails
    await assert.rejects(
      csvExporter.exportToCSV([{ a: 1 }, { a: failing }], filePath, { chunkRows: 1 }),
      (error) => {
        assert.strictEqual(error.message, "CSV export failed: value can't be written");
        assert.strictEqual(error.cause.message, "value can't be written");
        return true;
      }
    );

    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export");
    assert.deepStrictEqual(
      fs.readdirSync(outputDir).filter((name) => name.endsWith(".tmp")),
      [],
      "The temporary file should be removed"
    );
  });

  test("CSV export - replacing a file keeps its permissions and symlinks", async function () {
    // Windows has no permission bits for chmod to set, only a read-only attribute, so
    // there the test is of the link alone
    const permissions = process.platform !== "win32";
    const real = path.join(outputDir, "real.csv");
    const link = path.join(outputDir, "link.csv");
    fs.writeFileSync(real, "previous export");
    if (permissions) {
      fs.chmodSync(real, 0o600);
    }
    try {
      fs.symlinkSync(real, link);
    } catch (error) {
      // Creating a symlink needs extra rights on Windows
      if (error.code === "EPERM") {
        this.skip();
      }
      throw error;
    }

    await csvExporter.exportToCSV([{ a: 1 }], link);

    assert.ok(fs.lstatSync(link).isSymbolicLink(), "The link should still be a link");
    assert.strictEqual(fs.readFileSync(real, "utf8"), '"a"\n"1"');
    if (permissions) {
      assert.strictEqual(fs.statSync(real).mode & 0o777, 0o600);
    }
  });

  test("Excel export - blank text next to numbers or booleans is an empty cell, and text elsewhere", async () => {
    const filePath = path.join(outputDir, "blanks.xlsx");
    const rows = makeBlankRows();

    await excelExporter.exportToExcel(rows, filePath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.getWorksheet("Data");

    // exceljs reads an empty cell as null
    assert.deepStrictEqual(
      [2, 3, 4].map((row) => [1, 2, 3, 4].map((column) => excelValue(sheet.getRow(row).getCell(column)))),
      BLANK_ROWS_STORED.map((row) => Object.values(row))
    );
    assert.deepStrictEqual(rows, makeBlankRows(), "The rows should stay as they were");
  });

  test("Excel export - writing in chunks gives the same workbook as in one go", async () => {
    for (const [name, rows] of [
      ["rows", makeRows(25)],
      ["dates", makeDateRows()],
      ["blanks", makeBlankRows()],
      ["awkward", makeAwkwardRows()],
    ]) {
      const chunks = path.join(outputDir, `chunks-${name}.xlsx`);
      const oneChunk = path.join(outputDir, `one-chunk-${name}.xlsx`);
      await excelExporter.exportToExcel(rows, chunks, { chunkRows: 2 });
      await excelExporter.exportToExcel(rows, oneChunk, { chunkRows: rows.length });

      const sheets = await readExcel(chunks);
      assert.deepStrictEqual(sheets, await readExcel(oneChunk), name);
      // The header row, bold on grey, then the rows
      assert.deepStrictEqual(sheets[0].rows[0].map(([value]) => value), Object.keys(rows[0]), name);
      assert.ok(sheets[0].rows[0].every(([, , bold, fill]) => bold === true && fill === "FFD3D3D3"), name);
      assert.strictEqual(sheets[0].rowCount, rows.length + 1, name);
      assert.ok(sheets[0].widths.every((width) => width === 15), name);
    }
  });

  test("Excel export - text is written as inline strings that keep their spaces, empty text too", async () => {
    const filePath = path.join(outputDir, "inline.xlsx");
    const row = { lead: "  lead", trail: "trail  ", empty: "", lines: "two\nlines", markup: "<a & b>" };

    await excelExporter.exportToExcel([row], filePath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const cells = workbook.getWorksheet("Data").getRow(2);

    Object.values(row).forEach((text, i) => {
      const { value } = cells.getCell(i + 1);
      // An inline string, which ExcelJS reads as rich text: a plain string would be
      // written as a formula's result, and empty text would read back as no value
      assert.deepStrictEqual(value, { richText: [{ text }] }, JSON.stringify(text));
    });
  });

  test("Excel export - characters XML can't hold come back, and so does text that looks like their codes (#302)", async () => {
    const filePath = path.join(outputDir, "characters.xlsx");
    // Each text, and what the file has for it
    const written = [
      ["bell\u0007", "bell_x0007_"],
      ["\u0000\u0008\u000b\u000c\u000e\u001f\u007f", "_x0000__x0008__x000B__x000C__x000E__x001F__x007F_"],
      ["\ufffe and \uffff", "_xFFFE_ and _xFFFF_"],
      // XML-encoded names, as SharePoint and .NET write them, are text like any other
      ["Order_x0020_Date", "Order_x005F_x0020_Date"],
      ["_x000d_", "_x005F_x000d_"],
      ["_x0041_x0042_", "_x005F_x0041_x005F_x0042_"],
      // The code of the character after it would end what the text starts
      ["_x0041\u0007", "_x005F_x0041_x0007_"],
      // None of these needs anything
      ["a_x_b, _x41_, _xyz0_ and x0041_", "a_x_b, _x41_, _xyz0_ and x0041_"],
      ["tab\tand\nline", "tab\tand\nline"],
      ["\ud83d\ude00 \ufffd \u0085", "\ud83d\ude00 \ufffd \u0085"],
    ];
    const rows = written.map(([text], i) => ({ "na\u0007me": text, n: i }));

    await excelExporter.exportToExcel(rows, filePath);
    const [{ rows: cells }] = await readExcel(filePath);
    assert.deepStrictEqual(
      cells.map((row) => row.map(([value]) => value)),
      [["na\u0007me", "n"], ...rows.map(Object.values)]
    );

    assert.deepStrictEqual(
      [...sheetXml(filePath).matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map(([, text]) => text),
      ["na_x0007_me", "n", ...written.map(([, text]) => text)]
    );
  });

  test("Excel export - rows past what a sheet holds go on further sheets, each with the header row", async () => {
    const filePath = path.join(outputDir, "sheets.xlsx");
    const rows = makeRows(10);

    // Four rows a sheet: the header row and three
    await excelExporter.exportToExcel(rows, filePath, { sheetRows: 4, chunkRows: 2 });
    const sheets = await readExcel(filePath);

    assert.deepStrictEqual(
      sheets.map((sheet) => [sheet.name, sheet.rowCount]),
      [
        ["Data", 4],
        ["Data 2", 4],
        ["Data 3", 4],
        ["Data 4", 2],
      ]
    );
    for (const sheet of sheets) {
      assert.deepStrictEqual(sheet.rows[0].map(([value, , bold]) => [value, bold]), Object.keys(rows[0]).map((key) => [key, true]));
    }
    assert.deepStrictEqual(
      sheets.flatMap((sheet) => sheet.rows.slice(1).map((cells) => cells[0][0])),
      rows.map((row) => row.id),
      "Every row, in order"
    );
  });

  test("Excel export - the zip takes each chunk's rows before the next chunk is added", async () => {
    // ExcelJS hands a sheet's XML to archiver without waiting for it. The most it holds
    // when a row is added is a chunk's XML, where without the waits it would be the
    // whole sheet's. This reads ExcelJS's insides, as the exporter does
    const WorksheetWriter = require("exceljs/lib/stream/xlsx/worksheet-writer.js");
    const addRow = WorksheetWriter.prototype.addRow;
    let most = 0;
    let seen = 0;
    WorksheetWriter.prototype.addRow = function (...args) {
      const state = this.stream?.pipes?.[0]?._writableState;
      if (state) {
        seen++;
        most = Math.max(most, state.length);
      }
      return addRow.apply(this, args);
    };
    const rows = makeRows(30000);
    try {
      await excelExporter.exportToExcel(rows, path.join(outputDir, "drained.xlsx"), { chunkRows: 1000 });
    } finally {
      WorksheetWriter.prototype.addRow = addRow;
    }

    assert.strictEqual(seen, rows.length, "The sheet's PassThrough should be where the exporter looks for it");
    // Six cells a row, about 40 bytes of XML each: about 240 KB a chunk, 7 MB a sheet
    assert.ok(most < 1024 * 1024, `${most} bytes were waiting`);
  });

  test("Excel export - a QVD with many fields is written in smaller chunks, the same workbook", async () => {
    const fields = Array.from({ length: 300 }, (_, i) => `field${i}`);
    const rows = Array.from({ length: 400 }, (_, i) =>
      Object.fromEntries(fields.map((field, j) => [field, j % 2 ? `${field} ${i}` : i * j]))
    );
    const wide = path.join(outputDir, "wide.xlsx");
    const oneChunk = path.join(outputDir, "wide-one-chunk.xlsx");

    // The rows added in each turn of the event loop: a chunk's rows are added in one
    // go, and the exporter waits for the zip before the next. This reads ExcelJS's
    // insides, as the exporter does
    const WorksheetWriter = require("exceljs/lib/stream/xlsx/worksheet-writer.js");
    const addRow = WorksheetWriter.prototype.addRow;
    let turn = 0;
    let ticking = true;
    const tick = () => {
      turn++;
      if (ticking) {
        setImmediate(tick);
      }
    };
    setImmediate(tick);
    const added = [];
    let lastTurn = -1;
    WorksheetWriter.prototype.addRow = function (...args) {
      if (turn !== lastTurn) {
        added.push(0);
        lastTurn = turn;
      }
      added[added.length - 1]++;
      return addRow.apply(this, args);
    };
    try {
      await excelExporter.exportToExcel(rows, wide);
    } finally {
      WorksheetWriter.prototype.addRow = addRow;
      ticking = false;
    }
    await excelExporter.exportToExcel(rows, oneChunk, { chunkRows: rows.length });

    // 40,000 cells a chunk: 133 rows of 300 fields, not 2,000
    const chunkRows = Math.floor(excelExporter.memoryCost.chunkCells / fields.length);
    assert.deepStrictEqual(added, [chunkRows, chunkRows, chunkRows, rows.length - 3 * chunkRows]);
    assert.deepStrictEqual(await readExcel(wide), await readExcel(oneChunk));
  });

  test("Excel export - a chunk or sheet size it can't use fails before writing", async () => {
    const filePath = path.join(outputDir, "bad-sizes.xlsx");
    fs.writeFileSync(filePath, "previous export");
    for (const chunkRows of [0, -1, 2.5]) {
      await assert.rejects(
        excelExporter.exportToExcel(makeRows(5), filePath, { chunkRows }),
        /^Error: Excel export failed: chunkRows must be a whole number of 1 or more/,
        String(chunkRows)
      );
    }
    for (const sheetRows of [0, 1, 2.5, NaN, excelExporter.SHEET_ROWS + 1]) {
      await assert.rejects(
        excelExporter.exportToExcel(makeRows(5), filePath, { sheetRows }),
        /^Error: Excel export failed: sheetRows must be a whole number from 2 to 1048576/,
        String(sheetRows)
      );
    }
    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export");
  });

  test("Excel export - a file that fails to be written fails the export, not leaves it waiting", async () => {
    const filePath = path.join(outputDir, "disk-full.xlsx");
    fs.writeFileSync(filePath, "previous export");
    // The temporary file's writes: the first goes through, every one after it fails.
    // The exporter imports fs as a module, which in VS Code isn't the object require gives
    const { promises } = await import("fs");
    const open = promises.open;
    let writes = 0;
    promises.open = async function (...args) {
      const file = await open.apply(this, args);
      const writeFile = file.writeFile.bind(file);
      file.writeFile = (...data) => {
        writes++;
        return writes > 1 ? Promise.reject(new Error("disk full")) : writeFile(...data);
      };
      return file;
    };
    // Its own time limit, under the suite's, so that the open file is put back either way
    let timer;
    const waiting = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("The export was still waiting after 10 s")), 10000);
    });
    try {
      await assert.rejects(Promise.race([excelExporter.exportToExcel(makeRows(30000), filePath, { chunkRows: 1000 }), waiting]), (error) => {
        assert.strictEqual(error.message, "Excel export failed: disk full");
        return true;
      });
    } finally {
      clearTimeout(timer);
      promises.open = open;
    }

    assert.ok(writes > 1, "The file should have been written to again after the first write");
    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export");
    assert.deepStrictEqual(
      fs.readdirSync(outputDir).filter((name) => name.endsWith(".tmp")),
      [],
      "The temporary file should be removed"
    );
  });

  test("Excel export - a failed export leaves the file it would replace as it was", async () => {
    const filePath = path.join(outputDir, "keep.xlsx");
    fs.writeFileSync(filePath, "previous export");
    // A value that reads the first two times, for the type scan and the first chunk's
    // cells, and fails in the second chunk, once the first is on its way to the file
    let reads = 0;
    const failing = Object.defineProperty({}, "a", {
      enumerable: true,
      get() {
        reads++;
        if (reads > 1) {
          throw new Error("value can't be read");
        }
        return "x";
      },
    });

    await assert.rejects(
      excelExporter.exportToExcel([{ a: "first" }, failing], filePath, { chunkRows: 1 }),
      (error) => {
        assert.strictEqual(error.message, "Excel export failed: value can't be read");
        assert.strictEqual(error.cause.message, "value can't be read");
        return true;
      }
    );

    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export");
    assert.deepStrictEqual(
      fs.readdirSync(outputDir).filter((name) => name.endsWith(".tmp")),
      [],
      "The temporary file should be removed"
    );
  });

  test("JSON export - the file is what JSON.stringify gives for the metadata and every row", async () => {
    for (const [name, rows] of [
      ["none", []],
      ["rows", makeRows(3)],
      ["awkward", makeAwkwardRows()],
      ["edges", makeTextEdgeRows(9)],
    ]) {
      const text = await exportText(jsonExporter.exportToJSON, rows, `whole-${name}.json`);
      const { generated } = JSON.parse(text)._metadata;
      const metadata = {
        description: "JSON Data Export",
        createdBy: "Ctrl-Q QVD Viewer for VS Code",
        extension:
          "https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer",
        github: "https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer",
        generated,
        rows: rows.length,
      };
      assert.strictEqual(text, JSON.stringify({ _metadata: metadata, data: rows }, null, 2), name);
    }
  });

  test("JSON export - writing in chunks gives the same file as in one go", async () => {
    const rows = [...makeRows(25), ...makeTextEdgeRows(9)];
    const chunks = await exportText(jsonExporter.exportToJSON, rows, "chunks.json", { chunkRows: 4 });

    assert.strictEqual(
      withoutTimestamp(chunks),
      withoutTimestamp(
        await exportText(jsonExporter.exportToJSON, rows, "one-chunk.json", { chunkRows: rows.length })
      )
    );
    assert.strictEqual(JSON.parse(chunks).data.length, rows.length);
  });

  test("Parquet export - blank text next to numbers or booleans is null, and text elsewhere", async () => {
    const filePath = path.join(outputDir, "blanks.parquet");

    await parquetExporter.exportToParquet(makeBlankRows(), filePath);
    const { schema, rows } = await readParquet(filePath);

    assert.deepStrictEqual(schema, {
      parent_id: "INT64?",
      flag: "BOOLEAN?",
      code: "UTF8",
      note: "UTF8?",
    });
    assert.deepStrictEqual(rows, BLANK_ROWS_STORED);
  });

  test("Parquet export - integers beyond 2^53 go in a DOUBLE column", async () => {
    const filePath = path.join(outputDir, "big.parquet");

    await parquetExporter.exportToParquet(makeBigIntegerRows(), filePath);

    assert.deepStrictEqual(await readParquet(filePath), {
      schema: { id: "INT64", big: "DOUBLE" },
      rows: makeBigIntegerRows(),
    });
  });

  test("Parquet export - an integer a QVD stores beyond 2^53 goes in a DOUBLE column", async () => {
    // A number stored without text, as in a field Qlik calculated
    const qvdPath = path.join(outputDir, "big.qvd");
    await new QvdDataFrame([[1, 2 ** 53], [2, 1e19]], ["id", "big"]).toQvd(qvdPath, {
      allowedDir: outputDir,
    });
    const result = await readRows(qvdPath);
    const filePath = path.join(outputDir, "big-qvd.parquet");

    await parquetExporter.exportToParquet(result.data, filePath);

    assert.deepStrictEqual(await readParquet(filePath), {
      schema: { id: "INT64", big: "DOUBLE" },
      rows: makeBigIntegerRows(),
    });
  });

  test("PostgreSQL export - blank text next to numbers or booleans is NULL, and text elsewhere", async () => {
    const filePath = path.join(outputDir, "blanks.sql");

    await postgresExporter.exportToPostgres(makeBlankRows(), filePath, 0, {});
    const lines = fs.readFileSync(filePath, "utf8").split("\n");

    const create = lines.indexOf('CREATE TABLE "qvd_data" (');
    assert.deepStrictEqual(lines.slice(create + 1, create + 5), [
      '  "parent_id" BIGINT,',
      '  "flag" BOOLEAN,',
      '  "code" TEXT NOT NULL,',
      '  "note" TEXT',
    ]);
    const values = lines.indexOf("VALUES");
    assert.deepStrictEqual(lines.slice(values + 1, values + 4), [
      "  (3, TRUE, 'a', ''),",
      "  (NULL, NULL, '', ' '),",
      "  (NULL, FALSE, 'c', NULL);",
    ]);
  });

  test("PostgreSQL export - integers beyond 2^53 go in a NUMERIC column", async () => {
    const filePath = path.join(outputDir, "big.sql");

    await postgresExporter.exportToPostgres(makeBigIntegerRows(), filePath, 0, {});
    const lines = fs.readFileSync(filePath, "utf8").split("\n");

    const create = lines.indexOf('CREATE TABLE "qvd_data" (');
    assert.deepStrictEqual(lines.slice(create + 1, create + 3), [
      '  "id" BIGINT NOT NULL,',
      '  "big" NUMERIC NOT NULL',
    ]);
    const values = lines.indexOf("VALUES");
    assert.deepStrictEqual(lines.slice(values + 1, values + 3), [
      "  (1, 9007199254740992),",
      "  (2, 10000000000000000000);",
    ]);
  });

  test("PostgreSQL export - the script is as it was when written in one piece", async () => {
    const text = await exportText(
      (rows, filePath) => postgresExporter.exportToPostgres(rows, filePath, 0, {}),
      makeAwkwardRows(),
      "awkward.sql"
    );

    // Written out by hand: every line, the empty ones and the INSERT's last ";" included
    assert.strictEqual(
      withoutTimestamp(text),
      [
        "-- PostgreSQL Data Import Script",
        "-- Created by: Ctrl-Q QVD Viewer for VS Code",
        "-- VS Code Extension: https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer",
        "-- GitHub: https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer",
        "-- Generated: -",
        "-- Table: qvd_data",
        "-- Rows: 2",
        "",
        "BEGIN;",
        "",
        "-- Create table",
        'CREATE TABLE "qvd_data" (',
        '  "Order Date" TIMESTAMP NOT NULL,',
        '  "%CustomerKey" TEXT NOT NULL,',
        '  "Amount" NUMERIC NOT NULL,',
        '  "Active" BOOLEAN NOT NULL,',
        '  "Note" TEXT',
        ");",
        "",
        "-- Insert data",
        "-- Rows 1 to 2",
        'INSERT INTO "qvd_data" ("Order Date", "%CustomerKey", "Amount", "Active", "Note")',
        "VALUES",
        `  ('2024-01-02 00:00:00', 'Å, "quoted"`,
        "value', 12.5, TRUE, NULL),",
        "  ('2024-01-03 00:00:00', 'Ölstuga', -3, FALSE, 'x');",
        "",
        "COMMIT;",
        "",
        "-- End of script",
      ].join("\n")
    );
  });

  test("PostgreSQL export - writing in chunks gives the same script as in one go", async () => {
    // Every two minutes from midnight on the day Chicago's clocks went forward, so that
    // chunks end inside INSERT statements of 1,000 rows, and some times were skipped
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      id: i,
      name: i % 3 === 0 ? "O'Brien" : `Item ${i}`,
      at: new Date(Date.UTC(2016, 2, 13) + i * 120000),
      note: i % 5 === 0 ? null : "x",
    }));
    for (const options of [{}, { timeZone: "America/Chicago" }]) {
      const exported = async (name, chunkRows) => {
        const filePath = path.join(outputDir, name);
        const shifts = await postgresExporter.exportToPostgres(rows, filePath, 0, { ...options, chunkRows });
        return { text: withoutTimestamp(fs.readFileSync(filePath, "utf8")), shifts };
      };
      const chunks = await exported("chunks.sql", 300);

      assert.deepStrictEqual(chunks, await exported("one-chunk.sql", rows.length));
      assert.strictEqual(chunks.text.split("\nINSERT INTO").length - 1, 3);
    }
    // The times the clocks skipped, from 02:00 to 02:58, are each counted once
    const shifts = await postgresExporter.exportToPostgres(rows, path.join(outputDir, "zoned.sql"), 0, {
      timeZone: "America/Chicago",
      chunkRows: 7,
    });
    assert.strictEqual(shifts.moved, 30);
  });

  test("Qlik inline export - the script is as it was when written in one piece", async () => {
    const text = await exportText(
      (rows, filePath) => qlikInlineExporter.exportToQlikInline(rows, filePath, 0, "tab"),
      makeAwkwardRows(),
      "awkward.qvs"
    );

    // Written out by hand: a line break or the delimiter in a value is a space
    assert.strictEqual(
      withoutTimestamp(text),
      [
        "// Qlik Sense Inline Load Script",
        "// Created by: Ctrl-Q QVD Viewer for VS Code",
        "// VS Code Extension: https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer",
        "// GitHub: https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer",
        "// Generated: -",
        "// Rows: 2",
        "// Delimiter: Tab",
        "",
        ...VERBATIM_ON,
        "",
        "DataTable:",
        "LOAD * INLINE [",
        "Order Date\t%CustomerKey\tAmount\tActive\tNote",
        '2024-01-02T00:00:00.000Z\tÅ, "quoted" value\t12.5\ttrue\t',
        "2024-01-03T00:00:00.000Z\tÖlstuga\t-3\tfalse\tx",
        "] (Delimiter is '\\t');",
        "",
        ...VERBATIM_BACK,
      ].join("\n")
    );
  });

  test("Qlik inline export - writing in chunks gives the same script as in one go", async () => {
    const rows = [...makeRows(25), ...makeAwkwardRows()];
    for (const [maxRows, delimiter] of [
      [0, "tab"],
      [10, "pipe"],
      [0, "auto-detect"],
    ]) {
      const exported = async (name, chunkRows) =>
        withoutTimestamp(
          await exportText(
            (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, maxRows, delimiter, { chunkRows }),
            rows,
            name
          )
        );

      assert.strictEqual(await exported("chunks.qvs", 4), await exported("one-chunk.qvs", rows.length), delimiter);
    }
  });

  test("PostgreSQL and Qlik inline exports - a failed export leaves the file it would replace as it was", async () => {
    // A row that can't be read, in the second chunk: the first is written before it fails
    const failing = Object.defineProperty({}, "a", {
      enumerable: true,
      get() {
        throw new Error("value can't be read");
      },
    });
    for (const [label, name, exporter] of [
      ["PostgreSQL", "keep.sql", (rows, filePath) => postgresExporter.exportToPostgres(rows, filePath, 0, { chunkRows: 1 })],
      [
        "Qlik Sense inline script",
        "keep.qvs",
        (rows, filePath) => qlikInlineExporter.exportToQlikInline(rows, filePath, 0, "tab", { chunkRows: 1 }),
      ],
    ]) {
      const filePath = path.join(outputDir, name);
      fs.writeFileSync(filePath, "previous export");

      await assert.rejects(exporter([{ a: 1 }, failing], filePath), (error) => {
        assert.strictEqual(error.message, `${label} export failed: value can't be read`);
        assert.strictEqual(error.cause.message, "value can't be read");
        return true;
      });

      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export", label);
    }
    assert.deepStrictEqual(
      fs.readdirSync(outputDir).filter((name) => name.endsWith(".tmp")),
      [],
      "The temporary files should be removed"
    );
  });

  test("PostgreSQL and Qlik inline exports - a QVD with many fields is written in smaller chunks, the same script", async () => {
    const fields = Array.from({ length: 300 }, (_, i) => `field${i}`);
    const rows = Array.from({ length: 1000 }, (_, i) =>
      Object.fromEntries(fields.map((field, j) => [field, j % 2 ? `${field} ${i}` : i * j]))
    );
    for (const [label, exporter, cost] of [
      ["PostgreSQL", (data, filePath, options) => postgresExporter.exportToPostgres(data, filePath, 0, options ?? {}), postgresExporter.memoryCost],
      [
        "Qlik inline",
        (data, filePath, options) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "tab", options),
        qlikInlineExporter.memoryCost,
      ],
    ]) {
      const wide = await exportText(exporter, rows, `wide.${label}`);
      assert.strictEqual(
        withoutTimestamp(wide),
        withoutTimestamp(await exportText(exporter, rows, `wide-one-chunk.${label}`, { chunkRows: rows.length })),
        label
      );
      assert.ok(Math.floor(cost.chunkCells / fields.length) < rows.length, label);
    }
  });

  test("CSV, PostgreSQL and Qlik inline exports - a chunk size that isn't a whole number of 1 or more fails before writing", async () => {
    for (const [label, name, exporter] of [
      ["CSV", "bad-chunks.csv", (rows, filePath, chunkRows) => csvExporter.exportToCSV(rows, filePath, { chunkRows })],
      ["PostgreSQL", "bad-chunks.sql", (rows, filePath, chunkRows) => postgresExporter.exportToPostgres(rows, filePath, 0, { chunkRows })],
      [
        "Qlik Sense inline script",
        "bad-chunks.qvs",
        (rows, filePath, chunkRows) => qlikInlineExporter.exportToQlikInline(rows, filePath, 0, "tab", { chunkRows }),
      ],
    ]) {
      const filePath = path.join(outputDir, name);
      fs.writeFileSync(filePath, "previous export");
      for (const chunkRows of [0, -1, 2.5]) {
        await assert.rejects(
          exporter(makeRows(5), filePath, chunkRows),
          new RegExp(`^Error: ${label} export failed: chunkRows must be a whole number of 1 or more`),
          `${label} ${chunkRows}`
        );
      }
      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export", label);
    }
  });

  test("PostgreSQL export - a double quote in a table or column name is doubled", async () => {
    const filePath = path.join(outputDir, "quoted-names.sql");
    await postgresExporter.exportToPostgres([{ 'size "XL"': 1 }], filePath, 0, {
      tableName: 't"; DROP TABLE users; --',
      dropTable: true,
    });
    const text = fs.readFileSync(filePath, "utf8");

    assert.ok(text.includes('DROP TABLE IF EXISTS "t""; DROP TABLE users; --";'));
    assert.ok(text.includes('CREATE TABLE "t""; DROP TABLE users; --" (\n  "size ""XL""" BIGINT NOT NULL\n);'));
    assert.ok(text.includes('INSERT INTO "t""; DROP TABLE users; --" ("size ""XL""")'));
  });

  test("PostgreSQL export - NaN and infinities are written as the quoted text NUMERIC reads", async () => {
    const filePath = path.join(outputDir, "non-finite.sql");
    await postgresExporter.exportToPostgres(
      [{ n: 1.5 }, { n: NaN }, { n: Infinity }, { n: -Infinity }],
      filePath,
      0,
      {}
    );
    const text = fs.readFileSync(filePath, "utf8");

    assert.ok(text.includes('  "n" NUMERIC NOT NULL'));
    assert.ok(text.includes("VALUES\n  (1.5),\n  ('NaN'),\n  ('Infinity'),\n  ('-Infinity');"));
  });

  test("Qlik inline export - a ] is doubled, and a leading quote or a delimiter in a name is quoted", async () => {
    const rows = [
      { 'a\tb': "[draft]", '"q"': '"hi" there', plain: 'say "hi"' },
      { 'a\tb': "a]b", '"q"': "x", plain: "y" },
    ];
    const text = await exportText(
      (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "tab"),
      rows,
      "brackets.qvs"
    );

    assert.ok(
      text.endsWith(
        [
          "LOAD * INLINE [",
          '"a\tb"\t"""q"""\tplain',
          '[draft]]\t"""hi"" there"\tsay "hi"',
          "a]]b\tx\ty",
          "] (Delimiter is '\\t');",
          "",
          ...VERBATIM_BACK,
        ].join("\n")
      ),
      text
    );
  });

  test("Qlik inline export - a line break in a name is a space, so the header stays one row, and each name stays its own (#250)", async () => {
    const rows = [
      {
        "Order\nDate": "2024-01-02",
        "Ship\r\nDate": "2024-01-05",
        "Due\rDate": "2024-01-09",
        // The name Order⏎Date would have, so that one gets _2
        "Order Date": "x",
        note: "two\nlines",
      },
    ];
    const text = await exportText(
      (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "comma"),
      rows,
      "line-breaks.qvs"
    );

    assert.ok(
      text.endsWith(
        [
          "LOAD * INLINE [",
          "Order Date_2,Ship Date,Due Date,Order Date,note",
          "2024-01-02,2024-01-05,2024-01-09,x,two lines",
          "] (Delimiter is ',');",
          "",
          ...VERBATIM_BACK,
        ].join("\n")
      ),
      text
    );
  });

  test("Qlik inline export - a value or name starting with a single quote is quoted, so Qlik keeps its quotes and the fields after it (#250)", async () => {
    const rows = [
      { "'id'": "'abc'", plain: " 'abc' " },
      { "'id'": "'s-Hertogenbosch", plain: "it's" },
    ];
    const text = await exportText(
      (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "pipe"),
      rows,
      "single-quotes.qvs"
    );

    assert.ok(
      text.endsWith(
        [
          "LOAD * INLINE [",
          `"'id'"|plain`,
          `"'abc'"|" 'abc' "`,
          // A leading quote that isn't also the last character would still run on into it's
          `"'s-Hertogenbosch"|it's`,
          "] (Delimiter is '|');",
          "",
          ...VERBATIM_BACK,
        ].join("\n")
      ),
      text
    );
  });

  test("Qlik inline export - a first field with no value is quoted, so a row never starts with a tab Qlik would take away (#250)", async () => {
    const rows = [
      { a: null, b: "x" },
      { a: "", b: "y" },
      { a: "  ", b: "z" },
      { a: "v", b: "" },
    ];
    const text = await exportText(
      (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "tab"),
      rows,
      "first-field.qvs"
    );

    assert.ok(
      text.endsWith(
        ["LOAD * INLINE [", "a\tb", '""\tx', '""\ty', '"  "\tz', "v\t", "] (Delimiter is '\\t');", "", ...VERBATIM_BACK].join("\n")
      ),
      text
    );
  });

  test("Qlik inline export - a value with a blank or a tab at either end is quoted, anywhere on its line, so Qlik keeps them (#253)", async () => {
    // The last two need no quotes: Qlik takes neither hard spaces nor a blank inside a value away
    const values = [" a", "a ", "  a  ", "  ", "\ta", "a\t", "\u00a0a\u00a0", "a b"];
    for (const [delimiter, char, written] of [
      ["tab", "\t", "\\t"],
      ["pipe", "|", "|"],
      ["comma", ",", ","],
      ["semicolon", ";", ";"],
    ]) {
      const text = await exportText(
        (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, delimiter),
        values.map((value) => ({ first: value, middle: value, last: value })),
        "blanks.qvs"
      );
      const line = (field) => [field, field, field].join(char);

      assert.ok(
        text.endsWith(
          [
            "LOAD * INLINE [",
            ["first", "middle", "last"].join(char),
            line('" a"'),
            line('"a "'),
            line('"  a  "'),
            line('"  "'),
            line('"\ta"'),
            line('"a\t"'),
            line("\u00a0a\u00a0"),
            line("a b"),
            `] (Delimiter is '${written}');`,
            "",
            ...VERBATIM_BACK,
          ].join("\n")
        ),
        text
      );
    }
  });

  test("Qlik inline export - a value with more than one reason to be quoted is quoted once (#253)", async () => {
    const rows = [
      { a: " 'x' ", b: ' "y" ', c: " p|q " },
      { a: "'x' ", b: " [z] ", c: '"' },
    ];
    const text = await exportText(
      (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "pipe"),
      rows,
      "quoted-once.qvs"
    );

    assert.ok(
      text.includes(["", "a|b|c", `" 'x' "|" ""y"" "|" p|q "`, `"'x' "|" [z]] "|""""`, "] (Delimiter is '|');", ""].join("\n")),
      text
    );
  });

  test("Qlik inline export - a line break at the end of a value is a blank there, as one inside it is, and is kept (#253)", async () => {
    const text = await exportText(
      (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "comma"),
      [{ a: "x\r\n", b: "\nx", c: "x\ny", d: "\n" }],
      "end-breaks.qvs"
    );

    assert.ok(text.includes('\na,b,c,d\n"x "," x",x y," "\n] (Delimiter'), text);
  });

  test("Qlik inline export - names that differ only in blanks at either end stay names of their own (#253)", async () => {
    // Unquoted, Qlik would load each as id, and refuse the table for a name it has twice
    const text = await exportText(
      (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "tab"),
      [{ " id": 1, id: 2, "id ": 3, "id\n": 4, "  ": 5 }],
      "blank-names.qvs"
    );

    assert.ok(text.includes('LOAD * INLINE [\n" id"\tid\t"id "\tid _2\t"  "\n1\t2\t3\t4\t5\n]'), text);
  });

  test("Qlik inline export - Verbatim is 1 for its table only, and put back after it, whatever the chunks (#253)", async () => {
    for (const chunkRows of [1, 2, 25]) {
      const text = await exportText(
        (data, filePath) => qlikInlineExporter.exportToQlikInline(data, filePath, 0, "tab", { chunkRows }),
        makeRows(5),
        "verbatim.qvs"
      );
      // Every statement, with the table's rows left out
      const statements = text.replace(/ INLINE \[[^\]]*\]/, " INLINE []").split("\n").filter((line) => line && !line.startsWith("//"));

      assert.deepStrictEqual(statements, [
        "LET vCtrlQVerbatim = Verbatim;",
        "SET Verbatim = 1;",
        "DataTable:",
        "LOAD * INLINE [] (Delimiter is '\\t');",
        "LET Verbatim = vCtrlQVerbatim;",
        "LET vCtrlQVerbatim = Null();",
      ]);
    }
  });

  test("SQLite export - rows can be read back", async () => {
    const rows = makeRows(1000);
    const filePath = path.join(outputDir, "rows.db");

    await sqliteExporter.exportToSQLite(rows, filePath);

    assert.strictEqual(countSqliteRows(filePath), rows.length, "Every row should be in the table");
    assert.deepStrictEqual(
      querySqlite(filePath, "SELECT id, price, name, active, note, created FROM data WHERE id = 3"),
      [[3, 3.25, "Item 3", 0, null, "2024-01-01 00:03:00"]],
      "Row should round-trip, with booleans as 0/1 and dates as ISO text with no time zone"
    );
  });

  test("SQLite export - blank text next to numbers or booleans is NULL, and text elsewhere", async () => {
    const filePath = path.join(outputDir, "blanks.db");

    await sqliteExporter.exportToSQLite(makeBlankRows(), filePath);

    assert.deepStrictEqual(querySqlite(filePath, "SELECT sql FROM sqlite_master WHERE name = 'data'"), [
      ['CREATE TABLE data ("parent_id" INTEGER, "flag" INTEGER, "code" TEXT, "note" TEXT)'],
    ]);
    assert.deepStrictEqual(
      querySqlite(filePath, "SELECT parent_id, flag, code, note FROM data"),
      [
        [3, 1, "a", ""],
        [null, null, "", " "],
        [null, 0, "c", null],
      ],
      "Booleans should be stored as 0/1"
    );
  });

  test("SQLite export - integers beyond 2^53 go in a REAL column", async () => {
    const filePath = path.join(outputDir, "big.db");

    await sqliteExporter.exportToSQLite(makeBigIntegerRows(), filePath);

    assert.deepStrictEqual(querySqlite(filePath, "SELECT sql FROM sqlite_master WHERE name = 'data'"), [
      ['CREATE TABLE data ("id" INTEGER, "big" REAL)'],
    ]);
    assert.deepStrictEqual(querySqlite(filePath, "SELECT typeof(id), id, typeof(big), big FROM data"), [
      ["integer", 1, "real", 2 ** 53],
      ["integer", 2, "real", 1e19],
    ]);
  });

  test("SQLite export - numbers are stored as sql.js stored them, in every type of column", async () => {
    const filePath = path.join(outputDir, "numbers.db");
    const day = new Date(Date.UTC(2016, 0, 13, 6, 15));
    // sql.js bound a whole number that fits in 32 bits as an INTEGER and any other as a
    // REAL. An INTEGER or REAL column stores the same either way. A TEXT column keeps the
    // text SQLite makes of it: a column of dates mixed with numbers is one, and takes the
    // numbers as they are, and so is one of dates mixed with booleans, as 1 and 0
    const rows = [
      { int: 1, real: 1, mixed: 1, flag: day },
      { int: 2 ** 31, real: 2 ** 31, mixed: 2 ** 31, flag: true },
      { int: 2 ** 53 - 1, real: 2 ** 53 - 1, mixed: 2 ** 53 - 1, flag: false },
      { int: -0, real: -0, mixed: -0, flag: day },
      { int: 2, real: 2.5, mixed: day, flag: true },
    ];

    await sqliteExporter.exportToSQLite(rows, filePath);

    assert.deepStrictEqual(querySqlite(filePath, "SELECT type FROM pragma_table_info('data')"), [
      ["INTEGER"],
      ["REAL"],
      ["TEXT"],
      ["TEXT"],
    ]);
    // This SQLite's text for that REAL: '9007199254740991.0', as sql.js's SQLite 3.54
    // stored it, in Node 24's SQLite 3.53; in Node 22's SQLite 3.50, as VS Code 1.107
    // has, '9.00719925474099e+15', with 15 significant digits
    const [[realText]] = querySqlite(filePath, "SELECT CAST(9007199254740991.0 AS TEXT)");
    const stored = querySqlite(filePath, "SELECT typeof(int), int, typeof(real), real, typeof(mixed), mixed, typeof(flag), flag FROM data");
    assert.deepStrictEqual(stored, [
      ["integer", 1, "real", 1, "text", "1", "text", "2016-01-13 06:15:00"],
      ["integer", 2 ** 31, "real", 2 ** 31, "text", "2147483648.0", "text", "1"],
      ["integer", 2 ** 53 - 1, "real", 2 ** 53 - 1, "text", realText, "text", "0"],
      // -0 is 0, as sql.js bound it, not -0.0 or "0.0"
      ["integer", 0, "real", 0, "text", "0", "text", "2016-01-13 06:15:00"],
      ["integer", 2, "real", 2.5, "text", "2016-01-13 06:15:00", "text", "1"],
    ]);
  });

  test("SQLite export - a failed export leaves the file it would replace as it was, and the next export works", async () => {
    const filePath = path.join(outputDir, "keep.db");
    fs.writeFileSync(filePath, "previous export");
    // A value that reads for the type scan, and fails as its row is inserted, once the
    // first row is
    let reads = 0;
    const failing = Object.defineProperty({}, "a", {
      enumerable: true,
      get() {
        reads++;
        if (reads > 1) {
          throw new Error("value can't be read");
        }
        return "x";
      },
    });

    await assert.rejects(sqliteExporter.exportToSQLite([{ a: "first" }, failing], filePath), (error) => {
      assert.strictEqual(error.message, "SQLite export failed: value can't be read");
      assert.strictEqual(error.cause.message, "value can't be read");
      return true;
    });

    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export");
    // The failure came inside the transaction, with SQLite's journal next to the database
    assert.deepStrictEqual(
      fs.readdirSync(outputDir).filter((name) => name.startsWith(".qvd-export-")),
      [],
      "The temporary file and its journal should be removed"
    );
    // The next export works
    await sqliteExporter.exportToSQLite(makeRows(100), filePath);
    assert.strictEqual(countSqliteRows(filePath), 100);
  });

  test("SQLite export - replacing a file keeps its permissions and symlinks", async function () {
    // Windows has no permission bits for chmod to set, only a read-only attribute, so
    // there the test is of the link alone
    const permissions = process.platform !== "win32";
    const real = path.join(outputDir, "real.db");
    const link = path.join(outputDir, "link.db");
    fs.writeFileSync(real, "previous export");
    if (permissions) {
      fs.chmodSync(real, 0o600);
    }
    try {
      fs.symlinkSync(real, link);
    } catch (error) {
      // Creating a symlink needs extra rights on Windows
      if (error.code === "EPERM") {
        this.skip();
      }
      throw error;
    }

    await sqliteExporter.exportToSQLite(makeRows(10), link);

    assert.ok(fs.lstatSync(link).isSymbolicLink(), "The link should still be a link");
    assert.strictEqual(countSqliteRows(real), 10);
    if (permissions) {
      assert.strictEqual(fs.statSync(real).mode & 0o777, 0o600);
    }
  });

  test("SQLite export - no rows is an empty database, with its header page", async () => {
    const filePath = path.join(outputDir, "empty.db");
    fs.writeFileSync(filePath, "previous export");

    await sqliteExporter.exportToSQLite([], filePath);

    // A page of 4,096 bytes, as sql.js wrote it, rather than a file of none
    const bytes = fs.readFileSync(filePath);
    assert.strictEqual(bytes.length, 4096);
    assert.strictEqual(bytes.subarray(0, 16).toString("latin1"), "SQLite format 3\0");
    assert.deepStrictEqual(querySqlite(filePath, "SELECT COUNT(*) FROM sqlite_master"), [[0]]);
  });

  test("SQLite export - a folder and file named with letters outside ASCII", async () => {
    const folder = path.join(outputDir, "Göran åäö 😀");
    fs.mkdirSync(folder, { recursive: true });
    const filePath = path.join(folder, "räksmörgås.db");

    await sqliteExporter.exportToSQLite(makeRows(10), filePath);

    assert.strictEqual(countSqliteRows(filePath), 10);
    assert.deepStrictEqual(fs.readdirSync(folder), ["räksmörgås.db"]);
  });

  test("Writing by path replaces the file, and removes what the writer kept next to its own", async () => {
    const folder = path.join(outputDir, "by-path");
    fs.mkdirSync(folder, { recursive: true });
    const filePath = path.join(folder, "target.txt");
    fs.writeFileSync(filePath, "previous");
    let handed;

    await atomicWrite.writeFileAtomicallyByPath(
      filePath,
      async (tempPath) => {
        handed = tempPath;
        // Created empty, next to the target's real path, for the writer to open itself.
        // On macOS the system's temporary folder is reached through a symlink, and on
        // Windows it can be named with a short name such as RUNNER~1, which the system's
        // own realpath, as fs.promises.realpath() is, gives in full
        assert.strictEqual(fs.statSync(tempPath).size, 0);
        assert.strictEqual(path.dirname(tempPath), fs.realpathSync.native(folder));
        fs.writeFileSync(tempPath, "written");
        fs.writeFileSync(`${tempPath}-journal`, "journal");
      },
      { sidecarSuffixes: ["-journal"] }
    );

    assert.ok(handed);
    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "written");
    assert.deepStrictEqual(fs.readdirSync(folder), ["target.txt"]);
  });

  test("Writing by path that fails leaves the file as it was, and nothing next to it", async () => {
    const folder = path.join(outputDir, "by-path-failing");
    fs.mkdirSync(folder, { recursive: true });
    const filePath = path.join(folder, "target.txt");
    fs.writeFileSync(filePath, "previous");

    await assert.rejects(
      atomicWrite.writeFileAtomicallyByPath(
        filePath,
        async (tempPath) => {
          fs.writeFileSync(tempPath, "half written");
          fs.writeFileSync(`${tempPath}-journal`, "journal");
          throw new Error("disk full");
        },
        { sidecarSuffixes: ["-journal"] }
      ),
      /^Error: disk full$/
    );

    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous");
    assert.deepStrictEqual(fs.readdirSync(folder), ["target.txt"]);
  });

  test("SQLite export - a column of numbers and booleans is text as the other formats write it, and objects JSON", async () => {
    const filePath = path.join(outputDir, "mixed.db");

    await sqliteExporter.exportToSQLite([{ a: 1, o: { x: 1 } }, { a: true, o: { y: [2] } }, { a: 2.5, o: null }], filePath);

    assert.deepStrictEqual(querySqlite(filePath, "SELECT type FROM pragma_table_info('data')"), [["TEXT"], ["TEXT"]]);
    assert.deepStrictEqual(querySqlite(filePath, "SELECT a, o FROM data"), [
      ["1", '{"x":1}'],
      ["true", '{"y":[2]}'],
      ["2.5", null],
    ]);
  });

  test("SQLite export - inserting lets the event loop run, a QVD with many fields in fewer rows at a time", async () => {
    const fields = Array.from({ length: 300 }, (_, i) => `field${i}`);
    const count = 1500;
    const filePath = path.join(outputDir, "wide.db");
    // The turn of the event loop each read of a row's first field is in
    let turn = 0;
    let ticking = true;
    const tick = () => {
      turn++;
      if (ticking) {
        setImmediate(tick);
      }
    };
    setImmediate(tick);
    const readTurns = [];
    const rows = Array.from({ length: count }, (_, i) => {
      const row = Object.fromEntries(fields.map((field, j) => [field, j % 2 ? `${field} ${i % 7}` : i * j]));
      return Object.defineProperty(row, "field0", {
        enumerable: true,
        get() {
          readTurns.push(turn);
          return i;
        },
      });
    });
    try {
      await sqliteExporter.exportToSQLite(rows, filePath);
    } finally {
      ticking = false;
    }

    // The type scan reads every row, in one turn for these 450,000 cells, then the
    // inserts, 200,000 cells a turn: 666 rows of 300 fields, not 10,000
    assert.strictEqual(readTurns.length, 2 * count);
    const inserted = [];
    for (let i = count; i < readTurns.length; i++) {
      if (i === count || readTurns[i] !== readTurns[i - 1]) {
        inserted.push(0);
      }
      inserted[inserted.length - 1]++;
    }
    const perTurn = Math.floor(sqliteExporter.CHUNK_CELLS / fields.length);
    assert.deepStrictEqual(inserted, [perTurn, perTurn, count - 2 * perTurn]);
    assert.strictEqual(countSqliteRows(filePath), count);
  });

  test("SQLite export - the bundled exporter writes a database without node_modules", async () => {
    // node:sqlite is part of Node, which the bundle leaves for VS Code's Node to load
    const { exportToSQLite } = await bundleSqliteExporter("bundled");
    const rows = makeRows(100);
    const filePath = path.join(outputDir, "bundled.db");

    await exportToSQLite(rows, filePath);

    assert.strictEqual(countSqliteRows(filePath), rows.length);
  });

  test("XML export - the file is what js2xml gives for the whole document", async () => {
    // The exporter's own record for a row, as it was built before it wrote in chunks:
    // with each name an XML name, and text without characters XML can't hold (#159)
    const xmlText = (text) => text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "\uFFFD");
    const toRecord = (row) =>
      Object.fromEntries(
        Object.keys(row).map((key) => {
          const value = row[key];
          const element = xmlExporter.xmlElementName(key);
          if (value === null || value === undefined) {
            return [element, { _attributes: { nil: "true" } }];
          }
          return [element, { _text: value instanceof Date ? value.toISOString() : xmlText(String(value)) }];
        })
      );
    for (const [name, rows] of [
      ["none", []],
      ["one", makeRows(1)],
      ["rows", makeRows(3)],
      ["awkward", makeAwkwardRows()],
      ["edges", makeTextEdgeRows(9)],
      // Values to escape, missing ones, and rows of none. None holds &amp; or a carriage
      // return, which xml-js writes so that they read back as something else (#306)
      [
        "escapes",
        [
          { a: "a & b", b: "<b>", c: "]]>", d: "\"quoted\" 'too'", e: "" },
          { a: "&lt;", b: "& &gt;", c: "&#13;\n\t", d: "  padded ", e: undefined },
          { a: null, b: -0, c: 1e21, d: false, e: { an: "object" } },
          {},
          { e: "a lone \ud800 and \u{1f600}", _parent: "p", _name: "n", _type: "t", _elements: "e" },
        ],
      ],
      ["empty", [{}]],
    ]) {
      const text = await exportText(xmlExporter.exportToXML, rows, `whole-${name}.xml`);
      const generated = /Generated: (\S+)/.exec(text)[1];
      const document = {
        _declaration: { _attributes: { version: "1.0", encoding: "UTF-8" } },
        _comment: [
          "XML Data Export",
          "Created by: Ctrl-Q QVD Viewer for VS Code",
          "VS Code Extension: https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer",
          "GitHub: https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer",
          `Generated: ${generated}`,
          `Rows: ${rows.length}`,
        ].join("\n"),
        data: { record: rows.map(toRecord) },
      };
      assert.strictEqual(
        text,
        xmljs.js2xml(document, { compact: true, spaces: 2, ignoreComment: false }),
        name
      );
    }
  });

  test("XML export - writing in chunks gives the same file as in one go", async () => {
    const rows = [...makeRows(25), ...makeTextEdgeRows(9)];

    assert.strictEqual(
      withoutTimestamp(await exportText(xmlExporter.exportToXML, rows, "chunks.xml", { chunkRows: 4 })),
      withoutTimestamp(
        await exportText(xmlExporter.exportToXML, rows, "one-chunk.xml", { chunkRows: rows.length })
      )
    );
  });

  test("YAML export - the file is its header and what js-yaml dumps for every row", async () => {
    // No text that only YAML 1.2 reads as a number, which the exporter quotes as js-yaml doesn't
    for (const [name, rows] of [
      ["none", []],
      ["rows", makeRows(3)],
      ["awkward", makeAwkwardRows()],
    ]) {
      const text = await exportText(yamlExporter.exportToYAML, rows, `whole-${name}.yaml`);
      const generated = /Generated: (\S+)/.exec(text)[1];
      const header = [
        "# YAML Data Export",
        "# Created by: Ctrl-Q QVD Viewer for VS Code",
        "# VS Code Extension: https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer",
        "# GitHub: https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer",
        `# Generated: ${generated}`,
        `# Rows: ${rows.length}`,
        "",
      ].join("\n");
      assert.strictEqual(text, header + yaml.dump(rows, { indent: 2, lineWidth: -1, noRefs: true }), name);
    }
  });

  test("YAML export - writing in chunks gives the same file as in one go", async () => {
    // Every row ends with text that js-yaml ends a document after with "...", which the
    // file has only once its last row is written
    const rows = [...makeRows(25), ...makeTextEdgeRows(9)];
    const chunks = await exportText(yamlExporter.exportToYAML, rows, "chunks.yaml", { chunkRows: 4 });

    assert.strictEqual(
      withoutTimestamp(chunks),
      withoutTimestamp(
        await exportText(yamlExporter.exportToYAML, rows, "one-chunk.yaml", { chunkRows: rows.length })
      )
    );
    assert.ok(chunks.endsWith("\n...\n"));
    assert.strictEqual(chunks.split("\n...\n").length, 2, "The document ends once, at the end");
    // js-yaml reads a date back as its ISO text, as JSON writes it
    assert.deepStrictEqual(yaml.load(chunks), JSON.parse(JSON.stringify(rows)));
  });

  test("YAML export - text that YAML 1.2 reads as a number is quoted", async () => {
    const filePath = path.join(outputDir, "numeric-text.yaml");
    // Floats too large for a double, as keys too, next to text and numbers
    const row = {
      rgb: "8E5597",
      negative: "-8.0E5597",
      huge: "1E400",
      "1E400": "key",
      code: "845E84",
      text: "8E5597x",
      number: 8.45e86,
    };

    await yamlExporter.exportToYAML([row], filePath);
    const text = fs.readFileSync(filePath, "utf8");

    assert.deepStrictEqual(
      text.split("\n").filter((line) => line && !line.startsWith("#")),
      [
        "- rgb: '8E5597'",
        "  negative: '-8.0E5597'",
        "  huge: '1E400'",
        "  '1E400': key",
        "  code: '845E84'",
        "  text: 8E5597x",
        "  number: 8.45e+86",
      ]
    );
    assert.deepStrictEqual(yaml.load(text), [row]);
  });

  test("JSON, XML and YAML exports - a failed export leaves the file it would replace as it was", async () => {
    // A row that can't be read, in the second chunk: the first is written before it fails
    const failing = Object.defineProperty({}, "a", {
      enumerable: true,
      get() {
        throw new Error("value can't be read");
      },
    });
    for (const [label, exporter] of [
      ["JSON", jsonExporter.exportToJSON],
      ["XML", xmlExporter.exportToXML],
      ["YAML", yamlExporter.exportToYAML],
    ]) {
      const filePath = path.join(outputDir, `keep.${label.toLowerCase()}`);
      fs.writeFileSync(filePath, "previous export");

      await assert.rejects(exporter([{ a: 1 }, failing], filePath, { chunkRows: 1 }), (error) => {
        assert.strictEqual(error.message, `${label} export failed: value can't be read`);
        assert.strictEqual(error.cause.message, "value can't be read");
        return true;
      });

      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export", label);
    }
    assert.deepStrictEqual(
      fs.readdirSync(outputDir).filter((name) => name.endsWith(".tmp")),
      [],
      "The temporary files should be removed"
    );
  });

  test("JSON, XML and YAML exports - a QVD with many fields is written in smaller chunks, the same file", async () => {
    const fields = Array.from({ length: 300 }, (_, i) => `field${i}`);
    const rows = Array.from({ length: 1000 }, (_, i) =>
      Object.fromEntries(fields.map((field, j) => [field, j % 2 ? `${field} ${i}` : i * j]))
    );
    for (const [label, exporter, cost] of [
      ["JSON", jsonExporter.exportToJSON, jsonExporter.memoryCost],
      ["XML", xmlExporter.exportToXML, xmlExporter.memoryCost],
      ["YAML", yamlExporter.exportToYAML, yamlExporter.memoryCost],
    ]) {
      const extension = label.toLowerCase();
      const wide = await exportText(exporter, rows, `wide.${extension}`);
      assert.strictEqual(
        withoutTimestamp(wide),
        withoutTimestamp(await exportText(exporter, rows, `wide-one-chunk.${extension}`, { chunkRows: rows.length })),
        label
      );
      assert.ok(Math.floor(cost.chunkCells / fields.length) < Math.min(rows.length, cost.chunkRows), label);
    }
  });

  test("JSON, XML and YAML exports - a chunk size that isn't a whole number of 1 or more fails before writing", async () => {
    for (const [label, exporter] of [
      ["JSON", jsonExporter.exportToJSON],
      ["XML", xmlExporter.exportToXML],
      ["YAML", yamlExporter.exportToYAML],
    ]) {
      const filePath = path.join(outputDir, `bad-chunks.${label.toLowerCase()}`);
      fs.writeFileSync(filePath, "previous export");
      for (const chunkRows of [0, -1, 2.5]) {
        await assert.rejects(
          exporter(makeRows(5), filePath, { chunkRows }),
          new RegExp(`^Error: ${label} export failed: chunkRows must be a whole number of 1 or more`),
          `${label} ${chunkRows}`
        );
      }
      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "previous export", label);
    }
  });

  test("Typed exports - blank text next to dates is null, and an empty cell in Excel", async () => {
    const when = new Date(Date.UTC(2024, 0, 2, 3, 4, 5));
    const rows = [{ when }, { when: "" }, { when: " " }];
    const file = (extension) => path.join(outputDir, `dates.${extension}`);

    // A timestamp is milliseconds, marked as a timestamp with no time zone
    await parquetExporter.exportToParquet(rows, file("parquet"));
    assert.deepStrictEqual(await readParquet(file("parquet")), {
      schema: { when: "TIMESTAMP(isAdjustedToUTC=false, MILLIS)?" },
      rows: [{ when }, { when: null }, { when: null }],
    });

    await avroExporter.exportToAvro(rows, file("avro"));
    const { schema, records } = await decodeAvro(fs.readFileSync(file("avro")));
    assert.deepStrictEqual(schema.fields, [{ name: "when", type: ["null", "long"] }]);
    assert.deepStrictEqual(
      records.map((record) => ({ ...record })),
      [{ when: when.getTime() }, { when: null }, { when: null }]
    );

    // Arrow reads a timestamp back as its milliseconds
    await arrowExporter.exportToArrow(rows, file("arrow"));
    assert.deepStrictEqual(readArrow(file("arrow")).rows, [
      { when: when.getTime() },
      { when: null },
      { when: null },
    ]);

    await sqliteExporter.exportToSQLite(rows, file("db"));
    assert.deepStrictEqual(querySqlite(file("db"), 'SELECT "when" FROM data'), [
      ["2024-01-02 03:04:05"],
      [null],
      [null],
    ]);

    await postgresExporter.exportToPostgres(rows, file("sql"), 0, {});
    const lines = fs.readFileSync(file("sql"), "utf8").split("\n");
    assert.ok(lines.includes('  "when" TIMESTAMP'), "The column should be a nullable TIMESTAMP");
    const values = lines.indexOf("VALUES");
    assert.deepStrictEqual(lines.slice(values + 1, values + 4), [
      "  ('2024-01-02 03:04:05'),",
      "  (NULL),",
      "  (NULL);",
    ]);

    await excelExporter.exportToExcel(rows, file("xlsx"));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file("xlsx"));
    const sheet = workbook.getWorksheet("Data");
    assert.deepStrictEqual(
      [2, 3, 4].map((row) => excelValue(sheet.getRow(row).getCell(1))),
      [when, null, null]
    );
  });

  test("Typed exports - a column of dates holds dates, and one of timestamps naive timestamps", async () => {
    const rows = makeDateRows();
    const file = (extension) => path.join(outputDir, `naive.${extension}`);

    await parquetExporter.exportToParquet(rows, file("parquet"));
    assert.deepStrictEqual(await readParquet(file("parquet")), {
      schema: { day: "DATE", at: "TIMESTAMP(isAdjustedToUTC=false, MILLIS)" },
      rows: rows.map((row) => ({ day: new Date(row.day.getTime()), at: row.at })),
    });
    // Not TIMESTAMP_MILLIS, which says UTC: pyarrow reads it as timestamp[ms, tz=UTC]
    assert.deepStrictEqual(await parquetAnnotations(file("parquet")), { day: "DATE" });

    await avroExporter.exportToAvro(rows, file("avro"));
    const { fileSchema, records } = await decodeAvro(fs.readFileSync(file("avro")));
    assert.deepStrictEqual(fileSchema.fields, [
      { name: "day", type: { type: "int", logicalType: "date" } },
      { name: "at", type: { type: "long", logicalType: "local-timestamp-millis" } },
    ]);
    // Days since 1970, and milliseconds
    assert.deepStrictEqual(
      records.map((record) => ({ ...record })),
      [
        { day: -78162, at: rows[0].at.getTime() },
        { day: 16814, at: rows[1].at.getTime() },
      ]
    );

    await arrowExporter.exportToArrow(rows, file("arrow"));
    const table = arrow.tableFromIPC(fs.readFileSync(file("arrow")));
    assert.deepStrictEqual(
      table.schema.fields.map((field) => [field.name, String(field.type), field.type.timezone ?? null]),
      [
        ["day", "Date32<DAY>", null],
        ["at", "Timestamp<MILLISECOND>", null],
      ],
      "A timestamp should have no time zone"
    );
    assert.deepStrictEqual(
      readArrow(file("arrow")).rows,
      rows.map((row) => ({ day: row.day.getTime(), at: row.at.getTime() }))
    );

    await sqliteExporter.exportToSQLite(rows, file("db"));
    assert.deepStrictEqual(querySqlite(file("db"), "SELECT day, at FROM data"), [
      ["1756-01-01", "2016-01-13 06:15:00"],
      ["2016-01-14", "2016-01-14 00:00:00"],
    ]);

    await postgresExporter.exportToPostgres(rows, file("sql"), 0, {});
    const lines = fs.readFileSync(file("sql"), "utf8").split("\n");
    const create = lines.indexOf('CREATE TABLE "qvd_data" (');
    assert.deepStrictEqual(lines.slice(create + 1, create + 3), [
      '  "day" DATE NOT NULL,',
      '  "at" TIMESTAMP NOT NULL',
    ]);
    const values = lines.indexOf("VALUES");
    assert.deepStrictEqual(lines.slice(values + 1, values + 3), [
      "  ('1756-01-01', '2016-01-13 06:15:00'),",
      "  ('2016-01-14', '2016-01-14 00:00:00');",
    ]);

    // A column of timestamps stays one when the rows exported all fall at midnight
    await postgresExporter.exportToPostgres(rows.slice(1), file("sql"), 0, {});
    assert.ok(fs.readFileSync(file("sql"), "utf8").includes('  "at" TIMESTAMP NOT NULL'));
  });

  test("Excel export - dates are formatted date cells, and a column with one before 1900-03-01 is ISO text", async () => {
    const since = [new CalendarDate(Date.UTC(1900, 2, 1)), new CalendarDate(Date.UTC(2016, 0, 14))];
    // Timestamps, one of them with milliseconds
    const precise = [new Date(Date.UTC(2016, 0, 13, 6, 15, 0, 250)), new Date(Date.UTC(2016, 0, 14))];
    const rows = makeDateRows().map((row, index) => ({
      ...row,
      since: since[index],
      precise: precise[index],
    }));
    const filePath = path.join(outputDir, "dates.xlsx");

    await excelExporter.exportToExcel(rows, filePath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.getWorksheet("Data");
    const cells = (column) =>
      [2, 3].map((row) => {
        const cell = sheet.getRow(row).getCell(column);
        return [excelValue(cell), cell.numFmt ?? null];
      });

    // Excel can't show 1756-01-01, so the whole column is text
    assert.deepStrictEqual(cells(1), [
      ["1756-01-01", null],
      ["2016-01-14", null],
    ]);
    assert.deepStrictEqual(cells(2), [
      [rows[0].at, "yyyy-mm-dd hh:mm:ss"],
      [rows[1].at, "yyyy-mm-dd hh:mm:ss"],
    ]);
    // exceljs reads a date back as a plain Date
    assert.deepStrictEqual(cells(3), [
      [new Date(since[0].getTime()), "yyyy-mm-dd"],
      [new Date(since[1].getTime()), "yyyy-mm-dd"],
    ]);
    // The milliseconds show, as SQLite and PostgreSQL write them
    assert.deepStrictEqual(cells(4), [
      [precise[0], "yyyy-mm-dd hh:mm:ss.000"],
      [precise[1], "yyyy-mm-dd hh:mm:ss.000"],
    ]);
    assert.deepStrictEqual(rows[0].day, makeDateRows()[0].day, "The rows should stay as they were");
  });

  test("Typed exports - a QVD's dates and timestamps come out as dates, as an export reads them", async () => {
    const read = async (name, maxRows) => {
      const qvdPath = path.join(__dirname, "..", "test-data", name);
      return (await readRows(qvdPath, { maxRows, dates: true })).data;
    };

    // Timestamps, one field tagged $timestamp and one with no tags
    const taxi = await read("chicago_taxi_rides/chicago_taxi_rides_2016_01.qvd", 100);
    const parquetPath = path.join(outputDir, "taxi.parquet");
    await parquetExporter.exportToParquet(taxi, parquetPath);
    const { schema, rows } = await readParquet(parquetPath);
    assert.strictEqual(schema.trip_start_timestamp, "TIMESTAMP(isAdjustedToUTC=false, MILLIS)");
    assert.strictEqual(schema.trip_end_timestamp, "TIMESTAMP(isAdjustedToUTC=false, MILLIS)");
    assert.deepStrictEqual(rows[0].trip_start_timestamp, new Date(Date.UTC(2016, 0, 13, 6, 15)));

    // Dates from 1756 on, in a field tagged $numeric and $integer
    const stockholm = await read("stockholm_temp/stockholm_temp.qvd", 1000);
    const sqlPath = path.join(outputDir, "stockholm.sql");
    await postgresExporter.exportToPostgres(stockholm, sqlPath, 2, {});
    const lines = fs.readFileSync(sqlPath, "utf8").split("\n");
    assert.ok(lines.includes('  "date" DATE NOT NULL,'), "The column should be a DATE");
    assert.ok(lines[lines.indexOf("VALUES") + 1].startsWith("  ('1756-01-01', "));

    // Excel can't show them, so they are text
    const excelPath = path.join(outputDir, "stockholm.xlsx");
    await excelExporter.exportToExcel(stockholm, excelPath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(excelPath);
    assert.strictEqual(excelValue(workbook.getWorksheet("Data").getRow(2).getCell(1)), "1756-01-01");

    // Every format with date types reads them so, and none other
    assert.deepStrictEqual(
      DataExporter.getExportFormats()
        .map(({ name }) => name)
        .filter((name) => DataExporter.writesDates(name)),
      ["arrow", "avro", "excel", "parquet", "postgres", "sqlite"]
    );
  });

  test("Typed exports - a field Qlik shows as days keeps the time of day its serials hold", async () => {
    const qvdPath = path.join(outputDir, "shown-as-days.qvd");
    const rows = [
      [new QvdDual(42382.75, "2016-1-13"), new QvdDual(42382, "2016-1-13")],
      [new QvdDual(42383.25, "2016-1-14"), new QvdDual(42383, "2016-1-14")],
    ];
    await new QvdDataFrame(rows, ["shownAsDays", "days"]).toQvd(qvdPath, {
      allowedDir: outputDir,
    });
    const result = await readRows(qvdPath, { dates: true });

    const parquetPath = path.join(outputDir, "shown-as-days.parquet");
    await parquetExporter.exportToParquet(result.data, parquetPath);

    assert.deepStrictEqual(await readParquet(parquetPath), {
      schema: { shownAsDays: "TIMESTAMP(isAdjustedToUTC=false, MILLIS)", days: "DATE" },
      rows: [
        { shownAsDays: new Date(Date.UTC(2016, 0, 13, 18)), days: new Date(Date.UTC(2016, 0, 13)) },
        { shownAsDays: new Date(Date.UTC(2016, 0, 14, 6)), days: new Date(Date.UTC(2016, 0, 14)) },
      ],
    });
  });

  test("Typed exports - with a time zone, timestamps are the instants they were, and dates stay dates", async () => {
    // A date, and timestamps either side of Chicago's change to CDT
    const rows = [
      { day: new CalendarDate(Date.UTC(2016, 2, 13)), at: new Date(Date.UTC(2016, 2, 13, 1, 45)) },
      { day: new CalendarDate(Date.UTC(2016, 2, 14)), at: new Date(Date.UTC(2016, 2, 13, 3, 0)) },
    ];
    const instants = [Date.UTC(2016, 2, 13, 7, 45), Date.UTC(2016, 2, 13, 8, 0)];
    const options = { timeZone: "America/Chicago" };
    const file = (extension) => path.join(outputDir, `zoned.${extension}`);

    // An instant: the logical type says so, and the older annotation, for older readers
    await parquetExporter.exportToParquet(rows, file("parquet"), options);
    assert.deepStrictEqual(await parquetAnnotations(file("parquet")), { day: "DATE", at: "TIMESTAMP_MILLIS" });
    assert.deepStrictEqual(await readParquet(file("parquet")), {
      schema: { day: "DATE", at: "TIMESTAMP(isAdjustedToUTC=true, MILLIS)" },
      rows: rows.map((row, index) => ({ day: new Date(row.day.getTime()), at: new Date(instants[index]) })),
    });

    await avroExporter.exportToAvro(rows, file("avro"), options);
    const { fileSchema, records } = await decodeAvro(fs.readFileSync(file("avro")));
    assert.deepStrictEqual(fileSchema.fields, [
      { name: "day", type: { type: "int", logicalType: "date" } },
      { name: "at", type: { type: "long", logicalType: "timestamp-millis" } },
    ]);
    assert.deepStrictEqual(
      records.map((record) => record.at),
      instants
    );

    // Arrow names the zone
    await arrowExporter.exportToArrow(rows, file("arrow"), options);
    const table = arrow.tableFromIPC(fs.readFileSync(file("arrow")));
    assert.deepStrictEqual(
      table.schema.fields.map((field) => [field.name, String(field.type), field.type.timezone ?? null]),
      [
        ["day", "Date32<DAY>", null],
        ["at", "Timestamp<MILLISECOND, America/Chicago>", "America/Chicago"],
      ]
    );
    assert.deepStrictEqual(
      readArrow(file("arrow")).rows,
      rows.map((row, index) => ({ day: row.day.getTime(), at: instants[index] }))
    );

    // SQLite keeps text, in UTC so that it sorts in time order
    await sqliteExporter.exportToSQLite(rows, file("db"), options);
    assert.deepStrictEqual(querySqlite(file("db"), "SELECT day, at FROM data"), [
      ["2016-03-13", "2016-03-13 07:45:00Z"],
      ["2016-03-14", "2016-03-13 08:00:00Z"],
    ]);

    // PostgreSQL reads each wall clock's offset into its instant
    await postgresExporter.exportToPostgres(rows, file("sql"), 0, options);
    const lines = fs.readFileSync(file("sql"), "utf8").split("\n");
    assert.ok(lines.includes("-- Timestamps: wall clocks read in America/Chicago, with their offsets from UTC"));
    const create = lines.indexOf('CREATE TABLE "qvd_data" (');
    assert.deepStrictEqual(lines.slice(create + 1, create + 3), [
      '  "day" DATE NOT NULL,',
      '  "at" TIMESTAMPTZ NOT NULL',
    ]);
    assert.deepStrictEqual(sqlValueLines(file("sql")), [
      "  ('2016-03-13', '2016-03-13 01:45:00-06'),",
      "  ('2016-03-14', '2016-03-13 03:00:00-05');",
    ]);
  });

  test("Typed exports - taxi trips either side of Chicago's change to CDT are a quarter hour apart as instants", async function () {
    this.timeout(60000);
    const taxi = (name) => path.join(__dirname, "..", "test-data", "chicago_taxi_rides", name);
    const field = "trip_start_timestamp";

    // Of every row, only this field, and only the trips from 01:00 to 03:59 on 2016-03-13.
    // qvdjs reads only within allowedDir, which is otherwise the working directory, and on
    // Windows the extension host's isn't the repository
    const trips = taxi("chicago_taxi_rides_2016_03.qvd");
    const df = await QvdDataFrame.fromQvd(trips, { fields: [field], duals: "both", allowedDir: path.dirname(trips) });
    const from = Date.UTC(2016, 2, 13, 1);
    const to = Date.UTC(2016, 2, 13, 4);
    const night = df.data.filter(([value]) => {
      const wallClock = value instanceof QvdDual ? qlikSerialToDate(value.number).getTime() : NaN;
      return wallClock >= from && wallClock < to;
    });
    // As the reader makes them: Dates whose UTC fields are the wall clocks
    const tags = [].concat(df.getFieldMetadata(field).tags?.String ?? []);
    const rows = await toRowObjects(night, [field], await findDateColumns(night, [tags]));
    const at = (hour, minute) => rows.filter((row) => row[field].getTime() === Date.UTC(2016, 2, 13, hour, minute));
    // The clocks skipped from 02:00 to 03:00, so no trip starts in between
    assert.deepStrictEqual([at(1, 45).length, at(3, 0).length], [1035, 1049]);
    assert.strictEqual(rows.filter((row) => row[field].getUTCHours() === 2).length, 0);
    const pair = [at(1, 45)[0], at(3, 0)[0]];

    // Read in Chicago, 01:45 CST and 03:00 CDT are a quarter hour apart
    const zonedPath = path.join(outputDir, "taxi-zoned.parquet");
    await parquetExporter.exportToParquet(pair, zonedPath, { timeZone: "America/Chicago" });
    const zoned = (await readParquet(zonedPath)).rows.map((row) => Number(row[field]));
    assert.deepStrictEqual(zoned, [Date.UTC(2016, 2, 13, 7, 45), Date.UTC(2016, 2, 13, 8, 0)]);

    // As wall clocks, an hour and a quarter
    const naivePath = path.join(outputDir, "taxi-naive.parquet");
    await parquetExporter.exportToParquet(pair, naivePath);
    const naive = (await readParquet(naivePath)).rows.map((row) => Number(row[field]));
    assert.deepStrictEqual([naive[1] - naive[0], zoned[1] - zoned[0]], [75 * 60000, 15 * 60000]);

    // January's first trip started at 06:15 CST, 12:15 UTC
    const january = await readRows(taxi("chicago_taxi_rides_2016_01.qvd"), { maxRows: 1, dates: true });
    const januaryPath = path.join(outputDir, "taxi-january.parquet");
    await parquetExporter.exportToParquet(january.data, januaryPath, { timeZone: "America/Chicago" });
    assert.strictEqual(Number((await readParquet(januaryPath)).rows[0][field]), Date.UTC(2016, 0, 13, 12, 15));
  });

  test("Typed exports - a QVD's times that Chicago's clocks skipped or showed twice follow the compatible rule", async () => {
    // Either side of and in the hour skipped on 2016-03-13, and the hour shown twice on
    // 2016-11-06, each as Qlik stores a timestamp: its serial, and the text it shows
    const wallClocks = [
      [2016, 3, 13, 1, 45],
      [2016, 3, 13, 2, 30],
      [2016, 3, 13, 3, 0],
      [2016, 11, 6, 0, 59],
      [2016, 11, 6, 1, 30],
      [2016, 11, 6, 2, 0],
    ].map(([year, month, day, hour, minute]) => new Date(Date.UTC(year, month - 1, day, hour, minute)));
    const dual = (date) =>
      new QvdDual(dateToQlikSerial(date), date.toISOString().slice(0, 19).replace("T", " "));
    const qvdPath = path.join(outputDir, "dst.qvd");
    await new QvdDataFrame(
      wallClocks.map((date) => [dual(date)]),
      ["at"]
    ).toQvd(qvdPath, { allowedDir: outputDir });
    const read = await readRows(qvdPath, { dates: true });
    assert.deepStrictEqual(
      read.data.map((row) => row.at.getTime()),
      wallClocks.map((date) => date.getTime())
    );

    // 02:30 is moved past the skipped hour, to 03:30 CDT, and 01:30 is the first, in CDT
    const options = { timeZone: "America/Chicago" };
    const shifts = {
      timeZone: "America/Chicago",
      moved: 1,
      ambiguous: 1,
      examples: { at: { moved: ["2016-03-13 02:30:00"], ambiguous: ["2016-11-06 01:30:00"] } },
    };
    const utc = [
      "2016-03-13 07:45:00Z",
      "2016-03-13 08:30:00Z",
      "2016-03-13 08:00:00Z",
      "2016-11-06 05:59:00Z",
      "2016-11-06 06:30:00Z",
      "2016-11-06 08:00:00Z",
    ];

    const instants = utc.map((text) => Date.parse(text.replace(" ", "T")));

    const parquetPath = path.join(outputDir, "dst.parquet");
    const parquetShifts = await parquetExporter.exportToParquet(read.data, parquetPath, options);
    assert.deepStrictEqual(
      (await readParquet(parquetPath)).rows.map((row) => Number(row.at)),
      instants
    );
    assert.deepStrictEqual(parquetShifts, shifts);

    const avroPath = path.join(outputDir, "dst.avro");
    const avroShifts = await avroExporter.exportToAvro(read.data, avroPath, options);
    assert.deepStrictEqual(
      (await decodeAvro(fs.readFileSync(avroPath))).records.map((record) => record.at),
      instants
    );
    assert.deepStrictEqual(avroShifts, shifts);

    // Arrow builds the column of instants on its own path
    const arrowPath = path.join(outputDir, "dst.arrow");
    const arrowShifts = await arrowExporter.exportToArrow(read.data, arrowPath, options);
    assert.deepStrictEqual(
      readArrow(arrowPath).rows.map((row) => row.at),
      instants
    );
    assert.deepStrictEqual(arrowShifts, shifts);

    const sqlitePath = path.join(outputDir, "dst.db");
    const sqliteShifts = await sqliteExporter.exportToSQLite(read.data, sqlitePath, options);
    assert.deepStrictEqual(
      querySqlite(sqlitePath, "SELECT at FROM data"),
      utc.map((text) => [text])
    );
    assert.deepStrictEqual(sqliteShifts, shifts);

    const sqlPath = path.join(outputDir, "dst.sql");
    const postgresShifts = await postgresExporter.exportToPostgres(read.data, sqlPath, 0, options);
    assert.deepStrictEqual(sqlValueLines(sqlPath), [
      "  ('2016-03-13 01:45:00-06'),",
      "  ('2016-03-13 03:30:00-05'),",
      "  ('2016-03-13 03:00:00-05'),",
      "  ('2016-11-06 00:59:00-05'),",
      "  ('2016-11-06 01:30:00-05'),",
      "  ('2016-11-06 02:00:00-06');",
    ]);
    assert.deepStrictEqual(postgresShifts, shifts);
  });

  test("Typed exports - a timestamp field named like a member every object has exports as any other", async () => {
    // In the hour Chicago's clocks skipped, and the hour they showed twice, so that the
    // conversion notes each under its field
    const rows = [
      {
        constructor: new Date(Date.UTC(2016, 2, 13, 2, 30)),
        toString: new Date(Date.UTC(2016, 10, 6, 1, 30)),
      },
    ];
    const filePath = path.join(outputDir, "members.db");
    const shifts = await sqliteExporter.exportToSQLite(rows, filePath, { timeZone: "America/Chicago" });
    assert.deepStrictEqual(querySqlite(filePath, 'SELECT "constructor", "toString" FROM data'), [
      ["2016-03-13 08:30:00Z", "2016-11-06 06:30:00Z"],
    ]);
    assert.deepStrictEqual(shifts, {
      timeZone: "America/Chicago",
      moved: 1,
      ambiguous: 1,
      examples: {
        constructor: { moved: ["2016-03-13 02:30:00"], ambiguous: [] },
        toString: { moved: [], ambiguous: ["2016-11-06 01:30:00"] },
      },
    });
  });

  test("Export - the time zone is asked about any timestamp in the rows exported, and only those", async () => {
    // A column whose first value is a date alone, and whose second is a timestamp
    const rows = [{ at: new CalendarDate(Date.UTC(2016, 0, 13)) }, { at: new Date(Date.UTC(2016, 0, 13, 6, 15)) }];
    // No CREATE TABLE, and UTC when asked for a time zone
    const answers = (items, options) =>
      options.title === "PostgreSQL Export - CREATE TABLE"
        ? items.find((item) => item.value === false)
        : items.find((item) => item.value === "UTC");

    // Both rows: the second is a timestamp, so the column is one of timestamps
    const bothPath = path.join(outputDir, "both.sql");
    const both = zoneDialogsTo(bothPath, answers);
    await DataExporter.exportData(rows, "postgres", "both", both.vscode, outputDir, 0, ["at"]);
    assert.deepStrictEqual(
      both.picks.map(({ options }) => options.title),
      ["PostgreSQL Export - CREATE TABLE", "Time Zone of the Timestamps"]
    );
    assert.deepStrictEqual(sqlValueLines(bothPath), [
      "  ('2016-01-13 00:00:00+00'),",
      "  ('2016-01-13 06:15:00+00');",
    ]);

    // The first row alone holds a date alone, so there is nothing to ask about
    const firstPath = path.join(outputDir, "first.sql");
    const first = zoneDialogsTo(firstPath, answers);
    await DataExporter.exportData(rows, "postgres", "first", first.vscode, outputDir, 1, ["at"]);
    assert.deepStrictEqual(
      first.picks.map(({ options }) => options.title),
      ["PostgreSQL Export - CREATE TABLE"]
    );
    assert.deepStrictEqual(sqlValueLines(firstPath), ["  ('2016-01-13');"]);
  });

  test("Export - the time zone is asked only for timestamps, and only by formats that can store one", async () => {
    const rows = makeDateRows();
    const fields = ["day", "at"];
    const parquetPath = path.join(outputDir, "asked.parquet");
    const asked = zoneDialogsTo(parquetPath, (items) => items.find((item) => item.value === "UTC"));
    assert.strictEqual(
      await DataExporter.exportData(rows, "parquet", "asked", asked.vscode, outputDir, 0, fields),
      parquetPath
    );
    assert.deepStrictEqual(
      asked.picks.map(({ options }) => options.title),
      ["Time Zone of the Timestamps"]
    );
    assert.strictEqual((await readParquet(parquetPath)).schema.at, "TIMESTAMP(isAdjustedToUTC=true, MILLIS)");

    // Without an answer, nothing is exported
    const cancelledPath = path.join(outputDir, "cancelled.parquet");
    const cancelled = zoneDialogsTo(cancelledPath, () => undefined);
    assert.strictEqual(
      await DataExporter.exportData(rows, "parquet", "cancelled", cancelled.vscode, outputDir, 0, fields),
      null
    );
    assert.ok(!fs.existsSync(cancelledPath), "A cancelled export should write nothing");

    // Dates alone have no time zone, and Excel can't store one: neither asks
    const days = zoneDialogsTo(path.join(outputDir, "days.parquet"), () =>
      assert.fail("An export of dates alone shouldn't ask for a time zone")
    );
    await DataExporter.exportData(rows.map(({ day }) => ({ day })), "parquet", "days", days.vscode, outputDir, 0, ["day"]);
    const excel = zoneDialogsTo(path.join(outputDir, "asked.xlsx"), () =>
      assert.fail("An export to Excel shouldn't ask for a time zone")
    );
    await DataExporter.exportData(rows, "excel", "asked", excel.vscode, outputDir, 0, fields);
    assert.deepStrictEqual([days.picks.length, excel.picks.length], [0, 0]);
  });

  test("Export - the time zone in the settings is offered first, and reaches the file and the report", async () => {
    // A date, and timestamps in and after the hour Chicago's clocks skipped
    const rows = [
      { day: new CalendarDate(Date.UTC(2016, 2, 13)), at: new Date(Date.UTC(2016, 2, 13, 2, 30)) },
      { day: new CalendarDate(Date.UTC(2016, 2, 13)), at: new Date(Date.UTC(2016, 2, 13, 3, 0)) },
    ];
    const filePath = path.join(outputDir, "setting.arrow");
    // Taking what is offered first, the settings' zone, an alias of America/Chicago
    const dialogs = zoneDialogsTo(filePath, (items) => items[0], "US/Central");
    const reports = [];
    await DataExporter.exportData(rows, "arrow", "setting", dialogs.vscode, outputDir, 0, ["day", "at"], {
      report: (shifts) => reports.push(shifts),
    });

    // The settings' zone, as Intl names it, no zone, UTC, this computer's zone unless it
    // is one of those, and the rest
    assert.strictEqual(dialogs.picks.length, 1);
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const labels = ["America/Chicago (default)", "No time zone", "UTC"];
    if (!["America/Chicago", "UTC"].includes(here)) {
      labels.push(here);
    }
    labels.push("Other time zone…");
    assert.deepStrictEqual(
      dialogs.picks[0].items.map((item) => item.label),
      labels
    );

    // 02:30 CST is 03:30 CDT, half an hour after 03:00 CDT
    const table = arrow.tableFromIPC(fs.readFileSync(filePath));
    assert.strictEqual(table.schema.fields[1].type.timezone, "America/Chicago");
    assert.deepStrictEqual(
      readArrow(filePath).rows.map((row) => row.at),
      [Date.UTC(2016, 2, 13, 8, 30), Date.UTC(2016, 2, 13, 8, 0)]
    );
    assert.deepStrictEqual(reports, [
      {
        timeZone: "America/Chicago",
        moved: 1,
        ambiguous: 0,
        examples: { at: { moved: ["2016-03-13 02:30:00"], ambiguous: [] } },
      },
    ]);
  });

  test("Export - any time zone VS Code knows can be chosen from the full list", async () => {
    const filePath = path.join(outputDir, "listed.db");
    const dialogs = zoneDialogsTo(filePath, (items) =>
      typeof items[0] === "string"
        ? items.find((name) => name === "Asia/Tokyo")
        : items.find((item) => item.label === "Other time zone…")
    );
    await DataExporter.exportData(makeDateRows(), "sqlite", "listed", dialogs.vscode, outputDir, 0, ["day", "at"]);
    assert.strictEqual(dialogs.picks.length, 2);
    // Every zone Intl lists, and UTC, which its list leaves out
    const listed = dialogs.picks[1].items;
    assert.ok(listed.length > 400 && listed.includes("UTC") && listed.includes("America/Chicago"));
    // Tokyo is 9 hours ahead of UTC
    assert.deepStrictEqual(querySqlite(filePath, "SELECT at FROM data"), [
      ["2016-01-12 21:15:00Z"],
      ["2016-01-13 15:00:00Z"],
    ]);
  });

  test("Export - a time zone in the settings that VS Code doesn't know refuses the export, naming it", async () => {
    const filePath = path.join(outputDir, "unknown.parquet");
    const dialogs = zoneDialogsTo(
      filePath,
      () => assert.fail("An export that is refused shouldn't ask anything"),
      "America/Chicgo"
    );
    await assert.rejects(
      DataExporter.exportData(makeDateRows(), "parquet", "unknown", dialogs.vscode, outputDir, 0, ["day", "at"]),
      (error) => {
        assert.strictEqual(error.setting, "ctrl-q-qvd-viewer.exportTimeZone");
        assert.match(error.message, /^The setting ctrl-q-qvd-viewer\.exportTimeZone names "America\/Chicgo", /);
        return true;
      }
    );
    assert.ok(!fs.existsSync(filePath), "A refused export should write nothing");

    // An export without timestamps doesn't use the setting, so it isn't refused
    const days = makeDateRows().map(({ day }) => ({ day }));
    assert.strictEqual(
      await DataExporter.exportData(days, "parquet", "unknown", dialogs.vscode, outputDir, 0, ["day"]),
      filePath
    );
  });

  suite("Ordinary Qlik field names, and QVDs with no rows (#159, #160, #161)", () => {
    // Names Qlik allows that Avro and XML don't, or that quote, bracket or delimit
    const AWKWARD_NAMES = ["Region", "2020", "2019", "Order Date", "%Key", 'na"me', "Size [cm]", "Ölstuga", "Customer.Name", "x,y", "it's", "Code", "Long ID", "Note"];
    // The last three are text that an export could take for numbers, or for nothing at all
    const AWKWARD_ROWS = [
      ["North", 1, 2, "2024-01-02", "k1", 'q"uote', "x]y", "ö", "Cust 1", "a,b", "bell\u0007", "007", "12345678901234567890", ""],
      ["South", 3, 4, "2024-02-03", "k2", null, "]", "å", "Cust 2", "c", "plain", "0042", "98765432109876543210", "  "],
      ["West", 5, 6.5, "2024-03-04", "k3", "'", "[", "é", "Cust 3", ";", "\\", "1e5", "00000000000000000001", " padded "],
    ];
    const emptyQvd = path.join(__dirname, "..", "test-data", "misc", "empty_qvd.qvd");
    let awkwardQvd;
    let exportSource;

    suiteSetup(async () => {
      exportSource = await import("../src/exportSource.mjs");
      awkwardQvd = path.join(outputDir, "awkward-names.qvd");
      await new QvdDataFrame(AWKWARD_ROWS, AWKWARD_NAMES).toQvd(awkwardQvd, { allowedDir: outputDir });
    });

    /**
     * Export a QVD to a format, through a QVD source as an export reads it
     * @param {string} qvd - The QVD
     * @param {string} format - csv, json, yaml, xml, xlsx, parquet, arrow, avro, sqlite, sql or qvs
     * @returns {Promise<string>} The file written
     */
    async function exportQvd(qvd, format) {
      const target = path.join(outputDir, `${path.basename(qvd, ".qvd")}-names.${format}`);
      const exporters = {
        csv: () => csvExporter.exportToCSV,
        json: () => jsonExporter.exportToJSON,
        yaml: () => yamlExporter.exportToYAML,
        xml: () => xmlExporter.exportToXML,
        xlsx: () => excelExporter.exportToExcel,
        parquet: () => parquetExporter.exportToParquet,
        arrow: () => arrowExporter.exportToArrow,
        avro: () => avroExporter.exportToAvro,
        sqlite: () => sqliteExporter.exportToSQLite,
        sql: () => (data, file) => postgresExporter.exportToPostgres(data, file, 0, { createTable: true, tableName: "t" }),
        qvs: () => (data, file) => qlikInlineExporter.exportToQlikInline(data, file, 0, "comma"),
      };
      const dates = ["xlsx", "parquet", "arrow", "avro", "sqlite", "sql"].includes(format);
      const source = await exportSource.openQvdSource(qvd, { dates });
      try {
        await exporters[format]()(source, target);
      } finally {
        await source.close();
      }
      return target;
    }

    /**
     * The field names a file holds, in its order
     * @param {string} format - The format
     * @param {string} file - The file
     * @param {number} [count] - How many fields it has
     * @returns {Promise<Array<string>>} The names
     */
    async function namesIn(format, file, count = AWKWARD_NAMES.length) {
      const text = () => fs.readFileSync(file, "utf8");
      switch (format) {
        case "csv":
          return Papa.parse(text()).data[0];
        case "json":
          return [...text().matchAll(/^ {6}("(?:[^"\\]|\\.)*"):/gm)].map((m) => JSON.parse(m[1])).slice(0, count);
        case "yaml":
          return [...text().matchAll(/^[- ] ('[^']*'|"[^"]*"|[^:\n]+):/gm)]
            .map((m) => yaml.load(m[1]))
            .slice(0, count)
            .map(String);
        case "xlsx": {
          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.readFile(file);
          return workbook.worksheets[0].getRow(1).values.slice(1).map((v) => v.richText?.map((r) => r.text).join("") ?? String(v));
        }
        case "parquet":
          // Not from readParquet(), whose objects list an integer-like name first
          return (await parquetFooter(file)).schema.slice(1).map((element) => element.name);
        case "arrow":
          return arrow.tableFromIPC(fs.readFileSync(file)).schema.fields.map((field) => field.name);
        case "sqlite": {
          const db = new DatabaseSync(file, { readOnly: true });
          try {
            return db.prepare("SELECT name FROM pragma_table_info('data')").all().map((row) => row.name);
          } finally {
            db.close();
          }
        }
        case "sql":
          return [...text().matchAll(/^ {2}("(?:[^"]|"")*") /gm)].map((m) => m[1].slice(1, -1).replaceAll('""', '"'));
        case "qvs":
          return Papa.parse(text().split("\n")[text().split("\n").indexOf("LOAD * INLINE [") + 1].replaceAll("]]", "]")).data[0];
      }
      throw new Error(`No reader for ${format}`);
    }

    /**
     * The rows a file holds, each as its values in the file's order. CSV, XML and a Qlik
     * script hold only text, so a number is its digits there
     * @param {string} format - The format
     * @param {string} file - The file
     * @param {Array<string>} [names] - Its fields
     * @returns {Promise<Array<Array<*>>>} The rows
     */
    async function rowsIn(format, file, names = AWKWARD_NAMES) {
      const text = () => fs.readFileSync(file, "utf8");
      const valuesOf = (row) => names.map((name) => row[name]);
      const ofDatabase = (db, table) => {
        try {
          return db.prepare(`SELECT * FROM ${table}`).all().map(valuesOf);
        } finally {
          db.close();
        }
      };
      switch (format) {
        case "csv":
          return Papa.parse(text()).data.slice(1);
        case "json":
          return JSON.parse(text()).data.map(valuesOf);
        case "yaml":
          return yaml.load(text()).map(valuesOf);
        case "xml": {
          // Blank text is kept, which xml-js otherwise drops
          const { record } = xmljs.xml2js(text(), { compact: true, captureSpacesBetweenElements: true }).data;
          return record.map((row) =>
            names.map((name) => {
              const element = row[xmlExporter.xmlElementName(name)];
              return element._attributes?.nil === "true" ? null : element._text ?? "";
            })
          );
        }
        case "xlsx":
          return (await readExcel(file))[0].rows.slice(1).map((cells) => cells.map(([value]) => value));
        case "parquet":
          return (await readParquet(file)).rows.map(valuesOf);
        case "arrow": {
          // By place: a row as Arrow's toJSON() gives it has no field named __proto__
          const table = arrow.tableFromIPC(fs.readFileSync(file));
          const vectors = names.map((_, c) => table.getChildAt(c));
          return Array.from({ length: table.numRows }, (_, r) =>
            vectors.map((vector) => (typeof vector.get(r) === "bigint" ? Number(vector.get(r)) : vector.get(r)))
          );
        }
        case "avro": {
          const { fileSchema, records } = await decodeAvro(fs.readFileSync(file));
          return records.map((record) => fileSchema.fields.map(({ name }) => record[name]));
        }
        case "sqlite":
          return ofDatabase(new DatabaseSync(file, { readOnly: true }), "data");
        case "sql": {
          // SQLite takes the statements the script is made of
          const db = new DatabaseSync(":memory:");
          db.exec(text());
          return ofDatabase(db, '"t"');
        }
        case "qvs": {
          const table = text().split("LOAD * INLINE [\n")[1].split("\n] (Delimiter is ','")[0];
          return Papa.parse(table.replaceAll("]]", "]"), { delimiter: "," }).data.slice(1);
        }
      }
      throw new Error(`No reader for ${format}`);
    }

    test("Every format gives back every value, text that looks like a number or nothing too", async () => {
      const asText = (rows, ofNull) => rows.map((row) => row.map((value) => (value === null ? ofNull : String(value))));
      const expected = {
        // Neither can tell a null from an empty text, when read by another program
        csv: asText(AWKWARD_ROWS, ""),
        qvs: asText(AWKWARD_ROWS, ""),
        // XML can't hold a control character
        xml: asText(AWKWARD_ROWS, null).map((row) => row.map((value) => value?.replace("\u0007", "\ufffd") ?? null)),
      };
      for (const format of ["csv", "json", "yaml", "xml", "xlsx", "parquet", "arrow", "avro", "sqlite", "sql", "qvs"]) {
        const rows = await rowsIn(format, await exportQvd(awkwardQvd, format));
        assert.deepStrictEqual(rows, expected[format] ?? AWKWARD_ROWS, format);
      }
    });

    test("Every format writes a QVD's fields in file order, an integer-like name in its place", async () => {
      for (const format of ["csv", "json", "yaml", "xlsx", "parquet", "arrow", "sqlite", "sql", "qvs"]) {
        const names = await namesIn(format, await exportQvd(awkwardQvd, format));
        assert.deepStrictEqual(names.slice(0, 3), ["Region", "2020", "2019"], format);
        assert.deepStrictEqual(names, AWKWARD_NAMES, format);
      }
    });

    test("Avro gives each field a name Avro takes, keeping the QVD's own as its doc", async () => {
      const { fileSchema, records } = await decodeAvro(fs.readFileSync(await exportQvd(awkwardQvd, "avro")));

      assert.deepStrictEqual(
        fileSchema.fields.map(({ name, doc }) => (doc === undefined ? name : [name, doc])),
        [
          "Region",
          ["_2020", "2020"],
          ["_2019", "2019"],
          ["Order_Date", "Order Date"],
          ["_Key", "%Key"],
          ["na_me", 'na"me'],
          ["Size__cm_", "Size [cm]"],
          ["_lstuga", "Ölstuga"],
          ["Customer_Name", "Customer.Name"],
          ["x_y", "x,y"],
          ["it_s", "it's"],
          "Code",
          ["Long_ID", "Long ID"],
          "Note",
        ]
      );
      assert.strictEqual(records.length, 3);
      assert.strictEqual(records[0].Order_Date, "2024-01-02");
      assert.strictEqual(records[1].na_me, null);
    });

    test("Avro's names stay apart, and a name Avro takes is never the one changed", () => {
      assert.deepStrictEqual(avroExporter.avroFieldNames(["a b", "a_b", "1", "", "ok"]), ["a_b_2", "a_b", "_1", "_", "ok"]);
    });

    test("XML writes a name it doesn't allow as XmlConvert does, and text it can hold", async () => {
      const text = fs.readFileSync(await exportQvd(awkwardQvd, "xml"), "utf8");
      // xml-js parses strictly: an element name with a space in it would fail here
      const records = xmljs.xml2js(text, { compact: true }).data.record;

      assert.deepStrictEqual(Object.keys(records[0]), [
        "Region",
        "_x0032_020",
        "_x0032_019",
        "Order_x0020_Date",
        "_x0025_Key",
        "na_x0022_me",
        "Size_x0020__x005B_cm_x005D_",
        "Ölstuga",
        "Customer.Name",
        "x_x002C_y",
        "it_x0027_s",
        "Code",
        "Long_x0020_ID",
        "Note",
      ]);
      // A character XML 1.0 can't hold, even as a reference, is the replacement character
      assert.strictEqual(records[0].it_x0027_s._text, "bell�");
      assert.ok(!text.includes("\u0007"));
    });

    test("A field named __proto__ is a field like any other in every format (#306)", async () => {
      // In the middle, before an integer-like name, and first
      const cases = {
        text: { names: ["Id", "__proto__", "2019"], rows: [[1, "one", 7], [2, null, 8], [3, "it's", 9]] },
        numbers: { names: ["__proto__", "Id"], rows: [[10, "a"], [20.5, "b"], [30, "c"]] },
      };
      for (const [name, { names, rows }] of Object.entries(cases)) {
        const qvd = path.join(outputDir, `proto-${name}.qvd`);
        await new QvdDataFrame(rows, names).toQvd(qvd, { allowedDir: outputDir });
        const asText = (ofNull) => rows.map((row) => row.map((value) => (value === null ? ofNull : String(value))));
        const expected = { csv: asText(""), qvs: asText(""), xml: asText(null) };
        for (const format of ["csv", "json", "yaml", "xml", "xlsx", "parquet", "arrow", "avro", "sqlite", "sql", "qvs"]) {
          const file = await exportQvd(qvd, format);
          let readAs = names;
          if (format === "xml" || format === "avro") {
            // Neither xml-js nor avsc can give back a field of this name: they are given
            // the file with another in its place, as long as it
            const bytes = fs.readFileSync(file, "latin1");
            assert.ok(bytes.includes("__proto__"), `${name}, ${format}`);
            fs.writeFileSync(file, bytes.replaceAll("__proto__", "__prote__"), "latin1");
            readAs = names.map((field) => field.replace("__proto__", "__prote__"));
          } else {
            assert.deepStrictEqual(await namesIn(format, file, names.length), names, `${name}, ${format}`);
          }
          assert.deepStrictEqual(await rowsIn(format, file, readAs), expected[format] ?? rows, `${name}, ${format}`);
        }
      }
    });

    test("SQLite's names stay apart without regard to case, and the first field keeps its own (#306)", async () => {
      const { sqliteColumnNames } = sqliteExporter;
      assert.deepStrictEqual(sqliteColumnNames(["id", "ID"]), ["id", "ID_2"]);
      // Never a name that another field has, in any case
      assert.deepStrictEqual(sqliteColumnNames(["id", "ID", "Id", "id_2"]), ["id", "ID_3", "Id_4", "id_2"]);
      assert.deepStrictEqual(sqliteColumnNames(["a", "A", "A_2"]), ["a", "A_3", "A_2"]);
      assert.deepStrictEqual(sqliteColumnNames(["a_2", "A_2", "a", "A"]), ["a_2", "A_2_2", "a", "A_3"]);
      // Only A to Z are the same in both cases to SQLite, and names that don't clash never change
      const apart = ["Å", "å", "É", "é", "x", "x ", 'x"', "", "K", "\u212a"];
      assert.deepStrictEqual(sqliteColumnNames(apart), apart);

      // SQLite itself agrees
      const names = ["id", "ID", "Id", "id_2", "Å", "å", "K", "\u212a"];
      const row = [1, "two", 3.5, null, "five", "six", "seven", "eight"];
      const qvd = path.join(outputDir, "case-clash.qvd");
      await new QvdDataFrame([row], names).toQvd(qvd, { allowedDir: outputDir });
      const file = await exportQvd(qvd, "sqlite");
      assert.deepStrictEqual(await namesIn("sqlite", file), ["id", "ID_3", "Id_4", "id_2", "Å", "å", "K", "\u212a"]);
      assert.deepStrictEqual(querySqlite(file, "SELECT * FROM data"), [row]);
    });

    test("Avro writes a field with a whole number that its long can't take as doubles, exactly (#306)", async () => {
      const farthest = Number.MAX_SAFE_INTEGER;
      const columns = {
        Most: [farthest, 1, 2],
        Least: [3, -farthest, 4],
        WithNull: [5, null, farthest],
        WithDecimal: [farthest, 0.5, 6],
        WithText: [farthest, "text", 7],
        // Negative numbers avsc's long writes as positive ones
        Negative: [-(2 ** 52) - 1, 8, 9],
        MostNegative: [10, -(farthest - 1), 11],
        // The farthest that stay whole numbers
        Within: [farthest - 1, -(2 ** 52), 12],
        Lowest: [-(2 ** 52), 13, 14],
      };
      const names = Object.keys(columns);
      const rows = [0, 1, 2].map((r) => names.map((name) => columns[name][r]));
      const qvd = path.join(outputDir, "farthest.qvd");
      await new QvdDataFrame(rows, names).toQvd(qvd, { allowedDir: outputDir });

      const { fileSchema, records } = await decodeAvro(fs.readFileSync(await exportQvd(qvd, "avro")));

      assert.deepStrictEqual(Object.fromEntries(fileSchema.fields.map(({ name, type }) => [name, type])), {
        Most: "double",
        Least: "double",
        WithNull: ["null", "double"],
        WithDecimal: "double",
        WithText: "string",
        Negative: "double",
        MostNegative: "double",
        Within: "long",
        Lowest: "long",
      });
      assert.deepStrictEqual(
        records.map((record) => names.map((name) => record[name])),
        rows.map((row) => row.map((value, c) => (names[c] === "WithText" ? String(value) : value)))
      );
    });

    test("A field stays whole numbers in Avro only for those that avsc writes exactly (#306)", () => {
      const long = avro.Type.forSchema("long");
      // Decoded here, as avsc's own reader could share a fault with its writer: seven bits
      // a byte, the lowest first, the sign in the last bit
      const decoded = (bytes) => {
        const bits = bytes.reduceRight((all, byte) => (all << 7n) | BigInt(byte & 0x7f), 0n);
        return (bits >> 1n) ^ -(bits & 1n);
      };
      const { emptyColumnType, takeColumnValue } = columnTypes;
      const fits = (value) => {
        const type = emptyColumnType();
        takeColumnValue(type, value);
        return type.fitsAvroLong;
      };
      const most = Number.MAX_SAFE_INTEGER - 1;
      for (const value of [0, -1, 2 ** 31, -(2 ** 31) - 1, 2 ** 52 + 1, most - 1, most, -(2 ** 52) + 1, -(2 ** 52)]) {
        assert.ok(fits(value), String(value));
        assert.strictEqual(decoded(long.toBuffer(value)), BigInt(value));
      }
      for (const value of [-(2 ** 52) - 1, -(2 ** 52) - 2, -most, most + 1, -most - 1]) {
        assert.ok(!fits(value), String(value));
      }
    });

    test("An XML name keeps text that looks encoded apart from an encoded character", () => {
      assert.strictEqual(xmlExporter.xmlElementName("_x0020_"), "_x005F_x0020_");
      assert.strictEqual(xmlExporter.xmlElementName(" "), "_x0020_");
      assert.strictEqual(xmlExporter.xmlElementName("a:b"), "a_x003A_b");
      assert.strictEqual(xmlExporter.xmlElementName("ok-1.x"), "ok-1.x");
    });

    test("XML writes fields named as xml-js's own keys like any other (#306)", async () => {
      // Read by xml-js's list form, in which a name is a value and never a key
      const recordsOf = (text) =>
        xmljs
          .xml2js(text, { compact: false })
          .elements.find(({ name }) => name === "data")
          .elements.map(({ elements }) =>
            elements.map(({ name, attributes, elements: inside }) => [
              name,
              attributes?.nil === "true" ? null : (inside ?? []).map(({ type, text }) => `${type}: ${text}`).join(),
            ])
          );
      // Those its compact form takes for something else, and those its code or a plain
      // object trips over
      const names = ["_text", "_comment", "_cdata", "_doctype", "_declaration", "_instruction", "_attributes", "hasOwnProperty", "__proto__"];
      const values = names.map((name) => `the value of ${name}`);
      const qvd = path.join(outputDir, "reserved.qvd");
      await new QvdDataFrame([values, names.map(() => null)], names).toQvd(qvd, { allowedDir: outputDir });

      assert.deepStrictEqual(recordsOf(fs.readFileSync(await exportQvd(qvd, "xml"), "utf8")), [
        names.map((name, i) => [name, `text: ${values[i]}`]),
        names.map((name) => [name, null]),
      ]);

      // Keys that a row given in an array has beyond the columns
      const rows = [{ Id: 1 }, Object.fromEntries([["Id", 2], ...names.map((name, i) => [name, values[i]])])];
      assert.deepStrictEqual(recordsOf(await exportText(xmlExporter.exportToXML, rows, "reserved-extra.xml")), [
        [["Id", "text: 1"]],
        [["Id", "text: 2"], ...names.map((name, i) => [name, `text: ${values[i]}`])],
      ]);
    });

    test("XML values read back as they were, with text that looks escaped and carriage returns too (#306)", async () => {
      /**
       * The text of each element within a record, as a parser that follows XML 1.0 reads it
       * @param {string} text - The document
       * @returns {Array<string>} The texts, in order
       */
      const textsIn = (text) => {
        const texts = [];
        let current = "";
        const parser = new SaxesParser();
        parser.on("opentag", () => (current = ""));
        parser.on("text", (part) => (current += part));
        parser.on("closetag", ({ name }) => name === "Value" && texts.push(current));
        parser.write(text).close();
        return texts;
      };
      // The parser does as the standard says: it turns a plain carriage return into a line
      // feed, keeps one given by reference, and unescapes once
      assert.deepStrictEqual(
        textsIn("<r><Value>a\r\nb\rc</Value><Value>a&#xD;\nb&#xD;c</Value><Value>&amp;amp;</Value></r>"),
        ["a\nb\nc", "a\r\nb\rc", "&amp;"]
      );

      const values = [
        "A &amp; B",
        "&amp;lt;",
        "&amp;amp;",
        "&lt;b&gt;",
        "&#xD;",
        "a & b &",
        "a\r\nb",
        "a\rb",
        "\r",
        "a\nb",
        "a\tb",
        "  both ends  ",
        "]]>",
        "<b>\"quoted\" 'too'</b>",
        "",
      ];
      const text = await exportText(xmlExporter.exportToXML, values.map((value) => ({ Value: value })), "values.xml");
      assert.deepStrictEqual(textsIn(text), values);
      assert.ok(text.includes("<Value>A &amp;amp; B</Value>"));
      assert.ok(text.includes("<Value>a&#xD;\nb</Value>"));
    });

    test("XML gives each column an element of its own, and writes a row's own keys only", async () => {
      const namesOf = (columns) => columns.map(xmlExporter.xmlElementNamer(columns));
      // The empty name encodes as _ does, and a valid name keeps its own, first or not
      assert.deepStrictEqual(namesOf(["", "_"]), ["__2", "_"]);
      assert.deepStrictEqual(namesOf(["_", ""]), ["_", "__2"]);
      // Two names whose encodings read the same, and a number that would clash again
      assert.deepStrictEqual(namesOf(["_x0001\u0001", "\u0001x0001_"]), ["_x0001_x0001_", "_x0001_x0001__2"]);
      assert.deepStrictEqual(namesOf(["", "_", "__2"]), ["__3", "_", "__2"]);

      // Rows given as an array: the second lacks constructor, which isn't the prototype's
      const text = await exportText(
        xmlExporter.exportToXML,
        [
          { constructor: 1, "": "empty", _: "underscore" },
          { "": "empty 2", _: "underscore 2" },
        ],
        "own-keys.xml"
      );
      // Read as text: xml-js's own reader takes an element named constructor for Object's
      const records = [...text.matchAll(/<record>([\s\S]*?)<\/record>/g)].map((m) => m[1].replace(/\s+/g, ""));
      assert.deepStrictEqual(records, [
        "<constructor>1</constructor><__2>empty</__2><_>underscore</_>",
        "<__2>empty2</__2><_>underscore2</_>",
      ]);
    });

    test("JSON's own row writer writes what JSON.stringify does, in the columns' order", () => {
      // An extra key, a missing column, an undefined value, -0 and an empty row
      const rows = [
        { a: 'x"y', b: 1.5, c: null, d: undefined },
        { a: "", b: -0, c: true, e: "extra" },
        {},
      ];
      const head = '{\n  "data": [';
      const expected = JSON.stringify({ data: rows }, null, 2).slice(head.length, -"\n  ]\n}".length);
      assert.strictEqual(jsonExporter.rowsText(rows, ["a", "b", "c", "d"], true), expected);

      // An integer-like name stays where the columns put it, which Object.keys() wouldn't
      assert.strictEqual(
        jsonExporter.rowsText([{ b: 2, 2020: 1 }], ["b", "2020"], false),
        '\n    {\n      "b": 2,\n      "2020": 1\n    }'
      );
    });

    test("SQLite and the Qlik script keep names and values that quote, bracket or delimit", async () => {
      const db = new DatabaseSync(await exportQvd(awkwardQvd, "sqlite"), { readOnly: true });
      try {
        const row = db.prepare('SELECT "na""me", "Size [cm]", "x,y" FROM data LIMIT 1').get();
        assert.deepStrictEqual({ ...row }, { 'na"me': 'q"uote', "Size [cm]": "x]y", "x,y": "a,b" });
      } finally {
        db.close();
      }

      const script = fs.readFileSync(await exportQvd(awkwardQvd, "qvs"), "utf8").split("\n");
      const table = script.slice(script.indexOf("LOAD * INLINE [") + 1, script.indexOf("] (Delimiter is ',');"));
      assert.strictEqual(table.length, 4);
      // A ] doubled, so it doesn't end the table, and a value with the delimiter quoted, not made a space
      assert.strictEqual(table[0], 'Region,2020,2019,Order Date,%Key,na"me,Size [cm]],Ölstuga,Customer.Name,"x,y",it\'s,Code,Long ID,Note');
      assert.strictEqual(table[1], 'North,1,2,2024-01-02,k1,q"uote,x]]y,ö,Cust 1,"a,b",bell\u0007,007,12345678901234567890,');
    });

    test("A QVD with no rows keeps its fields in every format that holds them", async () => {
      for (const format of ["csv", "xlsx", "parquet", "arrow", "sqlite", "sql", "qvs"]) {
        assert.deepStrictEqual(await namesIn(format, await exportQvd(emptyQvd, format)), ["Country", "Year", "Sales"], format);
      }
      const { fileSchema, records } = await decodeAvro(fs.readFileSync(await exportQvd(emptyQvd, "avro")));
      assert.deepStrictEqual(fileSchema.fields.map(({ name }) => name), ["Country", "Year", "Sales"]);
      assert.strictEqual(records.length, 0);
      // Its table is made, with no rows to insert
      const sql = fs.readFileSync(path.join(outputDir, "empty_qvd-names.sql"), "utf8");
      assert.ok(sql.includes('CREATE TABLE "t" ('));
      assert.ok(!sql.includes("INSERT INTO"));
      assert.ok(!sql.includes("NOT NULL"), "no row says a field holds no nulls");
      // The Qlik script still puts Verbatim back
      const script = fs.readFileSync(path.join(outputDir, "empty_qvd-names.qvs"), "utf8");
      assert.ok(
        script.endsWith(
          [...VERBATIM_ON, "", "DataTable:", "LOAD * INLINE [", "Country,Year,Sales", "] (Delimiter is ',');", "", ...VERBATIM_BACK].join("\n")
        ),
        script
      );
    });

    test("Parquet writes a QVD with no rows as text fields that can hold nulls", async () => {
      // arrow-rs refuses a file whose list of row groups is empty, as hyparquet-writer writes it
      const file = await exportQvd(emptyQvd, "parquet");
      assert.deepStrictEqual(await readParquet(file), {
        schema: { Country: "UTF8?", Year: "UTF8?", Sales: "UTF8?" },
        rows: [],
      });
      assert.deepStrictEqual((await parquetFooter(file)).row_groups.map((group) => group.num_rows), [0n]);
    });
  });
});
