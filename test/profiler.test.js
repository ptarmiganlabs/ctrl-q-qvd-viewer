const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

let QvdReader;
let qvdProfiler;
let qvdStatistics;

const testData = path.join(__dirname, "..", "test-data");

/**
 * Build rows of one field, holding each value the given number of times, in order
 * @param {Array<[*, number]>} counts - Each value and how many rows hold it
 * @returns {Array<Object>} Array of row objects
 */
function makeFieldRows(counts) {
  return counts.flatMap(([value, count]) => Array.from({ length: count }, () => ({ field: value })));
}

/**
 * Read every row of a QVD in the test data, with its header
 * @param {string} name - File path within test-data
 * @returns {Promise<{data: Array<Object>, metadata: object}>} The rows and the header
 */
async function readTestData(name) {
  const result = await new QvdReader().read(path.join(testData, name), 0);
  assert.strictEqual(result.error, null);
  return result;
}

suite("Profiler Test Suite", () => {
  suiteSetup(async () => {
    QvdReader = await require("../src/qvdReader.cjs");
    qvdProfiler = await import("../src/qvdProfiler.mjs");
    qvdStatistics = await import("../src/qvdStatistics.mjs");
  });

  suite("Distinct values (#157)", () => {
    test("Every distinct value is counted, past the values the distribution shows", () => {
      // 2,000 values, each in 50 rows, interleaved
      const data = Array.from({ length: 100000 }, (_, i) => ({ field: `v${i % 2000}` }));

      const [field] = qvdProfiler.profileFields(data, ["field"], 1000).fields;

      assert.strictEqual(field.uniqueValues, 2000);
      assert.strictEqual(field.truncated, true);
      assert.strictEqual(field.distributions.length, 1000);
      assert.ok(field.distributions.every((entry) => entry.count === 50));
      assert.strictEqual(field.qualityMetrics.cardinality.level, "Low");
      assert.strictEqual(field.qualityMetrics.cardinality.ratio, 0.02);
      assert.strictEqual(field.qualityMetrics.distribution.evennessScore.toFixed(3), "1.000");
    });

    test("The distribution shows the most frequent values, not the first ones", () => {
      // 1,000 values once each, then one value in most rows
      const data = makeFieldRows([
        ...Array.from({ length: 1000 }, (_, i) => [`once${i}`, 1]),
        ["UNKNOWN", 50000],
      ]);

      const [field] = qvdProfiler.profileFields(data, ["field"], 1000).fields;

      assert.strictEqual(field.uniqueValues, 1001);
      assert.deepStrictEqual(field.distributions[0], { value: "UNKNOWN", count: 50000, percentage: "98.04" });
      assert.strictEqual(field.distributions.length, 1000);
      // Values as frequent keep the order they first occur in
      assert.strictEqual(field.distributions[1].value, "once0");
      assert.strictEqual(field.distributions[999].value, "once998");
      assert.strictEqual(field.qualityMetrics.uniqueness.topDuplicates[0].value, "UNKNOWN");
    });

    test("Unique values match the file's distinct values in lego/sets.qvd", async () => {
      const { data, metadata } = await readTestData("lego/sets.qvd");
      const fieldNames = metadata.fields.map((field) => field.name);

      const results = qvdProfiler.profileFields(data, fieldNames).fields;

      // Its fields hold neither nulls nor empty text, so each symbol is one value
      assert.deepStrictEqual(
        results.map((result) => [result.fieldName, result.uniqueValues]),
        metadata.fields.map((header) => [header.name, header.noOfSymbols])
      );
    });
  });

  suite("Modes", () => {
    test("At most MAX_MODES modes are listed, the smallest, with how many there are", () => {
      const count = qvdStatistics.MAX_MODES * 3;
      // Every value twice, largest first
      const data = Array.from({ length: count * 2 }, (_, i) => ({ v: count - (i % count) }));

      const stats = qvdStatistics.calculateStatistics(data, "v");

      assert.strictEqual(stats.descriptive.modeCount, count);
      assert.strictEqual(stats.descriptive.mode.length, qvdStatistics.MAX_MODES);
      assert.deepStrictEqual(
        stats.descriptive.mode,
        Array.from({ length: qvdStatistics.MAX_MODES }, (_, i) => i + 1)
      );
    });

    test("A field with no repeated value has no mode, and counts none", () => {
      const data = Array.from({ length: 10 }, (_, i) => ({ v: i }));

      const stats = qvdStatistics.calculateStatistics(data, "v");

      assert.deepStrictEqual(stats.descriptive.mode, []);
      assert.strictEqual(stats.descriptive.modeCount, 0);
    });
  });

  suite("Constant fields (#238)", () => {
    test("A field of one value, profiled from a QVD a chunk at a time, is constant, not skewed", async () => {
      const { QvdDataFrame } = await import("qvdjs");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-constant-"));
      const file = path.join(dir, "constant.qvd");
      try {
        const rows = Array.from({ length: 5000 }, (_, i) => [i, "Y"]);
        await new QvdDataFrame(rows, ["id", "flag"]).toQvd(file, { allowedDir: dir });

        const { fields } = await qvdProfiler.profileFile(file, ["id", "flag"], { chunkRows: 1000 });
        const [id, flag] = fields.map((field) => field.qualityMetrics);

        assert.strictEqual(flag.distribution.skewness, "Constant (one value)");
        assert.strictEqual(flag.distribution.isSkewed, false);
        assert.ok(flag.assessment.warnings.every((warning) => !/skewed/i.test(warning)));
        assert.strictEqual(flag.assessment.color, "green");
        // A field of many values is classified as before
        assert.strictEqual(id.distribution.skewness, "Very Even");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  suite("The profiling QVS script (#160, #250, #253)", () => {
    /**
     * A field's profiling results, as the QVS script takes them
     * @param {string} fieldName - The field
     * @param {Array<object>} distributions - Its distribution
     * @param {object} [more] - Other results
     * @returns {object} The results
     */
    const field = (fieldName, distributions, more = {}) => ({
      fieldName,
      totalRows: 3,
      uniqueValues: distributions.filter((dist) => !dist.nullOrEmpty).length,
      distributions,
      truncated: false,
      ...more,
    });

    /**
     * The script's lines that aren't comments or blank, between those that set Verbatim to
     * 1 and those that put it back, which are to be its first two and its last two (#253)
     * @param {string} script - The script
     * @returns {Array<string>} The lines
     */
    const statements = (script) => {
      const lines = script.split("\n").filter((line) => line && !line.startsWith("//"));
      assert.deepStrictEqual(lines.slice(0, 2), ["LET vCtrlQVerbatim = Verbatim;", "SET Verbatim = 1;"]);
      assert.deepStrictEqual(lines.slice(-2), ["LET Verbatim = vCtrlQVerbatim;", "LET vCtrlQVerbatim = Null();"]);
      return lines.slice(2, -2);
    };

    const LOAD =
      "LOAD If(NullOrEmpty = 1, Null(), If(Len(Value) > Len(Trim(Value)), Text(Value), Value)) AS Value, " +
      "Count, Percentage, NullOrEmpty,";

    test("Every field's values load into one table, named by a column of their own, quoted as Qlik reads them", () => {
      const script = qvdProfiler.generateQvsScript(
        [
          field("Size [cm]", [{ value: "x]y", count: 2, percentage: "66.67" }, { value: "a,b", count: 1, percentage: "33.33" }]),
          field("it's", [{ value: "plain", count: 3, percentage: "100.00" }]),
        ],
        "test.qvd",
        { delimiter: "comma" }
      );

      assert.deepStrictEqual(statements(script), [
        "Distribution:",
        `${LOAD} 'Size [cm]' AS Field INLINE [`,
        "Value,Count,Percentage,NullOrEmpty",
        "x]]y,2,66.67,0",
        '"a,b",1,33.33,0',
        "] (Delimiter is ',');",
        "Concatenate (Distribution)",
        `${LOAD} 'it''s' AS Field INLINE [`,
        "Value,Count,Percentage,NullOrEmpty",
        "plain,3,100.00,0",
        "] (Delimiter is ',');",
      ]);
    });

    test("A line break in a field or file name is a space in a comment, and Chr() in the Field column, so the script stays whole", () => {
      const script = qvdProfiler.generateQvsScript(
        [field("Order\r\nDate", [{ value: "2024", count: 3, percentage: "100.00" }])],
        "sales\nQ1.qvd",
        { delimiter: "pipe" }
      );
      const lines = script.split("\n");

      assert.ok(lines.includes("// Source QVD: sales Q1.qvd"), script);
      assert.ok(lines.includes("// Field: Order Date"), script);
      // Every line is a comment, a blank line, or one of the statements
      assert.deepStrictEqual(statements(script), [
        "Distribution:",
        // The Field column holds the QVD's name, line breaks and all
        `${LOAD} 'Order' & Chr(13) & Chr(10) & 'Date' AS Field INLINE [`,
        "Value|Count|Percentage|NullOrEmpty",
        "2024|3|100.00|0",
        "] (Delimiter is '|');",
      ]);
    });

    test("A value starting with a quote, after blanks or not, is quoted, so Qlik keeps its quotes and the fields after it", () => {
      const values = ["'abc'", " 'abc' ", "'s-Hertogenbosch", "it's", "''", ' "x" ', "a'"];
      const script = qvdProfiler.generateQvsScript(
        [field("v", values.map((value) => ({ value, count: 1, percentage: "14.29" })))],
        "test.qvd",
        { delimiter: "semicolon" }
      );

      assert.deepStrictEqual(statements(script).slice(3, -1), [
        `"'abc'";1;14.29;0`,
        `" 'abc' ";1;14.29;0`,
        // A quote Qlik wouldn't take away still opens a quote, which runs on past the delimiter
        `"'s-Hertogenbosch";1;14.29;0`,
        "it's;1;14.29;0",
        `"''";1;14.29;0`,
        `" ""x"" ";1;14.29;0`,
        "a';1;14.29;0",
      ]);
    });

    test("A value with a blank or a tab at either end is quoted once, with every delimiter, so Qlik keeps them (#253)", () => {
      // The last two need no quotes: Qlik takes neither hard spaces nor a blank inside a value away
      const values = [" a", "a ", "  a  ", " ", "\ta", "a\t", " [b] ", "a\n", "\u00a0a\u00a0", "a b"];
      const written = ['" a"', '"a "', '"  a  "', '" "', '"\ta"', '"a\t"', '" [b]] "', '"a "', "\u00a0a\u00a0", "a b"];
      for (const [delimiter, char] of [["tab", "\t"], ["pipe", "|"], ["comma", ","], ["semicolon", ";"]]) {
        const script = qvdProfiler.generateQvsScript(
          [field("v", values.map((value) => ({ value, count: 1, percentage: "10.00" })))],
          "test.qvd",
          { delimiter }
        );

        assert.deepStrictEqual(
          statements(script).slice(3, -1),
          written.map((value) => [value, "1", "10.00", "0"].join(char)),
          delimiter
        );
      }
    });

    test("Verbatim is set once before the first field's values and put back once after the last's, and not without any (#253)", () => {
      const value = { value: " a", count: 3, percentage: "100.00" };
      const script = qvdProfiler.generateQvsScript([field(" x ", [value]), field("y", [value])], "test.qvd", { delimiter: "comma" });

      assert.deepStrictEqual(statements(script), [
        "Distribution:",
        // A literal keeps the blanks of the field's name
        `${LOAD} ' x ' AS Field INLINE [`,
        "Value,Count,Percentage,NullOrEmpty",
        '" a",3,100.00,0',
        "] (Delimiter is ',');",
        "Concatenate (Distribution)",
        `${LOAD} 'y' AS Field INLINE [`,
        "Value,Count,Percentage,NullOrEmpty",
        '" a",3,100.00,0',
        "] (Delimiter is ',');",
      ]);
      assert.strictEqual(script.split("Verbatim = ").length - 1, 4, script);

      assert.ok(!qvdProfiler.generateQvsScript([], "test.qvd").includes("Verbatim"));
    });

    test("A value of blanks only is quoted, so its line doesn't start with blanks and a tab Qlik would take away", () => {
      const script = qvdProfiler.generateQvsScript(
        [field("v", [{ value: "  ", count: 1, percentage: "50.00" }, { value: "a", count: 1, percentage: "50.00" }])],
        "test.qvd",
        { delimiter: "tab" }
      );

      assert.deepStrictEqual(statements(script).slice(3, -1), ['"  "\t1\t50.00\t0', "a\t1\t50.00\t0"]);
    });

    test("The rows with no value are a row of their own, marked, with no value, kept whatever the row limit", () => {
      const distributions = [
        { value: "a", count: 4, percentage: "40.00" },
        // A value that reads as the no-value row does is still a value
        { value: "(NULL/Empty)", count: 3, percentage: "30.00" },
        { value: "b", count: 1, percentage: "10.00" },
        { value: "(NULL/Empty)", count: 2, percentage: "20.00", nullOrEmpty: true },
      ];
      const script = qvdProfiler.generateQvsScript(
        [field("v", distributions, { totalRows: 10, uniqueValues: 5, truncated: true })],
        "test.qvd",
        { delimiter: "comma", maxRows: 2 }
      );
      const lines = script.split("\n");

      assert.deepStrictEqual(statements(script), [
        "Distribution:",
        `${LOAD} 'v' AS Field INLINE [`,
        "Value,Count,Percentage,NullOrEmpty",
        "a,4,40.00,0",
        "(NULL/Empty),3,30.00,0",
        // Its Value is written, and made null by the LOAD, so the line doesn't start with
        // the delimiter
        "(NULL/Empty),2,20.00,1",
        "] (Delimiter is ',');",
      ]);
      assert.ok(lines.includes("// Null or empty rows: 2"), script);
      // The counts of values leave the no-value row out
      assert.ok(lines.includes("// WARNING: Distribution truncated to top 3 values"), script);
      assert.ok(lines.includes("// NOTE: Exporting top 2 values out of 3 total"), script);

      // With a tab, which Qlik could take away with the blanks at the start of a line, too
      const tabbed = qvdProfiler.generateQvsScript([field("v", distributions)], "test.qvd", { delimiter: "tab" });
      assert.ok(tabbed.split("\n").includes("(NULL/Empty)\t2\t20.00\t1"), tabbed);
      assert.ok(!tabbed.split("\n").some((line) => line.startsWith("\t")), tabbed);
    });

    test("Profiling marks its no-value row, so the script tells it from a value that reads the same", () => {
      const data = makeFieldRows([["(NULL/Empty)", 2], ["x", 3], [null, 1], ["", 1]]);
      const { fields } = qvdProfiler.profileFields(data, ["field"]);

      assert.deepStrictEqual(fields[0].distributions, [
        { value: "x", count: 3, percentage: "42.86" },
        { value: "(NULL/Empty)", count: 2, percentage: "28.57" },
        { value: "(NULL/Empty)", count: 2, percentage: "28.57", nullOrEmpty: true },
      ]);
      // As the webview sends the results back to be exported
      const script = qvdProfiler.generateQvsScript(structuredClone(fields), "test.qvd", { delimiter: "comma" });
      assert.deepStrictEqual(statements(script).slice(3, -1), ["x,3,42.86,0", "(NULL/Empty),2,28.57,0", "(NULL/Empty),2,28.57,1"]);
    });
  });
});
