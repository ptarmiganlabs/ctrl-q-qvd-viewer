/**
 * ID numbers, phone numbers and URLs in a text field (#170)
 *
 * A value is read by what it shows itself: separators in the right places, a date that
 * exists, a range, a check digit. What it can't show alone, the field's distinct values
 * decide, from tallies kept as the values pass: whether 010203-1234 is Swedish or
 * Danish, whether nine digits are a Dutch BSN or an article number, whether numbers with
 * a date in them are ID numbers or order numbers. No list of the values is kept, so a
 * field costs a fixed number of counters, whatever its size.
 *
 * A value is counted in groups, as bits: one per way of writing a number that is
 * accepted, or not, as a whole. result() says at the end which groups count.
 *
 * Numbers are read only in texts of up to LONGEST_NUMBER characters, and each pattern
 * has one way to match, so that no text takes long.
 */

/**
 * The groups a value can be counted in, as bits
 * @readonly
 */
export const GROUPS = Object.freeze({
  // ID numbers whose form says what they are: a US SSN with hyphens, a UK or German number
  ID_FORM: 1 << 0,
  // ID numbers written with separators, with a date and a check digit, by their form
  ID_SIX_FOUR: 1 << 1,
  ID_EIGHT_FOUR: 1 << 2,
  ID_FINNISH: 1 << 3,
  ID_BELGIAN: 1 << 4,
  ID_NORWEGIAN: 1 << 5,
  // ID numbers in digits alone, by how many
  ID_US_DIGITS: 1 << 6,
  ID_NINE_DIGITS: 1 << 7,
  ID_TEN_DIGITS: 1 << 8,
  ID_ELEVEN_DIGITS: 1 << 9,
  ID_TWELVE_DIGITS: 1 << 10,
  ID_FIFTEEN_DIGITS: 1 << 11,
  // Phone numbers: with + and a country code; as the US, Denmark and Norway write theirs;
  // with a leading 0, or 00 and a country code; and in digits alone
  PHONE_INTERNATIONAL: 1 << 12,
  PHONE_NATIONAL: 1 << 13,
  PHONE_ZERO: 1 << 14,
  PHONE_DIGITS: 1 << 15,
  PHONE_US_DIGITS: 1 << 16,
});

// The longest text read as a number: +358 (0)50 - 123 45 67 89 has 27 characters
const LONGEST_NUMBER = 30;

// Spaces and hyphens that don't break a line, and the en dash, as web pages and
// spreadsheets write numbers with
const OTHER_SPACES = /[\u00A0\u2007\u2009\u202F]/g;
const OTHER_HYPHENS = /[\u2010-\u2013]/g;

// The longest host a URL can have (RFC 1035)
const LONGEST_HOST = 253;

// A form's check digits are judged from this many distinct values of the form
const JUDGED_FROM = 10;

// The fewest distinct values that show what digits alone are
const FEWEST_DIGITS_ALONE = 3;

/* ---------------------------------------------------------------- ID numbers */

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Whether a day exists, in a year of which two digits are known: 29 February does in 00
 * @param {number} year - The year, of which only the last two digits matter
 * @param {number} month - The month
 * @param {number} day - The day of the month
 * @returns {boolean} True if it exists
 */
function dayExists(year, month, day) {
  return month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1] && (month !== 2 || day < 29 || year % 4 === 0);
}

/**
 * The number two digits of a text make
 * @param {string} text - The text
 * @param {number} at - Where the first is
 * @returns {number} The number
 */
function two(text, at) {
  return Number(text.slice(at, at + 2));
}

/**
 * The sum of a number's digits, each times its weight
 * @param {string} digits - The digits
 * @param {Array<number>} weights - The weights, from the first digit on
 * @returns {number} The sum
 */
function weighted(digits, weights) {
  return weights.reduce((sum, weight, i) => sum + weight * Number(digits[i]), 0);
}

const DANISH_WEIGHTS = [4, 3, 2, 7, 6, 5, 4, 3, 2, 1];
const ICELANDIC_WEIGHTS = [3, 2, 7, 6, 5, 4, 3, 2, 1];
const NORWEGIAN_WEIGHTS = [3, 7, 6, 1, 8, 9, 4, 5, 2, 1];
const NORWEGIAN_WEIGHTS_2 = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2, 1];
const DUTCH_WEIGHTS = [9, 8, 7, 6, 5, 4, 3, 2, -1];
const FINNISH_CONTROLS = "0123456789ABCDEFHJKLMNPRSTUVWXY";

/**
 * Whether ten digits pass the Luhn check, as a Swedish number's do
 * @param {string} digits - The digits
 * @returns {boolean} True if they do
 */
function passesLuhn(digits) {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const product = Number(digits[i]) * (i % 2 === 0 ? 2 : 1);
    sum += product > 9 ? product - 9 : product;
  }
  return sum % 10 === 0;
}

// The countries whose numbers can look like another's, as bits
const SE = 1;
const DK = 2;
const IS = 4;
const FI = 8;
const LOOKALIKES = [
  [SE, "SE"],
  [DK, "DK"],
  [IS, "IS"],
  [FI, "FI"],
];

/**
 * What ten digits can be: six of a date, and four
 * - Swedish: YYMMDD, and a Luhn check digit. A coordination number has 60 added to its
 *   day, and is one only when its check digit passes: as a date, 010180 would be one.
 * - Danish: DDMMYY, and modulus 11. Since 2007 some numbers for 1 January of certain
 *   years are issued that don't pass it (cpr.dk).
 * - Icelandic: DDMMYY, a check digit in the ninth place, and the century's 8, 9 or 0 in
 *   the last. It is one only when both hold. Numbers issued from 14 December 2026 have
 *   no check digit (skra.is), so those read as Danish.
 * @param {string} digits - The ten digits
 * @returns {{dated: number, passing: number}} The countries whose date it has, and those
 *   whose check digit it passes too, as bits
 */
function readTenDigits(digits) {
  const [a, month, c] = [two(digits, 0), two(digits, 2), two(digits, 4)];
  let dated = 0;
  let passing = 0;
  if (dayExists(a, month, c > 60 ? c - 60 : c)) {
    const passes = passesLuhn(digits);
    dated |= passes || c <= 60 ? SE : 0;
    passing |= passes ? SE : 0;
  }
  if (dayExists(c, month, a)) {
    dated |= DK;
    passing |= weighted(digits, DANISH_WEIGHTS) % 11 === 0 ? DK : 0;
    if ("890".includes(digits[9]) && weighted(digits, ICELANDIC_WEIGHTS) % 11 === 0) {
      dated |= IS;
      passing |= IS;
    }
  }
  return { dated, passing };
}

/**
 * Whether twelve digits have a Swedish number's date, with its century, and pass its check digit
 * @param {string} digits - The digits
 * @returns {{dated: number, passing: number}} As readTenDigits() gives them
 */
function readTwelveDigits(digits) {
  if (!/^(?:18|19|20)/.test(digits)) {
    return { dated: 0, passing: 0 };
  }
  const { dated, passing } = readTenDigits(digits.slice(2));
  return { dated: dated & SE, passing: passing & SE };
}

/**
 * Whether eleven digits are a Norwegian number: DDMMYY, 40 added to the day in a
 * D-number, and two check digits, which both pass. From 2032 the first of them will have
 * three more values that pass (skatteetaten.no), which aren't read yet.
 * @param {string} digits - The digits
 * @returns {{dated: boolean, passing: boolean}} Whether its date exists, and its check digits pass too
 */
function readElevenDigits(digits) {
  const day = two(digits, 0);
  const dated = dayExists(two(digits, 4), two(digits, 2), day > 40 ? day - 40 : day);
  const passing = dated && weighted(digits, NORWEGIAN_WEIGHTS) % 11 === 0 && weighted(digits, NORWEGIAN_WEIGHTS_2) % 11 === 0;
  return { dated, passing };
}

/**
 * Whether a Finnish number's control character passes
 * @param {string} date - Its six digits
 * @param {string} rest - Its individual number and control character
 * @returns {boolean} True if it does
 */
function passesFinnish(date, rest) {
  return FINNISH_CONTROLS[Number(date + rest.slice(0, 3)) % 31] === rest[3];
}

/**
 * Whether a Belgian number's check digits pass, for a birth before 2000 or since
 * @param {string} digits - Its eleven digits
 * @returns {boolean} True if they do
 */
function passesBelgian(digits) {
  const number = Number(digits.slice(0, 9));
  const check = Number(digits.slice(9));
  return check === 97 - (number % 97) || check === 97 - ((2000000000 + number) % 97);
}

/**
 * Whether fifteen digits are a French number: a sex, a year, a month and a key
 * @param {string} digits - The digits
 * @returns {boolean} True if they are
 */
function isFrench(digits) {
  return /^[12]\d\d(?:0[1-9]|1[0-2])/.test(digits) && Number(digits.slice(13)) === 97 - (Number(digits.slice(0, 13)) % 97);
}

/**
 * Whether a US number's parts can be a Social Security Number's (ssa.gov), or an
 * Individual Taxpayer Identification Number's, whose area starts with 9
 * @param {string} digits - Its nine digits
 * @returns {boolean} True if they can
 */
function isAmerican(digits) {
  const area = digits.slice(0, 3);
  return area !== "000" && area !== "666" && digits.slice(3, 5) !== "00" && digits.slice(5) !== "0000";
}

// A UK National Insurance number: the letters each place can hold, and the pairs never
// used (gov.uk). QQ isn't one either, but QQ123456C is the example its forms show
const BRITISH = /^(?!BG|GB|KN|NK|NT|TN|ZZ)(?:[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]|QQ)\d{6}[A-D]$/;
// A German pension insurance number: an area, a date, a letter and three digits
const GERMAN = /^\d{8}[A-Z]\d{3}$/;
const SIX_FOUR = /^(\d{6})([-+])(\d{4})$/;
const EIGHT_FOUR = /^(\d{8})[-+](\d{4})$/;
const FINNISH = /^(\d{6})[-+A-FU-Y](\d{3}[\dA-Z])$/;
const BELGIAN = /^(\d\d)\.(\d\d)\.(\d\d)-(\d{3})\.(\d\d)$/;
const NORWEGIAN = /^(\d{6}) (\d{5})$/;
const AMERICAN = /^\d{3}-\d\d-\d{4}$/;

/**
 * An ID number, or a value of the same form, as written with separators
 * @typedef {object} WrittenId
 * @property {number} group - Its form's group, one of GROUPS
 * @property {number} dated - The look-alike countries whose date it has, as bits; for a
 *   form of one country, 1 or 0
 * @property {number} passing - Those whose check digit it passes too
 * @property {string|null} country - The form's one country, null where the bits say it
 */

/**
 * Read a value as an ID number written with separators, one with a date and a check digit
 * @param {string} text - The value, trimmed
 * @returns {WrittenId|null} What it can be, null for a value of another form
 */
function readWrittenId(text) {
  let match = SIX_FOUR.exec(text);
  if (match) {
    const [, date, separator, rest] = match;
    let { dated, passing } = readTenDigits(date + rest);
    if (separator === "+") {
      // Of the three, only a Swedish number has a plus sign: from the year its holder turns 100
      dated &= SE;
      passing &= SE;
    }
    // A Finnish number whose control character is a digit: rare enough among the
    // others to be one only when it passes
    if (dayExists(two(date, 4), two(date, 2), two(date, 0)) && passesFinnish(date, rest)) {
      dated |= FI;
      passing |= FI;
    }
    return { group: GROUPS.ID_SIX_FOUR, dated, passing, country: null };
  }
  match = EIGHT_FOUR.exec(text);
  if (match) {
    return { group: GROUPS.ID_EIGHT_FOUR, ...readTwelveDigits(match[1] + match[2]), country: null };
  }
  match = FINNISH.exec(text);
  if (match) {
    const [, date, rest] = match;
    const dated = FINNISH_CONTROLS.includes(rest[3]) && dayExists(two(date, 4), two(date, 2), two(date, 0));
    return { group: GROUPS.ID_FINNISH, dated: Number(dated), passing: Number(dated && passesFinnish(date, rest)), country: "FI" };
  }
  match = BELGIAN.exec(text);
  if (match) {
    const passing = passesBelgian(match.slice(1).join(""));
    // A date not known has a month or day of 00, and a number for a person not registered
    // 20 or 40 added to its month: such a one is an ID number only when it passes
    const dated = passing || dayExists(Number(match[1]), Number(match[2]), Number(match[3]));
    return { group: GROUPS.ID_BELGIAN, dated: Number(dated), passing: Number(passing), country: "BE" };
  }
  match = NORWEGIAN.exec(text);
  if (match) {
    const { dated, passing } = readElevenDigits(match[1] + match[2]);
    return { group: GROUPS.ID_NORWEGIAN, dated: Number(dated), passing: Number(passing), country: "NO" };
  }
  return null;
}

/**
 * The country of an ID number whose form alone says it is one
 * @param {string} text - The value, trimmed
 * @returns {string|null} The country, null for another value
 */
function idCountryByForm(text) {
  if (AMERICAN.test(text)) {
    return isAmerican(text.replaceAll("-", "")) ? "US" : null;
  }
  if (BRITISH.test(text)) {
    return "UK";
  }
  return GERMAN.test(text) && dayExists(two(text, 6), two(text, 4), two(text, 2)) ? "DE" : null;
}

/* ------------------------------------------------------------- Phone numbers */

// The country codes there are (ITU-T E.164): none is the start of another
const COUNTRY_CODE =
  /^(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|21[1-368]|22\d|23\d|24\d|25[0-8]|26\d|29[01789]|35\d|37[0-8]|38[0-35-79]|42[013]|50\d|59\d|67[02-9]|68[0-35-9]|69[0-2]|80[08]|85[02356]|870|878|88[0-368]|96[0-8]|97[0-79]|99[2-68])/;

// The countries named, by their code: those string analysis knows the ID numbers of
const PHONE_COUNTRIES = {
  1: "US",
  31: "NL",
  32: "BE",
  33: "FR",
  44: "UK",
  45: "DK",
  46: "SE",
  47: "NO",
  49: "DE",
  354: "IS",
  358: "FI",
};

const DAY_MONTH_YEAR = /^(\d{1,2})[ ./-](\d{1,2})[ ./-](?:18|19|20|21)\d\d(?!\d)/;

const INTERNATIONAL = /^\+\d+(?:(?: - |[ ./-])\d+)*$/;
// After the area code, spaces only, or one separator throughout. Dots, only between
// pairs: 010.020.030.040 is an address
const NATIONAL_SPACED = /^(0[1-9]\d{0,3})(?: - |[ /-])\d{2,}(?: \d{2,})*$/;
const NATIONAL_HYPHENS = /^(0[1-9]\d{0,3})(?:-\d{2,}){2,}$/;
const NATIONAL_DOTS = /^(0[1-9]\d{0,3})(?:\.\d\d){3,4}$/;
// Parentheses say as much as a second separator: (555) 1234567
const AMERICAN_PHONE = /^(?:1[ .-])?(?:\([2-9]\d\d\)[ .-]?\d{3}[ .-]?|[2-9]\d\d[ .-]\d{3}[ .-])\d{4}$/;
const PAIRS_OF_EIGHT = /^[1-9]\d(?: \d\d){3}$/;
const NORWEGIAN_MOBILE = /^[1-9]\d\d \d\d \d{3}$/;

/**
 * Whether a text starts with a day, a month and a year of four digits, in either order of
 * the first two, whatever separates them: 01-02-2023 1200 has a phone number's digits
 * @param {string} text - The text
 * @returns {boolean} True if it does
 */
function startsWithDate(text) {
  const match = DAY_MONTH_YEAR.exec(text);
  if (match === null) {
    return false;
  }
  const [a, b] = [Number(match[1]), Number(match[2])];
  return dayExists(0, b, a) || dayExists(0, a, b);
}

/**
 * How many digits a text has
 * @param {string} text - The text
 * @returns {number} The digits
 */
function digitCount(text) {
  let digits = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    digits += unit >= 48 && unit <= 57 ? 1 : 0;
  }
  return digits;
}

/**
 * The country of a phone number written with its country code
 * @param {string} text - The number, with +
 * @returns {string|null} The country, or "Other" for one not named; null for no phone number
 */
function internationalCountry(text) {
  // +46 (0)70 174 06 05: the 0 is dialled inside the country only. +1 (202) 555-0123
  const plain = text
    .replace(/ ?\(0\) ?/, " ")
    .replace(/[ .-]?\((\d{1,5})\)[ .-]?/, " $1 ")
    .trimEnd();
  if (!INTERNATIONAL.test(plain)) {
    return null;
  }
  const digits = plain.replace(/\D/g, "");
  const code = COUNTRY_CODE.exec(digits)?.[0];
  if (code === undefined) {
    return null;
  }
  const groups = plain.slice(1).split(/\D+/);
  // The code isn't split. A dot only follows a code that stands alone: +46500000.00 is an amount
  if (groups[0].length < code.length || (plain.includes(".") && groups[0] !== code)) {
    return null;
  }
  // The only dot is a decimal point when one to three digits end the text after it,
  // +47 500 000.00, unless it follows the code
  const dot = plain.indexOf(".");
  if (dot !== -1 && dot === plain.lastIndexOf(".") && dot !== code.length + 1 && /\.\d{1,3}$/.test(plain)) {
    return null;
  }
  if (code === "1") {
    // Ten digits after it, always, the first of them 2 to 9
    return digits.length === 11 && digits[1] >= "2" ? "US" : null;
  }
  // Nine digits in threes is an amount: +456 789 123
  const inThrees = digits.length === 9 && groups.length === 3 && groups.every((group) => group.length === 3);
  if (digits.length < 9 || digits.length > 15 || inThrees) {
    return null;
  }
  return PHONE_COUNTRIES[code] ?? "Other";
}

/**
 * A phone number written with separators, or a country code
 * @param {string} text - The value, trimmed, that no ID number was read from
 * @returns {{group: number, country: string}|null} Its group and country, null for none.
 *   A number with a leading 0 is "National": 070 is a mobile number's in several countries
 */
function readPhone(text) {
  if (text[0] === "+") {
    const country = internationalCountry(text);
    return country === null ? null : { group: GROUPS.PHONE_INTERNATIONAL, country };
  }
  if (text.startsWith("00")) {
    // 0046 70-174 06 05: only with the code of a country named, and a separator after it,
    // as a padded number starts with zeros too. The field judges the rest: 0046-1234567 is
    // also one of the codes 0001-1234567, 0002-1234567 and on
    const code = /^00(\d{1,3})[ -]/.exec(text)?.[1];
    const country = code !== undefined && code in PHONE_COUNTRIES ? internationalCountry(`+${text.slice(2)}`) : null;
    return country === null ? null : { group: GROUPS.PHONE_ZERO, country };
  }
  if (AMERICAN_PHONE.test(text)) {
    return { group: GROUPS.PHONE_NATIONAL, country: "US" };
  }
  if (PAIRS_OF_EIGHT.test(text)) {
    return { group: GROUPS.PHONE_NATIONAL, country: "DK or NO" };
  }
  if (NORWEGIAN_MOBILE.test(text)) {
    return { group: GROUPS.PHONE_NATIONAL, country: "NO" };
  }
  // (01632) 960123: the area code in parentheses
  const plain = text.replace(/^\((0\d{1,4})\) ?/, "$1 ");
  const area = (NATIONAL_SPACED.exec(plain) ?? NATIONAL_HYPHENS.exec(plain) ?? NATIONAL_DOTS.exec(plain))?.[1];
  if (area === undefined) {
    return null;
  }
  // 5 digits or more after the area code, so that 02139-4307, a US ZIP code, isn't one
  const digits = digitCount(plain);
  return digits >= 9 && digits <= 12 && digits - area.length >= 5 ? { group: GROUPS.PHONE_ZERO, country: "National" } : null;
}

// Digits alone that can be a phone number: one leading 0, and those of a mobile number
const LEADING_ZERO = /^0[1-9]\d{7,9}$/;
const MOBILE = /^(?:0[4-7]\d{8}|07\d{9}|01[5-7]\d{8})$/;
const AMERICAN_DIGITS = /^[2-9]\d{9}$/;
// 00, the code of a country named, and a number as long as that country's are, and that
// starts as they do. Lengths and starts are those of the national numbering plans, as
// Google's libphonenumber lists them, less the rare longer ones for machines and voicemail.
// Padded numbers and product numbers (EAN-13) can have two zeros and the code, too
const ZERO_ZERO =
  /^00(?:1[2-9]\d\d[2-9]\d{6}|31[1-9]\d{8}|32(?:[1-9]\d{7}|4\d{8})|33[1-9]\d{8}|44(?:[1-35789]\d{9}|[18]\d{8})|45[2-9]\d{7}|46[1-9]\d{6,8}|47[2-9]\d{7}|49[1-9]\d{7,10}|354[4-9]\d{6}|358[1-9]\d{5,9})$/;

/**
 * The country of a phone number in digits alone that starts with 0, if it can be one:
 * 0701740605, or 0046701740605 with the code of a country named
 * @param {string} digits - The digits
 * @returns {string|null} The country, "National" for one leading 0; null for no phone number
 */
function zeroCountry(digits) {
  if (LEADING_ZERO.test(digits)) {
    return "National";
  }
  return ZERO_ZERO.test(digits) ? PHONE_COUNTRIES[COUNTRY_CODE.exec(digits.slice(2))[0]] : null;
}

// Digits and the separators of phone numbers, at least one of them inside
const DIGITS_AND_SEPARATORS = /^\(?\d[\d ./()-]*\d$/;

/* ---------------------------------------------------------------------- URLs */

// The endings that make a URL of a host without http:// or www. before it. A file name
// (report.pdf) and an abbreviation (St.Louis) have the form of a host, so an ending must
// be known: those of most sites, and of the countries string analysis knows
const HOST_ENDINGS = new Set("com org net edu gov info biz eu se no dk fi is de fr nl be uk us".split(" "));

const HOST_LABEL = /^[\p{L}\p{M}\p{N}_](?:[\p{L}\p{M}\p{N}_-]*[\p{L}\p{M}\p{N}_])?$/u;

/**
 * The parts of a host
 * @param {string} host - The host
 * @returns {Array<string>|null} Its parts, between the dots; null for no host
 */
function hostLabels(host) {
  if (host.length === 0 || host.length > LONGEST_HOST) {
    return null;
  }
  const labels = host.split(".");
  return labels.every((label) => HOST_LABEL.test(label)) ? labels : null;
}

/**
 * Whether a value is a URL: http:// or https:// and a host; www. and a host; or a host
 * with a known ending, in lower case. A port, a path and a query may follow, with spaces
 * in them only after http://, https:// or www.: example.com/a and more is a sentence
 * @param {string} text - The value, trimmed
 * @returns {boolean} True if it is
 */
export function isUrl(text) {
  const scheme = /^https?:\/\//i.exec(text)?.[0].length ?? 0;
  // The host ends at the first of :, /, ? and #, and is looked for no further than it can be long
  const start = text.slice(scheme, scheme + LONGEST_HOST + 1);
  const end = start.search(/[:/?#]/);
  const labels = hostLabels(end < 0 ? start : start.slice(0, end));
  if (labels === null) {
    return false;
  }
  let www = false;
  if (scheme === 0) {
    const last = labels.at(-1);
    www = labels.length > 2 && labels[0].toLowerCase() === "www" && /^\p{L}{2,}$/u.test(last);
    if (!www && !(labels.length > 1 && HOST_ENDINGS.has(last))) {
      return false;
    }
  }
  if (end < 0) {
    return true;
  }
  const rest = text.slice(scheme + end);
  const breaks = scheme > 0 || www ? /[^\S ]/ : /\s/;
  return /^(?::\d{1,5})?(?:[/?#]|$)/.test(rest) && !breaks.test(rest);
}

/* ----------------------------------------------------------------- The field */

/**
 * A count of rows and of distinct values
 */
class Tally {
  rows = 0;
  values = 0;

  /**
   * @param {number} rows - Rows to add
   * @param {boolean} distinct - Whether they are of a distinct value not counted yet
   */
  add(rows, distinct) {
    this.rows += rows;
    this.values += distinct ? 1 : 0;
  }
}

/**
 * The tally of a key, made the first time
 * @param {Map<*, Tally>} tallies - The tallies, by key
 * @param {*} key - The key
 * @returns {Tally} Its tally
 */
function tallyOf(tallies, key) {
  let tally = tallies.get(key);
  if (tally === undefined) {
    tally = new Tally();
    tallies.set(key, tally);
  }
  return tally;
}

// ID numbers in digits alone that could be phone numbers too
const ID_DIGITS_ALONE = GROUPS.ID_US_DIGITS | GROUPS.ID_NINE_DIGITS | GROUPS.ID_TEN_DIGITS | GROUPS.ID_ELEVEN_DIGITS;

/**
 * What a field's formats came to
 * @typedef {object} FieldNumbers
 * @property {number} idGroups - The groups counted as ID numbers, as bits
 * @property {number} phoneGroups - The groups counted as phone numbers
 * @property {Map<string, number>} idCountries - Rows of ID numbers, by country
 * @property {Map<string, number>} phoneCountries - Rows of phone numbers, by country
 * @property {{passing: number, failing: number}|null} checkDigits - Rows of the ID numbers
 *   counted whose check digit passes, and fails; null where none has one
 * @property {number} unconfirmed - Rows that look like ID numbers, but aren't counted, as
 *   too few of their form pass the check digit
 */

/**
 * The ID and phone numbers of a field, taken a distinct value at a time
 */
export class NumberFormats {
  // By country, or for what can be several countries' by their bits
  #idForm = new Map();
  // Written forms: distinct values of the form; those with a date, by the countries they
  // can be, those whose check digit passes apart
  #shaped = new Map();
  #failing = new Map();
  #passing = new Map();
  // Digits alone: distinct values by how many digits; what each group reads
  #digits = new Map();
  #allDigits = 0;
  #digitGroups = new Map();
  #tenDigits = new Map();
  #zeroDigits = new Map();
  #mobiles = 0;
  // Phone numbers, by group and country, and distinct values of digits and separators
  #phones = new Map([
    [GROUPS.PHONE_INTERNATIONAL, new Map()],
    [GROUPS.PHONE_NATIONAL, new Map()],
    [GROUPS.PHONE_ZERO, new Map()],
  ]);
  #separated = 0;

  /**
   * Take a value that isn't a date
   * @param {string} value - The value, trimmed
   * @param {number} rows - Rows holding it
   * @param {boolean} distinct - Whether it is a distinct value not taken yet
   * @returns {number} The groups it can be counted in, as bits of GROUPS
   */
  add(value, rows, distinct) {
    if (value.length > LONGEST_NUMBER) {
      return 0;
    }
    const text = value.replace(OTHER_SPACES, " ").replace(OTHER_HYPHENS, "-");
    const first = text.charCodeAt(0);
    const digit = first >= 48 && first <= 57;
    if (digit && /^\d+$/.test(text)) {
      return this.#addDigits(text, rows, distinct);
    }
    // No number with separators is shorter than 9 characters: AB123456C, 123 45 678
    if (text.length < 9) {
      return 0;
    }
    const written = digit ? readWrittenId(text) : null;
    if (written) {
      return this.#addWritten(written, rows, distinct);
    }
    const country = idCountryByForm(text);
    if (country !== null) {
      tallyOf(this.#idForm, country).add(rows, distinct);
      return GROUPS.ID_FORM;
    }
    // A phone number starts with a digit, + or (
    if ((!digit && first !== 43 && first !== 40) || startsWithDate(text)) {
      return 0;
    }
    const phone = readPhone(text);
    if (phone?.group !== GROUPS.PHONE_INTERNATIONAL && distinct && DIGITS_AND_SEPARATORS.test(text)) {
      const digits = digitCount(text);
      this.#separated += digits >= 8 && digits <= 15 ? 1 : 0;
    }
    if (phone === null) {
      return 0;
    }
    tallyOf(this.#phones.get(phone.group), phone.country).add(rows, distinct);
    return phone.group;
  }

  #addWritten({ group, dated, passing, country }, rows, distinct) {
    tallyOf(this.#shaped, group).add(rows, distinct);
    if (dated === 0) {
      return 0;
    }
    const readings = passing === 0 ? this.#failing : this.#passing;
    let byCountry = readings.get(group);
    if (byCountry === undefined) {
      byCountry = new Map();
      readings.set(group, byCountry);
    }
    tallyOf(byCountry, country ?? (passing || dated)).add(rows, distinct);
    return group;
  }

  #addDigits(text, rows, distinct) {
    this.#allDigits += distinct ? 1 : 0;
    tallyOf(this.#digits, text.length).add(rows, distinct);
    let groups = 0;
    if (text.length === 9) {
      groups |= isAmerican(text) ? GROUPS.ID_US_DIGITS : 0;
      groups |= weighted(text, DUTCH_WEIGHTS) % 11 === 0 && text !== "000000000" ? GROUPS.ID_NINE_DIGITS : 0;
    } else if (text.length === 10) {
      const { passing } = readTenDigits(text);
      if (passing !== 0) {
        groups |= GROUPS.ID_TEN_DIGITS;
        tallyOf(this.#tenDigits, passing).add(rows, distinct);
      }
    } else if (text.length === 11) {
      groups |= readElevenDigits(text).passing ? GROUPS.ID_ELEVEN_DIGITS : 0;
    } else if (text.length === 12) {
      groups |= readTwelveDigits(text).passing ? GROUPS.ID_TWELVE_DIGITS : 0;
    } else if (text.length === 15) {
      groups |= isFrench(text) ? GROUPS.ID_FIFTEEN_DIGITS : 0;
    }
    const zero = zeroCountry(text);
    if (zero !== null) {
      groups |= GROUPS.PHONE_DIGITS;
      tallyOf(this.#zeroDigits, zero).add(rows, distinct);
      this.#mobiles += distinct && (zero !== "National" || MOBILE.test(text)) ? 1 : 0;
    } else if (AMERICAN_DIGITS.test(text)) {
      groups |= GROUPS.PHONE_US_DIGITS;
    }
    for (let bits = groups; bits !== 0; bits &= bits - 1) {
      tallyOf(this.#digitGroups, bits & -bits).add(rows, distinct);
    }
    return groups;
  }

  /**
   * Which groups count, and what they come to: see the head of this file
   * @returns {FieldNumbers} The field's ID and phone numbers
   */
  result() {
    const ids = this.#ids();
    return { ...ids, ...this.#phoneNumbers(ids.idGroups) };
  }

  #ids() {
    let idGroups = 0;
    let unconfirmed = 0;
    let passing = 0;
    let failing = 0;
    const counted = [];
    if (this.#idForm.size > 0) {
      idGroups |= GROUPS.ID_FORM;
      addAll(counted, this.#idForm);
    }

    // A form's numbers are ID numbers unless it has ten distinct values or more, and
    // fewer than half of those with a date pass the check digit. Of order numbers that
    // start with a date, 240115-0001, fewer than one in five do, by chance
    for (const [group, shaped] of this.#shaped) {
      const passed = this.#passing.get(group) ?? NONE;
      const failed = this.#failing.get(group) ?? NONE;
      const [passes, fails] = [total(passed), total(failed)];
      if (shaped.values >= JUDGED_FROM && passes.values < fails.values) {
        unconfirmed += passes.rows + fails.rows;
      } else if (passes.rows + fails.rows > 0) {
        idGroups |= group;
        addAll(counted, passed);
        addAll(counted, failed);
        passing += passes.rows;
        failing += fails.rows;
      }
    }

    // Digits alone, and the ID numbers of the same countries written with separators
    const american = valuesOf(counted, (key) => key === "US");
    const norwegian = valuesOf(counted, (key) => key === "NO");
    const lookalikes = valuesOf(counted, (key) => typeof key === "number");
    const digitsAlone = [
      // A field that writes SSNs with hyphens has them without, too. Nothing else tells
      // that nine digits are one
      american > 0
        ? [GROUPS.ID_US_DIGITS, 9, american, "US"]
        : [GROUPS.ID_NINE_DIGITS, 9, 0, "NL"],
      [GROUPS.ID_TEN_DIGITS, 10, lookalikes, null],
      [GROUPS.ID_ELEVEN_DIGITS, 11, norwegian, "NO"],
      [GROUPS.ID_TWELVE_DIGITS, 12, lookalikes, "SE"],
      [GROUPS.ID_FIFTEEN_DIGITS, 15, 0, "FR"],
    ];
    for (const [group, digits, written, country] of digitsAlone) {
      const read = this.#digitGroups.get(group);
      if (read !== undefined && showDigitsAlone(read.values, this.#digits.get(digits).values, written)) {
        idGroups |= group;
        addAll(counted, country === null ? this.#tenDigits : [[country, read]]);
        // An SSN has no check digit
        passing += group === GROUPS.ID_US_DIGITS ? 0 : read.rows;
      }
    }

    return {
      idGroups,
      idCountries: rowsByCountry(counted),
      checkDigits: passing + failing > 0 ? { passing, failing } : null,
      unconfirmed,
    };
  }

  #phoneNumbers(idGroups) {
    let phoneGroups = 0;
    const counted = [];
    for (const group of [GROUPS.PHONE_INTERNATIONAL, GROUPS.PHONE_NATIONAL]) {
      const phones = this.#phones.get(group);
      if (phones.size > 0) {
        phoneGroups |= group;
        addAll(counted, phones);
      }
    }
    // In a field of codes such as 4711-123-456, one in ten starts with a 0. So those with a
    // leading 0 count unless most of what is written with separators is no phone number
    const zero = this.#phones.get(GROUPS.PHONE_ZERO);
    const written = total(zero).values + total(this.#phones.get(GROUPS.PHONE_NATIONAL)).values;
    if (zero.size > 0 && (this.#separated < JUDGED_FROM || written * 2 >= this.#separated)) {
      phoneGroups |= GROUPS.PHONE_ZERO;
      addAll(counted, zero);
    }

    // Digits alone, unless they are ID numbers
    if ((idGroups & ID_DIGITS_ALONE) === 0) {
      const separated = valuesOf(counted, () => true);
      const american = valuesOf(counted, (key) => key === "US");
      // Padded codes have a leading 0 as well: half must start as mobile numbers do, or
      // have a country code
      const zeros = this.#digitGroups.get(GROUPS.PHONE_DIGITS);
      if (zeros !== undefined && showDigitsAlone(zeros.values, this.#allDigits, separated) && this.#mobiles * 2 >= zeros.values) {
        phoneGroups |= GROUPS.PHONE_DIGITS;
        addAll(counted, this.#zeroDigits);
      }
      const ten = this.#digitGroups.get(GROUPS.PHONE_US_DIGITS);
      if (ten !== undefined && american > 0 && showDigitsAlone(ten.values, this.#digits.get(10).values, american)) {
        phoneGroups |= GROUPS.PHONE_US_DIGITS;
        counted.push(["US", ten]);
      }
    }
    return { phoneGroups, phoneCountries: rowsByCountry(counted) };
  }
}

// No tallies
const NONE = new Map();

/**
 * Tallies by country, or for what can be several countries' by the bits of them
 * @typedef {Array<[string|number, Tally]>} Counted
 */

/**
 * Add tallies to a list of them
 * @param {Counted} counted - The list, added to
 * @param {Iterable<[string|number, Tally]>} tallies - The tallies
 */
function addAll(counted, tallies) {
  for (const entry of tallies) {
    counted.push(entry);
  }
}

/**
 * The rows and distinct values of tallies, summed
 * @param {Map<*, Tally>} tallies - The tallies
 * @returns {{rows: number, values: number}} The sums
 */
function total(tallies) {
  let rows = 0;
  let values = 0;
  for (const tally of tallies.values()) {
    rows += tally.rows;
    values += tally.values;
  }
  return { rows, values };
}

/**
 * The distinct values of some of the tallies in a list
 * @param {Counted} counted - The list
 * @param {function(string|number): boolean} takes - Whether to take a country, or its bits
 * @returns {number} The distinct values
 */
function valuesOf(counted, takes) {
  return counted.reduce((values, [key, tally]) => values + (takes(key) ? tally.values : 0), 0);
}

/**
 * Whether a field's digits alone are what some of them read as: nine in ten distinct
 * values do, and there are enough of them, those written with separators too
 * @param {number} read - Distinct values that read so
 * @param {number} all - Distinct values that could have
 * @param {number} written - Distinct values of the same kind written with separators
 * @returns {boolean} True if they are
 */
function showDigitsAlone(read, all, written) {
  return read * 10 >= all * 9 && read + written >= FEWEST_DIGITS_ALONE;
}

/**
 * The country a tally's key stands for
 * @param {string|number} key - A country, or the bits of those it can be
 * @returns {string|undefined} The country, undefined for bits of several
 */
function onlyCountry(key) {
  return typeof key === "string" ? key : LOOKALIKES.find(([bit]) => bit === key)?.[1];
}

/**
 * Rows by country, most first. What can be several countries' is the one's with most of
 * the distinct values that can be only one's. Where that doesn't tell, Icelandic and
 * Finnish give way, and Swedish and Danish stay "SE or DK"
 * @param {Counted} counted - The tallies
 * @returns {Map<string, number>} The rows
 */
function rowsByCountry(counted) {
  const values = new Map();
  for (const [key, tally] of counted) {
    const country = onlyCountry(key);
    if (country !== undefined) {
      values.set(country, (values.get(country) ?? 0) + tally.values);
    }
  }
  const rows = new Map();
  for (const [key, tally] of counted) {
    const country = onlyCountry(key) ?? likeliest(key, values);
    rows.set(country, (rows.get(country) ?? 0) + tally.rows);
  }
  return new Map([...rows].sort((a, b) => b[1] - a[1]));
}

/**
 * The country of numbers that can be several countries'
 * @param {number} bits - The countries, as bits
 * @param {Map<string, number>} values - The field's distinct values that can be only one country's
 * @returns {string} The country, or "SE or DK"
 */
function likeliest(bits, values) {
  let most = 0;
  let best = [];
  for (const [bit, country] of LOOKALIKES) {
    const count = values.get(country) ?? 0;
    if ((bits & bit) === 0 || count < most) {
      continue;
    }
    best = count > most ? [country] : [...best, country];
    most = count;
  }
  return best.includes("SE") && best.includes("DK") ? "SE or DK" : best[0];
}
