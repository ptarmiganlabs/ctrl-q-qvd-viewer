/**
 * What string analysis counts in a text field, a distinct value at a time
 *
 * Each distinct value is taken once, the first time a row holds it, with how
 * many rows hold it, so that a field of millions of rows and few values costs
 * few values' work. Taking them in the order their first rows come in gives the
 * same counts, in the same order, as taking every row in turn: a length or a
 * prefix is first counted where its first row is. The samples of each format
 * are its first matching rows, repeats included, and are taken row by row.
 *
 * What an ID number, a phone number and a URL are is in stringFormats.mjs.
 */

import { NumberFormats, isUrl } from "./stringFormats.mjs";
import { textDateForm } from "./temporal/dateDetection.mjs";

// A local part, @, and a domain with a dot that is neither its first nor its
// last character. The domain's first character is any; then it runs up to its
// first dot after that, so that there is one way to match and nothing to try again:
// a field's values are whatever the QVD holds, and a pattern that backtracks can take
// seconds, or hours, over one long value.
const EMAIL_FORM = /^[^\s@]+@[^\s@][^\s@.]*\.[^\s@]+$/;

/**
 * What a value's flags say it is, as bits: the lowest 17 are the groups of ID and phone
 * numbers in stringFormats.mjs, of which it is known only at the end whether they count
 */
const EMAIL = 1 << 17;
const URL = 1 << 18;
const DATE_STRING = 1 << 19;
const FLAGS = 20;

// Samples kept per format
const SAMPLES = 5;

/**
 * What a character is counted as. A combining mark counts as the character it is
 * written on, so that å is a letter however it is stored
 */
const OTHER = 0;
const SPACE = 1;
const DIGIT = 2;
const LETTER = 3;
const LOWER = 4;
const UPPER = 5;
const MARK = 6;

/**
 * What a character is counted as, from its Unicode properties
 * @param {string} character - The character
 * @returns {number} OTHER, SPACE, DIGIT, LETTER, LOWER, UPPER or MARK
 */
function classOf(character) {
  if (/^\p{L}/u.test(character)) {
    // A letter of a script without case, as 東, is neither upper nor lower case
    return /^[\p{Lu}\p{Lt}]/u.test(character) ? UPPER : /^\p{Ll}/u.test(character) ? LOWER : LETTER;
  }
  if (/^\p{Nd}/u.test(character)) {
    return DIGIT;
  }
  if (/^\s/u.test(character)) {
    return SPACE;
  }
  return /^\p{M}/u.test(character) ? MARK : OTHER;
}

// Each UTF-16 code unit's class, as this JavaScript engine's own regular expressions say
// it: looked up rather than tested, as a text has many. Made the first time a text is
// analyzed, not when the extension starts
let classes = null;

/**
 * The class table, made the first time it is asked for
 * @returns {Uint8Array} Each code unit's class; OTHER for half of a surrogate pair
 */
function classTable() {
  if (!classes) {
    classes = new Uint8Array(65536);
    for (let unit = 0; unit < 65536; unit++) {
      classes[unit] = classOf(String.fromCharCode(unit));
    }
  }
  return classes;
}

/**
 * Whether a code unit is the first half of a surrogate pair, or a lone surrogate like one
 * @param {number} unit - The code unit
 * @returns {boolean} True if it is
 */
function isHighSurrogate(unit) {
  return unit >= 0xd800 && unit <= 0xdbff;
}

/**
 * Whether a text cut at a place would be cut inside a surrogate pair
 * @param {string} text - The text
 * @param {number} at - The place, from 1 to its length less 1
 * @returns {boolean} True if it would
 */
function splitsPair(text, at) {
  const next = text.charCodeAt(at);
  return next >= 0xdc00 && next <= 0xdfff && isHighSurrogate(text.charCodeAt(at - 1));
}

/**
 * Most distinct prefixes, or suffixes, counted at once. A field of millions of
 * distinct values has millions of prefixes, too many to count each. Past this,
 * the least frequent are let go, keeping PREFIXES_KEPT, and the counts are
 * estimates: a prefix let go and seen again starts again from that row.
 */
export const PREFIXES_COUNTED = 500000;
export const PREFIXES_KEPT = 250000;

// How long a prefix or suffix is, in characters
const SHORTEST_AFFIX = 2;
const LONGEST_AFFIX = 10;

// Most prefixes, and suffixes, reported
const AFFIXES_REPORTED = 10;

/**
 * What is counted of a prefix or suffix
 * @typedef {object} Affix
 * @property {string} affix - The prefix or suffix
 * @property {number} rows - Rows whose value starts, or ends, with it and has more
 * @property {number} values - Their distinct values
 * @property {number} long - Those of them at least twice as long as it
 */

/**
 * The counts of a field's prefixes, or suffixes, of which the least frequent are let go
 * past PREFIXES_COUNTED. The numbers are in typed arrays, outside the heap: an object for
 * each took a field of 750,000 distinct texts from 413 to 734 MiB of heap
 */
class AffixCounts {
  // Each one's place in the arrays, from 0, in the order they were first seen
  #places = new Map();
  #rows = new Float64Array(1024);
  #values = new Uint32Array(1024);
  #long = new Uint32Array(1024);
  // Whether some were let go, so that the counts are estimates
  estimated = false;

  /**
   * Add to a prefix's or suffix's counts
   * @param {string} affix - The prefix or suffix
   * @param {number} rows - Rows to add
   * @param {number} values - Distinct values to add, 1 or 0
   * @param {number} long - 1 if that value is at least twice as long as the affix, else 0
   */
  add(affix, rows, values, long) {
    let place = this.#places.get(affix);
    if (place === undefined) {
      place = this.#places.size;
      this.#places.set(affix, place);
      if (place === this.#rows.length) {
        this.#grow();
      }
      this.#rows[place] = 0;
      this.#values[place] = 0;
      this.#long[place] = 0;
    }
    this.#rows[place] += rows;
    this.#values[place] += values;
    this.#long[place] += long;
    if (this.#places.size > PREFIXES_COUNTED) {
      this.#letGo();
    }
  }

  /**
   * Those that enough values have, longest first and then as they were first seen
   * @param {function(Affix): boolean} takes - Whether to take one
   * @returns {Array<Affix>} Those taken
   */
  longestFirst(takes) {
    const taken = [];
    for (const [affix, place] of this.#places) {
      const counted = { affix, rows: this.#rows[place], values: this.#values[place], long: this.#long[place] };
      if (takes(counted)) {
        taken.push(counted);
      }
    }
    return taken.sort((a, b) => b.affix.length - a.affix.length);
  }

  #grow() {
    const length = Math.min(this.#rows.length * 2, PREFIXES_COUNTED + 1);
    const grown = (from, to) => {
      to.set(from);
      return to;
    };
    this.#rows = grown(this.#rows, new Float64Array(length));
    this.#values = grown(this.#values, new Uint32Array(length));
    this.#long = grown(this.#long, new Uint32Array(length));
  }

  // The least frequent go, as few counts as let PREFIXES_KEPT stay: found from how
  // many have each count up to 64, which is where most of them are
  #letGo() {
    this.estimated = true;
    const size = this.#places.size;
    const rows = this.#rows.subarray(0, size);
    const excess = size - PREFIXES_KEPT;
    const tally = new Float64Array(66);
    for (const seen of rows) {
      tally[Math.min(seen, 65)]++;
    }
    let least = 0;
    let going = 0;
    while (least < 64 && going < excess) {
      least++;
      going += tally[least];
    }
    if (going >= excess) {
      this.#keep((seen) => seen > least);
      return;
    }
    // So many are that frequent that their counts are sorted
    const kept = rows.slice().sort()[size - PREFIXES_KEPT];
    this.#keep((seen) => seen >= kept);
    // Where most share the count kept, those go too, or this would run on each new one
    if (this.#places.size === size) {
      this.#keep((seen) => seen > kept);
    }
  }

  // Keep those with enough rows, closing the gaps: each moves to a lower place or stays
  #keep(enough) {
    let next = 0;
    for (const [affix, place] of this.#places) {
      if (!enough(this.#rows[place])) {
        this.#places.delete(affix);
        continue;
      }
      if (next !== place) {
        this.#rows[next] = this.#rows[place];
        this.#values[next] = this.#values[place];
        this.#long[next] = this.#long[place];
        this.#places.set(affix, next);
      }
      next++;
    }
  }
}

/**
 * The prefixes or suffixes a field's values share, as detectPrefixes() and
 * detectSuffixes() report them: each a root of its own, not the first letters of one, nor
 * one with a letter more
 *
 * One is listed when two distinct values and one row in 50 have it, and half of its
 * values are at least twice as long, so that it isn't most of what they say. Of those that
 * extend each other, the longest is listed, and a shorter one only when no longer one
 * listed holds half of its rows: SE- where rows are split between SE-STH- and SE-GBG-. The
 * longest that nine rows in ten share is always listed, as it is the field's own.
 * @param {AffixCounts} counts - The counts of each
 * @param {string} key - "prefix" or "suffix"
 * @param {number} total - Rows with a value
 * @returns {Array<Object>} Up to 10, most frequent first
 */
function commonAffixes(counts, key, total) {
  const extendsAffix = key === "prefix" ? (longer, affix) => longer.startsWith(affix) : (longer, affix) => longer.endsWith(affix);
  const candidates = counts.longestFirst(({ rows, values, long }) => values >= 2 && rows * 50 >= total && long * 2 >= values);
  const shared = candidates.find(({ rows }) => rows * 10 >= total * 9);
  const listed = [];
  for (const candidate of candidates) {
    const { affix, rows } = candidate;
    const covered = listed.some((longer) => longer.rows * 2 >= rows && longer.affix.length > affix.length && extendsAffix(longer.affix, affix));
    if (candidate === shared || !covered) {
      listed.push(candidate);
    }
  }
  return listed
    .sort((a, b) => b.rows - a.rows)
    .slice(0, AFFIXES_REPORTED)
    .map(({ affix, rows }) => ({
      [key]: affix,
      count: rows,
      percentage: ((rows / total) * 100).toFixed(1),
    }));
}

/**
 * A percentage to one decimal, as a number
 * @param {number} part - The part
 * @param {number} whole - The whole
 * @returns {number} The percentage
 */
function percent1(part, whole) {
  return parseFloat(((part / whole) * 100).toFixed(1));
}

/**
 * String analysis of a field, taken a distinct value at a time
 */
export class StringStats {
  #values = 0;
  // Length statistics
  #minLength = Infinity;
  #maxLength = 0;
  #lengthSum = 0;
  #lengthFreq = new Map();
  // Patterns
  #prefixes = new AffixCounts();
  #suffixes = new AffixCounts();
  // Character composition: characters by class, a combining mark by the one before it
  #characters = new Float64Array(MARK);
  #leadingWhitespace = 0;
  #trailingWhitespace = 0;
  #nonAscii = 0;
  // Case
  #uppercase = 0;
  #lowercase = 0;
  #mixedCase = 0;
  #titleCase = 0;
  // Formats
  #email = 0;
  #url = 0;
  #numbers = new NumberFormats();
  #dateString = 0;
  #datePatterns = new Map();
  // By flag, its first rows: the row's place among those sampled, and its text
  #samples = Array.from({ length: FLAGS }, () => []);
  #sampled = 0;
  // Flags still short of their samples, as bits
  #open = (1 << FLAGS) - 1;

  /**
   * Take a value: its text, and the rows that hold it
   * @param {string} value - The value as text
   * @param {number} count - Rows holding it
   * @param {boolean} [distinct] - Whether its text is one not taken yet. A field can hold
   *   one text as several symbols, each taken with its own rows
   * @returns {number} What it can be counted as, as bits, for its rows' samples
   */
  add(value, count, distinct = true) {
    this.#values += count;
    this.#addLength(this.#addCharacters(value, count), count);
    this.#addAffixes(value, count, distinct ? 1 : 0);
    return this.#addFormats(value.trim(), count, distinct);
  }

  /**
   * Whether a row's value can still be a sample of a format
   * @param {number} formats - What the value can be counted as, as add() returned it
   * @returns {boolean} True if something of it is still short of samples
   */
  wantsSample(formats) {
    return (formats & this.#open) !== 0;
  }

  /**
   * Take a row's value as a sample of each thing it can be counted as still short of them
   * @param {number} formats - What it can be counted as, as add() returned it
   * @param {string} trimmed - The value, trimmed
   */
  sample(formats, trimmed) {
    const place = this.#sampled++;
    for (let bits = formats & this.#open; bits !== 0; bits &= bits - 1) {
      const flag = bits & -bits;
      const samples = this.#samples[31 - Math.clz32(flag)];
      samples.push({ place, trimmed });
      if (samples.length >= SAMPLES) {
        this.#open &= ~flag;
      }
    }
  }

  /**
   * Whether any format is still short of samples
   * @returns {boolean} True if one is
   */
  get sampling() {
    return this.#open !== 0;
  }

  #addLength(len, count) {
    this.#minLength = Math.min(this.#minLength, len);
    this.#maxLength = Math.max(this.#maxLength, len);
    this.#lengthSum += len * count;
    this.#lengthFreq.set(len, (this.#lengthFreq.get(len) || 0) + count);
  }

  // From two characters to ten, and never the whole value: that is no part values share
  #addAffixes(value, count, distinct) {
    const { length } = value;
    const longest = Math.min(length - 1, LONGEST_AFFIX);
    for (let len = SHORTEST_AFFIX; len <= longest; len++) {
      if (!splitsPair(value, len)) {
        this.#prefixes.add(value.substring(0, len), count, distinct, length >= 2 * len ? distinct : 0);
      }
    }
    for (let len = SHORTEST_AFFIX; len <= longest; len++) {
      if (!splitsPair(value, length - len)) {
        this.#suffixes.add(value.substring(length - len), count, distinct, length >= 2 * len ? distinct : 0);
      }
    }
  }

  /**
   * Count a value's characters, and its case
   * @param {string} value - The value
   * @param {number} count - Rows holding it
   * @returns {number} Its characters, as Qlik's Len() counts them: by Unicode code point,
   *   where JavaScript's length counts an emoji twice
   */
  #addCharacters(value, count) {
    const table = classTable();
    const characters = this.#characters;
    let length = 0;
    let nonAscii = 0;
    let last = OTHER;
    let upper = false;
    let lower = false;
    // Title case: each word's first letter uppercase, the rest lowercase
    let title = true;
    let wordStarts = true;
    for (let i = 0; i < value.length; i++) {
      const unit = value.charCodeAt(i);
      let kind = table[unit];
      if (isHighSurrogate(unit) && i + 1 < value.length && splitsPair(value, i + 1)) {
        kind = classOf(value.substring(i, i + 2));
        i++;
      }
      if (kind === MARK) {
        kind = last;
      } else {
        last = kind;
        if (kind === SPACE) {
          wordStarts = true;
        } else {
          title &&= (kind === UPPER) === wordStarts;
          wordStarts = false;
          upper ||= kind === UPPER;
          lower ||= kind === LOWER;
        }
      }
      characters[kind] += count;
      nonAscii += unit > 127 ? 1 : 0;
      length++;
    }
    this.#nonAscii += nonAscii * count;
    if (value.length > 0) {
      this.#leadingWhitespace += table[value.charCodeAt(0)] === SPACE ? count : 0;
      this.#trailingWhitespace += table[value.charCodeAt(value.length - 1)] === SPACE ? count : 0;
    }

    // A value with no letters that have case is in none
    if (upper && lower) {
      this.#mixedCase += count;
      this.#titleCase += title ? count : 0;
    } else if (upper) {
      this.#uppercase += count;
    } else if (lower) {
      this.#lowercase += count;
    }
    return length;
  }

  #addFormats(trimmed, count, distinct) {
    // Dates are read as profiling reads them (temporal/dateDetection.mjs), by the form they are written in
    const dateForm = textDateForm(trimmed);
    if (dateForm !== null) {
      this.#dateString += count;
      this.#datePatterns.set(dateForm, (this.#datePatterns.get(dateForm) || 0) + count);
      return DATE_STRING;
    }
    if (EMAIL_FORM.test(trimmed)) {
      this.#email += count;
      return EMAIL;
    }
    if (isUrl(trimmed)) {
      this.#url += count;
      return URL;
    }
    return this.#numbers.add(trimmed, count, distinct);
  }

  /**
   * The first rows of what a format counts, in row order. The first five of several
   * groups together are among the first five of each
   * @param {number} flags - What the format counts, as bits
   * @returns {Array<string>} Up to five values
   */
  #samplesOf(flags) {
    return this.#samples
      .filter((_, bit) => (flags & (1 << bit)) !== 0)
      .flat()
      .sort((a, b) => a.place - b.place)
      .slice(0, SAMPLES)
      .map(({ trimmed }) => trimmed);
  }

  /**
   * The analysis, as calculateStringAnalysis() reports it
   * @param {number} nullCount - Rows without a value: null, missing or empty
   * @returns {Object} String analysis results
   */
  result(nullCount) {
    const n = this.#values;
    if (n === 0) {
      return {
        isString: false,
        error: "No non-null values available",
        nullCount,
      };
    }

    // The most common length is the first, in the order lengths first occur, of the most frequent
    let mostCommon = 0;
    let maxFreq = 0;
    for (const [len, freq] of this.#lengthFreq.entries()) {
      if (freq > maxFreq) {
        maxFreq = freq;
        mostCommon = len;
      }
    }
    const distribution = {};
    for (const [len, freq] of this.#lengthFreq.entries()) {
      distribution[len] = freq;
    }

    const totalChars = this.#characters.reduce((sum, count) => sum + count, 0);
    const ofChars = (count) => (totalChars > 0 ? percent1(count, totalChars) : 0);
    const alphabetic = this.#characters[LETTER] + this.#characters[LOWER] + this.#characters[UPPER];
    const numeric = this.#characters[DIGIT];
    const patterns = {
      prefixes: commonAffixes(this.#prefixes, "prefix", n),
      suffixes: commonAffixes(this.#suffixes, "suffix", n),
    };
    if (this.#prefixes.estimated || this.#suffixes.estimated) {
      // Too many distinct ones to count each: see PREFIXES_COUNTED
      patterns.estimated = true;
    }

    const numbers = this.#numbers.result();
    const rowsOf = (countries) => [...countries.values()].reduce((sum, rows) => sum + rows, 0);
    const format = (count, flags) => ({ count, percentage: percent1(count, n), samples: this.#samplesOf(flags) });
    const { unconfirmed } = numbers;

    return {
      isString: true,
      valueCount: n,
      nullCount,

      lengthStats: {
        min: this.#minLength,
        max: this.#maxLength,
        average: parseFloat((this.#lengthSum / n).toFixed(2)),
        mostCommon,
        mostCommonCount: maxFreq,
        distribution,
      },

      patterns,

      characterComposition: {
        alphanumericPercentage: ofChars(alphabetic + numeric),
        alphabeticPercentage: ofChars(alphabetic),
        numericPercentage: ofChars(numeric),
        specialCharPercentage: ofChars(this.#characters[OTHER]),
        whitespacePercentage: ofChars(this.#characters[SPACE]),
        leadingWhitespaceCount: this.#leadingWhitespace,
        trailingWhitespaceCount: this.#trailingWhitespace,
        nonAsciiCount: this.#nonAscii,
        nonAsciiPercentage: ofChars(this.#nonAscii),
      },

      caseAnalysis: {
        uppercaseCount: this.#uppercase,
        lowercaseCount: this.#lowercase,
        mixedCaseCount: this.#mixedCase,
        titleCaseCount: this.#titleCase,
        uppercasePercentage: percent1(this.#uppercase, n),
        lowercasePercentage: percent1(this.#lowercase, n),
        mixedCasePercentage: percent1(this.#mixedCase, n),
        titleCasePercentage: percent1(this.#titleCase, n),
      },

      formatDetection: {
        email: format(this.#email, EMAIL),
        phone: {
          ...format(rowsOf(numbers.phoneCountries), numbers.phoneGroups),
          countryBreakdown: Object.fromEntries(numbers.phoneCountries),
        },
        ssn: {
          ...format(rowsOf(numbers.idCountries), numbers.idGroups),
          countryBreakdown: Object.fromEntries(numbers.idCountries),
          checkDigits: numbers.checkDigits,
          unconfirmed: unconfirmed > 0 ? { count: unconfirmed, percentage: percent1(unconfirmed, n) } : null,
        },
        url: format(this.#url, URL),
        dateString: {
          ...format(this.#dateString, DATE_STRING),
          patternBreakdown: Object.fromEntries(this.#datePatterns),
        },
      },
    };
  }
}
