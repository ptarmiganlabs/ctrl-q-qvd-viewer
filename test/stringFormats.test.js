/**
 * What string analysis takes for an ID number, a phone number and a URL, and how it
 * counts letters and shared prefixes (#170)
 *
 * No number here is a person's. They are the issue's examples; numbers authorities
 * publish for testing; and made-up ones that nobody has:
 * - Swedish: five of Skatteverket's test numbers, 2312NN-NNNN, and its example of a
 *   coordination number, 701063-2391. The others fail the check digit
 * - Danish, Icelandic and Belgian: birth dates still to come, in 2040 to 2057
 * - Norwegian: births in 2033 to 2039, and two examples from Skatteetaten's documentation
 * - Finnish: individual numbers 900 to 999, which no person is given, and the example
 *   Finland's population register shows, 131052-308T
 * - Dutch: numbers of six digits, and two published for testing, 111222333 and 123456782
 * - French: births in department 00, which doesn't exist. German: area 00, likewise
 * - British: QQ123456C, the example on HMRC's forms. American: 987-65-43NN, kept for
 *   advertisements, and 123-45-6789, which was never given out
 * Phone numbers are from the ranges PTS, Ofcom, ARCEP, the Bundesnetzagentur and the
 * North American numbering plan keep for fiction, and the issue's. Denmark and Norway have
 * no such range: those start with 1, as no subscriber's does. In digits alone, those and
 * the Icelandic, Dutch, Belgian and Finnish are in series their numbering plans leave free.
 */
const assert = require("assert");

const SWEDISH = ["231231-2388", "231230-2397", "231229-2382", "231228-2391", "231227-2384"];
const DANISH = [
  "020842-5595", "190245-5112", "210453-6800", "250250-8213", "251043-5764", "190651-7937",
  "150747-6542", "140651-6527", "250150-7701", "170349-7531", "191042-7713", "220545-5380",
];
const ICELANDIC = ["110553-4980", "050852-8810", "130656-5280", "240143-5500"];
const NORWEGIAN = [
  "01083798846", "03033590546", "04023890467", "09023399013", "28123898518",
  "27083696457", "07053595469", "09123496601", "09113697609", "02013695191",
];
const FINNISH = ["170972-957N", "190687-961J", "030582-970D", "181174-929J", "200499A968W", "050285Y958N", "131052-308T"];
const BELGIAN = ["44.09.18-217.65", "41.06.27-164.55", "41.10.12-724.70", "40.08.26-268.71"];
const FRENCH = ["198120000042160", "127120000097080", "229020000068755", "277030000084187"];
const DUTCH = [
  "000174865", "000898557", "000067167", "000985478", "000983214",
  "000684685", "000013821", "000545697", "111222333", "123456782",
];
// Order numbers: a date and a serial number. One of them passes the Swedish check, by chance
const ORDERS = [
  "240115-0011", "240115-0012", "240115-0013", "240115-0014", "240115-0015", "240116-0016",
  "240116-0017", "240116-0018", "240116-0019", "240116-0020", "240117-0021", "240117-0022",
];

const NOTHING = { emails: 0, phones: {}, ids: {}, urls: 0, dates: 0 };

let strings;
let fieldSummary;
let stringFeatures;

/**
 * The string analysis of a field
 * @param {Array<*>} values - Its rows
 * @returns {object} The analysis
 */
function analyze(values) {
  return strings.calculateStringAnalysis(
    values.map((value) => ({ value })),
    "value"
  );
}

/**
 * What a field's values are taken for
 * @param {Array<*>} values - Its rows
 * @returns {{emails: number, phones: object, ids: object, urls: number, dates: number}} Rows
 *   of each format, ID and phone numbers by country
 */
function read(values) {
  const { email, phone, ssn, url, dateString } = analyze(values).formatDetection;
  const sum = (countries) => Object.values(countries).reduce((total, rows) => total + rows, 0);
  assert.strictEqual(phone.count, sum(phone.countryBreakdown));
  assert.strictEqual(ssn.count, sum(ssn.countryBreakdown));
  return { emails: email.count, phones: phone.countryBreakdown, ids: ssn.countryBreakdown, urls: url.count, dates: dateString.count };
}

suite("String Formats Test Suite", () => {
  suiteSetup(async () => {
    strings = await import("../src/qvdStringAnalysis.mjs");
    fieldSummary = await import("../src/fieldSummary.mjs");
    stringFeatures = await import("../src/stringFeatures.mjs");
  });

  suite("ID numbers", () => {
    test("Swedish and Danish numbers are ID numbers, not US phone numbers", () => {
      const { phone, ssn } = analyze(["800101-1234", "750505-5678", "010180-1234"]).formatDetection;

      assert.deepStrictEqual(phone, { count: 0, percentage: 0, samples: [], countryBreakdown: {} });
      assert.deepStrictEqual(ssn, {
        count: 3,
        percentage: 100,
        samples: ["800101-1234", "750505-5678", "010180-1234"],
        // There is no day 80, and no month 18: each date is one country's
        countryBreakdown: { SE: 2, DK: 1 },
        // An invalid check digit is shown, but doesn't make it another kind of number
        checkDigits: { passing: 1, failing: 2 },
        unconfirmed: null,
      });
    });

    test("Each country's numbers are its own, written with separators", () => {
      const cases = [
        ["SE", ["800101-1234", "19800101-1234", "20231228-2391", "231228+2391", "701063-2391", "231231-2388"]],
        ["DK", ["010180-1234", ...DANISH]],
        ["IS", ICELANDIC],
        ["FI", [...FINNISH, "150875-9150"]],
        ["BE", [...BELGIAN, "44.09.18-217.64"]],
        ["NO", ["010837 98846", "030335 90546"]],
        ["US", ["123-45-6789", "987-65-4321"]],
        ["UK", ["QQ123456C"]],
        ["DE", ["00010180A001"]],
      ];
      for (const [country, values] of cases) {
        for (const value of values) {
          assert.deepStrictEqual(read([value]), { ...NOTHING, ids: { [country]: 1 } }, value);
        }
      }
    });

    test("A number that is both a Swedish and a Danish date is the one's whose check digit it passes", () => {
      // 3 February 1901 or 1 February 2003
      assert.deepStrictEqual(read(["010203-1234"]).ids, { SE: 1 });
      assert.deepStrictEqual(read(["010203-1233"]).ids, { "SE or DK": 1 });
    });

    test("...and where that doesn't tell, what the rest of the field is", () => {
      // Passes both checks
      assert.deepStrictEqual(read(["231228-2391"]).ids, { "SE or DK": 1 });
      assert.deepStrictEqual(read(["231228-2391", "800101-1234"]).ids, { SE: 2 });
      assert.deepStrictEqual(read(["231228-2391", "010180-1234"]).ids, { DK: 2 });
      assert.deepStrictEqual(read(["231228-2391", "800101-1234", "010180-1234"]).ids, { SE: 1, DK: 1, "SE or DK": 1 });
      // Distinct values tell, not rows
      const rows = ["231228-2391", "800101-1234", "750505-5678", ...Array(50).fill("010180-1234")];
      assert.deepStrictEqual(read(rows).ids, { DK: 50, SE: 3 });
    });

    test("An Icelandic number is one only when its check digit and its century are", () => {
      // The last digit is the century, 8, 9 or 0, and the one before it the check digit
      assert.deepStrictEqual(read(["110553-4980"]).ids, { IS: 1 });
      assert.deepStrictEqual(read(["110553-4981"]).ids, { DK: 1 });
      assert.deepStrictEqual(read(["110553-4990"]).ids, { DK: 1 });
    });

    test("What has an ID number's form but not its date or range is nothing", () => {
      const values = [
        "123456-7890", "991332-1234", "800230-1234", "800101-12345", "8001011-234",
        // A Swedish company's number: Skatteverket's own example, with a month of 60
        "556016-0680",
        // A coordination number whose check digit fails
        "701063-2392",
        "19801301-1234", "17800101-1234", "310299-957N", "170972-957I",
        "44.13.18-217.65", "44.09.31-217.64",
        "000-12-3456", "666-12-3456", "123-00-4567", "123-45-0000",
        "AB123456X", "BG123456C", "DA123456C", "00310280A001",
        // An ISBN, once taken for a Finnish number
        "030640615X",
      ];
      for (const value of values) {
        assert.deepStrictEqual(read([value]), NOTHING, value);
      }
    });

    test("Order numbers that start with a date aren't ID numbers, and are reported as unconfirmed", () => {
      const { ssn, phone } = analyze([...ORDERS, "Refund", "Refund", "Refund", "Refund"]).formatDetection;

      assert.deepStrictEqual(ssn, {
        count: 0,
        percentage: 0,
        samples: [],
        countryBreakdown: {},
        checkDigits: null,
        unconfirmed: { count: 12, percentage: 75 },
      });
      assert.strictEqual(phone.count, 0);
    });

    test("...from ten distinct values of the form on, whether each has a date or not", () => {
      // The one that passes says that the others are Swedish, if they are ID numbers
      assert.deepStrictEqual(read(ORDERS.slice(0, 9)).ids, { SE: 9 });
      assert.deepStrictEqual(read(ORDERS.slice(0, 10)).ids, {});
      // Article numbers, of which two happen to have a date
      const articles = Array.from({ length: 8 }, (_, i) => `4711${40 + i}-1000`);
      const { ssn } = analyze([...articles, "240115-0011", "240115-0013"]).formatDetection;
      assert.deepStrictEqual([ssn.count, ssn.unconfirmed], [0, { count: 2, percentage: 20 }]);
    });

    test("...and they are ID numbers when half of those with a date pass", () => {
      const failing = ORDERS.filter((value) => value !== "240115-0012");
      const half = analyze([...SWEDISH, ...failing.slice(0, 5)]).formatDetection.ssn;
      assert.deepStrictEqual([half.count, half.checkDigits, half.unconfirmed], [10, { passing: 5, failing: 5 }, null]);
      const fewer = analyze([...SWEDISH, ...failing.slice(0, 6)]).formatDetection.ssn;
      assert.deepStrictEqual([fewer.count, fewer.checkDigits, fewer.unconfirmed], [0, null, { count: 11, percentage: 100 }]);
    });

    test("One form is judged without the others", () => {
      const { ssn } = analyze([...ORDERS, ...FINNISH, ...BELGIAN]).formatDetection;
      assert.deepStrictEqual(ssn.countryBreakdown, { FI: 7, BE: 4 });
      assert.deepStrictEqual(ssn.checkDigits, { passing: 11, failing: 0 });
      assert.strictEqual(ssn.unconfirmed.count, 12);
    });

    test("One value on many rows, or in many symbols, is one distinct value", async () => {
      assert.deepStrictEqual(read(Array(1000).fill("240115-0011")).ids, { "SE or DK": 1000 });

      // A QVD can hold one text as several symbols: duals of one text and other numbers
      const symbols = [...Array(12).fill("240115-0011"), "x"];
      const codes = Int32Array.from({ length: 26 }, (_, i) => i % 13);
      const summary = await fieldSummary.summarizeAsync(
        { kinds: { numeric: false, date: false, string: true }, totalRows: codes.length, symbolCount: symbols.length },
        (summarizer) => summarizer.takeAsync(codes, symbols)
      );
      assert.deepStrictEqual(summary.strings.formatDetection.ssn.countryBreakdown, { "SE or DK": 24 });
    });
  });

  suite("ID numbers in digits alone", () => {
    const plain = (values) => values.map((value) => value.replace("-", ""));

    test("A few digits alone are nothing", () => {
      const values = ["123456789", "111222333", "8001011234", "0101801234", "01083798846", "198120000042160", "202312282391"];
      for (const value of values) {
        assert.deepStrictEqual(read([value]), NOTHING, value);
      }
    });

    test("...but a field of them is what nine in ten of its distinct values read as", () => {
      const cases = [
        ["DK", plain(DANISH)],
        ["IS", plain(ICELANDIC)],
        ["NO", NORWEGIAN],
        ["NL", DUTCH],
        ["FR", FRENCH],
        ["SE", SWEDISH.map((value) => `20${value.replace("-", "")}`)],
        ["SE", plain(SWEDISH)],
      ];
      for (const [country, values] of cases) {
        const { ssn, phone } = analyze(values).formatDetection;
        assert.deepStrictEqual(ssn.countryBreakdown, { [country]: values.length }, country);
        assert.deepStrictEqual(ssn.checkDigits, { passing: values.length, failing: 0 }, country);
        assert.strictEqual(phone.count, 0, country);
      }
    });

    test("One in ten may be another number, two in ten may not", () => {
      assert.deepStrictEqual(read([...NORWEGIAN.slice(1), "01083798847"]).ids, { NO: 9 });
      assert.deepStrictEqual(read([...NORWEGIAN.slice(2), "01083798847", "03033590547"]).ids, {});
      // Digits of other lengths aren't held against them
      assert.deepStrictEqual(read([...DUTCH, "0012", "0013", "0014", "0015"]).ids, { NL: 10 });
    });

    test("Nine digits are SSNs only in a field that writes SSNs with hyphens too", () => {
      const digits = ["987654320", "987654321", "987654322"];
      assert.deepStrictEqual(read(digits).ids, {});
      assert.deepStrictEqual(read([...digits, "987-65-4329"]).ids, { US: 4 });
      // An SSN has no check digit to show
      assert.strictEqual(analyze([...digits, "987-65-4329"]).formatDetection.ssn.checkDigits, null);
    });

    test("Written with separators in some rows, a few without are enough", () => {
      assert.deepStrictEqual(read([...DANISH, "0208425595"]).ids, { DK: 13 });
      assert.deepStrictEqual(read(["010837 98846", "030335 90546", "04023890467"]).ids, { NO: 3 });
    });
  });

  suite("Phone numbers", () => {
    test("International and Swedish numbers are found", () => {
      const { phone } = analyze(["+44 20 1234 5678", "070-123 45 67"]).formatDetection;
      assert.deepStrictEqual(phone, {
        count: 2,
        percentage: 100,
        samples: ["+44 20 1234 5678", "070-123 45 67"],
        countryBreakdown: { UK: 1, National: 1 },
      });
    });

    test("A number is read however its country writes it", () => {
      const cases = [
        ["SE", ["+46 70 174 06 05", "+46.701740605", "+46 70.1740605", "+46 (0)70 174 06 05", "+46(0)70-1740605", "+46701740605", "0046 70-174 06 05", "+46 (0)70 - 174 06 05"]],
        ["UK", ["+44 20 7946 0958", "+44 (0)20 7946 0958", "+44 7700 900123"]],
        ["FR", ["+33 6 39 98 01 02", "+33.6.39.98.01.02", "+33 6.39.98.01.02"]],
        ["DE", ["+49 30 23125 000", "+49 (30) 23125-000", "+49 30.23125000", "+49/30/23125000"]],
        ["US", ["+1 (202) 555-0123", "+1 202 555 0123", "+1.202.555.0123", "+12025550123", "1-800-555-0199", "+1 (555)-123-4567", "+1-(555) 123-4567", "+1 (555) 123.4567", "+1 555.123-4567", "(555) 123-4567", "(555)-123-4567", "(555).123.4567", "(555) 1234567", "(555)1234567", "555-123-4567", "555.123.4567", "555 123 4567"]],
        ["DK", ["+45 12 34 56 78"]],
        ["NO", ["+47 123 45 678", "123 45 678"]],
        ["DK or NO", ["12 34 56 78"]],
        // Country codes no name is shown for: Austria's, and Bosnia and Herzegovina's
        ["Other", ["+43 1 234567890", "+387 12 345 678"]],
        ["National", ["070-174 06 05", "070 174 06 05", "070-1740605", "08-465 004 00", "(08) 465 004 00", "0980-319 200", "020 7946 0958", "(01632) 960123", "01632 960123", "06 39 98 01 02", "06.39.98.01.02", "06-39-98-01-02", "030/23125000"]],
      ];
      for (const [country, values] of cases) {
        for (const value of values) {
          assert.deepStrictEqual(read([value]), { ...NOTHING, phones: { [country]: 1 } }, value);
        }
      }
    });

    test("Spaces and hyphens that don't break a line are read as the others are", () => {
      assert.deepStrictEqual(read(["070\u00A0174\u00A006\u00A005", "070\u2011174 06 05", "070\u2013174\u202F06\u202F05"]).phones, { National: 3 });
      assert.deepStrictEqual(read(["(555)\u00A0123-4567"]).phones, { US: 1 });
      assert.deepStrictEqual(read(["800101\u20111234", "010837\u00A098846"]).ids, { SE: 1, NO: 1 });
      // The samples are the values as they are
      assert.deepStrictEqual(analyze(["800101\u20111234"]).formatDetection.ssn.samples, ["800101\u20111234"]);
      assert.deepStrictEqual(read(["01\u00A002\u00A02023\u00A010\u00A030"]).phones, {});
    });

    test("Dates, amounts, addresses, article codes and other numbers aren't phone numbers", () => {
      const values = [
        "123-456-7890", "123456-7890", "02139-4307", "001-234-5678", "0-306-40615-2", "0012-3456789", "0012345678",
        // Dates and times
        "01-02-2023", "01-02-2023 1200", "01-02-23 1200", "01 02 2023 10 30", "01-02-2023-1200", "20240115", "20240115 0800", "08.00-16.00", "08:00-16:00",
        // Amounts
        "+1250000.00", "+12 500 000", "+1.250.000.00", "+46 500 000", "+46500000.00", "+456 789 123", "+47 500 000.00", "+46 1 500 000.00", "+1 250 000 000", "+1 250 000 000.0", "+12.5", "12 500 000",
        // Addresses, versions and codes
        "010.020.030.040", "192.168.1.100", "1.2.3.4", "017.1234567", "0400.123456", "2.10.0-15", "4711-123-456", "555-1234567", "(123) 4567890", "ART-070-123", "070-123 45 67 x",
        // A country code there isn't, too few digits, and too many
        "+999 123 456 78", "+46 12 34", "+46 701 740 605 123 456 7", "070-12",
      ];
      for (const value of values) {
        const { phones, ids } = read([value]);
        assert.deepStrictEqual([phones, ids], [{}, {}], value);
      }
      // With a time after them they are dates: text dates are read strictly
      for (const value of ["01.02.2023 08.30", "02/01/2024 08.30"]) {
        assert.deepStrictEqual(read([value]).phones, {}, value);
      }
    });

    test("Codes of which one in ten starts with a 0 aren't phone numbers", () => {
      const codes = Array.from({ length: 20 }, (_, i) => `${String(i * 487).padStart(4, "0")}-123-456`);
      // 0487-123-456 has the form
      assert.deepStrictEqual(read(["0487-123-456"]).phones, { National: 1 });
      assert.deepStrictEqual(read(codes).phones, {});
      // With + and a country code they are, whatever the others
      assert.deepStrictEqual(read([...codes, "+46 70 174 06 05"]).phones, { SE: 1 });

      // Nor are padded codes of which some start as country codes do after 00
      const padded = Array.from({ length: 60 }, (_, i) => `${String(i + 1).padStart(4, "0")}-${1234567 + i * 7919}`);
      assert.deepStrictEqual(read([padded[45]]).phones, { SE: 1 });
      assert.deepStrictEqual(read(padded).phones, {});
      const swedish = Array.from({ length: 20 }, (_, i) => `0046 70-174 06 ${String(5 + i).padStart(2, "0")}`);
      assert.deepStrictEqual(read(swedish).phones, { SE: 20 });
    });

    test("...but US, Danish and Norwegian numbers are, however many codes there are", () => {
      const codes = Array.from({ length: 41 }, (_, i) => `4711-123-4${String(i).padStart(2, "0")}`);
      const american = Array.from({ length: 10 }, (_, i) => `202-555-01${String(i).padStart(2, "0")}`);
      const amounts = Array.from({ length: 41 }, (_, i) => `12 500 0${String(i).padStart(2, "0")}`);
      assert.deepStrictEqual(read([...american, ...codes]).phones, { US: 10 });
      assert.deepStrictEqual(read([...american, ...amounts]).phones, { US: 10 });
      assert.deepStrictEqual(read(["12 34 56 78", "123 45 678", ...codes]).phones, { "DK or NO": 1, NO: 1 });
      // Those with a leading 0 are judged on their own, with what else is a phone number
      const { phone } = analyze(["070-174 06 05", ...american, ...codes]).formatDetection;
      assert.deepStrictEqual([phone.countryBreakdown, phone.samples], [{ US: 10 }, american.slice(0, 5)]);
      assert.deepStrictEqual(read(["070-174 06 05", ...american, ...codes.slice(0, 11)]).phones, { US: 10, National: 1 });
    });

    test("Digits alone are phone numbers when a field of them starts as mobile numbers do", () => {
      const mobiles = Array.from({ length: 10 }, (_, i) => `070174060${i}`);
      assert.deepStrictEqual(read(mobiles).phones, { National: 10 });
      assert.deepStrictEqual(read(["0701740605"]), NOTHING);
      assert.deepStrictEqual(read(["0701740605", "070-174 06 06", "070-174 06 07"]).phones, { National: 3 });
      // Padded numbers, as SAP writes them, and codes that start with a single 0
      assert.deepStrictEqual(read(Array.from({ length: 10 }, (_, i) => `000012345${i}`)), NOTHING);
      assert.deepStrictEqual(read(Array.from({ length: 10 }, (_, i) => `020012345${i}`)), NOTHING);
      // Shorter codes among them say that the field isn't of phone numbers
      assert.deepStrictEqual(read([...mobiles, "0012", "0013"]), NOTHING);
    });

    test("...with 00 and a country code too", () => {
      const swedish = Array.from({ length: 10 }, (_, i) => `004670174060${i}`);
      const { phone } = analyze(swedish).formatDetection;
      assert.deepStrictEqual([phone.countryBreakdown, phone.samples], [{ SE: 10 }, swedish.slice(0, 5)]);
      assert.deepStrictEqual(read(["0046701740605"]), NOTHING);
      assert.deepStrictEqual(read(["0046701740605", "+46 70 174 06 05", "+46 70 174 06 06"]).phones, { SE: 3 });
      assert.deepStrictEqual(read(["0046701740605", "00442079460958", "0012025550123", "0701740605"]).phones, { SE: 1, UK: 1, US: 1, National: 1 });
      // Among other digits they are nothing, as a padded number can start so by chance
      const padded = Array.from({ length: 60 }, (_, i) => `00${String(i + 10)}123456789`);
      assert.deepStrictEqual(read(padded), NOTHING);
    });

    test("...and only as long as the country's numbers are", () => {
      const field = (start, length) => Array.from({ length: 20 }, (_, i) => start + String(i).padStart(length - start.length, "0"));
      // Its start, the lengths it is a phone number at, and the nearest it isn't
      const cases = [
        ["US", "0012025550", [13], [12, 14]],
        ["NL", "0031110000", [13], [12, 14]],
        ["BE", "0032170000", [12], [13, 14]],
        ["FR", "0033639980", [13], [12, 14]],
        ["UK", "00442079460", [14], [13, 15]],
        ["DK", "0045200000", [12], [13, 14]],
        ["SE", "0046846500", [12, 13], [14, 15]],
        ["SE", "004670174", [13], [14, 15]],
        ["NO", "0047200000", [12], [13, 14]],
        ["DE", "00493023125", [14, 15], [16, 17]],
        ["IS", "0035440000", [12], [13, 14]],
        ["FI", "00358110000", [13, 14, 15], [16, 17]],
      ];
      for (const [country, start, lengths, others] of cases) {
        for (const length of lengths) {
          assert.deepStrictEqual(read(field(start, length)).phones, { [country]: 20 }, `${start}, ${length} digits`);
        }
        for (const length of others) {
          assert.deepStrictEqual(read(field(start, length)), NOTHING, `${start}, ${length} digits`);
        }
      }
      // A 0 after the country code, too few digits, a US exchange that starts with 1, codes
      // no name is shown for, and none
      for (const [start, length] of [["0046000", 12], ["0046123", 8], ["0012021", 13], ["0043123", 13], ["0000123", 13], ["0099123", 13]]) {
        assert.deepStrictEqual(read(field(start, length)), NOTHING, start);
      }
    });

    test("Product numbers of one maker aren't phone numbers, unless they have a country's length and start", () => {
      // EAN-13: a US company's number after two zeros, the product's, and a check digit
      const products = (maker) =>
        Array.from({ length: 50 }, (_, i) => {
          const digits = maker + String(i * 37).padStart(12 - maker.length, "0");
          const sum = [...digits].reduce((total, digit, at) => total + Number(digit) * (at % 2 === 0 ? 1 : 3), 0);
          return digits + String((10 - (sum % 10)) % 10);
        });
      for (const maker of ["0012000", "0016000", "0032200", "0044700", "0045200", "0047400", "0035440"]) {
        assert.deepStrictEqual(read(products(maker)), NOTHING, maker);
      }
      // A known limit: nothing tells these from phone numbers
      for (const [country, maker] of [["NL", "0031200"], ["FR", "0033200"], ["SE", "0046500"], ["DE", "0049200"], ["FI", "0035820"]]) {
        assert.deepStrictEqual(read(products(maker)).phones, { [country]: 50 }, maker);
      }
    });

    test("Ten digits are US numbers only in a field that writes them with separators too", () => {
      const digits = ["2025550123", "2025550124", "2025550125"];
      assert.deepStrictEqual(read(digits), NOTHING);
      assert.deepStrictEqual(read([...digits, "202-555-0126"]).phones, { US: 4 });
    });
  });

  suite("URLs", () => {
    test("A host needs http://, www. or an ending that is known", () => {
      const urls = [
        "https://example.com", "http://test.org", "HTTPS://EXAMPLE.COM/A", "https://example.com/a?b=1&c=%20#d", "http://localhost:8080/x",
        "https://räksmörgås.se/", "https://bit.ly/x", "www.google.com", "WWW.Example.travel", "example.com", "Example.com", "malmö.se",
        "sub.example.co.uk", "example.com/path/to/a-b_c.d", "example.com:8080/x", "example.com?q=1",
        // Spaces in the path, as links to documents have
        "https://example.com/a b", "https://example.com/Shared Documents/a b.pdf", "http://localhost:8080/?q=a b", "www.example.com/a b",
      ];
      for (const url of urls) {
        assert.deepStrictEqual(read([url]), { ...NOTHING, urls: 1 }, url);
      }
    });

    test("File names, abbreviations, versions and article numbers aren't URLs", () => {
      const others = [
        "report.pdf", "archive.tar.gz", "photo.jpeg", "e.g.", "i.e.", "St.Louis", "St.Louis/MO", "Ref.No", "REF.NO", "ART.NO", "ITEM.NO", "SIZE.US",
        "1.2.3", "v2.1.0", "1.2.3.4", "10.4", "report.pdf/2", "Node.js", "a.b", ".a.com", "a..bc", "...", "-a.com", "com", ".com", "www.x", "www.",
        "EXAMPLE.COM", "http://", "https:///x", "ftp://x.com", "example.com and more", "example.com:x", "bit.ly/x",
        // Without http:// or www., a space makes it a sentence. In a host, none is allowed
        "example.com/a and more", "www.example.com and more", "https://example.com and more", "https://example.com/a\nb", "www.example.com/a\tb",
      ];
      for (const other of others) {
        assert.deepStrictEqual(read([other]), NOTHING, other);
      }
      assert.deepStrictEqual(read(["x@y.com"]), { ...NOTHING, emails: 1 });
    });

    test("A column name in lower case that ends as a country's sites do is one, as nothing tells them apart", () => {
      assert.strictEqual(read(["art.no", "customer.no"]).urls, 2);
    });
  });

  suite("Samples", () => {
    test("The samples of a format are its first five rows, repeats included, of what is counted", () => {
      const { ssn, phone } = analyze(["987654320", "070-174 06 05", "987-65-4329", "070-174 06 05", "987654321", "+46 70 174 06 05", "987654322", "987654320", "987654321"]).formatDetection;
      assert.deepStrictEqual(ssn.samples, ["987654320", "987-65-4329", "987654321", "987654322", "987654320"]);
      assert.deepStrictEqual(phone.samples, ["070-174 06 05", "070-174 06 05", "+46 70 174 06 05"]);
    });

    test("Rows that look like ID numbers but aren't counted are no samples, though they come first", () => {
      const { ssn } = analyze([...ORDERS, ...FINNISH.slice(0, 2), ...ORDERS, ...FINNISH.slice(2, 6)]).formatDetection;
      assert.strictEqual(ssn.unconfirmed.count, 24);
      assert.deepStrictEqual(ssn.samples, FINNISH.slice(0, 5));
    });
  });

  suite("Characters and case", () => {
    test("Letters outside ASCII are letters, not special characters", () => {
      const { characterComposition } = analyze(["Göteborg", "Malmö", "Västerås", "Umeå"]);
      assert.deepStrictEqual(characterComposition, {
        alphanumericPercentage: 100,
        alphabeticPercentage: 100,
        numericPercentage: 0,
        specialCharPercentage: 0,
        whitespacePercentage: 0,
        leadingWhitespaceCount: 0,
        trailingWhitespaceCount: 0,
        // ö, ö, ä, å and å, of 25 characters
        nonAsciiCount: 5,
        nonAsciiPercentage: 20,
      });
    });

    test("...in every script, and digits too, however they are stored", () => {
      const share = (value) => {
        const { characterComposition: c } = analyze([value]);
        return [c.alphabeticPercentage, c.numericPercentage, c.specialCharPercentage, c.whitespacePercentage];
      };
      assert.deepStrictEqual(share("Αθήνα"), [100, 0, 0, 0]);
      assert.deepStrictEqual(share("東京"), [100, 0, 0, 0]);
      // Outside the Basic Multilingual Plane: 𠮷, then 𝟙
      assert.deepStrictEqual(share("\u{20BB7}"), [100, 0, 0, 0]);
      assert.deepStrictEqual(share("\u{1D7D9}"), [0, 100, 0, 0]);
      assert.deepStrictEqual(share("٣٤"), [0, 100, 0, 0]);
      // å as a and a ring, as macOS stores file names
      assert.deepStrictEqual(share("Umea\u030A"), [100, 0, 0, 0]);
      assert.deepStrictEqual(share("a\u00A0–1"), [25, 25, 25, 25]);
      // A mark with nothing before it is no letter, and half of a surrogate pair isn't either
      assert.deepStrictEqual(share("\u030Aa"), [50, 0, 50, 0]);
      assert.deepStrictEqual(share("a\uD83D"), [50, 0, 50, 0]);
    });

    test("An emoji is one character, as lengths count it", () => {
      const { characterComposition, lengthStats } = analyze(["ab😀"]);
      assert.strictEqual(lengthStats.max, 3);
      assert.strictEqual(characterComposition.alphabeticPercentage, 66.7);
      assert.strictEqual(characterComposition.specialCharPercentage, 33.3);
      assert.strictEqual(characterComposition.nonAsciiPercentage, 33.3);
      assert.strictEqual(analyze(["😀"]).characterComposition.specialCharPercentage, 100);
    });

    test("Case counts letters outside ASCII", () => {
      const caseOf = (value) => {
        const c = analyze([value]).caseAnalysis;
        return ["uppercase", "lowercase", "mixedCase", "titleCase"].filter((name) => c[`${name}Count`] === 1).join("+");
      };
      assert.strictEqual(caseOf("ÅÄÖ"), "uppercase");
      assert.strictEqual(caseOf("åäö"), "lowercase");
      assert.strictEqual(caseOf("Öst"), "mixedCase+titleCase");
      assert.strictEqual(caseOf("Åsa Öberg"), "mixedCase+titleCase");
      assert.strictEqual(caseOf("A\u030Asa O\u0308berg"), "mixedCase+titleCase");
      assert.strictEqual(caseOf("Åsa öberg"), "mixedCase");
      assert.strictEqual(caseOf("ÅsA"), "mixedCase");
      assert.strictEqual(caseOf("東京"), "");
      assert.strictEqual(caseOf("12-34"), "");
    });
  });

  suite("Prefixes and suffixes", () => {
    const prefixes = (values) => analyze(values).patterns.prefixes.map(({ prefix, percentage }) => `${prefix}|${percentage}`);
    const suffixes = (values) => analyze(values).patterns.suffixes.map(({ suffix, percentage }) => `${suffix}|${percentage}`);

    test("The longest shared is listed, not each of its first letters, and a whole value is no prefix", () => {
      const names = ["Stockholm", "Stockholm City", "Stockholms län", "Stockholms stad", "Stockholm Arlanda Airport", "Stockholm Bromma Airport"];
      // Stockholm itself is more than half of most of them
      assert.deepStrictEqual(prefixes(names), ["Stockho|100.0", "Stockholm |50.0"]);
      assert.deepStrictEqual(prefixes(["Stockholm", "Stockholm", "Stockholm"]), []);
      assert.deepStrictEqual(suffixes(["Stockholm", "Stockholm", "Stockholm"]), []);
      assert.deepStrictEqual(prefixes(["ABC123", "ABC456", "ABC789", "XYZ001", "XYZ002"]), ["ABC|60.0", "XYZ|40.0"]);
    });

    test("A shorter one is listed too when its rows are split between longer ones", () => {
      const codes = Array.from({ length: 30 }, (_, i) => `SE-${["STH", "GBG", "MMA"][i % 3]}-${1000 + i * 37}`);
      assert.deepStrictEqual(prefixes(codes), ["SE-|100.0", "SE-ST|33.3", "SE-GB|33.3", "SE-MM|33.3"]);
    });

    test("The longest that nine rows in ten share is listed, though a longer one has half of its rows", () => {
      const codes = Array.from({ length: 20 }, (_, i) => `ORDER-${i % 10 < 7 ? "A" : "B"}-${1000000 + i * 39371}`);
      assert.deepStrictEqual(prefixes(codes), ["ORDER-|100.0", "ORDER-A|70.0", "ORDER-B|30.0"]);
      // Shared by fewer than nine in ten, it is left to the longer one
      assert.deepStrictEqual(prefixes([...codes, "x1", "y2", "z3"]), ["ORDER-A|60.9", "ORDER-B|26.1"]);
    });

    test("Suffixes are read the same way", () => {
      const mails = ["alice@example.com", "bob@example.com", "charlie@example.com", "david@test.com", "eve@test.com"];
      assert.deepStrictEqual(suffixes(mails), [".com|100.0", "mple.com|60.0", "est.com|40.0"]);
    });

    test("One with too few rows isn't listed, nor one that only one value has", () => {
      // Of the 98 others, no two start alike
      const others = Array.from({ length: 98 }, (_, i) => `${(i + 36).toString(36)}${i}`);
      assert.deepStrictEqual(prefixes([...others, "Zq-1234", "Zq-5678"]), ["Zq-|2.0"]);
      assert.deepStrictEqual(prefixes([...others, "Zq-1234", "Zq-5678", "yy"]), []);
      assert.deepStrictEqual(prefixes(["Zq-1234", "Zq-1234", "Zq-1234"]), []);
    });

    test("A surrogate pair isn't split", () => {
      const values = ["a😀1234", "a😀5678", "a😀9012"];
      assert.deepStrictEqual(prefixes(values), ["a😀|100.0"]);
      assert.deepStrictEqual(suffixes(["1234😀a", "5678😀a", "9012😀a"]), ["😀a|100.0"]);
    });

    test("Past PREFIXES_COUNTED, what stays is counted right", () => {
      const stats = new stringFeatures.StringStats();
      // Every value has prefixes and suffixes of its own, but for the first three characters
      const values = 130000;
      for (let i = 0; i < values; i++) {
        stats.add(`ID-${((i * 2654435761) % 2 ** 32).toString(36).padStart(7, "0")}${i.toString(36).padStart(4, "0")}`, 2);
      }
      const { patterns } = stats.result(0);
      assert.strictEqual(patterns.estimated, true);
      assert.deepStrictEqual(patterns.prefixes[0], { prefix: "ID-", count: 2 * values, percentage: "100.0" });
    });
  });

  suite("Long values", () => {
    test("No value takes long to read, whatever it is made of", () => {
      const pieces = ["1", "0", "+1", "-1", "1 ", "1.1", "(1", "07-", "a-", "a.", "www.", "http://", "å", "😀", " ", "\u030A", "A1", "1-1.1 1/"];
      const values = [];
      for (const piece of pieces) {
        for (const start of ["", "+46 ", "07", "http://", "www.a.", "800101-"]) {
          // As long as a number is read at, and far longer
          values.push(`${start}${piece.repeat(30)}`.slice(0, 29) + "!", `${start}${piece.repeat(20000)}!`);
        }
      }
      const started = performance.now();
      analyze(values);
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 2000, `the analysis took ${Math.round(elapsed)} ms`);
    });
  });
});
