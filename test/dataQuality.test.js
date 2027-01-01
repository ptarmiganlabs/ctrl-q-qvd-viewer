const assert = require("assert");

// Import data quality functions
let qvdDataQuality;
let qvdProfiler;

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
        "Critical: More than 50% of values are missing",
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
        "Critical: More than 50% of values are missing",
      ]);
      assert.strictEqual(assessment.qualityScore, 60);
      assert.strictEqual(assessment.qualityLevel, "Fair");
    });

    test("Profiling still flags empty strings that take the fill rate below a threshold", () => {
      // 45 nulls alone would be a warning, but with 30 empty strings a quarter of the
      // rows hold a value
      const data = makeFieldRows([
        [null, 45],
        ["", 30],
        ["a", 13],
        ["b", 12],
      ]);

      const [field] = qvdProfiler.profileFields(data, ["field"]).fields;
      const { assessment } = field.qualityMetrics;

      assert.deepStrictEqual(assessment.issues, [
        "Critical: Low fill rate with many empty strings",
      ]);
      assert.deepStrictEqual(assessment.warnings, ["45.0% of values are missing"]);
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

  // Where docs/PROFILING.md and the score disagree, as with 3 of 5 values missing, only the
  // colour, the issues and the warnings are checked: what the score should be isn't settled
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
      assert.deepStrictEqual(metrics.assessment.issues, ["Critical: More than 50% of values are missing"]);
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
      assert.deepStrictEqual(metrics.assessment.issues, ["Critical: Low fill rate with many empty strings"]);
      assert.deepStrictEqual(metrics.assessment.warnings, []);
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
