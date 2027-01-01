const assert = require("assert");

// Import string analysis functions
let qvdStringAnalysis;

suite("String Analysis Test Suite", () => {
  // Load the module before running tests
  suiteSetup(async () => {
    // Import the ESM module
    qvdStringAnalysis = await import("../src/qvdStringAnalysis.mjs");
  });

  suite("String Field Detection", () => {
    test("Should detect pure string field", () => {
      const data = [
        { name: "Alice" },
        { name: "Bob" },
        { name: "Charlie" },
        { name: "David" },
        { name: "Eve" },
      ];

      const isString = qvdStringAnalysis.isStringField(data, "name");
      assert.strictEqual(isString, true, "Should detect string field");
    });

    test("Should detect string field with mixed content", () => {
      const data = [
        { value: "ABC123" },
        { value: "DEF456" },
        { value: "GHI789" },
        { value: "JKL012" },
        { value: "MNO345" },
      ];

      const isString = qvdStringAnalysis.isStringField(data, "value");
      assert.strictEqual(isString, true, "Should detect string field");
    });

    test("Should not detect numeric field as string", () => {
      const data = [
        { value: "10" },
        { value: "20" },
        { value: "30" },
        { value: "40" },
        { value: "50" },
      ];

      const isString = qvdStringAnalysis.isStringField(data, "value");
      assert.strictEqual(
        isString,
        false,
        "Should not detect numeric field as string"
      );
    });

    test("Should handle nulls in string field detection", () => {
      const data = [
        { name: "Alice" },
        { name: null },
        { name: "Charlie" },
        { name: "David" },
        { name: "Eve" },
      ];

      const isString = qvdStringAnalysis.isStringField(data, "name");
      assert.strictEqual(
        isString,
        true,
        "Should detect string field ignoring nulls"
      );
    });
  });

  suite("Length Statistics", () => {
    test("Should calculate basic length statistics", () => {
      const data = [
        { text: "a" },
        { text: "ab" },
        { text: "abc" },
        { text: "abcd" },
        { text: "abcde" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.lengthStats.min, 1);
      assert.strictEqual(analysis.lengthStats.max, 5);
      assert.strictEqual(analysis.lengthStats.average, 3);
    });

    test("Should detect most common length", () => {
      const data = [
        { text: "aa" },
        { text: "bb" },
        { text: "cc" },
        { text: "ddd" },
        { text: "e" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.lengthStats.mostCommon, 2);
      assert.strictEqual(analysis.lengthStats.mostCommonCount, 3);
    });

    test("Should handle empty strings", () => {
      const data = [{ text: "" }, { text: "abc" }, { text: "" }];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      // Empty strings are filtered out
      assert.strictEqual(analysis.valueCount, 1);
      assert.strictEqual(analysis.nullCount, 2); // Empty strings counted as null
    });

    test("Should handle more values than a function call can take", () => {
      // More than the about 120,000 arguments a spread can pass, with the
      // shortest and longest values near the end
      const data = Array.from({ length: 200000 }, () => ({ text: "abc" }));
      data[150000] = { text: "a" };
      data[199999] = { text: "abcdefghij" };

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.valueCount, 200000);
      assert.strictEqual(analysis.lengthStats.min, 1);
      assert.strictEqual(analysis.lengthStats.max, 10);
    });

    test("Should count characters as Qlik's Len() does", () => {
      // Qlik counts code points: Len() gives 1 for 😀, 2 for 👍🏽 (thumbs up and
      // skin tone) and 2 for e followed by a combining accent
      const data = [
        { text: "😀" },
        { text: "👍🏽" },
        { text: "é" },
        { text: "abc" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.lengthStats.min, 1);
      assert.strictEqual(analysis.lengthStats.max, 3);
      assert.strictEqual(analysis.lengthStats.average, 2);
      assert.strictEqual(analysis.lengthStats.mostCommon, 2);
      assert.strictEqual(analysis.lengthStats.mostCommonCount, 2);
      assert.deepStrictEqual(analysis.lengthStats.distribution, { 1: 1, 2: 2, 3: 1 });
    });
  });

  suite("Pattern Detection", () => {
    test("Should detect common prefixes", () => {
      const data = [
        { code: "ABC123" },
        { code: "ABC456" },
        { code: "ABC789" },
        { code: "XYZ001" },
        { code: "XYZ002" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "code");

      assert.strictEqual(analysis.isString, true);
      // Not AB or A, which the same rows have, nor XYZ00, more than half of its values
      assert.deepStrictEqual(analysis.patterns.prefixes, [
        { prefix: "ABC", count: 3, percentage: "60.0" },
        { prefix: "XYZ", count: 2, percentage: "40.0" },
      ]);
      assert.deepStrictEqual(analysis.patterns.suffixes, []);
    });

    test("Should detect common suffixes", () => {
      const data = [
        { email: "alice@example.com" },
        { email: "bob@example.com" },
        { email: "charlie@example.com" },
        { email: "david@test.com" },
        { email: "erica@test.com" },
      ];

      const analysis =
        qvdStringAnalysis.calculateStringAnalysis(data, "email");

      assert.strictEqual(analysis.isString, true);
      // What all share, then the root of each part: as long as half of most of its values,
      // 8 of the 17 and 19 characters, and 7 of the 14
      assert.deepStrictEqual(analysis.patterns.suffixes, [
        { suffix: ".com", count: 5, percentage: "100.0" },
        { suffix: "mple.com", count: 3, percentage: "60.0" },
        { suffix: "est.com", count: 2, percentage: "40.0" },
      ]);
    });
  });

  suite("Character Composition", () => {
    test("Should analyze alphanumeric percentage", () => {
      const data = [
        { value: "abc123" },
        { value: "def456" },
        { value: "ghi789" },
      ];

      const analysis =
        qvdStringAnalysis.calculateStringAnalysis(data, "value");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(
        analysis.characterComposition.alphanumericPercentage,
        100
      );
    });

    test("Should detect special characters", () => {
      const data = [
        { value: "hello!" },
        { value: "world?" },
        { value: "test@#" },
      ];

      const analysis =
        qvdStringAnalysis.calculateStringAnalysis(data, "value");

      assert.strictEqual(analysis.isString, true);
      // ! ? @ and #, of 18 characters
      assert.strictEqual(analysis.characterComposition.specialCharPercentage, 22.2);
      assert.strictEqual(analysis.characterComposition.alphabeticPercentage, 77.8);
    });

    test("Should detect leading/trailing whitespace", () => {
      const data = [
        { text: " leading" },
        { text: "trailing " },
        { text: " both " },
        { text: "none" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(
        analysis.characterComposition.leadingWhitespaceCount,
        2
      );
      assert.strictEqual(
        analysis.characterComposition.trailingWhitespaceCount,
        2
      );
    });

    test("Should detect non-ASCII characters", () => {
      const data = [
        { text: "hello" },
        { text: "café" },
        { text: "naïve" },
        { text: "世界" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      // é, ï, 世 and 界, of 16 characters
      assert.strictEqual(analysis.characterComposition.nonAsciiCount, 4);
      assert.strictEqual(analysis.characterComposition.nonAsciiPercentage, 25);
    });
  });

  suite("Case Analysis", () => {
    test("Should detect uppercase strings", () => {
      const data = [
        { text: "HELLO" },
        { text: "WORLD" },
        { text: "TEST" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.caseAnalysis.uppercaseCount, 3);
      assert.strictEqual(analysis.caseAnalysis.lowercaseCount, 0);
    });

    test("Should detect lowercase strings", () => {
      const data = [
        { text: "hello" },
        { text: "world" },
        { text: "test" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.caseAnalysis.lowercaseCount, 3);
      assert.strictEqual(analysis.caseAnalysis.uppercaseCount, 0);
    });

    test("Should detect mixed case strings", () => {
      const data = [
        { text: "Hello" },
        { text: "WoRLd" },
        { text: "TeSt" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.caseAnalysis.mixedCaseCount, 3);
    });

    test("Should detect title case strings", () => {
      const data = [
        { text: "Hello World" },
        { text: "The Quick Brown" },
        { text: "Title Case Example" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.caseAnalysis.titleCaseCount, 3);
    });
  });

  suite("Format Detection - Email", () => {
    test("Should detect email addresses", () => {
      const data = [
        { email: "alice@example.com" },
        { email: "bob@test.org" },
        { email: "charlie@company.co.uk" },
      ];

      const analysis =
        qvdStringAnalysis.calculateStringAnalysis(data, "email");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.formatDetection.email.count, 3);
      assert.strictEqual(analysis.formatDetection.email.percentage, 100);
      assert.strictEqual(analysis.formatDetection.email.samples.length, 3);
    });

    test("Should not detect invalid email formats", () => {
      const data = [
        { value: "notanemail" },
        { value: "@example.com" },
        { value: "test@" },
      ];

      const analysis =
        qvdStringAnalysis.calculateStringAnalysis(data, "value");

      assert.strictEqual(analysis.formatDetection.email.count, 0);
    });
  });

  suite("Format Detection - URL", () => {
    test("Should detect URLs", () => {
      const data = [
        { url: "https://example.com" },
        { url: "http://test.org" },
        { url: "www.google.com" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "url");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.formatDetection.url.count, 3);
      assert.strictEqual(analysis.formatDetection.url.percentage, 100);
      assert.deepStrictEqual(analysis.formatDetection.url.samples, data.map(({ url }) => url));
    });

    test("Says which values are URLs", () => {
      const urls = [
        "https://example.com",
        "http://test.org",
        "www.google.com",
        "example.com/path/to/a-b_c.d",
        "https://sub.example.co.uk/",
        "a.com/x!",
      ];
      // A host without http:// or www. must end as sites do: test/stringFormats.test.js has more
      const others = ["not a url", "http://", "ftp://x.com", "a.b", ".a.com", "a..bc", "EXAMPLE.COM", "x@y.com", "...", "1.2.3.4"];
      const data = [...urls, ...others].map((url) => ({ url }));
      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "url");
      assert.strictEqual(analysis.formatDetection.url.count, urls.length);
    });
  });

  suite("Format Detection - Long Values", () => {
    // A value that made the URL pattern backtrack: 30 spaces after an address took
    // it a minute, and each space more twice as long. A long value with many dots
    // made the email and URL patterns take seconds. Now each is a few milliseconds.
    test("A value that almost matches a URL or an email doesn't stall the analysis", () => {
      const data = [
        `a.com/${" ".repeat(40)}!`,
        `${"a.".repeat(50000)}!`,
        `a@${"a.".repeat(50000)}@`,
        `http://${"-.".repeat(50000)}!`,
        "plain text",
      ].map((value) => ({ value }));
      const started = performance.now();
      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "value");
      const elapsed = performance.now() - started;
      assert.strictEqual(analysis.formatDetection.url.count, 0);
      assert.strictEqual(analysis.formatDetection.email.count, 0);
      assert.ok(elapsed < 2000, `the analysis took ${Math.round(elapsed)} ms`);
    });

    test("A long URL and a long email address are still found", () => {
      const data = [`https://example.com/${"a/".repeat(50000)}`, `${"a".repeat(50000)}@example.com`].map(
        (value) => ({ value })
      );
      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "value");
      assert.strictEqual(analysis.formatDetection.url.count, 1);
      assert.strictEqual(analysis.formatDetection.email.count, 1);
    });
  });

  suite("Format Detection - Phone", () => {
    test("Should detect US phone numbers", () => {
      const data = [
        { phone: "555-123-4567" },
        { phone: "(555) 123-4567" },
        { phone: "5551234567" },
      ];

      const analysis =
        qvdStringAnalysis.calculateStringAnalysis(data, "phone");

      assert.strictEqual(analysis.isString, true);
      // The one of digits alone too, as every value of digits alone looks like a number
      assert.strictEqual(analysis.formatDetection.phone.count, 3);
      assert.deepStrictEqual(analysis.formatDetection.phone.countryBreakdown, { US: 3 });
      assert.deepStrictEqual(analysis.formatDetection.phone.samples, data.map(({ phone }) => phone));
    });

    test("Should detect international phone numbers", () => {
      const data = [
        { phone: "+44 20 1234 5678" },
        { phone: "+49 30 12345678" },
        { phone: "+33 1 23 45 67 89" },
      ];

      const analysis =
        qvdStringAnalysis.calculateStringAnalysis(data, "phone");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.formatDetection.phone.count, 3);
      assert.deepStrictEqual(analysis.formatDetection.phone.countryBreakdown, { UK: 1, DE: 1, FR: 1 });
      assert.deepStrictEqual(analysis.formatDetection.phone.samples, data.map(({ phone }) => phone));
    });
  });

  suite("Format Detection - SSN", () => {
    test("Should detect US SSN, and an ITIN, which starts with 9", () => {
      const data = [
        { ssn: "123-45-6789" },
        { ssn: "987-65-4321" },
        { ssn: "111223333" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "ssn");

      assert.strictEqual(analysis.isString, true);
      // The one of digits alone too, as others in the field have hyphens
      assert.strictEqual(analysis.formatDetection.ssn.count, 3);
      assert.deepStrictEqual(analysis.formatDetection.ssn.countryBreakdown, { US: 3 });
    });
  });

  suite("Format Detection - Date String", () => {
    test("Should detect ISO 8601 date strings", () => {
      const data = [
        { date: "2023-01-15" },
        { date: "2023-02-20" },
        { date: "2023-03-25T10:30:00Z" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "date");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.formatDetection.dateString.count, 3);
      assert.deepStrictEqual(analysis.formatDetection.dateString.patternBreakdown, { "YYYY-MM-DD": 3 });
    });

    test("Should detect US date format, but not a year of two digits", () => {
      const data = [
        { date: "01/15/2023" },
        { date: "2/20/2023" },
        { date: "3/25/23" },
      ];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "date");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.formatDetection.dateString.count, 2);
      assert.deepStrictEqual(analysis.formatDetection.dateString.samples, ["01/15/2023", "2/20/2023"]);
    });
  });

  suite("Edge Cases", () => {
    test("Should handle empty data", () => {
      const data = [];
      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, false);
      assert.strictEqual(analysis.error, "No data available");
    });

    test("Should handle all null values", () => {
      const data = [{ text: null }, { text: null }, { text: undefined }];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, false);
      assert.strictEqual(analysis.error, "No non-null values available");
    });

    test("Should handle single value", () => {
      const data = [{ text: "hello" }];

      const analysis = qvdStringAnalysis.calculateStringAnalysis(data, "text");

      assert.strictEqual(analysis.isString, true);
      assert.strictEqual(analysis.valueCount, 1);
    });
  });
});
