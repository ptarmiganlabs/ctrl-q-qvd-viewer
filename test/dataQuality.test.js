const assert = require("assert");
const fs = require("fs");
const path = require("path");

// Import data quality functions
let qvdDataQuality;
let qvdProfiler;
let metricHelpContent;

/**
 * Build rows of one field, holding each value the given number of times
 * @param {Array<[*, number]>} counts - Each value and how many rows hold it
 * @returns {Array<Object>} Array of row objects
 */
function makeFieldRows(counts) {
  return counts.flatMap(([value, count]) =>
    Array.from({ length: count }, () => ({ field: value }))
  );
}

suite("Data Quality Metrics Test Suite", () => {
  // Load the modules before running tests
  suiteSetup(async () => {
    // Import the ESM modules
    qvdDataQuality = await import("../src/qvdDataQuality.mjs");
    qvdProfiler = await import("../src/qvdProfiler.mjs");
    ({ metricHelpContent } = await import("../src/webview/qualityMetricHelp.mjs"));
  });

  suite("Completeness Metrics", () => {
    test("Perfect completeness - no nulls or empty strings", () => {
      const data = [
        { field: "value1" },
        { field: "value2" },
        { field: "value3" },
        { field: "value4" },
        { field: "value5" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        5,
        0
      );

      assert.strictEqual(metrics.completeness.nonNullPercentage, 100);
      assert.strictEqual(metrics.completeness.fillRate, 100);
      assert.strictEqual(metrics.completeness.missingCount, 0);
    });

    test("Completeness with null values", () => {
      const data = [
        { field: "value1" },
        { field: null },
        { field: "value3" },
        { field: null },
        { field: "value5" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        3,
        2
      );

      assert.strictEqual(metrics.completeness.nonNullPercentage, 60);
      assert.strictEqual(metrics.completeness.fillRate, 60);
      assert.strictEqual(metrics.completeness.missingCount, 2);
      assert.strictEqual(metrics.completeness.missingPercentage, 40);
    });

    test("Completeness with empty strings", () => {
      const data = [
        { field: "value1" },
        { field: "" },
        { field: "value3" },
        { field: "" },
        { field: "value5" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        3,
        0
      );

      // Non-null percentage should be 100% (empty strings are not null)
      assert.strictEqual(metrics.completeness.nonNullPercentage, 100);
      // Fill rate should be 60% (empty strings are not filled)
      assert.strictEqual(metrics.completeness.fillRate, 60);
      assert.strictEqual(metrics.completeness.emptyStringCount, 2);
    });

    test("Completeness with both nulls and empty strings", () => {
      const data = [
        { field: "value1" },
        { field: null },
        { field: "" },
        { field: "value4" },
        { field: "value5" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        3,
        1
      );

      assert.strictEqual(metrics.completeness.nonNullPercentage, 80);
      assert.strictEqual(metrics.completeness.fillRate, 60);
      assert.strictEqual(metrics.completeness.emptyStringCount, 1);
    });

    test("Profiling counts an empty string once, not as a null as well", () => {
      const data = makeFieldRows([
        ["a", 5],
        ["", 3],
        [null, 2],
      ]);

      const [field] = qvdProfiler.profileFields(data, ["field"]).fields;
      const { completeness } = field.qualityMetrics;

      assert.strictEqual(completeness.fillRate, 50);
      assert.strictEqual(completeness.nonNullPercentage, 80);
      assert.strictEqual(completeness.missingCount, 2);
      assert.strictEqual(completeness.emptyStringCount, 3);
      // Profiling still shows nulls and empty strings together
      assert.strictEqual(field.nullCount, 5);
    });

    test("Profiling raises no empty-string issue for a field without empty strings", () => {
      const data = makeFieldRows([
        ["x", 4],
        [null, 6],
      ]);

      const [field] = qvdProfiler.profileFields(data, ["field"]).fields;
      const { assessment } = field.qualityMetrics;

      assert.deepStrictEqual(assessment.issues, [
        "Critical: 60.0% of values are missing",
      ]);
      assert.deepStrictEqual(assessment.warnings, []);
    });

    test("Profiling doesn't count missing values against the fill rate a second time", () => {
      // One empty string, which isn't what makes the field incomplete
      const data = makeFieldRows([
        [null, 60],
        ["", 1],
        ["a", 30],
        ["b", 9],
      ]);

      const [field] = qvdProfiler.profileFields(data, ["field"]).fields;
      const { assessment } = field.qualityMetrics;

      assert.deepStrictEqual(assessment.issues, [
        "Critical: 60.0% of values are missing",
      ]);
      assert.strictEqual(assessment.qualityScore, 28);
      assert.strictEqual(assessment.qualityLevel, "Poor");
    });

    test("Profiling still flags empty strings that take the fill rate below a threshold", () => {
      // 45 nulls are an issue of their own, and with 30 empty strings too only a quarter
      // of the rows hold a value
      const data = makeFieldRows([
        [null, 45],
        ["", 30],
        ["a", 13],
        ["b", 12],
      ]);

      const [field] = qvdProfiler.profileFields(data, ["field"]).fields;
      const { assessment } = field.qualityMetrics;

      assert.deepStrictEqual(assessment.issues, [
        "Critical: 45.0% of values are missing",
        "Critical: Low fill rate with many empty strings",
      ]);
      assert.deepStrictEqual(assessment.warnings, []);
    });
  });

  suite("Cardinality Analysis", () => {
    test("High cardinality - unique identifier", () => {
      const data = Array.from({ length: 100 }, (_, i) => ({ id: i }));

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "id",
        100,
        0
      );

      assert.strictEqual(metrics.cardinality.level, "High");
      assert.strictEqual(metrics.cardinality.ratio, 1.0);
      assert.strictEqual(
        metrics.cardinality.recommendation,
        "Potential identifier/key field. Consider using as a primary key or unique identifier."
      );
    });

    test("Medium cardinality - good for filtering", () => {
      const data = [
        { category: "A" },
        { category: "B" },
        { category: "C" },
        { category: "A" },
        { category: "B" },
        { category: "C" },
        { category: "A" },
        { category: "B" },
        { category: "C" },
        { category: "D" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "category",
        4,
        0
      );

      assert.strictEqual(metrics.cardinality.level, "Medium");
      assert.strictEqual(metrics.cardinality.ratio, 0.4);
      assert.strictEqual(
        metrics.cardinality.recommendation,
        "Good for filtering and grouping operations. Balanced selectivity for analysis."
      );
    });

    for (const [why, unique, rows, ratio] of [
      ["under 5% of the rows", 4, 100, 0.04],
      ["three values or fewer, whatever their share", 3, 6, 0.5],
    ]) {
      test(`Low cardinality - dimension candidate: ${why}`, () => {
        const data = Array.from({ length: rows }, (_, i) => ({ status: "ABCD"[i % unique] }));

        const { cardinality } = qvdDataQuality.calculateDataQualityMetrics(data, "status", unique, 0);

        assert.strictEqual(cardinality.level, "Low");
        assert.strictEqual(cardinality.ratio, ratio);
        assert.strictEqual(
          cardinality.recommendation,
          "Good dimension candidate. Suitable for filtering, grouping, and categorical analysis."
        );
      });
    }
  });

  suite("Uniqueness Metrics", () => {
    test("All unique values", () => {
      const data = [
        { field: "A" },
        { field: "B" },
        { field: "C" },
        { field: "D" },
        { field: "E" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        5,
        0
      );

      assert.strictEqual(metrics.uniqueness.uniquePercentage, 100);
      assert.strictEqual(metrics.uniqueness.duplicateCount, 0);
      assert.strictEqual(metrics.uniqueness.topDuplicates.length, 0);
    });

    test("Some duplicates", () => {
      const data = [
        { field: "A" },
        { field: "B" },
        { field: "A" },
        { field: "C" },
        { field: "A" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        3,
        0
      );

      assert.strictEqual(metrics.uniqueness.uniquePercentage, 60);
      assert.strictEqual(metrics.uniqueness.duplicateCount, 3); // 3 occurrences of "A"
      assert.deepStrictEqual(metrics.uniqueness.topDuplicates, [{ value: "A", count: 3, percentage: "60.00" }]);
    });

    test("Multiple duplicated values", () => {
      const data = [
        { field: "A" },
        { field: "B" },
        { field: "A" },
        { field: "B" },
        { field: "C" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        3,
        0
      );

      assert.strictEqual(metrics.uniqueness.uniquePercentage, 60);
      assert.strictEqual(metrics.uniqueness.duplicateCount, 4); // 2 A's + 2 B's
      assert.strictEqual(metrics.uniqueness.duplicatedDistinctValues, 2); // A and B
    });
  });

  suite("Distribution Quality", () => {
    // Each score worked out by hand: the entropy of the shares, over that of as many even ones
    for (const [name, counts, score, label] of [
      ["Perfectly even", [1, 1, 1, 1], 1, "Very Even"],
      ["Very even", [5, 2, 1], 0.8194, "Very Even"],
      ["Moderately even", [6, 1, 1], 0.6696, "Moderately Even"],
      ["Slightly skewed", [9, 1], 0.469, "Slightly Skewed"],
      ["Moderately skewed", [19, 1], 0.2864, "Moderately Skewed"],
      ["Highly skewed", [99, 1], 0.0808, "Highly Skewed"],
    ]) {
      test(`${name} distribution: ${counts.join(", ")}`, () => {
        const data = makeFieldRows(counts.map((count, index) => ["ABCD"[index], count]));

        const { distribution } = qvdDataQuality.calculateDataQualityMetrics(data, "field", counts.length, 0);

        assert.strictEqual(Number(distribution.evennessScore.toFixed(4)), score);
        assert.strictEqual(distribution.skewness, label);
        assert.strictEqual(distribution.isSkewed, score < 0.5);
      });
    }

    test("A highly skewed distribution is warned of", () => {
      const data = makeFieldRows([["A", 99], ["B", 1]]);

      const { assessment } = qvdDataQuality.calculateDataQualityMetrics(data, "field", 2, 0);

      assert.deepStrictEqual(assessment.warnings, ["Distribution is highly skewed"]);
      assert.deepStrictEqual(assessment.issues, []);
    });

    test("A field of one value is constant, not skewed, and costs it nothing", () => {
      const data = Array.from({ length: 100 }, () => ({ field: "Yes" }));

      const metrics = qvdDataQuality.calculateDataQualityMetrics(data, "field", 1, 0);

      assert.strictEqual(metrics.distribution.skewness, "Constant (one value)");
      assert.strictEqual(metrics.distribution.isSkewed, false);
      assert.strictEqual(metrics.distribution.evennessScore, 0);
      assert.deepStrictEqual(metrics.assessment.warnings, []);
      assert.strictEqual(metrics.assessment.color, "green");
      // One distinct value of 100 is low cardinality, which is told apart from skew
      assert.strictEqual(metrics.cardinality.ratio, 0.01);
    });
  });

  suite("Overall Quality Assessment", () => {
    test("Good quality data", () => {
      const data = [
        { field: "A" },
        { field: "B" },
        { field: "C" },
        { field: "D" },
        { field: "E" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        5,
        0
      );

      assert.strictEqual(metrics.assessment.color, "green");
      assert.strictEqual(metrics.assessment.qualityScore, 100);
      assert.strictEqual(metrics.assessment.qualityLevel, "Good");
      assert.deepStrictEqual(metrics.assessment.issues, []);
      assert.deepStrictEqual(metrics.assessment.warnings, []);
    });

    test("Fair quality - some missing values", () => {
      const data = [
        { field: "A" },
        { field: "B" },
        { field: null },
        { field: "D" },
        { field: "E" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        4,
        1
      );

      assert.strictEqual(metrics.assessment.color, "yellow");
      assert.strictEqual(metrics.assessment.qualityScore, 65);
      assert.strictEqual(metrics.assessment.qualityLevel, "Fair");
      assert.deepStrictEqual(metrics.assessment.warnings, ["20.0% of values are missing"]);
      assert.deepStrictEqual(metrics.assessment.issues, []);
    });

    test("Poor quality - many missing values", () => {
      const data = [
        { field: "A" },
        { field: null },
        { field: null },
        { field: null },
        { field: "E" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        2,
        3
      );

      assert.strictEqual(metrics.assessment.color, "red");
      assert.strictEqual(metrics.assessment.qualityScore, 28);
      assert.strictEqual(metrics.assessment.qualityLevel, "Poor");
      assert.deepStrictEqual(metrics.assessment.issues, ["Critical: 60.0% of values are missing"]);
      assert.deepStrictEqual(metrics.assessment.warnings, []);
    });

    test("Poor quality - low fill rate with empty strings", () => {
      const data = [
        { field: "A" },
        { field: "" },
        { field: "" },
        { field: "" },
        { field: "" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        1,
        0
      );

      assert.strictEqual(metrics.assessment.color, "red");
      assert.strictEqual(metrics.assessment.qualityScore, 20);
      assert.strictEqual(metrics.assessment.qualityLevel, "Poor");
      assert.deepStrictEqual(metrics.assessment.issues, ["Critical: Low fill rate with many empty strings"]);
      assert.deepStrictEqual(metrics.assessment.warnings, []);
    });
  });

  // The score, the level and the colour, and the limits they, the card's help and
  // docs/PROFILING.md share (#305)
  suite("Quality Score", () => {
    /**
     * Assess a field of these rows, as profiling does
     * @param {number} nulls - Rows that are null
     * @param {number} empty - Rows of empty text
     * @param {number|Array<number>} values - Rows with a value: how many, each its own, or
     *   the rows of each value
     * @returns {object} The assessment
     */
    function assess(nulls, empty, values) {
      const counts = Array.isArray(values) ? values : new Array(values).fill(1);
      const rows = makeFieldRows([[null, nulls], ["", empty], ...counts.map((count, i) => [`value ${i}`, count])]);
      return qvdProfiler.profileFields(rows, ["field"]).fields[0].qualityMetrics.assessment;
    }

    const COLORS = { Good: "green", Fair: "yellow", Poor: "red" };

    // Each score worked out by hand from the rule in docs/PROFILING.md
    for (const [name, nulls, empty, values, score, level] of [
      // The issue's own
      ["35 of 100 null", 35, 0, 65, 46, "Poor"],
      ["1 of 5 null", 1, 0, 4, 65, "Fair"],
      ["3 of 5 null", 3, 0, 2, 28, "Poor"],
      ["4 of 5 empty", 0, 4, 1, 20, "Poor"],
      // Nulls, at each limit and next to it
      ["nothing missing", 0, 0, 100, 100, "Good"],
      ["1 of 100 null", 1, 0, 99, 98, "Good"],
      ["1 of 1000 null", 1, 0, 999, 99, "Good"],
      ["10 of 100 null", 10, 0, 90, 80, "Good"],
      ["11 of 100 null", 11, 0, 89, 78, "Fair"],
      ["101 of 1000 null", 101, 0, 899, 79, "Fair"],
      ["30 of 100 null", 30, 0, 70, 50, "Fair"],
      ["31 of 100 null", 31, 0, 69, 49, "Poor"],
      ["50 of 100 null", 50, 0, 50, 35, "Poor"],
      ["51 of 100 null", 51, 0, 49, 35, "Poor"],
      ["99 of 100 null", 99, 0, 1, 0, "Poor"],
      ["every row null", 100, 0, 0, 0, "Poor"],
      // Empty text, at each limit and next to it
      ["1 of 100 empty", 0, 1, 99, 99, "Good"],
      ["20 of 100 empty", 0, 20, 80, 80, "Good"],
      ["21 of 100 empty", 0, 21, 79, 79, "Fair"],
      ["35 of 100 empty", 0, 35, 65, 65, "Fair"],
      ["50 of 100 empty", 0, 50, 50, 50, "Fair"],
      ["51 of 100 empty", 0, 51, 49, 49, "Poor"],
      ["every row empty", 0, 100, 0, 0, "Poor"],
      // Both
      ["10 null and 10 empty of 100", 10, 10, 80, 80, "Good"],
      ["10 null and 11 empty of 100", 10, 11, 79, 79, "Fair"],
      ["25 null and 10 empty of 100", 25, 10, 65, 57, "Fair"],
      ["40 null and 20 empty of 100", 40, 20, 40, 40, "Poor"],
      ["45 null and 30 empty of 100", 45, 30, 25, 25, "Poor"],
      // Spread: an evenness of 0.08, 0.29 and 0.33
      ["99 rows of one value and 1 of another", 0, 0, [99, 1], 79, "Fair"],
      ["95 rows of one value and 5 of another", 0, 0, [95, 5], 79, "Fair"],
      ["94 rows of one value and 6 of another", 0, 0, [94, 6], 100, "Good"],
      ["100 rows of two values, 99 and 1, and 25 null", 25, 0, [99, 1], 65, "Fair"],
      ["one value in every row", 0, 0, [100], 100, "Good"],
      // Shares that aren't whole as floating-point numbers: 29 / 100 * 100 is less than 29
      ["29 of 100 with a value", 0, 71, 29, 29, "Poor"],
      ["57 of 100 with a value", 0, 43, 57, 57, "Fair"],
      ["58 of 100 with a value", 0, 42, 58, 58, "Fair"],
      ["4 of 15 null", 4, 0, 11, 55, "Fair"],
    ]) {
      test(`${name}: ${score}, ${level}`, () => {
        const assessment = assess(nulls, empty, values);

        assert.strictEqual(assessment.qualityScore, score);
        assert.strictEqual(assessment.qualityLevel, level);
        assert.strictEqual(assessment.color, COLORS[level]);
        // The card says why it is red, or yellow, and has nothing to say of a green one
        assert.strictEqual(assessment.issues.length > 0, level === "Poor", `issues: ${assessment.issues}`);
        if (level !== "Poor") {
          assert.strictEqual(assessment.warnings.length > 0, level === "Fair", `warnings: ${assessment.warnings}`);
        }
      });
    }

    test("Every share of nulls and of empty text, in up to 60 rows, gets the score and level of the rule", () => {
      // The rule in whole numbers, each limit's line on its own: see docs/PROFILING.md
      const distribution = { isSkewed: false, evennessScore: 1, skewness: "Very Even" };
      const below = (top, bottom) => Number(BigInt(top) / BigInt(bottom));
      for (let total = 1; total <= 60; total++) {
        for (let nulls = 0; nulls <= total; nulls++) {
          for (let empty = 0; empty <= total - nulls; empty++) {
            const rows = total - nulls;
            const line =
              rows * 10 >= total * 9
                ? below(200 * rows - 100 * total, total)
                : rows * 10 >= total * 7
                  ? below(150 * rows - 55 * total, total)
                  : below(500 * rows, 7 * total);
            const score = Math.min(line, below(100 * (rows - empty), total));
            const completeness = {
              missingCount: nulls,
              missingPercentage: (nulls / total) * 100,
              emptyStringCount: empty,
              fillRate: ((rows - empty) / total) * 100,
            };

            const assessment = qvdDataQuality.assessQuality(total, completeness, distribution);

            const where = `${nulls} null and ${empty} empty of ${total}`;
            assert.strictEqual(assessment.qualityScore, score, where);
            const level = score >= 80 ? "Good" : score >= 50 ? "Fair" : "Poor";
            assert.strictEqual(assessment.qualityLevel, level, where);
            assert.strictEqual(assessment.issues.length > 0, level === "Poor", where);
            if (level !== "Poor") {
              assert.strictEqual(assessment.warnings.length > 0, level === "Fair", where);
            }
          }
        }
      }
    });

    test("With no rows there is no score", () => {
      const quality = { uniqueValues: 0, duplicateCount: 0, duplicatedDistinctValues: 0, topDuplicates: [], shannonEntropy: 0 };

      assert.deepStrictEqual(
        qvdDataQuality.qualityMetricsFrom({ totalRows: 0, nullCount: 0, emptyStringCount: 0, quality }),
        { error: "No data available for quality analysis" }
      );
      // Profiling says so before it comes to that
      assert.deepStrictEqual(qvdProfiler.profileFields([], ["field"]), { error: "No data available for profiling", fields: [] });
    });

    /**
     * The numbers a text gives for a pattern's groups
     * @param {string} text - The text
     * @param {RegExp} pattern - The pattern
     * @returns {Array<number>} The numbers
     */
    function numbersIn(text, pattern) {
      const found = pattern.exec(text);
      assert.ok(found, `${pattern} isn't in:\n${text}`);
      return found.slice(1).map(Number);
    }

    /**
     * Check that the score changes level at exactly the limits a text gives
     * @param {object} told - What the text says: the limits for Good and for Fair, each
     *   [lowest score, highest score, percent not null, percent with a value], the scores
     *   of Poor, and the evenness, in percent, a Good field needs
     */
    function assertLimits({ good, fair, poor, evenness }) {
      const rows = 1000;
      for (const [level, [lowest, highest, notNull, withValue], next] of [
        ["Good", good, "Fair"],
        ["Fair", fair, "Poor"],
      ]) {
        const nulls = rows - notNull * 10;
        const empty = rows - withValue * 10;
        for (const [at, past] of [
          [assess(nulls, 0, rows - nulls), assess(nulls + 1, 0, rows - nulls - 1)],
          [assess(0, empty, rows - empty), assess(0, empty + 1, rows - empty - 1)],
        ]) {
          assert.deepStrictEqual([at.qualityLevel, at.qualityScore], [level, lowest]);
          // The next level's highest score
          assert.deepStrictEqual([past.qualityLevel, past.qualityScore], [next, lowest - 1]);
        }
        assert.strictEqual(highest, level === "Good" ? assess(0, 0, rows).qualityScore : good[0] - 1);
      }
      assert.deepStrictEqual(poor, [assess(rows, 0, 0).qualityScore, fair[0] - 1]);

      const complete = { missingCount: 0, missingPercentage: 0, emptyStringCount: 0, fillRate: 100 };
      const spread = (evennessScore) =>
        qvdDataQuality.assessQuality(rows, complete, { isSkewed: true, evennessScore, skewness: "Skewed" }).qualityLevel;
      assert.strictEqual(spread(evenness / 100), "Good");
      assert.strictEqual(spread(evenness / 100 - 0.001), "Fair");
      assert.strictEqual(spread(0.001), "Fair");
    }

    test("The limits in the help next to the score are those the score changes level at", () => {
      const help = metricHelpContent.dataQualityAssessment.text;
      const limits = "(\\d+)% (?:of the rows )?are not null, and at least (\\d+)% have a value";

      assertLimits({
        good: numbersIn(help, new RegExp(`Good \\((\\d+)-(\\d+)\\): at least ${limits}`)),
        fair: numbersIn(help, new RegExp(`Fair \\((\\d+)-(\\d+)\\): at least ${limits}`)),
        poor: numbersIn(help, /Poor \((\d+)-(\d+)\)/),
        evenness: numbersIn(help, /Evenness Score below (\d+)%/)[0],
      });
      // What doesn't count isn't said to
      assert.doesNotMatch(help, /cardinality|unique/i);
    });

    test("The limits in docs/PROFILING.md are those the score changes level at", () => {
      const docs = fs.readFileSync(path.join(__dirname, "..", "docs", "PROFILING.md"), "utf8");
      const good = numbersIn(docs, /\*\*Good\*\* \| (\d+)-(\d+) \| (\d+)% or more \| (\d+)% or more \| (\d+)% or more \|/);
      const fair = numbersIn(docs, /\*\*Fair\*\* \| (\d+)-(\d+) \| (\d+)% or more \| (\d+)% or more \| Any \|/);
      const poor = numbersIn(docs, /\*\*Poor\*\* \| (\d+)-(\d+) \| Less than (\d+)% \| Less than (\d+)% \|/);

      assertLimits({ good: good.slice(0, 4), fair, poor: poor.slice(0, 2), evenness: good[4] });
      assert.deepStrictEqual(poor.slice(2), fair.slice(2));
      // The overview further up the page
      assert.deepStrictEqual(numbersIn(docs, /\*\*Green \((\d+)-(\d+)\)\*\*/), good.slice(0, 2));
      assert.deepStrictEqual(numbersIn(docs, /\*\*Yellow \((\d+)-(\d+)\)\*\*/), fair.slice(0, 2));
      assert.deepStrictEqual(numbersIn(docs, /\*\*Red \((\d+)-(\d+)\)\*\*/), poor.slice(0, 2));
    });
  });

  suite("Format Quality Metrics", () => {
    test("Formats metrics correctly", () => {
      const data = [
        { field: "A" },
        { field: "B" },
        { field: "A" },
        { field: null },
        { field: "C" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        3,
        1
      );

      const formatted = qvdDataQuality.formatQualityMetrics(metrics);

      // A twice, B and C once, and a null: an entropy of 1.5 of at most log2(3)
      assert.strictEqual(formatted.completeness.nonNullPercentage, "80.00");
      assert.strictEqual(formatted.completeness.fillRate, "80.00");
      assert.strictEqual(formatted.completeness.missingPercentage, "20.00");
      assert.strictEqual(formatted.cardinality.ratio, "0.6000");
      assert.strictEqual(formatted.cardinality.ratioPercentage, "60.00");
      assert.strictEqual(formatted.uniqueness.uniquePercentage, "60.00");
      assert.strictEqual(formatted.uniqueness.duplicatePercentage, "40.00");
      assert.strictEqual(formatted.distribution.evennessScore, "0.946");
      assert.strictEqual(formatted.distribution.evennessPercentage, "94.6");
      assert.strictEqual(formatted.distribution.shannonEntropy, "1.500");
      assert.strictEqual(formatted.distribution.maxEntropy, "1.585");
    });
  });

  suite("Edge Cases", () => {
    test("Empty dataset", () => {
      const data = [];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        0,
        0
      );

      assert.deepStrictEqual(metrics, { error: "No data available for quality analysis" });
    });

    test("Single value", () => {
      const data = [{ field: "A" }];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        1,
        0
      );

      assert.strictEqual(metrics.completeness.nonNullPercentage, 100);
      assert.strictEqual(metrics.cardinality.ratio, 1.0);
      assert.strictEqual(metrics.uniqueness.uniquePercentage, 100);
    });

    test("All null values", () => {
      const data = [{ field: null }, { field: null }, { field: null }];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        0,
        3
      );

      assert.strictEqual(metrics.completeness.nonNullPercentage, 0);
      assert.strictEqual(metrics.completeness.missingPercentage, 100);
      assert.strictEqual(metrics.assessment.color, "red");
    });

    test("All duplicate values", () => {
      const data = [
        { field: "A" },
        { field: "A" },
        { field: "A" },
        { field: "A" },
        { field: "A" },
      ];

      const metrics = qvdDataQuality.calculateDataQualityMetrics(
        data,
        "field",
        1,
        0
      );

      assert.strictEqual(metrics.uniqueness.uniquePercentage, 20);
      assert.strictEqual(metrics.uniqueness.duplicateCount, 5);
      assert.strictEqual(metrics.cardinality.level, "Low");
    });
  });
});
