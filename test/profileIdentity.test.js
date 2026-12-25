const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

let QvdReader;
let QvdDataFrame;
let QvdDual;
let legacy;
let legacyStatistics;
let legacyStrings;
let legacyRange;
let legacyDistribution;
let legacyGaps;
let legacyTrends;
let cellValue;
let qvdDates;
let dateDetection;
let temporalAnalysis;
let dateRange;
let stringFeatures;
let profiler;
let fieldSummary;
let columnScan;
let memoryGuard;
let setupMessageHandler;
let dir;
let crafted;

const testData = path.join(__dirname, "..", "test-data");

/**
 * A seeded generator of numbers from 0 to 1, so that the crafted file is the same each run
 * @param {number} seed - The seed
 * @returns {function(): number} The generator
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Rows of awkward values: different symbols that show the same text, duals of one
 * text and two numbers, numbers in text, blanks, nulls and formats to find
 * @param {number} count - Rows
 * @returns {{rows: Array<Array<*>>, columns: Array<string>}} The rows, as qvdjs writes them
 */
function awkwardRows(count) {
  const random = mulberry32(162);
  const pick = (values) => values[Math.floor(random() * values.length)];
  const amounts = [0, 1.5, "1.50", 2, 2.25, 1e21, "1e+21", 12345678901234568, "12345678901234568", -3, 100, 7];
  const days = [
    new QvdDual(43831.25, "2020-01-01"),
    new QvdDual(43831.75, "2020-01-01"),
    new QvdDual(43832, "2020-01-02"),
    new QvdDual(43840.5, "2020-01-10 12:00"),
    new QvdDual(43900, "2020-03-10"),
    new QvdDual(44000, "2020-06-18"),
  ];
  const codes = [
    "ann@example.com",
    "bob@example.org",
    "+46 70 123 4567",
    "https://example.com/a",
    "0901",
    "007",
    "Item 9",
    "Item 10",
    "Åsa Öberg",
    "  padded ",
    "2021-05-06",
    "",
  ];
  const rows = [];
  for (let i = 0; i < count; i++) {
    const r = random();
    rows.push([
      r < 0.04 ? null : r < 0.06 ? " " : pick(amounts),
      r < 0.05 ? null : r < 0.07 ? "" : pick(days),
      r < 0.03 ? null : pick(codes),
      Math.floor(random() * 40) - 5,
      pick(["Norr", "Söder", "Öst", "Väst"]),
      random() < 0.97 ? null : `rare ${Math.floor(random() * 5)}`,
      // A dual whose text is formatted, so that numbers apart show one text
      new QvdDual(1000 + Math.floor(random() * 400) / 100, `${(1000 + Math.floor(random() * 4)).toLocaleString("en-US")}.00`),
    ]);
  }
  return { rows, columns: ["Amount", "Day", "Code", "2023", "Orders.Region", "Mostly empty", "Formatted"] };
}

/**
 * Read every row of a QVD, with its header
 * @param {string} file - The QVD
 * @returns {Promise<{data: Array<Object>, metadata: object}>} The rows and the header
 */
async function readAll(file) {
  const result = await new QvdReader().read(file, 0);
  assert.strictEqual(result.error, null);
  return result;
}

/**
 * A field's frozen results, with the row of null and empty values in its distribution
 * marked as no value (#250): the frozen profiler adds it as the last entry, when there
 * are any
 * @param {object} field - The field's frozen results
 * @returns {object} The results, with that row marked
 */
function markedNoValueRow(field) {
  if (field.nullCount === 0) {
    return field;
  }
  const distributions = [...field.distributions];
  const last = distributions.at(-1);
  assert.strictEqual(last.value, "(NULL/Empty)");
  distributions[distributions.length - 1] = { ...last, nullOrEmpty: true };
  return { ...field, distributions };
}

/**
 * A field's reference result with #238 made: a field of one value is constant, not
 * "Highly Skewed". It has no skew warning, gets back the 5 points that warning cost,
 * and isn't yellow for it.
 * @param {object} field - The frozen profiler's result for one field
 * @returns {object} The result profiling gives since #238
 */
function constantNotSkewed(field) {
  const quality = field.qualityMetrics;
  const { distribution, completeness, assessment } = quality ?? {};
  if (distribution?.skewness !== "Highly Skewed" || distribution.maxEntropy !== 0) {
    return field;
  }
  assert.ok(assessment.qualityScore > 0, "a score held at 0 can't say what the warning took off it");
  const qualityScore = Math.min(100, assessment.qualityScore + 5);
  // Skew is the last yellow flag: yellow for it alone, the field is green now
  const yellowForSkewAlone =
    assessment.color === "yellow" && completeness.nonNullPercentage >= 90 && completeness.fillRate >= 80;
  return {
    ...field,
    qualityMetrics: {
      ...quality,
      distribution: { ...distribution, isSkewed: false, skewness: "Constant (one value)" },
      assessment: {
        ...assessment,
        qualityScore,
        qualityLevel: qualityScore >= 80 ? "Good" : qualityScore >= 50 ? "Fair" : "Poor",
        warnings: assessment.warnings.filter((warning) => warning !== "Distribution is highly skewed"),
        color: yellowForSkewAlone ? "green" : assessment.color,
      },
    },
  };
}

/**
 * A field's values as profiling takes them since #158 and #171, row by row
 * @param {Array<*>} shown - Each row's value as the reader shows it
 * @param {Array<*>} raw - Each row's value as qvdjs reads it with duals: "both"; for
 *   rows held in memory, the values themselves
 * @param {Array<string>} tags - The field's tags
 * @returns {{kinds: object, rows: Array<{time: number, timestamp: boolean}|null|undefined>, order: string|null,
 *   formRows: object, example: string|null, undecided: boolean}} The field's one kind; each row's date,
 *   null for none, undefined for a row with no value; the order of its dates with slashes, the rows of
 *   each form of date, the first Qlik date's text, and whether its slashes' order was all it lacked
 */
function referenceDates(shown, raw, tags) {
  const tagged = tags.includes("$date") || tags.includes("$timestamp");
  const read = shown.map((value, i) => {
    if (value === null || value === undefined || value === "") {
      return { kind: "none" };
    }
    if (cellValue.isBlank(value)) {
      return { kind: "blank" };
    }
    const numeric = typeof cellValue.toCellValue(value) === "number";
    const symbol = raw[i];
    if (symbol instanceof QvdDual || (tagged && typeof symbol === "number")) {
      const date = qvdDates.qvdDateOf(symbol, tagged);
      return { kind: "value", numeric, qlik: date, text: symbol instanceof QvdDual ? symbol.text : null };
    }
    return { kind: "value", numeric, textDate: dateDetection.readTextDate(value) };
  });
  const counted = read.filter((row) => row.kind === "value" || row.kind === "blank");
  const values = read.filter((row) => row.kind === "value");
  const rowsOf = (test) => values.filter(test).length;
  const qlik = rowsOf((row) => row.qlik);
  const form = (name) => rowsOf((row) => row.textDate?.form === name);
  const dayFirst = rowsOf((row) => row.textDate?.form === "slashes" && !Number.isNaN(row.textDate.dayFirst));
  const monthFirst = rowsOf((row) => row.textDate?.form === "slashes" && !Number.isNaN(row.textDate.monthFirst));
  const order = dayFirst > monthFirst ? "dm" : monthFirst > dayFirst ? "md" : null;
  const slashes = order === "dm" ? dayFirst : order === "md" ? monthFirst : 0;
  const formRows = { qlik, yearFirst: form("ymd"), dots: form("dmy"), slashes };

  const withValue = values.length;
  const share = (rows) => withValue > 0 && rows / withValue >= 0.9;
  const date = share(qlik + formRows.yearFirst + formRows.dots + slashes);
  const numeric = !date && share(rowsOf((row) => row.numeric));
  const kinds = { numeric, date, string: !date && !numeric && withValue > 0 };
  assert.ok(counted.length >= withValue);

  const rows = read.map((row) => {
    if (row.kind === "none") {
      return undefined;
    }
    if (row.qlik) {
      return row.qlik;
    }
    if (row.textDate) {
      const time = dateDetection.textDateTime(row.textDate, order);
      return Number.isNaN(time) ? null : { time, timestamp: row.textDate.time };
    }
    return null;
  });
  const example = values.find((row) => row.qlik && row.text !== null)?.text ?? null;
  const toldOrder = values.some(
    (row) => row.textDate?.form === "slashes" && (Number.isNaN(row.textDate.dayFirst) || Number.isNaN(row.textDate.monthFirst))
  );
  const undecided = order === null && dayFirst > 0 && !toldOrder && share(qlik + formRows.yearFirst + formRows.dots + dayFirst);
  return { kinds, rows, order, formRows, example, undecided };
}

/**
 * A field's temporal analysis since #158: the frozen profiler's range, distribution,
 * gaps and trends of the dates the rows hold now, as wall clocks, and how they are written
 * @param {ReturnType<typeof referenceDates>} dates - The field's dates, row by row
 * @param {Array<string>} tags - The field's tags
 * @returns {object} The temporal analysis
 */
function referenceTemporal({ rows, order, formRows, example }, tags) {
  const valid = rows.filter((row) => row);
  const nullCount = rows.filter((row) => row === undefined).length;
  const invalidDateCount = rows.filter((row) => row === null).length;
  if (valid.length === 0) {
    return { isDate: false, dateCount: 0, invalidDateCount, nullCount };
  }
  const timestamps = tags.includes("$timestamp") || valid.some((row) => row.timestamp);
  const dates = valid.map((row) => new Date(row.time));
  // The frozen distribution buckets a date by its local year, month and weekday: a date
  // whose getters for them give the wall clock's. A Date with the same local fields won't
  // do, as a time zone may have skipped the day: Kiritimati skipped 31 December 1994
  const asWallClock = (date) => ({
    getFullYear: () => date.getUTCFullYear(),
    getMonth: () => date.getUTCMonth(),
    getDay: () => date.getUTCDay(),
  });

  const { qlik, yearFirst, dots, slashes } = formRows;
  const formatCounts = { QLIK: qlik, YEAR_FIRST: yearFirst, DAY_FIRST_DOTS: dots, SLASHES: slashes };
  const [dominantFormat, most] = Object.entries(formatCounts).reduce((best, entry) => (entry[1] > best[1] ? entry : best), ["NONE", 0]);
  const timed = timestamps ? " with time" : "";
  const slashForm = order === "dm" ? "D/M/YYYY" : "M/D/YYYY";
  const formatDescription = {
    QLIK: `Qlik ${timestamps ? "timestamp" : "date"}${example === null ? "" : `, shown as ${example}`}`,
    YEAR_FIRST: `YYYY-MM-DD${timed}`,
    DAY_FIRST_DOTS: `D.M.YYYY${timed}`,
    SLASHES: `${slashForm}${timed}`,
  }[dominantFormat];
  const format = { dominantFormat, formatDescription, formatCounts, confidence: (most / (qlik + yearFirst + dots + slashes)) * 100 };

  return {
    isDate: true,
    range: { ...legacyRange.calculateDateRange(dates, []), format, timestamps },
    distribution: legacyDistribution.calculateTemporalDistribution(dates.map(asWallClock)),
    gaps: legacyGaps.detectDateGaps(dates),
    trends: legacyTrends.analyzeTimeSeries(dates),
    quality: {
      nullCount,
      invalidDateCount,
      validDateCount: valid.length,
      totalRows: rows.length,
      validPercentage: (valid.length / rows.length) * 100,
    },
  };
}

/**
 * String analysis's date strings since #158, counted as the frozen profiler counts its
 * formats: in the values that aren't null or "", text dates read as profiling reads them
 * @param {object} strings - The frozen string analysis
 * @param {Array<*>} shown - Each row's value as the reader shows it
 * @returns {object} The string analysis, its date strings counted again
 */
function referenceDateStrings(strings, shown) {
  const texts = shown.filter((value) => value !== null && value !== undefined && value !== "").map(String);
  let count = 0;
  const samples = [];
  const patterns = new Map();
  for (const text of texts) {
    const form = dateDetection.textDateForm(text.trim());
    if (form !== null) {
      count++;
      patterns.set(form, (patterns.get(form) || 0) + 1);
      if (samples.length < 5) {
        samples.push(text.trim());
      }
    }
  }
  const dateString = {
    count,
    percentage: parseFloat(((count / texts.length) * 100).toFixed(1)),
    samples,
    patternBreakdown: Object.fromEntries(patterns),
  };
  return { ...strings, formatDetection: { ...strings.formatDetection, dateString } };
}

/**
 * A field's reference result with #158 and #171 made: one kind of analysis at most,
 * decided from every row; Qlik dates from the field's tags and duals, text dates read
 * strictly, never a number; the order of dates with slashes told by the field, never
 * guessed; and dates as wall clocks
 * @param {object} field - The frozen profiler's result for one field
 * @param {Array<Object>} data - The rows, as the reader shows them
 * @param {{raw?: Array<*>, tags?: Array<string>}} [qvd] - For a QVD's field, its values
 *   read with duals, and its tags
 * @returns {object} The result profiling gives since #158 and #171
 */
function oneKindWithDates(field, data, { raw, tags = [] } = {}) {
  const name = field.fieldName;
  const shown = data.map((row) => row[name]);
  const dates = referenceDates(shown, raw ?? shown, tags);
  const { kinds } = dates;
  return {
    ...field,
    isNumeric: kinds.numeric,
    statistics: kinds.numeric ? legacyStatistics.calculateStatistics(data, name) : null,
    isDate: kinds.date,
    temporalAnalysis: kinds.date ? referenceTemporal(dates, tags) : null,
    isString: kinds.string,
    stringAnalysis: kinds.string ? referenceDateStrings(legacyStrings.calculateStringAnalysis(data, name), shown) : null,
    typeNote: dates.undecided ? profiler.UNDECIDED_DATE_ORDER_NOTE : null,
  };
}

/**
 * A field's reference result with #169 made: a date field's dates come in a calendar
 * unit, its cadence, rather than a day at a time, and dates far from the rest, such as
 * 9999-12-31, are left out of it. The frozen gaps and trends assume daily data, so a
 * date field's cadence, the dates left out, gaps and trends are what src/temporal gives
 * for the distinct dates the frozen reference reads from all of the field's rows, and
 * how many rows hold each: the identity test still fails if profiling a file in chunks
 * gives src/temporal other dates or counts. Its span is described in calendar months,
 * by src/temporal too. test/temporalCadence.test.js checks those on their own. Its
 * quarters are in time order, by year and then quarter, rather than sorted as text.
 * @param {object} field - The field's results, made as oneKindWithDates() makes them
 * @param {Array<Object>} data - The rows, as the reader shows them
 * @param {{raw?: Array<*>, tags?: Array<string>}} [qvd] - For a QVD's field, its values
 *   read with duals, and its tags
 * @returns {object} The result profiling gives since #169
 */
function calendarCadence(field, data, { raw, tags = [] } = {}) {
  const temporal = field.temporalAnalysis;
  if (!temporal?.isDate) {
    return field;
  }
  const shown = data.map((row) => row[field.fieldName]);
  const rowsOf = new Map();
  for (const row of referenceDates(shown, raw ?? shown, tags).rows) {
    if (row) {
      rowsOf.set(row.time, (rowsOf.get(row.time) ?? 0) + 1);
    }
  }
  const times = [...rowsOf.keys()].sort((a, b) => a - b);
  const quarterOrder = ({ period }) => {
    const [quarter, year] = period.split(" ");
    return Number(year) * 4 + Number(quarter.slice(1));
  };
  const { format, timestamps } = temporal.range;
  return {
    ...field,
    temporalAnalysis: {
      ...temporal,
      range: { ...temporal.range, spanDescription: dateRange.calculateDateRange(times, format, timestamps).spanDescription },
      distribution: {
        ...temporal.distribution,
        byQuarter: [...temporal.distribution.byQuarter].sort((a, b) => quarterOrder(a) - quarterOrder(b)),
      },
      ...temporalAnalysis.cadenceAnalysis(
        times,
        times.map((time) => rowsOf.get(time)),
        timestamps
      ),
    },
  };
}

/**
 * A field's reference result with #170 made: ID numbers, phone numbers and URLs are read
 * by country, date and check digit, and by what the rest of the field is; prefixes and
 * suffixes are the longest that values share; and letters are letters in every script.
 * A text field's prefixes, suffixes and those three formats are what src/stringFeatures.mjs
 * gives for the distinct texts of the frozen reference's own rows, with each one's rows:
 * the identity test still fails if profiling a file in chunks hands it other texts, counts
 * or samples. test/stringFormats.test.js checks it on its own, against results written
 * out. Characters and case are its too, but only in a field that holds a character outside
 * ASCII: in any other they are still the frozen modules'. So are lengths, e-mail addresses
 * and date strings, in every field.
 * @param {object} field - The field's results, made as oneKindWithDates() makes them
 * @param {Array<Object>} data - The rows, as the reader shows them
 * @returns {object} The result profiling gives since #170
 */
function internationalStrings(field, data) {
  const strings = field.stringAnalysis;
  if (!strings?.isString) {
    return field;
  }
  const texts = data
    .map((row) => row[field.fieldName])
    .filter((value) => value !== null && value !== undefined && value !== "")
    .map(String);
  const rowsOf = new Map();
  for (const text of texts) {
    rowsOf.set(text, (rowsOf.get(text) ?? 0) + 1);
  }
  const stats = new stringFeatures.StringStats();
  const flags = new Map(Array.from(rowsOf, ([text, rows]) => [text, stats.add(text, rows)]));
  for (const text of texts) {
    stats.sample(flags.get(text), text.trim());
  }
  const { patterns, characterComposition, caseAnalysis, formatDetection } = stats.result(strings.nullCount);
  const { phone, ssn, url } = formatDetection;
  const ascii = !texts.some((text) => /[\u0080-\uFFFF]/.test(text));
  return {
    ...field,
    stringAnalysis: {
      ...strings,
      patterns,
      ...(ascii ? {} : { characterComposition, caseAnalysis }),
      formatDetection: { ...strings.formatDetection, phone, ssn, url },
    },
  };
}

/**
 * The frozen profiler's results, with the changes made to profiling on purpose since
 * it was frozen: see test/legacyProfiler/README.md
 * @param {Array<Object>} data - The rows
 * @param {Array<string>} fieldNames - The fields
 * @param {{raw: Object<string, Array<*>>, tags: Object<string, Array<string>>}} [qvd] - For a
 *   QVD's fields, each one's values read with duals, and its tags
 * @returns {object} As the frozen profileFields() gives it, changed as profiling was
 */
function referenceProfile(data, fieldNames, qvd) {
  const result = legacy.profileFields(data, fieldNames);
  return {
    ...result,
    fields: result.fields.map((field) => {
      const fieldQvd = { raw: qvd?.raw[field.fieldName], tags: qvd?.tags[field.fieldName] };
      const oneKind = internationalStrings(oneKindWithDates(field, data, fieldQvd), data);
      return markedNoValueRow(constantNotSkewed(calendarCadence(oneKind, data, fieldQvd)));
    }),
  };
}

/**
 * A QVD's fields as the reference takes them: each one's values read with duals, and its tags
 * @param {string} file - The QVD
 * @param {object} metadata - Its header, as the reader gives it
 * @returns {Promise<{raw: Object<string, Array<*>>, tags: Object<string, Array<string>>}>} The fields
 */
async function qvdFieldsOf(file, metadata) {
  const df = await QvdDataFrame.fromQvd(file, { allowedDir: path.dirname(file), duals: "both" });
  const raw = Object.fromEntries(df.columns.map((name, index) => [name, df.data.map((row) => row[index])]));
  const tags = Object.fromEntries(metadata.fields.map((field) => [field.name, field.tags ?? []]));
  return { raw, tags };
}

/**
 * Check that profiling a QVD, field by field, gives the frozen profiler's results
 * on every row read into memory
 * @param {string} file - The QVD
 * @param {object} [options] - profileFile()'s options
 */
async function assertProfilesAsReference(file, options = {}) {
  const { data, metadata } = await readAll(file);
  const qvd = await qvdFieldsOf(file, metadata);
  for (const { name } of metadata.fields) {
    const expected = referenceProfile(data, [name], qvd).fields[0];
    const actual = (await profiler.profileFile(file, [name], options)).fields[0];
    assert.deepStrictEqual(actual, expected, `${path.basename(file)}: ${name}`);
  }
}

suite("Profiling Identity Test Suite", function () {
  this.timeout(120000);

  suiteSetup(async () => {
    QvdReader = await require("../src/qvdReader.cjs");
    ({ QvdDataFrame, QvdDual } = await import("qvdjs"));
    legacy = await import("./legacyProfiler/qvdProfiler.mjs");
    legacyStatistics = await import("./legacyProfiler/qvdStatistics.mjs");
    legacyStrings = await import("./legacyProfiler/qvdStringAnalysis.mjs");
    legacyRange = await import("./legacyProfiler/temporal/dateRange.mjs");
    legacyDistribution = await import("./legacyProfiler/temporal/distribution.mjs");
    legacyGaps = await import("./legacyProfiler/temporal/gapDetection.mjs");
    legacyTrends = await import("./legacyProfiler/temporal/trendAnalysis.mjs");
    cellValue = await import("../src/cellValue.mjs");
    qvdDates = await import("../src/qvdDates.mjs");
    dateDetection = await import("../src/temporal/dateDetection.mjs");
    temporalAnalysis = await import("../src/qvdTemporalAnalysis.mjs");
    dateRange = await import("../src/temporal/dateRange.mjs");
    stringFeatures = await import("../src/stringFeatures.mjs");
    profiler = await import("../src/qvdProfiler.mjs");
    fieldSummary = await import("../src/fieldSummary.mjs");
    columnScan = await import("../src/columnScan.mjs");
    memoryGuard = await import("../src/memoryGuard.mjs");
    ({ setupMessageHandler } = await import("../src/webview/messageHandler.mjs"));

    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-profile-"));
    crafted = path.join(dir, "awkward.qvd");
    const { rows, columns } = awkwardRows(5000);
    await new QvdDataFrame(rows, columns).toQvd(crafted, { allowedDir: dir });
  });

  suiteTeardown(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  suite("Reading a QVD a chunk at a time", () => {
    test("The scan shows each row's value as a read of every row does", async () => {
      for (const file of [crafted, path.join(testData, "lego", "sets.qvd")]) {
        const { data, metadata } = await readAll(file);
        for (const field of metadata.fields) {
          const shown = [];
          await columnScan.scanColumn({
            filePath: file,
            allowedDir: path.dirname(file),
            field: field.name,
            symbols: field.noOfSymbols,
            totalRows: data.length,
            chunkRows: 997,
            onChunk: ({ codes, symbols }) => {
              for (const code of codes) {
                shown.push(code < 0 ? null : columnScan.shownValue(symbols[code]));
              }
            },
          });
          assert.deepStrictEqual(shown, data.map((row) => row[field.name]), `${path.basename(file)}: ${field.name}`);
        }
      }
    });

    test("Profiling the awkward file gives the reference's results", async () => {
      await assertProfilesAsReference(crafted);
    });

    test("...in chunks that end anywhere, and with its file opened afresh between them", async () => {
      await assertProfilesAsReference(crafted, { chunkRows: 777, heldBytes: 1024 });
    });

    test("Profiling the lego and Stockholm files gives the reference's results", async () => {
      const files = ["colors", "themes", "sets", "parts", "part_categories", "inventories", "inventory_sets"].map(
        (name) => path.join(testData, "lego", `${name}.qvd`)
      );
      files.push(path.join(testData, "stockholm_temp", "stockholm_temp.qvd"));
      for (const file of files) {
        await assertProfilesAsReference(file);
      }
    });

    test("Profiling all of lego/inventory_parts.qvd gives the reference's results", async () => {
      await assertProfilesAsReference(path.join(testData, "lego", "inventory_parts.qvd"));
    });

    test("Several fields are profiled one after another, each as on its own", async () => {
      const file = path.join(testData, "lego", "sets.qvd");
      const { data, metadata } = await readAll(file);
      const fields = ["name", "year", "num_parts"];

      const actual = await profiler.profileFile(file, fields);

      assert.deepStrictEqual(actual, referenceProfile(data, fields, await qvdFieldsOf(file, metadata)));
    });

    test("A field the file doesn't have is profiled as a field of nulls", async () => {
      const file = path.join(testData, "lego", "colors.qvd");
      const { data } = await readAll(file);

      const actual = await profiler.profileFile(file, ["No such field"]);

      assert.deepStrictEqual(actual, referenceProfile(data, ["No such field"]));
    });
  });

  suite("Profiling rows held in memory", () => {
    /**
     * Check that profiling rows in memory, whole and in chunks, gives the reference's results
     * @param {Array<Object>} data - The rows
     * @param {string} name - What they are, for the message
     */
    function assertAsReference(data, name) {
      const expected = referenceProfile(data, ["v"]).fields[0];
      assert.deepStrictEqual(profiler.profileFields(data, ["v"]).fields[0], expected, name);
      // Statistics and the other analyses on their own, whatever the field's kind
      const kinds = { numeric: true, date: true, string: true };
      assert.deepStrictEqual(
        fieldSummary.summarizeRows(data, "v", { kinds, chunkRows: 3 }),
        fieldSummary.summarizeRows(data, "v", { kinds }),
        `${name}, in chunks`
      );
    }

    test("-0 and 0 keep the order their rows put them in, as a sort of the rows does", () => {
      const cases = [
        [0, -0, 0],
        [-0, 0, -0],
        [-0, -0],
        [0, -0, 1, -0, 0, 2, -0, -1, 0, 0],
        [5, -0, 0, -0, 0, -0, 0, -0, 0, -0, 0, -5],
      ];
      for (const values of cases) {
        assertAsReference(
          values.map((v) => ({ v })),
          values.map((v) => (Object.is(v, -0) ? "-0" : v)).join(",")
        );
      }
    });

    test("Values that show the same text are one value, numbers and text told apart for statistics", () => {
      const values = [1.5, "1.50", "1.5", 1e21, "1e+21", 12345678901234568, "12345678901234568", "x", 1.5, null, "", " "];
      const data = Array.from({ length: 300 }, (_, i) => ({ v: values[(i * 7) % values.length] }));
      assertAsReference(data, "mixed");
    });

    test("Values a QVD can't hold, profiled from rows in memory, give the reference's results", () => {
      const values = [Infinity, -Infinity, NaN, true, false, new Date(Date.UTC(2020, 0, 1)), 3, 3, 4];
      assertAsReference(values.map((v) => ({ v })), "unusual");
    });

    test("Two different texts with one hash are told apart by reading the field again", () => {
      const data = Array.from({ length: 200 }, (_, i) => ({ v: `value ${i % 37}` }));
      const seeds = [1, 2];
      let weak = 0;
      // Every text has one hash with the first seeds
      const hashPair = (text, seedA, seedB, out) => {
        if (seedA === seeds[0]) {
          weak++;
          out[0] = 7;
          out[1] = 7;
          return;
        }
        fieldSummary.hashPair(text, seedA, seedB, out);
      };
      const kinds = { numeric: false, date: false, string: true };

      const summary = fieldSummary.summarizeRows(data, "v", { seeds, hashPair, kinds });

      assert.ok(weak > 0, "The weak hash was used");
      assert.deepStrictEqual(summary, fieldSummary.summarizeRows(data, "v", { kinds }));
      assert.strictEqual(summary.uniqueValues, 37);
    });

    test("Texts with one hash whatever the seeds are told apart by the texts themselves", async () => {
      const data = Array.from({ length: 300 }, (_, i) => ({ v: `value ${(i * 7) % 41}` }));
      // Every text has one hash, whatever the seeds
      const hashPair = (text, seedA, seedB, out) => {
        out[0] = 7;
        out[1] = 7;
      };
      const kinds = { numeric: false, date: false, string: true };
      const expected = fieldSummary.summarizeRows(data, "v", { kinds });

      assert.deepStrictEqual(fieldSummary.summarizeRows(data, "v", { hashPair, kinds }), expected);

      // And as a QVD's field is, a pass and a chunk at a time, the event loop let run
      const { codes, symbols } = fieldSummary.codesOf(data, "v");
      let reads = 0;
      const summary = await fieldSummary.summarizeAsync(
        { hashPair, kinds, totalRows: data.length, symbolCount: symbols.length },
        async (summarizer) => {
          reads++;
          for (let offset = 0; offset < codes.length; offset += 64) {
            await summarizer.takeAsync(codes.subarray(offset, offset + 64), symbols);
          }
        }
      );
      assert.deepStrictEqual(summary, expected);
      // Two reads with seeds, then one with the texts: two passes each
      assert.strictEqual(reads, 6);
    });

    test("Two texts with one hash are told apart on the one-pass path too", () => {
      const values = ["2020-01-01", "2020-02-15", "", null, "2021-07-04", "not a date"];
      const data = Array.from({ length: 600 }, (_, i) => ({ v: values[(i * 5) % values.length] }));
      const kinds = { numeric: false, date: true, string: false };
      // Every text has one hash, whatever the seeds
      const hashPair = (text, seedA, seedB, out) => {
        out[0] = 3;
        out[1] = 3;
      };

      assert.deepStrictEqual(
        fieldSummary.summarizeRows(data, "v", { hashPair, kinds }),
        fieldSummary.summarizeRows(data, "v", { kinds })
      );
    });

    test("A field of few values that needs nothing in row order is read once", async () => {
      const values = ["2020-01-01", "2020-02-15", "", null, "2021-07-04", "not a date"];
      const data = Array.from({ length: 3000 }, (_, i) => ({ v: values[(i * 5) % values.length] }));
      const { codes, symbols } = fieldSummary.codesOf(data, "v");
      const passes = [];

      const summary = await fieldSummary.summarizeAsync(
        { kinds: { numeric: false, date: true, string: false }, totalRows: data.length, symbolCount: symbols.length },
        async (summarizer, pass) => {
          passes.push(pass);
          await summarizer.takeAsync(codes, symbols);
        }
      );

      assert.deepStrictEqual(passes, [1]);
      assert.deepStrictEqual(
        summary,
        fieldSummary.summarizeRows(data, "v", { kinds: { numeric: false, date: true, string: false }, chunkRows: 1 })
      );
      assert.deepStrictEqual(
        profiler.profileFields(data, ["v"]).fields[0],
        referenceProfile(data, ["v"]).fields[0]
      );
    });

    test("A field of more rows than 32 bits count is refused", () => {
      assert.throws(
        () => new fieldSummary.FieldSummarizer({ totalRows: 2 ** 32, symbolCount: 1 }),
        (error) => error instanceof RangeError && /32 bits/.test(error.message)
      );
    });

    test("Past PREFIXES_COUNTED distinct prefixes, the prefixes are estimates, and say so", async () => {
      const { PREFIXES_COUNTED } = stringFeatures;
      const random = mulberry32(7);
      // Nearly every value has its own prefixes from 7 characters on
      const values = Array.from({ length: Math.ceil(PREFIXES_COUNTED / 3) }, () =>
        `SE-${Math.floor(random() * 36 ** 10).toString(36).padStart(10, "0")}`
      );
      const data = values.map((v) => ({ v }));

      const strings = fieldSummary.summarizeRows(data, "v", { kinds: { numeric: false, date: false, string: true } }).strings;

      assert.strictEqual(strings.patterns.estimated, true);
      // The prefix every value shares is still found, with every row
      assert.deepStrictEqual(strings.patterns.prefixes[0], {
        prefix: "SE-",
        count: values.length,
        percentage: "100.0",
      });
    });
  });

  suite("Memory and giving up", () => {
    test("Profiling is refused when the largest field's values don't fit, naming that field", async () => {
      const file = path.join(testData, "lego", "sets.qvd");
      // Everything the guard has to give, taken
      const release = memoryGuard.bookHeap(1e15);
      try {
        await assert.rejects(profiler.profileFile(file, ["year", "name"]), (error) => {
          assert.ok(error.profileMessage.startsWith("Profiling name, a field of 10,368 distinct values, needs about"), error.profileMessage);
          return true;
        });
      } finally {
        release();
      }
    });

    test("What profiling needs follows its largest field, up to HEAP_BYTES", async () => {
      const fields = [
        { name: "small", symbols: 2, bytes: 12 },
        { name: "large", symbols: 50000000, bytes: 450000000 },
      ];
      const small = profiler.profileMemory({ fields }, ["small"]);
      const large = profiler.profileMemory({ fields }, ["small", "large"]);

      assert.ok(small.heapBytes < 128 * 2 ** 20, `${small.heapBytes}`);
      assert.strictEqual(large.heapBytes, fieldSummary.HEAP_BYTES);
      assert.strictEqual(large.outsideBytes, 50000000 * fieldSummary.BYTES_PER_DISTINCT_VALUE);

      // Each field is priced on its own: the one of fewer, longer values can need more heap
      const mixed = [
        { name: "Id", symbols: 1000000, bytes: 9000000 },
        { name: "Notes", symbols: 100000, bytes: 300000000 },
      ];
      const both = profiler.profileMemory({ fields: mixed }, ["Id", "Notes"]);
      assert.strictEqual(both.heapField.name, "Notes");
      assert.strictEqual(both.outsideField.name, "Id");
      assert.ok(both.heapBytes > profiler.profileMemory({ fields: mixed }, ["Id"]).heapBytes);

      // A small field profiles with too little heap left for a large one
      const file = path.join(testData, "lego", "colors.qvd");
      await profiler.profileFile(file, ["is_trans"]);
      const budget = memoryGuard.knownBudget();
      const left = budget.factor * budget.bytes - memoryGuard.bookedBytes();
      const release = memoryGuard.bookHeap(left - 256 * 2 ** 20);
      try {
        const { fields: [result] } = await profiler.profileFile(file, ["is_trans"]);
        assert.strictEqual(result.uniqueValues, 2);
      } finally {
        release();
      }
    });

    test("A refusal for fields the file doesn't have says what is short, rather than failing", async () => {
      const release = memoryGuard.bookHeap(1e15);
      try {
        await assert.rejects(profiler.profileFile(path.join(testData, "lego", "colors.qvd"), ["No such field"]), (error) => {
          assert.ok(error.profileMessage.startsWith("Profiling needs about"), error.profileMessage);
          return true;
        });
      } finally {
        release();
      }
    });

    test("A file rewritten between passes is reported, not profiled from both", async () => {
      const file = path.join(dir, "rewritten.qvd");
      const rows = Array.from({ length: 2000 }, (_, i) => [i % 50, `t${i % 7}`]);
      await new QvdDataFrame(rows, ["n", "t"]).toQvd(file, { allowedDir: dir });
      let touched = false;

      await assert.rejects(
        profiler.profileFile(file, ["n"], {
          chunkRows: 500,
          // Once the first pass has read a chunk, the file is stored again, as a reload would
          onProgress: ({ pass, rows }) => {
            if (pass === 1 && rows > 0 && !touched) {
              touched = true;
              const later = new Date(Date.now() + 60000);
              fs.utimesSync(file, later, later);
            }
          },
        }),
        (error) => {
          assert.ok(error.profileMessage?.startsWith("The file changed on disk"), error.message);
          return true;
        }
      );
      assert.ok(touched);
    });

    test("The work between passes is given up at its next step", async () => {
      const n = 1100000;
      const codes = Int32Array.from({ length: n }, (_, i) => i);
      const symbols = Array.from({ length: n }, (_, i) => n - i);
      const summarizer = new fieldSummary.FieldSummarizer({
        totalRows: n,
        symbolCount: n,
        kinds: { numeric: true, date: false, string: false },
      });
      assert.strictEqual(await summarizer.nextPassAsync(), 1);
      await summarizer.takeAsync(codes, symbols);
      const controller = new AbortController();
      controller.abort();

      // Sorting a million and more numbers takes several steps: it stops after the first
      await assert.rejects(summarizer.nextPassAsync(controller.signal), { name: "AbortError" });
    });

    test("Profiling given up between chunks stops, and gives its memory back", async () => {
      const file = path.join(testData, "lego", "inventory_parts.qvd");
      const mark = memoryGuard.bookingMark();
      const controller = new AbortController();

      await assert.rejects(
        profiler.profileFile(file, ["part_num"], {
          chunkRows: 10000,
          signal: controller.signal,
          onProgress: ({ rows }) => {
            if (rows > 0) {
              controller.abort();
            }
          },
        }),
        { name: "AbortError" }
      );
      assert.strictEqual(memoryGuard.bookedSince(mark), 0);
    });
  });

  suite("The page's request", () => {
    /**
     * Ask the message handler to profile fields, as the page does
     * @param {string} file - The QVD
     * @param {Array<string>} fieldNames - The fields
     * @returns {Promise<object>} The message it answers with
     */
    async function profileThroughHandler(file, fieldNames) {
      let onMessage;
      const answers = [];
      const panel = {
        webview: {
          onDidReceiveMessage: (listener) => (onMessage = listener),
          postMessage: (message) => answers.push(message),
        },
      };
      setupMessageHandler(panel, file, null, {}, async () => {}, null);
      await onMessage({ command: "profileFields", fieldNames, maxUniqueValues: 1000 });
      // Besides its answer, the page is told its buttons are busy, and then free again
      const states = answers.filter((answer) => answer.command === "jobState").map((answer) => answer.busy);
      assert.deepStrictEqual(states, ["profile", null]);
      const others = answers.filter((answer) => answer.command !== "jobState");
      assert.strictEqual(others.length, 1);
      return others[0];
    }

    test("Profiling the file's fields answers with their results", async () => {
      const file = path.join(testData, "lego", "themes.qvd");
      const { data, metadata } = await readAll(file);

      const answer = await profileThroughHandler(file, ["name", "parent_id"]);

      assert.strictEqual(answer.command, "profilingResults");
      assert.deepStrictEqual(answer.results, referenceProfile(data, ["name", "parent_id"], await qvdFieldsOf(file, metadata)));
    });

    test("A file that can't be read answers with why", async () => {
      const answer = await profileThroughHandler(path.join(testData, "misc", "damaged.qvd"), ["x"]);

      assert.strictEqual(answer.command, "profilingError");
      assert.ok(answer.error.startsWith("Failed to read QVD:"), answer.error);
    });
  });
});
