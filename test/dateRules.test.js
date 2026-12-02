const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

let dateDetection;
let profiler;
let temporal;
let QvdDataFrame;
let QvdDual;
let dir;

const testData = path.join(__dirname, "..", "test-data");

/**
 * Profile one field of rows held in memory
 * @param {Array<*>} values - The field's values, one per row
 * @returns {object} The field's results, as profileFields() gives them
 */
function profileValues(values) {
  return profiler.profileFields(values.map((v) => ({ v })), ["v"]).fields[0];
}

/**
 * A field's one kind of analysis, as a word
 * @param {object} field - The field's results
 * @returns {string} "date", "numeric", "string" or "none"
 */
function kindOf(field) {
  const kinds = [field.isDate && "date", field.isNumeric && "numeric", field.isString && "string"].filter(Boolean);
  assert.ok(kinds.length <= 1, `${field.fieldName} has ${kinds.join(" and ")}: one kind at most`);
  return kinds[0] ?? "none";
}

/**
 * The milliseconds of a wall clock, as a Date holds it in its UTC fields
 * @param {...number} parts - Year, month from 1, day, and hours, minutes, seconds, ms
 * @returns {number} The time
 */
function wallClock(year, month, day, ...time) {
  return Date.UTC(year, month - 1, day, ...time);
}

suite("Dates and field kinds in profiling (#158, #171)", function () {
  this.timeout(120000);

  suiteSetup(async () => {
    dateDetection = await import("../src/temporal/dateDetection.mjs");
    profiler = await import("../src/qvdProfiler.mjs");
    temporal = await import("../src/qvdTemporalAnalysis.mjs");
    ({ QvdDataFrame, QvdDual } = await import("qvdjs"));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-dates-"));
  });

  suiteTeardown(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  suite("Text dates are read strictly", () => {
    const time = (text) => {
      const date = dateDetection.readTextDate(text);
      return date === null ? null : dateDetection.textDateTime(date, "dm");
    };

    test("The three forms, with and without a time, are read as wall clocks", () => {
      assert.strictEqual(time("2023-03-15"), wallClock(2023, 3, 15));
      assert.strictEqual(time("2016-1-3 06:15:00"), wallClock(2016, 1, 3, 6, 15));
      assert.strictEqual(time("2023-03-15T10:30:00.250"), wallClock(2023, 3, 15, 10, 30, 0, 250));
      assert.strictEqual(time("15.03.2023"), wallClock(2023, 3, 15));
      assert.strictEqual(time("15.03.2023 10:30:00"), wallClock(2023, 3, 15, 10, 30));
      assert.strictEqual(time("15/03/2023 10:30"), wallClock(2023, 3, 15, 10, 30));
      assert.strictEqual(time(" 2023-03-15 "), wallClock(2023, 3, 15), "Blanks around a date don't count");
    });

    test("A date is one instant however its midnight is written, and a time zone is taken as written", () => {
      const midnight = wallClock(2023, 3, 15);
      for (const text of ["2023-03-15", "2023-03-15T00:00:00", "2023-03-15 00:00:00", "2023-03-15T00:00:00Z", "2023-03-15T00:00:00+02:00"]) {
        assert.strictEqual(time(text), midnight, text);
      }
    });

    test("A 12-hour clock is read, and a time that doesn't exist isn't", () => {
      const read = (text) => dateDetection.textDateTime(dateDetection.readTextDate(text), "md");
      assert.strictEqual(read("3/15/2023 10:30:00 PM"), wallClock(2023, 3, 15, 22, 30));
      assert.strictEqual(read("3/15/2023 12:05 AM"), wallClock(2023, 3, 15, 0, 5));
      assert.strictEqual(read("3/15/2023 12:05 PM"), wallClock(2023, 3, 15, 12, 5));
      for (const text of ["2023-03-15 24:00", "2023-03-15 10:60", "3/15/2023 13:00 PM", "3/15/2023 0:30 AM"]) {
        assert.strictEqual(dateDetection.readTextDate(text), null, text);
      }
    });

    test("A date that doesn't exist isn't one, rather than rolled over into another", () => {
      for (const text of ["31.02.2023", "2023-02-30", "29.02.2023", "2023-13-01", "0000-01-01", "32/01/2023", "13/13/2023"]) {
        assert.strictEqual(dateDetection.readTextDate(text), null, text);
      }
      assert.strictEqual(time("29.02.2024"), wallClock(2024, 2, 29), "2024 is a leap year");
      assert.strictEqual(time("0099-12-31"), new Date(0).setUTCFullYear(99, 11, 31), "The year 99 is not 1999");
    });

    test("Numbers, labels and other text aren't dates", () => {
      for (const value of [1, 12, 2023, "1", "12", "2023", "20230315", "1704067200", "1704067200000", "7310865004703", "Store 5", "Area 51", "1/1/23", "March 15, 2023", "2023/03/15", "-1", "1.5"]) {
        assert.strictEqual(dateDetection.readTextDate(value), null, String(value));
      }
    });

    test("Slashes give a date in each order that makes one", () => {
      const both = dateDetection.readTextDate("01/02/2023");
      assert.strictEqual(both.dayFirst, wallClock(2023, 2, 1));
      assert.strictEqual(both.monthFirst, wallClock(2023, 1, 2));
      const dayFirst = dateDetection.readTextDate("15/03/2023");
      assert.strictEqual(dayFirst.dayFirst, wallClock(2023, 3, 15));
      assert.ok(Number.isNaN(dayFirst.monthFirst));
      assert.strictEqual(dateDetection.dayMonthOrder(5, 3), "dm");
      assert.strictEqual(dateDetection.dayMonthOrder(3, 5), "md");
      assert.strictEqual(dateDetection.dayMonthOrder(4, 4), null);
    });
  });

  suite("A field gets one kind of analysis, from all of its rows", () => {
    test("Numbers that could be dates are numbers: months, years, quantities and IDs", () => {
      const months = Array.from({ length: 120 }, (_, i) => (i % 12) + 1);
      const years = Array.from({ length: 50 }, (_, i) => 1970 + i);
      const ids = Array.from({ length: 50 }, (_, i) => 12345678 + i * 1111);
      const eans = ["7310865004703", "7310865004710", "7310865004727"];
      for (const [name, values] of [["months", months], ["years", years], ["ids", ids], ["eans", eans]]) {
        const field = profileValues(values);
        assert.strictEqual(kindOf(field), "numeric", name);
        assert.strictEqual(field.temporalAnalysis, null, name);
      }
    });

    test("Labels that hold a number are text", () => {
      const field = profileValues(Array.from({ length: 9 }, (_, i) => `Store ${i + 1}`).concat(["Area 51"]));
      assert.strictEqual(kindOf(field), "string");
    });

    test("A field of 89.5% numbers and 10.5% N/A gets string analysis, not none", () => {
      const values = [...Array.from({ length: 179 }, (_, i) => i), ...Array.from({ length: 21 }, () => "N/A")];
      assert.strictEqual(kindOf(profileValues(values)), "string");
      const numeric = [...Array.from({ length: 180 }, (_, i) => i), ...Array.from({ length: 20 }, () => "N/A")];
      assert.strictEqual(kindOf(profileValues(numeric)), "numeric", "90% numbers is enough");
    });

    test("Nine in ten rows with a value must be dates; nulls and blanks don't count", () => {
      const dates = Array.from({ length: 18 }, (_, i) => `2023-01-${String(i + 1).padStart(2, "0")}`);
      const field = profileValues([...dates, "unknown", "n/a", null, null, "", " "]);
      assert.strictEqual(kindOf(field), "date");
      assert.strictEqual(field.temporalAnalysis.quality.validDateCount, 18);
      assert.strictEqual(field.temporalAnalysis.quality.invalidDateCount, 3, "The blank text counts as no date");
      assert.strictEqual(kindOf(profileValues([...dates.slice(0, 8), "unknown", "n/a"])), "string", "80% isn't enough");
    });

    test("A field of only nulls and blanks gets no analysis", () => {
      assert.strictEqual(kindOf(profileValues([null, "", " ", null])), "none");
    });
  });

  suite("Day and month order is decided per field, never guessed", () => {
    test("A day above 12 makes the field day first", () => {
      const field = profileValues(["15/03/2023", "01/02/2023", "28/02/2023"]);
      assert.strictEqual(kindOf(field), "date");
      const { range } = field.temporalAnalysis;
      assert.strictEqual(range.earliest.getTime(), wallClock(2023, 2, 1), "01/02/2023 is 1 February");
      assert.strictEqual(range.latest.getTime(), wallClock(2023, 3, 15));
      assert.strictEqual(range.format.formatDescription, "D/M/YYYY");
    });

    test("A month second above 12 makes the field month first", () => {
      const field = profileValues(["3/15/2023", "1/2/2023", "12/31/2023 10:00"]);
      assert.strictEqual(kindOf(field), "date");
      const { range } = field.temporalAnalysis;
      assert.strictEqual(range.earliest.getTime(), wallClock(2023, 1, 2));
      assert.strictEqual(range.latest.getTime(), wallClock(2023, 12, 31, 10));
      assert.strictEqual(range.format.formatDescription, "M/D/YYYY with time");
      assert.strictEqual(range.timestamps, true);
    });

    test("Where no part is above 12, the field is text, and its card says why", () => {
      const field = profileValues(["1/2/2023", "3/4/2023", "12/11/2023"]);
      assert.strictEqual(kindOf(field), "string");
      assert.strictEqual(field.typeNote, profiler.UNDECIDED_DATE_ORDER_NOTE);
      assert.strictEqual(field.stringAnalysis.formatDetection.dateString.count, 3);
      assert.deepStrictEqual(field.stringAnalysis.formatDetection.dateString.patternBreakdown, { "D/M/YYYY or M/D/YYYY": 3 });
    });

    test("A field that wouldn't be dates in either order has no note", () => {
      const field = profileValues(["1/2/2023", "apple", "pear", "plum"]);
      assert.strictEqual(kindOf(field), "string");
      assert.strictEqual(field.typeNote, null);
    });

    test("Values that tell both orders, as many rows each, are text with no note: a part above 12 is there", () => {
      const field = profileValues(["13/01/2023", "01/13/2023", ...Array.from({ length: 18 }, () => "02/03/2023")]);
      assert.strictEqual(kindOf(field), "string");
      assert.strictEqual(field.typeNote, null);
    });
  });

  suite("Dates are wall clocks, whatever the time zone", () => {
    test("Dates are bucketed by the year, month and weekday they are written with", () => {
      const firsts = Array.from({ length: 12 }, (_, i) => `2023-${String(i + 1).padStart(2, "0")}-01`);
      const { distribution } = profileValues(firsts).temporalAnalysis;
      assert.deepStrictEqual(distribution.byYear, [{ period: "2023", count: 12 }]);
      assert.deepStrictEqual(
        distribution.byQuarter.map(({ period }) => period),
        ["Q1 2023", "Q2 2023", "Q3 2023", "Q4 2023"]
      );
      assert.strictEqual(distribution.byMonth.length, 12);
      // 1 January 2023 was a Sunday
      const single = profileValues(["2023-01-01", "2023-01-01"]).temporalAnalysis.distribution;
      assert.deepStrictEqual(single.byDayOfWeek, [{ period: "Sunday", count: 2 }]);
    });

    test("Rows held in memory are analysed as dates only when 60% of their values are, as before", () => {
      const rows = (values) => values.map((date) => ({ date }));
      const few = temporal.calculateTemporalAnalysis(rows(["2023-01-01", ...Array.from({ length: 9 }, () => "abc")]), "date");
      assert.deepStrictEqual(few, { isDate: false, dateCount: 1, invalidDateCount: 9, nullCount: 0 });
      const most = temporal.calculateTemporalAnalysis(rows(["2023-01-01", "2023-01-02", "2023-01-03", "abc", "abc"]), "date");
      assert.strictEqual(most.isDate, true);
    });

    test("A range is shown as written: a date, or a date and its time", () => {
      assert.strictEqual(temporal.shownDate(new Date(wallClock(2016, 1, 1)), false), "2016-01-01");
      assert.strictEqual(temporal.shownDate(new Date(wallClock(2016, 1, 31, 23, 45)), true), "2016-01-31 23:45:00");
      assert.strictEqual(temporal.shownDate(null, true), "N/A");
    });
  });

  suite("Qlik dates come from the QVD: its tags and its duals", () => {
    let file;

    suiteSetup(async () => {
      file = path.join(dir, "dates.qvd");
      const rows = [];
      for (let i = 0; i < 40; i++) {
        const serial = 44927 + i; // 2023-01-01 on
        const day = new Date(Date.UTC(2023, 0, 1 + i)).toISOString().slice(0, 10);
        rows.push([
          // A dual whose text shows its date: a date, tagged or not
          new QvdDual(serial, day),
          // A dual whose text shows its date and time
          new QvdDual(serial + 0.25, `${day} 06:00:00`),
          // A dual whose text is the number: an amount, not a date
          new QvdDual(serial, String(serial)),
          // A number of a field tagged as dates
          serial,
          // A plain number in the range of Qlik dates, untagged: a number
          serial,
          // Text in a form profiling reads
          `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`,
          // A number of a field tagged as timestamps, each at midnight
          serial,
        ]);
      }
      const columns = ["Dual date", "Dual timestamp", "Amount", "Tagged", "Plain", "Text date", "Tagged timestamp"];
      const df = new QvdDataFrame(rows, columns);
      df.setFieldMetadata("Tagged", { tags: { String: ["$numeric", "$integer", "$date"] } });
      df.setFieldMetadata("Tagged timestamp", { tags: { String: ["$numeric", "$integer", "$timestamp"] } });
      await df.toQvd(file, { allowedDir: dir });
    });

    test("A dual is a date when its text shows its number's date, whatever the year", async () => {
      const { qvdDateOf } = await import("../src/qvdDates.mjs");
      const serialOf = (year, month, day) => (new Date(0).setUTCFullYear(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000;
      const cases = [
        [new QvdDual(serialOf(2023, 3, 15), "2023-03-15"), wallClock(2023, 3, 15)],
        [new QvdDual(serialOf(2023, 3, 15), "15/3/2023"), wallClock(2023, 3, 15)],
        [new QvdDual(serialOf(1000, 1, 1), "1000-1-1"), new Date(0).setUTCFullYear(1000, 0, 1)],
        [new QvdDual(serialOf(999, 12, 31), "999-12-31"), new Date(0).setUTCFullYear(999, 11, 31)],
        [new QvdDual(serialOf(5, 6, 7), "7.6.0005"), new Date(0).setUTCFullYear(5, 5, 7)],
      ];
      for (const [dual, time] of cases) {
        assert.deepStrictEqual(qvdDateOf(dual, false), { time, timestamp: false }, dual.text);
      }
      // Its text must show the year, month and day: amounts and other dates aren't
      for (const dual of [
        new QvdDual(1234.5, "1,234.50"),
        new QvdDual(44000, "44,000.00"),
        new QvdDual(serialOf(2023, 3, 15), "2023-03-16"),
        new QvdDual(serialOf(2023, 3, 15), "15/3/23"),
        new QvdDual(serialOf(2023, 3, 15), "00002023000003000015"),
      ]) {
        assert.strictEqual(qvdDateOf(dual, false), null, dual.text);
      }
      assert.deepStrictEqual(
        qvdDateOf(new QvdDual(serialOf(2023, 3, 15) + 0.4375, "2023-03-15 10:30"), false),
        { time: wallClock(2023, 3, 15, 10, 30), timestamp: true }
      );
    });

    test("Each field gets the kind its values and tags say", async () => {
      const columns = ["Dual date", "Dual timestamp", "Amount", "Tagged", "Plain", "Text date", "Tagged timestamp"];
      const { fields } = await profiler.profileFile(file, columns);
      assert.deepStrictEqual(
        fields.map((field) => [field.fieldName, kindOf(field)]),
        [
          ["Dual date", "date"],
          ["Dual timestamp", "date"],
          ["Amount", "numeric"],
          ["Tagged", "date"],
          ["Plain", "numeric"],
          ["Text date", "date"],
          ["Tagged timestamp", "date"],
        ]
      );
      const range = (name) => fields.find((field) => field.fieldName === name).temporalAnalysis.range;

      assert.strictEqual(range("Dual date").format.formatDescription, "Qlik date, shown as 2023-01-01");
      assert.strictEqual(range("Dual date").timestamps, false);
      assert.strictEqual(range("Dual date").earliest.getTime(), wallClock(2023, 1, 1));
      assert.strictEqual(range("Dual date").latest.getTime(), wallClock(2023, 2, 9));

      assert.strictEqual(range("Dual timestamp").format.formatDescription, "Qlik timestamp, shown as 2023-01-01 06:00:00");
      assert.strictEqual(range("Dual timestamp").timestamps, true);
      assert.strictEqual(range("Dual timestamp").earliest.getTime(), wallClock(2023, 1, 1, 6));

      assert.strictEqual(range("Tagged").format.formatDescription, "Qlik date");
      assert.strictEqual(range("Tagged").latest.getTime(), wallClock(2023, 2, 9));

      assert.strictEqual(range("Text date").format.formatDescription, "D.M.YYYY");

      // Tagged $timestamp, it holds timestamps, though each is at midnight
      assert.strictEqual(range("Tagged timestamp").format.formatDescription, "Qlik timestamp");
      assert.strictEqual(range("Tagged timestamp").timestamps, true);
    });

    test("Stockholm's date field, which has no date tag, is a date; its site field is a number", async () => {
      const file = path.join(testData, "stockholm_temp", "stockholm_temp.qvd");
      const { fields } = await profiler.profileFile(file, ["date", "site"]);
      assert.strictEqual(kindOf(fields[0]), "date");
      assert.strictEqual(fields[0].temporalAnalysis.range.format.formatDescription, "Qlik date, shown as 1756-01-01");
      assert.strictEqual(fields[0].temporalAnalysis.range.earliest.toISOString(), "1756-01-01T00:00:00.000Z");
      assert.strictEqual(kindOf(fields[1]), "numeric", "site holds 1, 2 and 3, which are not dates in 2001");
    });

    test("Lego's year, IDs and quantities are numbers, not dates", async () => {
      const sets = await profiler.profileFile(path.join(testData, "lego", "sets.qvd"), ["year", "num_parts"]);
      assert.deepStrictEqual(sets.fields.map(kindOf), ["numeric", "numeric"]);
    });
  });
});
