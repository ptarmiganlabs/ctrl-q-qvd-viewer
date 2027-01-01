const assert = require("assert");

// Import temporal analysis functions
let qvdTemporalAnalysis;

suite("Temporal Analysis Test Suite", () => {
  // Load the module before running tests
  suiteSetup(async () => {
    // Import the ESM module
    qvdTemporalAnalysis = await import("../src/qvdTemporalAnalysis.mjs");
  });

  suite("Date Field Detection", () => {
    test("Detect ISO 8601 date field", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-02" },
        { date: "2024-01-03" },
        { date: "2024-01-04" },
        { date: "2024-01-05" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "date");
      assert.strictEqual(isDate, true, "Should detect ISO date field");
    });

    test("Detect ISO 8601 datetime field", () => {
      const data = [
        { timestamp: "2024-01-01T10:30:00Z" },
        { timestamp: "2024-01-02T11:45:00Z" },
        { timestamp: "2024-01-03T14:20:00Z" },
        { timestamp: "2024-01-04T09:15:00Z" },
        { timestamp: "2024-01-05T16:00:00Z" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "timestamp");
      assert.strictEqual(isDate, true, "Should detect ISO datetime field");
    });

    test("Numbers written as text, such as Unix timestamps, are not dates (#158)", () => {
      const data = [
        { timestamp: "1704067200000" }, // 2024-01-01
        { timestamp: "1704153600000" }, // 2024-01-02
        { timestamp: "1704240000000" }, // 2024-01-03
        { timestamp: "1704326400000" }, // 2024-01-04
        { timestamp: "1704412800000" }, // 2024-01-05
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "timestamp");
      assert.strictEqual(isDate, false, "Only a QVD can say a number is a date");
    });

    test("Dates with slashes in an order no value tells are not dates (#158)", () => {
      const data = [
        { date: "1/1/2024" },
        { date: "1/2/2024" },
        { date: "1/3/2024" },
        { date: "1/4/2024" },
        { date: "1/5/2024" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "date");
      assert.strictEqual(isDate, false, "No day or month is above 12, so the order isn't guessed");
    });

    test("Detect EU date format", () => {
      const data = [
        { date: "1.1.2024" },
        { date: "2.1.2024" },
        { date: "3.1.2024" },
        { date: "4.1.2024" },
        { date: "5.1.2024" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "date");
      assert.strictEqual(isDate, true, "Should detect EU date format");
    });

    test("Eight digits are a number, not a YYYYMMDD date (#158)", () => {
      const data = [
        { date: "20240101" },
        { date: "20240102" },
        { date: "20240103" },
        { date: "20240104" },
        { date: "20240105" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "date");
      assert.strictEqual(isDate, false, "Should not read 8-digit numbers as dates");
    });

    test("Not detect non-date field", () => {
      const data = [
        { value: "abc" },
        { value: "def" },
        { value: "ghi" },
        { value: "jkl" },
        { value: "mno" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "value");
      assert.strictEqual(isDate, false, "Should not detect non-date field");
    });

    test("Detect field with nulls", () => {
      const data = [
        { date: "2024-01-01" },
        { date: null },
        { date: "2024-01-03" },
        { date: "2024-01-04" },
        { date: "2024-01-05" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "date");
      assert.strictEqual(
        isDate,
        true,
        "Should detect date field with some nulls"
      );
    });

    test("Not detect mixed field", () => {
      const data = [
        { value: "2024-01-01" },
        { value: "2024-01-02" },
        { value: "not a date" },
        { value: "2024-01-04" },
        { value: "also not a date" },
      ];

      const isDate = qvdTemporalAnalysis.isDateField(data, "value");
      assert.strictEqual(
        isDate,
        false,
        "Should not detect field with <90% dates"
      );
    });
  });

  suite("Date Range Analysis", () => {
    test("Calculate date range for simple sequence", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-02" },
        { date: "2024-01-03" },
        { date: "2024-01-04" },
        { date: "2024-01-05" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(
        qvdTemporalAnalysis.formatDate(analysis.range.earliest),
        "2024-01-01"
      );
      assert.strictEqual(
        qvdTemporalAnalysis.formatDate(analysis.range.latest),
        "2024-01-05"
      );
      assert.strictEqual(analysis.range.spanDays, 4);
    });

    test("Calculate date range for longer period", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-06-15" },
        { date: "2024-12-31" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(
        qvdTemporalAnalysis.formatDate(analysis.range.earliest),
        "2024-01-01"
      );
      assert.strictEqual(
        qvdTemporalAnalysis.formatDate(analysis.range.latest),
        "2024-12-31"
      );
      assert.strictEqual(analysis.range.spanDays, 365);
    });

    test("Detect date format", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-02" },
        { date: "2024-01-03" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.range.format.dominantFormat, "YEAR_FIRST");
      assert.strictEqual(analysis.range.format.formatDescription, "YYYY-MM-DD");
      assert.strictEqual(analysis.range.format.confidence, 100);
      assert.strictEqual(analysis.range.timestamps, false);
    });
  });

  suite("Temporal Distribution", () => {
    test("Calculate yearly distribution", () => {
      const data = [
        { date: "2022-01-01" },
        { date: "2022-06-01" },
        { date: "2023-01-01" },
        { date: "2023-06-01" },
        { date: "2024-01-01" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.deepStrictEqual(analysis.distribution.byYear, [
        { period: "2022", count: 2 },
        { period: "2023", count: 2 },
        { period: "2024", count: 1 },
      ]);
    });

    test("Calculate monthly distribution", () => {
      const data = [
        { date: "2024-01-15" },
        { date: "2024-01-20" },
        { date: "2024-02-10" },
        { date: "2024-03-05" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.deepStrictEqual(analysis.distribution.byMonth, [
        { period: "January", count: 2 },
        { period: "February", count: 1 },
        { period: "March", count: 1 },
      ]);
    });

    test("Calculate day of week distribution", () => {
      const data = [
        { date: "2024-01-01" }, // Monday
        { date: "2024-01-02" }, // Tuesday
        { date: "2024-01-03" }, // Wednesday
        { date: "2024-01-08" }, // Monday
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.deepStrictEqual(analysis.distribution.byDayOfWeek, [
        { period: "Monday", count: 2 },
        { period: "Tuesday", count: 1 },
        { period: "Wednesday", count: 1 },
      ]);
    });

    test("Calculate quarterly distribution", () => {
      const data = [
        { date: "2024-01-15" }, // Q1
        { date: "2024-04-10" }, // Q2
        { date: "2024-07-20" }, // Q3
        { date: "2024-10-05" }, // Q4
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.deepStrictEqual(analysis.distribution.byQuarter, [
        { period: "Q1 2024", count: 1 },
        { period: "Q2 2024", count: 1 },
        { period: "Q3 2024", count: 1 },
        { period: "Q4 2024", count: 1 },
      ]);
    });
  });

  suite("Gap Detection", () => {
    test("Detect no gaps in consecutive sequence", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-02" },
        { date: "2024-01-03" },
        { date: "2024-01-04" },
        { date: "2024-01-05" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.gaps.hasGaps, false);
      assert.strictEqual(analysis.gaps.gapCount, 0);
    });

    test("Detect gaps in sequence", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-02" },
        { date: "2024-01-10" }, // Gap of 8 days
        { date: "2024-01-11" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.gaps.hasGaps, true);
      assert.strictEqual(analysis.gaps.gapCount, 1);
      // 3 to 9 January, counted in the field's cadence: see temporalCadence.test.js (#169)
      assert.strictEqual(analysis.gaps.largestGap.missing, 7);
      assert.strictEqual(analysis.gaps.largestGap.description, "7 missing days");
    });

    test("Calculate coverage metric", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-02" },
        { date: "2024-01-04" }, // Missing day 3
        { date: "2024-01-05" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      // Four days of the five from the first to the last
      assert.strictEqual(analysis.gaps.coverage, 80);
      assert.strictEqual(analysis.gaps.presentPeriods, 4);
      assert.strictEqual(analysis.gaps.expectedPeriods, 5);
    });

    test("Handle single date (no gaps possible)", () => {
      const data = [{ date: "2024-01-01" }];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      // Too few dates to tell a cadence, so no gaps are counted (#169)
      assert.strictEqual(analysis.cadence.reason, "few_dates");
      assert.strictEqual(analysis.gaps, null);
    });
  });

  suite("Trend Analysis", () => {
    test("Detect growth trend", () => {
      const data = [];
      // Create data with increasing frequency over time
      for (let month = 1; month <= 6; month++) {
        for (let i = 0; i < month * 2; i++) {
          data.push({ date: `2024-${String(month).padStart(2, "0")}-01` });
        }
      }

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      // Two rows more each month, on a mean of seven: 29%, and strong is above 20%
      assert.strictEqual(analysis.trends.trendType, "strong_growth");
      assert.strictEqual(analysis.trends.slope, 2);
      assert.strictEqual(analysis.trends.periodCount, 6);
      assert.strictEqual(analysis.trends.groupUnit, "month");
    });

    test("Detect constant trend", () => {
      const data = [];
      // Create data with constant frequency
      for (let month = 1; month <= 6; month++) {
        for (let i = 0; i < 5; i++) {
          data.push({ date: `2024-${String(month).padStart(2, "0")}-01` });
        }
      }

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.trends.trendType, "constant");
    });

    test("Handle insufficient data for trend", () => {
      const data = [{ date: "2024-01-01" }, { date: "2024-01-02" }];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      // Fewer than four distinct days
      assert.strictEqual(analysis.trends.trendType, "insufficient_data");
    });
  });

  suite("Data Quality", () => {
    test("Track null and invalid dates", () => {
      const data = [
        { date: "2024-01-01" },
        { date: null },
        { date: "2024-01-03" },
        { date: "invalid" },
        { date: "2024-01-05" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.quality.nullCount, 1);
      assert.strictEqual(analysis.quality.invalidDateCount, 1);
      assert.strictEqual(analysis.quality.validDateCount, 3);
      assert.strictEqual(analysis.quality.totalRows, 5);
    });

    test("Calculate valid percentage", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-02" },
        { date: "2024-01-03" },
        { date: "2024-01-04" },
        { date: null },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.quality.validPercentage, 80);
    });
  });

  suite("Date Formatting", () => {
    test("Format date correctly", () => {
      const date = new Date("2024-01-15T10:30:00Z");
      const formatted = qvdTemporalAnalysis.formatDate(date);
      assert.strictEqual(formatted, "2024-01-15");
    });

    test("Format datetime correctly", () => {
      const date = new Date("2024-01-15T10:30:00.000Z");
      const formatted = qvdTemporalAnalysis.formatDateTime(date);
      assert.strictEqual(formatted, "2024-01-15T10:30:00.000Z");
    });

    test("Handle null dates", () => {
      const formatted = qvdTemporalAnalysis.formatDate(null);
      assert.strictEqual(formatted, "N/A");
    });

    test("Handle invalid dates", () => {
      const formatted = qvdTemporalAnalysis.formatDate(new Date("invalid"));
      assert.strictEqual(formatted, "N/A");
    });
  });

  suite("Edge Cases", () => {
    test("Handle empty dataset", () => {
      const data = [];
      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, false);
      assert.strictEqual(analysis.error, "No data available");
    });

    test("Handle all null values", () => {
      const data = [{ date: null }, { date: null }, { date: null }];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, false);
      assert.strictEqual(analysis.nullCount, 3);
    });

    test("Handle same date multiple times", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-01-01" },
        { date: "2024-01-01" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.range.spanDays, 0);
      assert.strictEqual(analysis.range.spanDescription, "Single day");
    });

    test("Handle dates in reverse order", () => {
      const data = [
        { date: "2024-01-05" },
        { date: "2024-01-03" },
        { date: "2024-01-01" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(
        qvdTemporalAnalysis.formatDate(analysis.range.earliest),
        "2024-01-01"
      );
      assert.strictEqual(
        qvdTemporalAnalysis.formatDate(analysis.range.latest),
        "2024-01-05"
      );
    });
  });

  suite("Integration with Profiler", () => {
    test("Non-date field returns isDate: false", () => {
      const data = [
        { value: "text1" },
        { value: "text2" },
        { value: "text3" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "value"
      );

      assert.strictEqual(analysis.isDate, false);
    });

    test("Date field provides complete analysis", () => {
      const data = [
        { date: "2024-01-01" },
        { date: "2024-02-01" },
        { date: "2024-03-01" },
        { date: "2024-04-01" },
      ];

      const analysis = qvdTemporalAnalysis.calculateTemporalAnalysis(
        data,
        "date"
      );

      assert.strictEqual(analysis.isDate, true);
      assert.strictEqual(analysis.range.spanDays, 91);
      // A date stands for its whole day: from 1 January to the end of 1 April
      assert.strictEqual(analysis.range.spanDescription, "3 months");
      assert.deepStrictEqual(analysis.distribution.byYear, [{ period: "2024", count: 4 }]);
      assert.strictEqual(analysis.cadence.unit, "month");
      assert.strictEqual(analysis.gaps.hasGaps, false);
      assert.strictEqual(analysis.gaps.coverage, 100);
      assert.strictEqual(analysis.gaps.expectedPeriods, 4);
      assert.strictEqual(analysis.trends.trendType, "constant");
      assert.strictEqual(analysis.quality.validDateCount, 4);
      assert.strictEqual(analysis.quality.validPercentage, 100);
    });
  });
});
