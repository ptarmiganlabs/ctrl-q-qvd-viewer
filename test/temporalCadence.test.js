const assert = require("assert");
const path = require("path");
const vscode = require("vscode");
const { recordingWebview } = require("./fakes");

let temporal;
let cadence;
let profiler;
let getVisualAnalysisHtml;
let setupMessageHandler;
let QvdReader;

const DAY = 86400000;

/**
 * A date, as YYYY-MM-DD
 * @param {number} year - The year
 * @param {number} month - The month, from 1
 * @param {number} day - The day of the month; past its end, on into the months after
 * @returns {string} The date
 */
function ymd(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

/**
 * Days one after another, as YYYY-MM-DD
 * @param {string} first - The first, as YYYY-MM-DD
 * @param {number} count - How many
 * @param {function(Date): boolean} [keep] - Which to keep
 * @returns {Array<string>} The days kept
 */
function daysFrom(first, count, keep = () => true) {
  const start = Date.parse(`${first}T00:00:00Z`);
  const days = [];
  for (let i = 0; i < count; i++) {
    const date = new Date(start + i * DAY);
    if (keep(date)) {
      days.push(date.toISOString().slice(0, 10));
    }
  }
  return days;
}

/**
 * Whether a date falls from Monday to Friday
 * @param {Date} date - The date, in its UTC fields
 * @returns {boolean} True on a weekday
 */
function isWeekday(date) {
  return date.getUTCDay() >= 1 && date.getUTCDay() <= 5;
}

/**
 * The first of each month, through some years
 * @param {number} from - The first year
 * @param {number} to - The last year
 * @returns {Array<string>} The days, as YYYY-MM-DD
 */
function firstsOfMonths(from, to) {
  const days = [];
  for (let year = from; year <= to; year++) {
    for (let month = 1; month <= 12; month++) {
      days.push(ymd(year, month, 1));
    }
  }
  return days;
}

/**
 * The temporal analysis of one field of rows held in memory, a row per value
 * @param {Array<string>} values - The field's values
 * @returns {object} Its temporal analysis
 */
function analyse(values) {
  const analysis = temporal.calculateTemporalAnalysis(
    values.map((date) => ({ date })),
    "date"
  );
  assert.strictEqual(analysis.isDate, true);
  return analysis;
}

/**
 * A field's gaps, the figures a person reads
 * @param {object} gaps - The analysis's gaps
 * @returns {object} Whether it has gaps, how many, its coverage, and its largest
 */
function figures(gaps) {
  return {
    unit: gaps.unit,
    gapCount: gaps.gapCount,
    missingPeriods: gaps.missingPeriods,
    coverage: Number(gaps.coverage.toFixed(1)),
    presentPeriods: gaps.presentPeriods,
    expectedPeriods: gaps.expectedPeriods,
    largestGap: gaps.largestGap?.description ?? null,
  };
}

suite("Calendar cadence, gaps and trends (#169)", function () {
  this.timeout(60000);

  suiteSetup(async () => {
    temporal = await import("../src/qvdTemporalAnalysis.mjs");
    cadence = await import("../src/temporal/cadence.mjs");
    profiler = await import("../src/qvdProfiler.mjs");
    ({ getVisualAnalysisHtml } = await import("../src/webview/templates/visualAnalysisTemplate.mjs"));
    ({ setupMessageHandler } = await import("../src/webview/messageHandler.mjs"));
    ({ default: QvdReader } = await import("../src/qvdReader.mjs"));
  });

  suite("The cadence is the calendar unit the dates come in", () => {
    const unitOf = (values) => analyse(values).cadence.unit;

    test("A date every day is daily", () => {
      assert.deepStrictEqual(analyse(daysFrom("2024-01-01", 60)).cadence, {
        unit: "day",
        weekdays: null,
        reason: null,
        description: "Daily",
      });
    });

    test("Dates from Monday to Friday, stepping three days over each weekend, are weekdays", () => {
      assert.deepStrictEqual(analyse(daysFrom("2024-01-01", 26, isWeekday)).cadence, {
        unit: "weekday",
        weekdays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        reason: null,
        description: "Weekdays (Monday to Friday)",
      });
    });

    test("Dates on other days of the week, the same ones each week, come in those days", () => {
      // 1 January 2024 was a Monday, and getUTCDay() counts from Sunday
      const cases = [
        [(date) => date.getUTCDay() !== 0, "Daily, Monday to Saturday"],
        [(date) => date.getUTCDay() <= 4, "Daily, Sunday to Thursday"],
        [(date) => [1, 3, 5].includes(date.getUTCDay()), "Daily, Monday, Wednesday and Friday"],
        [(date) => date.getUTCDay() !== 1, "Daily, Tuesday to Sunday"],
      ];
      for (const [keep, description] of cases) {
        const { cadence: found, gaps } = analyse(daysFrom("2024-01-01", 56, keep));
        assert.deepStrictEqual([found.unit, found.description, gaps.gapCount, gaps.coverage], ["weekday", description, 0, 100], description);
      }
    });

    test("A day of the week used one time in ten or less counts as the used day before it", () => {
      // Monday to Friday for ten weeks, and one Saturday: no gap, and still Monday to Friday
      const { cadence: found, gaps } = analyse([...daysFrom("2024-01-01", 68, isWeekday), "2024-01-13"].sort());
      assert.deepStrictEqual([found.description, gaps.gapCount, gaps.presentPeriods, gaps.expectedPeriods], ["Weekdays (Monday to Friday)", 0, 50, 50]);
      // Exactly one in ten: 18 weekdays and 2 Saturdays, which a hair under 0.1 kept
      const tenth = analyse([...daysFrom("2024-01-01", 24, isWeekday), "2024-01-06", "2024-01-13"].sort());
      assert.deepStrictEqual(
        [tenth.cadence.description, tenth.gaps.gapCount, tenth.gaps.presentPeriods, tenth.gaps.expectedPeriods],
        ["Weekdays (Monday to Friday)", 0, 18, 18]
      );
    });

    test("Dates that step over a day of the week once only, or never, are daily", () => {
      // 1, 2, 10 and 11 January 2024 are a Monday, Tuesday, Wednesday and Thursday, but
      // never step over a Friday to Sunday
      assert.strictEqual(unitOf(["2024-01-01", "2024-01-02", "2024-01-10", "2024-01-11"]), "day");
      // A Monday, Tuesday, Thursday and Friday step over a Wednesday once: it may be missing
      const { cadence: found, gaps } = analyse(["2024-01-01", "2024-01-02", "2024-01-04", "2024-01-05"]);
      assert.deepStrictEqual([found.unit, gaps.coverage, gaps.largestGap.description], ["day", 80, "1 missing day"]);
    });

    test("A date a week, whatever its weekday, is weekly", () => {
      assert.strictEqual(unitOf(daysFrom("2024-01-05", 150, (date) => date.getUTCDay() === 5)), "week");
      const shifting = Array.from({ length: 20 }, (_, i) => ymd(2024, 1, 1 + i * 7 + (i % 5)));
      assert.strictEqual(unitOf(shifting), "week");
    });

    test("The first of each month, its last day, or its first weekday, is monthly", () => {
      assert.strictEqual(unitOf(firstsOfMonths(2021, 2023)), "month");
      const lasts = Array.from({ length: 24 }, (_, i) => ymd(2022, i + 2, 0));
      assert.strictEqual(unitOf(lasts), "month");
      const firstWeekdays = Array.from({ length: 24 }, (_, i) => {
        const date = new Date(Date.UTC(2022, i, 1));
        while (!isWeekday(date)) {
          date.setUTCDate(date.getUTCDate() + 1);
        }
        return date.toISOString().slice(0, 10);
      });
      assert.strictEqual(unitOf(firstWeekdays), "month");
    });

    test("A date a quarter is quarterly, and a date a year yearly", () => {
      const quarters = Array.from({ length: 12 }, (_, i) => ymd(2020, 1 + i * 3, 1));
      assert.strictEqual(unitOf(quarters), "quarter");
      const years = Array.from({ length: 11 }, (_, i) => ymd(2000 + i, 7, 1));
      assert.strictEqual(unitOf(years), "year");
    });

    test("A stray date, one in ten or fewer, doesn't make monthly dates daily", () => {
      const firsts = firstsOfMonths(2021, 2023);
      assert.strictEqual(unitOf([...firsts, "2022-03-15"].sort()), "month");
    });

    test("Timestamps take their cadence from their calendar days", () => {
      const times = daysFrom("2024-03-01", 20).flatMap((day) => [`${day} 08:15:00`, `${day} 12:00:00`, `${day} 23:59:59`]);
      const analysis = analyse(times);
      assert.strictEqual(analysis.cadence.unit, "day");
      assert.deepStrictEqual(figures(analysis.gaps), {
        unit: "day",
        gapCount: 0,
        missingPeriods: 0,
        coverage: 100,
        presentPeriods: 20,
        expectedPeriods: 20,
        largestGap: null,
      });
    });

    test("With fewer than four distinct days there is no cadence, and no gaps are counted", () => {
      const cases = [
        ["2024-01-01"],
        ["2024-01-01", "2024-02-01", "2024-02-01 10:00:00"],
        // Three in a row would do for any unit
        ["2020-01-01", "2021-01-01", "2022-01-01"],
      ];
      for (const values of cases) {
        const analysis = analyse(values);
        assert.deepStrictEqual(analysis.cadence, {
          unit: null,
          weekdays: null,
          reason: "few_dates",
          description: "Too few dates to tell",
        });
        assert.strictEqual(analysis.gaps, null);
      }
      assert.strictEqual(unitOf(["2020-01-01", "2021-01-01", "2022-01-01", "2023-01-01"]), "year");
    });

    test("Dates that come in no calendar unit have no cadence, and no gaps are counted", () => {
      // Every other Monday, and dates scattered over decades
      const fortnightly = daysFrom("2024-01-01", 330, (date) => date.getUTCDay() === 1).filter((_, i) => i % 2 === 0);
      let seed = 1;
      const scattered = Array.from({ length: 300 }, () => {
        seed = (seed * 16807) % 2147483647;
        return ymd(1950, 1, 1 + (seed % 20000));
      });
      for (const values of [fortnightly, scattered]) {
        const analysis = analyse(values);
        assert.deepStrictEqual(analysis.cadence, {
          unit: null,
          weekdays: null,
          reason: "irregular",
          description: "No regular calendar unit",
        });
        assert.strictEqual(analysis.gaps, null);
      }
    });

    test("A unit's periods are numbered one after another, and a step is one of them", () => {
      const { UNITS, weekdaysUnit } = cadence;
      const day = (text) => Date.parse(`${text}T00:00:00Z`) / DAY;
      const shown = (value) => new Date(value * DAY).toISOString().slice(0, 10);
      const workweek = weekdaysUnit([0, 1, 2, 3, 4]);
      const sundayToThursday = weekdaysUnit([0, 1, 2, 3, 6]);
      // Friday to Monday is one weekday; a weekend falls in its Friday's
      assert.strictEqual(workweek.period(day("2024-01-08")) - workweek.period(day("2024-01-05")), 1);
      assert.strictEqual(workweek.period(day("2024-01-07")), workweek.period(day("2024-01-05")));
      // Thursday to Sunday, and Sunday to the Monday after it, are one day each
      assert.strictEqual(sundayToThursday.period(day("2024-01-07")) - sundayToThursday.period(day("2024-01-04")), 1);
      assert.strictEqual(sundayToThursday.period(day("2024-01-08")) - sundayToThursday.period(day("2024-01-07")), 1);
      // A day before the first used one in its week falls in the week before's last
      const tuesdayToSaturday = weekdaysUnit([1, 2, 3, 4, 5]);
      assert.strictEqual(tuesdayToSaturday.period(day("2024-01-08")), tuesdayToSaturday.period(day("2024-01-06")));
      // Weeks start on a Monday
      assert.strictEqual(UNITS.week.period(day("2024-01-07")) + 1, UNITS.week.period(day("2024-01-08")));
      assert.strictEqual(UNITS.month.period(day("1999-12-31")) + 1, UNITS.month.period(day("2000-01-01")));
      assert.strictEqual(UNITS.quarter.period(day("1756-03-31")) + 1, UNITS.quarter.period(day("1756-04-01")));
      assert.strictEqual(UNITS.year.period(day("0001-12-31")) + 1, UNITS.year.period(day("0002-01-01")));
      assert.strictEqual(shown(workweek.step(day("2024-01-05"), 1)), "2024-01-08");
      assert.strictEqual(shown(workweek.step(day("2024-01-08"), -1)), "2024-01-05");
      assert.strictEqual(shown(sundayToThursday.step(day("2024-01-04"), 1)), "2024-01-07");
      assert.strictEqual(shown(UNITS.month.step(day("2024-01-31"), 1)), "2024-02-29");
      assert.strictEqual(shown(UNITS.month.step(day("2024-03-31"), -1)), "2024-02-29");
      assert.strictEqual(shown(UNITS.quarter.step(day("2024-11-30"), 1)), "2025-02-28");
      assert.strictEqual(shown(UNITS.year.step(day("2024-02-29"), 1)), "2025-02-28");
    });
  });

  suite("Gaps are periods of the cadence with no date", () => {
    test("Monday to Friday for four weeks has no gaps (was 3 gaps, 76.9% coverage)", () => {
      assert.deepStrictEqual(figures(analyse(daysFrom("2024-01-01", 26, isWeekday)).gaps), {
        unit: "weekday",
        gapCount: 0,
        missingPeriods: 0,
        coverage: 100,
        presentPeriods: 20,
        expectedPeriods: 20,
        largestGap: null,
      });
    });

    test("The first of each month for three years has no gaps (was 35 gaps, 3.4% coverage)", () => {
      assert.deepStrictEqual(figures(analyse(firstsOfMonths(2021, 2023)).gaps), {
        unit: "month",
        gapCount: 0,
        missingPeriods: 0,
        coverage: 100,
        presentPeriods: 36,
        expectedPeriods: 36,
        largestGap: null,
      });
    });

    test("Missing periods are counted in the cadence's unit, whatever it is", () => {
      const without = (values, ...left) => values.filter((value) => !left.includes(value));
      const cases = [
        [without(daysFrom("2024-01-01", 60), "2024-01-10", "2024-01-11"), "day", "2 missing days", 58, 60],
        [without(daysFrom("2024-01-01", 40, isWeekday), "2024-01-12", "2024-01-15"), "weekday", "2 missing weekdays", 28, 30],
        [without(daysFrom("2024-01-05", 150, (date) => date.getUTCDay() === 5), "2024-02-09"), "week", "1 missing week", 21, 22],
        [without(firstsOfMonths(2021, 2023), "2022-05-01", "2022-06-01"), "month", "2 missing months", 34, 36],
        [without(Array.from({ length: 12 }, (_, i) => ymd(2020, 1 + i * 3, 1)), "2021-04-01"), "quarter", "1 missing quarter", 11, 12],
        [without(Array.from({ length: 11 }, (_, i) => ymd(2000 + i, 7, 1)), "2004-07-01", "2005-07-01"), "year", "2 missing years", 9, 11],
      ];
      for (const [values, unit, largest, present, expected] of cases) {
        const { gaps } = analyse(values);
        assert.deepStrictEqual(
          figures(gaps),
          {
            unit,
            gapCount: 1,
            missingPeriods: expected - present,
            coverage: Number(((present / expected) * 100).toFixed(1)),
            presentPeriods: present,
            expectedPeriods: expected,
            largestGap: largest,
          },
          unit
        );
        assert.strictEqual(gaps.periodName, `${unit}s`);
      }
    });

    test("Days of the week other than Monday to Friday count as days", () => {
      const values = daysFrom("2024-01-01", 56, (date) => date.getUTCDay() !== 0).filter((value) => value !== "2024-01-18");
      assert.deepStrictEqual(figures(analyse(values).gaps), {
        unit: "weekday",
        gapCount: 1,
        missingPeriods: 1,
        coverage: 97.9,
        presentPeriods: 47,
        expectedPeriods: 48,
        largestGap: "1 missing day",
      });
    });

    test("A date that falls in a missing period's place fills it", () => {
      const firsts = firstsOfMonths(2021, 2023).filter((value) => value !== "2022-06-01");
      const { gaps } = analyse([...firsts, "2022-06-20"]);
      assert.strictEqual(gaps.gapCount, 0);
      assert.strictEqual(gaps.coverage, 100);
    });

    test("The largest gap is the one that misses the most periods, not the last larger than a rounded one", () => {
      // Three days missing, then two
      const { gaps } = analyse(daysFrom("2024-01-01", 20).filter((value) => !["2024-01-04", "2024-01-05", "2024-01-06", "2024-01-12", "2024-01-13"].includes(value)));
      assert.strictEqual(gaps.largestGap.missing, 3);
      assert.strictEqual(gaps.largestGap.from.toISOString(), "2024-01-03T00:00:00.000Z");
      assert.strictEqual(gaps.largestGap.to.toISOString(), "2024-01-07T00:00:00.000Z");
    });

    test("Gaps between timestamps count the calendar days missing, not the time between them", () => {
      // 2.9 days, then 2.5 days: the first misses 2 January, the second 4 and 5 January
      const values = ["2024-01-01 00:00:00", "2024-01-03 21:36:00", "2024-01-06 09:36:00", "2024-01-07 09:00:00", "2024-01-08 09:00:00", "2024-01-09 09:00:00"];
      const { gaps } = analyse(values);
      assert.deepStrictEqual(
        gaps.gaps.map(({ from, to, missing }) => [from.toISOString(), to.toISOString(), missing]),
        [
          ["2024-01-03T21:36:00.000Z", "2024-01-06T09:36:00.000Z", 2],
          ["2024-01-01T00:00:00.000Z", "2024-01-03T21:36:00.000Z", 1],
        ]
      );
    });

    test("The gaps listed are the ten largest, largest first, the earlier first of the same size", () => {
      const sizes = [5, 1, 12, 3, 8, 2, 11, 4, 9, 6, 10, 7, 12];
      const values = [];
      let day = Date.UTC(2024, 0, 1);
      for (const size of sizes) {
        for (let i = 0; i < 3; i++) {
          values.push(new Date(day).toISOString().slice(0, 10));
          day += DAY;
        }
        day += size * DAY;
      }
      values.push(new Date(day).toISOString().slice(0, 10));
      const { gaps } = analyse(values);
      assert.strictEqual(gaps.gapCount, 13);
      assert.deepStrictEqual(
        gaps.gaps.map(({ missing }) => missing),
        [12, 12, 11, 10, 9, 8, 7, 6, 5, 4]
      );
      assert.ok(gaps.gaps[0].from < gaps.gaps[1].from, "of two the same size, the earlier comes first");
      assert.strictEqual(gaps.largestGap, gaps.gaps[0]);
      assert.strictEqual(gaps.missingPeriods, sizes.reduce((sum, size) => sum + size, 0));
    });
  });

  suite("Trends count rows per calendar period", () => {
    test("An empty middle is counted as empty, not left out (was 'Relatively constant')", () => {
      const values = [];
      for (const value of daysFrom("2024-01-01", 31)) {
        const day = Number(value.slice(8));
        if (day <= 15 || day === 31) {
          values.push(...Array(5).fill(value));
        }
      }
      const { trends } = analyse(values);
      assert.strictEqual(trends.groupUnit, "day");
      assert.strictEqual(trends.periodCount, 31);
      assert.ok(trends.trendType.endsWith("_decline"), trends.trendType);
    });

    test("A row a day for 36 days is constant: the last, partial week is left out (was 'Moderate decline')", () => {
      const { trends } = analyse(daysFrom("2024-01-01", 36));
      assert.deepStrictEqual(
        [trends.trendType, trends.groupUnit, trends.periodCount, trends.partialFirst, trends.partialLast],
        ["constant", "week", 5, false, true]
      );
    });

    test("A first week the dates start in the middle of is left out too", () => {
      // From a Wednesday to a Wednesday
      const { trends } = analyse(daysFrom("2024-01-03", 36));
      assert.deepStrictEqual(
        [trends.trendType, trends.groupUnit, trends.periodCount, trends.partialFirst, trends.partialLast],
        ["constant", "week", 4, true, true]
      );
    });

    test("Counted by day, the first and last days of timestamps are left out: an extract starts and ends at a time of day", () => {
      // Every hour from midnight on 1 March to 09:00 on 10 March
      const hourly = Array.from({ length: 9 * 24 + 10 }, (_, hour) =>
        new Date(Date.UTC(2024, 2, 1, hour)).toISOString().slice(0, 19).replace("T", " ")
      );
      const { trends } = analyse(hourly);
      assert.deepStrictEqual(
        [trends.trendType, trends.groupUnit, trends.periodCount, trends.partialFirst, trends.partialLast],
        ["constant", "day", 8, true, true]
      );
      // Dates with no time of day have whole days, and so do timestamps all at midnight
      const { trends: days } = analyse(daysFrom("2024-03-01", 10));
      assert.deepStrictEqual([days.periodCount, days.partialFirst, days.partialLast], [10, false, false]);
      const midnights = analyse(daysFrom("2024-03-04", 4).map((day) => `${day} 00:00:00`));
      assert.strictEqual(midnights.range.timestamps, true);
      assert.deepStrictEqual(
        [midnights.trends.trendType, midnights.trends.periodCount, midnights.trends.partialFirst, midnights.trends.partialLast],
        ["constant", 4, false, false]
      );
    });

    test("Weekday dates are counted per weekday, so weekends aren't empty days", () => {
      const { trends } = analyse(daysFrom("2024-01-01", 19, isWeekday));
      assert.deepStrictEqual([trends.trendType, trends.groupUnit, trends.periodCount], ["constant", "weekday", 15]);
    });

    test("Periods are never finer than the cadence, and the cadence's own are never partial, but for a stray first date", () => {
      const quarters = analyse(Array.from({ length: 4 }, (_, i) => ymd(2023, 1 + i * 3, 15))).trends;
      assert.deepStrictEqual([quarters.groupUnit, quarters.periodCount, quarters.partialFirst, quarters.partialLast], ["quarter", 4, false, false]);
      const months = analyse(firstsOfMonths(2021, 2023)).trends;
      assert.deepStrictEqual([months.trendType, months.groupUnit, months.periodCount, months.partialLast], ["constant", "month", 36, false]);
      // A Saturday before three weeks of weekdays falls in the Friday before it, which
      // has no date of its own: that first period is left out
      const stray = analyse(["2024-01-06", ...daysFrom("2024-01-08", 19, isWeekday)]);
      assert.deepStrictEqual(
        [stray.cadence.unit, stray.trends.groupUnit, stray.trends.periodCount, stray.trends.partialFirst, stray.trends.partialLast],
        ["weekday", "weekday", 15, true, false]
      );
    });

    test("Rows growing month by month are growth", () => {
      const values = [];
      for (let month = 1; month <= 12; month++) {
        values.push(...Array(month * 3).fill(ymd(2024, month, 1)));
      }
      const { trendType } = analyse(values).trends;
      assert.ok(trendType.endsWith("_growth"), trendType);
    });

    test("Fewer than four distinct days are too few for a trend", () => {
      assert.strictEqual(analyse(["2024-01-01", "2024-01-02", "2024-01-03"]).trends.trendType, "insufficient_data");
      assert.strictEqual(analyse(["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04"]).trends.trendType, "constant");
    });

    test("Complete periods with no rows at all are too few for a trend", () => {
      // Two days in a January week and two in a February one: the weeks between are empty
      const { trends } = analyse(["2024-01-03", "2024-01-04", "2024-02-21", "2024-02-22"]);
      assert.deepStrictEqual([trends.trendType, trends.groupUnit, trends.periodCount], ["insufficient_data", "week", 6]);
    });
  });

  suite("Dates far from the rest are left out of the cadence, gaps and trend", () => {
    const daily = () => daysFrom("2024-01-01", 366);

    test("A date stored as zero, 1899-12-30, before a year of days", () => {
      const analysis = analyse(["1899-12-30", ...daily()]);
      assert.deepStrictEqual(
        analysis.outliers,
        {
          dates: [{ date: new Date("1899-12-30T00:00:00Z"), rows: 1 }],
          rows: 1,
          description: "1 date far from the rest: 1899-12-30 (1 row)",
        }
      );
      assert.strictEqual(analysis.cadence.unit, "day");
      assert.deepStrictEqual([analysis.gaps.gapCount, analysis.gaps.coverage], [0, 100]);
      assert.strictEqual(analysis.trends.trendType, "constant");
      // The range and the distribution still show it
      assert.strictEqual(analysis.range.earliest.toISOString(), "1899-12-30T00:00:00.000Z");
      assert.strictEqual(analysis.distribution.byYear[0].period, "1899");
    });

    test("9999-12-31 in a ValidTo field, holding most of its rows", () => {
      const analysis = analyse([...daily(), ...Array(5000).fill("9999-12-31")]);
      assert.strictEqual(analysis.outliers.description, "1 date far from the rest: 9999-12-31 (5,000 rows)");
      assert.deepStrictEqual(
        [analysis.cadence.unit, analysis.gaps.gapCount, analysis.gaps.expectedPeriods, analysis.trends.groupUnit, analysis.trends.trendType],
        ["day", 0, 366, "week", "constant"]
      );
    });

    test("Far dates at both ends, each found once the other is left out", () => {
      const analysis = analyse(["1899-12-30", "1900-01-01", ...daily(), "9999-12-31"]);
      assert.strictEqual(analysis.outliers.description, "3 dates far from the rest: 1899-12-30, 1900-01-01 and 9999-12-31 (3 rows)");
      assert.deepStrictEqual([analysis.gaps.gapCount, analysis.gaps.coverage], [0, 100]);
    });

    test("The dates named are those with the most rows, one from each end at least", () => {
      const analysis = analyse(["1899-12-30", "1900-01-01", "1900-01-02", ...daily(), ...Array(5).fill("9999-12-31")]);
      assert.strictEqual(analysis.outliers.dates.length, 4);
      assert.strictEqual(analysis.outliers.description, "4 dates far from the rest: 1899-12-30, 1900-01-01, 9999-12-31 and 1 more (8 rows)");
    });

    test("A part of the data far from the rest, but more than one day in ten, is kept", () => {
      const analysis = analyse([...daysFrom("2000-01-01", 366), ...daysFrom("2020-01-01", 731)]);
      assert.strictEqual(analysis.outliers, null);
      assert.deepStrictEqual([analysis.gaps.gapCount, analysis.gaps.largestGap.description], [1, "6,939 missing days"]);
    });

    test("A date a year or less from the rest is a gap, not far from it: the issue's own example", () => {
      // Five rows a day from 1 to 15 January, and five on 15 February
      const values = [];
      for (const value of [...daysFrom("2024-01-01", 15), "2024-02-15"]) {
        values.push(...Array(5).fill(value));
      }
      const analysis = analyse(values);
      assert.strictEqual(analysis.outliers, null);
      assert.deepStrictEqual([analysis.cadence.unit, analysis.gaps.gapCount, analysis.gaps.largestGap.description], ["day", 1, "30 missing days"]);
      // By week: 35, 35, 5, 0, 0, 0, and a last week that 15 February doesn't fill, left out
      assert.deepStrictEqual([analysis.trends.groupUnit, analysis.trends.periodCount, analysis.trends.partialLast], ["week", 6, true]);
      assert.ok(analysis.trends.trendType.endsWith("_decline"), analysis.trends.trendType);
      // Ten days in January, and 15 March
      const march = analyse([...daysFrom("2024-01-01", 10), "2024-03-15"]);
      assert.deepStrictEqual([march.outliers, march.gaps.largestGap.description], [null, "64 missing days"]);
    });

    test("Dates a step of the calendar from the rest are none: a year after a leap day is 366 days", () => {
      const analysis = analyse(["2020-01-01", "2021-01-01", "2022-01-01", "2023-01-01"]);
      assert.strictEqual(analysis.outliers, null);
      assert.strictEqual(analysis.cadence.unit, "year");
    });

    test("A long span with no hole keeps its early dates: Stockholm's days from 1756", async () => {
      const file = path.join(__dirname, "..", "test-data", "stockholm_temp", "stockholm_temp.qvd");
      const { temporalAnalysis } = (await profiler.profileFile(file, ["date"])).fields[0];
      assert.strictEqual(temporalAnalysis.outliers, null);
      assert.deepStrictEqual(
        [temporalAnalysis.cadence.unit, temporalAnalysis.gaps.coverage, temporalAnalysis.gaps.presentPeriods, temporalAnalysis.range.spanDescription],
        ["day", 100, 98543, "269 years, 9 months"]
      );
    });
  });

  suite("Spans and quarters", () => {
    test("Quarters are in time order, by year and then quarter", () => {
      const { distribution } = analyse(["2023-04-01", "2024-01-01", "2023-12-01", "2022-11-30"]);
      assert.deepStrictEqual(
        distribution.byQuarter.map(({ period }) => period),
        ["Q4 2022", "Q2 2023", "Q4 2023", "Q1 2024"]
      );
    });

    test("Dates span calendar months to the end of the last day: a year from 1 January is through 31 December", () => {
      const span = (from, to) => analyse([from, to]).range.spanDescription;
      // 360 to 363 days from 1 January is 11 months, not 12; 364 days a year
      assert.strictEqual(span("2023-01-01", "2023-12-27"), "11 months");
      assert.strictEqual(span("2023-01-01", "2023-12-30"), "11 months");
      assert.strictEqual(span("2023-01-01", "2023-12-31"), "1 year");
      assert.strictEqual(span("2024-01-01", "2024-12-31"), "1 year");
      assert.strictEqual(span("2022-01-01", "2024-12-31"), "3 years");
      assert.strictEqual(span("2023-01-15", "2023-03-13"), "1 month");
      assert.strictEqual(span("2023-01-15", "2023-03-14"), "2 months");
      assert.strictEqual(span("2024-01-01", "2024-01-31"), "1 month");
      assert.strictEqual(span("2024-01-31", "2024-02-29"), "1 month");
      // A month runs to the same day of the next, or to its last day if it is shorter
      assert.strictEqual(span("2023-01-29", "2023-02-27"), "1 month");
      assert.strictEqual(span("2023-01-31", "2023-02-27"), "1 month");
      assert.strictEqual(span("2023-01-28", "2023-02-26"), "4 weeks, 2 days");
      assert.strictEqual(span("2024-01-01", "2024-01-07"), "1 week");
      assert.strictEqual(span("2024-01-01", "2024-01-04"), "4 days");
      assert.strictEqual(span("2024-01-01", "2024-01-01"), "Single day");
      // 269 years and 9 months, where 365-day years would add up to 11 months
      assert.strictEqual(span("1756-01-01", "2025-10-19"), "269 years, 9 months");
    });

    test("Timestamps span the time from the first to the last", () => {
      const span = (from, to) => analyse([from, to]).range.spanDescription;
      assert.strictEqual(span("2024-01-01 10:00:00", "2024-12-31 09:00:00"), "11 months");
      assert.strictEqual(span("2024-01-01 10:00:00", "2024-01-07 10:00:00"), "6 days");
      // Time of day included
      assert.strictEqual(span("2024-01-01 12:00:00", "2024-02-01 12:00:00"), "1 month");
      assert.strictEqual(span("2024-01-01 12:00:00", "2024-02-01 06:00:00"), "4 weeks, 2 days");
      // One day, or two less than a day apart
      assert.strictEqual(span("2024-01-31 08:00:00", "2024-01-31 17:00:00"), "Single day");
      assert.strictEqual(span("2024-01-31 23:00:00", "2024-02-01 01:00:00"), "2 hours");
      assert.strictEqual(span("2024-01-31 23:59:00", "2024-02-01 00:01:00"), "Under an hour");
    });
  });

  suite("The views say what the gaps are counted in", () => {
    const monthly = () =>
      profiler.profileFields(
        firstsOfMonths(2021, 2023)
          .filter((value) => value !== "2022-05-01" && value !== "2022-06-01")
          .map((date) => ({ date })),
        ["date"]
      ).fields[0];
    const withFarDate = () =>
      profiler.profileFields(
        [...firstsOfMonths(2021, 2023), "9999-12-31"].map((date) => ({ date })),
        ["date"]
      ).fields[0];
    const scattered = () =>
      profiler.profileFields(
        ["2024-01-01", "2024-01-15", "2024-03-02", "2024-03-20", "2024-07-04", "2024-08-30"].map((date) => ({ date })),
        ["date"]
      ).fields[0];

    test("The visual-analysis panel shows the cadence, the largest gap and coverage in its unit", () => {
      const html = getVisualAnalysisHtml(path.join(__dirname, ".."), monthly(), "monthly.qvd");
      for (const part of ["Monthly", "2 missing months", "94.4% (34 of 36 months)"]) {
        assert.ok(html.includes(part), part);
      }
      assert.ok(!html.includes("days</span>"), "no days in the gaps");
      const none = getVisualAnalysisHtml(path.join(__dirname, ".."), scattered(), "scattered.qvd");
      for (const part of ["No regular calendar unit", "Not counted: no cadence"]) {
        assert.ok(none.includes(part), part);
      }
      assert.ok(!html.includes("Left Out") && !none.includes("Left Out"), "no dates left out, no line for them");
      const far = getVisualAnalysisHtml(path.join(__dirname, ".."), withFarDate(), "far.qvd");
      assert.ok(far.includes("1 date far from the rest: 9999-12-31 (1 row)"));
    });

    test("The Markdown report shows the same", async () => {
      const report = async (fieldResult) => {
        const panel = { webview: recordingWebview() };
        const opened = [];
        const listening = vscode.workspace.onDidOpenTextDocument((document) => opened.push(document));
        try {
          setupMessageHandler(panel, path.join(__dirname, "monthly.qvd"), new QvdReader(), {}, async () => {}, null);
          await panel.webview.listener({ command: "openProfilingInWindow", fieldResult, displayType: "markdown" });
        } finally {
          listening.dispose();
        }
        const documents = opened.filter((document) => document.isUntitled && document.languageId === "markdown");
        assert.strictEqual(documents.length, 1);
        const text = documents[0].getText();
        await vscode.window.showTextDocument(documents[0]);
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        return text;
      };
      // As the page sends it: its dates as text
      const text = await report(JSON.parse(JSON.stringify(monthly())));
      for (const line of ["| Cadence | Monthly |", "| Gap Count | 1 |", "| Coverage | 94.4% (34 of 36 months) |", "| Largest Gap | 2 missing months |"]) {
        assert.ok(text.includes(line), line);
      }
      const none = await report(JSON.parse(JSON.stringify(scattered())));
      for (const line of ["| Cadence | No regular calendar unit |", "| Has Gaps | Not counted: no cadence |"]) {
        assert.ok(none.includes(line), line);
      }
      assert.ok(!text.includes("Left Out") && !none.includes("Left Out"), "no dates left out, no line for them");
      const far = await report(JSON.parse(JSON.stringify(withFarDate())));
      assert.ok(far.includes("| Left Out | 1 date far from the rest: 9999-12-31 (1 row) |"));
    });
  });
});
