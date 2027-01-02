/**
 * Help text content for quality metrics
 * Each metric has explanatory text and a Wikipedia link for further reading
 */

import { QUALITY_LIMITS, QUALITY_SCORES } from "../qvdDataQuality.mjs";
import { html } from "./templates/escaping.mjs";

/**
 * What the quality score says and how it comes about, with the limits it is worked out from
 * @returns {string} The help on the score
 */
function qualityScoreHelp() {
  const { notNull, withValue, evenness } = QUALITY_LIMITS;
  const { good, fair } = QUALITY_SCORES;
  return [
    "How complete and how evenly spread the field's values are, from 0 to 100. Use it to find the fields to look at first.",
    [
      "Three things lower it, and the worst one decides:",
      "• Nulls",
      "• Empty text, which counts less than nulls",
      `• A few values that make up nearly all rows: an Evenness Score below ${evenness.good}%. The field is then Fair at best. The same value in every row is fine.`,
    ].join("\n"),
    [
      `• Good (${good}-100): at least ${notNull.good}% of the rows are not null, and at least ${withValue.good}% have a value, neither null nor empty.`,
      `• Fair (${fair}-${good - 1}): at least ${notNull.fair}% are not null, and at least ${withValue.fair}% have a value.`,
      `• Poor (0-${fair - 1}): fewer than that.`,
    ].join("\n"),
    "A low score can be fine: a field meant to be mostly empty, such as an end date or a comment, gets one too.",
  ].join("\n\n");
}

export const metricHelpContent = {
  nonNullPercentage: {
    text: "Percentage of values that are not null or undefined. High percentages indicate better data completeness.",
    link: "https://en.wikipedia.org/wiki/Data_quality#Completeness",
  },
  fillRate: {
    text: "Percentage of values that are populated (excluding empty strings). Differs from non-null % as it counts empty strings as missing.",
    link: "https://en.wikipedia.org/wiki/Data_quality#Completeness",
  },
  missingValues: {
    text: "Count and percentage of null or undefined values in the field.",
    link: "https://en.wikipedia.org/wiki/Missing_data",
  },
  emptyStrings: {
    text: "Count and percentage of empty string values. These are non-null but contain no data.",
    link: "https://en.wikipedia.org/wiki/Empty_string",
  },
  cardinalityRatio: {
    text: "Ratio of unique values to total rows (0-100%).\n\nHigh ratios (>80%) indicate many unique values with few duplicates.\n\nLow ratios (<5%) indicate few unique values with many duplicates.",
    link: "https://en.wikipedia.org/wiki/Cardinality_(data_modeling)",
  },
  classification: {
    text: "Automatic classification based on cardinality ratio:\n\n- High Cardinality (>80%) for identifiers/keys\n- Medium Cardinality (5-80%) for filters\n- Low Cardinality (<5%) for dimensions.",
    link: "https://en.wikipedia.org/wiki/Cardinality_(data_modeling)",
  },
  uniqueValues: {
    text: "Percentage of values that appear only once in the field. High uniqueness indicates potential key fields.",
    link: "https://en.wikipedia.org/wiki/Unique_key",
  },
  duplicateCount: {
    text: "Total number of duplicate value occurrences in the field. Helps identify data redundancy.",
    link: "https://en.wikipedia.org/wiki/Data_redundancy",
  },
  duplicatedDistinctValues: {
    text: "Number of distinct values that appear more than once. Indicates variety in duplicated data.",
    link: "https://en.wikipedia.org/wiki/Data_redundancy",
  },
  evennessScore: {
    text: "Measure of distribution evenness using Pielou's evenness index (0-100%). Higher scores indicate more uniform distribution. A field with one value in every row has no spread to measure: it shows 0% and is called Constant.",
    link: "https://en.wikipedia.org/wiki/Species_evenness",
  },
  distributionType: {
    text: "Classification of distribution pattern from Very Even to Highly Skewed based on evenness score. A field with one value in every row is Constant (one value) instead: it has no spread to classify.",
    link: "https://en.wikipedia.org/wiki/Skewness",
  },
  shannonEntropy: {
    text: "Shannon entropy measures information diversity. Higher values indicate more diverse value distributions.",
    link: "https://en.wikipedia.org/wiki/Entropy_(information_theory)",
  },
  totalRowsProfiling: {
    text: "Rows this profiling analyzed: all of the QVD file's rows.\n\nProfiling reads only the fields you select, a chunk of rows at a time. On a very large QVD it can take a while. A field with a great many distinct values can need more memory than there is, and a message then says so.",
    link: "https://en.wikipedia.org/wiki/Data_profiling",
  },
  truncatedDistribution: {
    text: "All of the file's rows are analyzed, but the distribution display is limited to the most frequent unique values for performance. For example, if you have 98,543 rows with 5,234 unique values, all 98,543 rows are analyzed, but only the top 1,000 most frequent unique values are displayed in the distribution table.",
    link: "https://en.wikipedia.org/wiki/Data_profiling",
  },
  dataQualityAssessment: {
    text: qualityScoreHelp(),
    link: "https://en.wikipedia.org/wiki/Data_quality",
  },

  // Temporal Analysis Metrics
  temporalEarliest: {
    text: "The oldest date found in the field, as its wall clock, whatever your time zone. A field of timestamps shows the time of day too.",
    link: "https://en.wikipedia.org/wiki/Time_series",
  },
  temporalLatest: {
    text: "The most recent date found in the field, as its wall clock, whatever your time zone. A field of timestamps shows the time of day too.",
    link: "https://en.wikipedia.org/wiki/Time_series",
  },
  temporalTimeSpan: {
    text: "The time from the earliest date to the latest, in calendar months and years (e.g., '2 years, 3 months'), or under a month in weeks and days. Dates span to the end of the last one, so 1 January to 31 December is a year; timestamps span the time from the first to the last, and on two days less than a day apart read in hours.",
    link: "https://en.wikipedia.org/wiki/Time_series",
  },
  temporalFormat: {
    text: "How the field's dates are stored. A Qlik date or timestamp is a number the QVD says is a date, shown as Qlik shows it. Text dates are read as YYYY-MM-DD, D.M.YYYY, or D/M/YYYY or M/D/YYYY, with or without a time; a day or month above 12 tells which order slashes are in.",
    link: "https://en.wikipedia.org/wiki/ISO_8601",
  },
  temporalCadence: {
    text: "The calendar unit the dates come in: daily, the days of the week the field uses (such as Monday to Friday), weekly, monthly, quarterly or yearly. It is the coarsest unit in which nine in ten of the field's days are alone in their period, and at least half the steps between them are one period. Gaps are counted in it. With fewer than four distinct days, or no such unit, the field has none.",
    link: "https://en.wikipedia.org/wiki/Time_series",
  },
  temporalOutliers: {
    text: "Dates at either end far from the rest, such as 9999-12-31 for a record still valid or 1899-12-30 for a date stored as zero: the step to the rest is more than a year, and more than twice the rest's whole span. They are left out of the cadence, gaps and trend, but not out of the range or the distributions.",
    link: "https://en.wikipedia.org/wiki/Outlier",
  },
  temporalHasGaps: {
    text: "Whether any period of the field's cadence, between the first date's and the last date's, has no date: a month for monthly dates, a weekday for weekday dates. A field with no cadence gets no gap figures.",
    link: "https://en.wikipedia.org/wiki/Missing_data",
  },
  temporalGapCount: {
    text: "Number of runs of periods with no date, in the field's cadence. Two missing months in a row are one gap.",
    link: "https://en.wikipedia.org/wiki/Missing_data",
  },
  temporalCoverage: {
    text: "The periods of the field's cadence that hold a date, out of those from the first date's period to the last date's. 100% means none is missing.",
    link: "https://en.wikipedia.org/wiki/Data_quality#Completeness",
  },
  temporalLargestGap: {
    text: "The run of periods with no date that misses the most of them, in the field's cadence, such as '2 missing months'. Helps identify major data collection issues or business closure periods.",
    link: "https://en.wikipedia.org/wiki/Missing_data",
  },
  temporalTrendType: {
    text: "Classification of the overall pattern in your time series data:\n\n- Strong/Moderate Growth: Increasing over time\n- Constant: Stable over time\n- Strong/Moderate Decline: Decreasing over time\n\nBased on linear regression of the rows per calendar period (day, week or month, never finer than the cadence), empty periods counted as none, and a first or last period the dates may not fill left out. 'Insufficient data' means fewer than four distinct days, fewer than three complete periods, or no rows in any complete period.",
    link: "https://en.wikipedia.org/wiki/Trend_analysis",
  },
  temporalTrendDescription: {
    text: "Human-readable explanation of the detected trend pattern. Helps understand if your data is growing, declining, or remaining stable over time.",
    link: "https://en.wikipedia.org/wiki/Trend_analysis",
  },
  temporalYearlyDistribution: {
    text: "Count of records per year. Helps identify yearly patterns, growth trends, and data collection consistency across years.",
    link: "https://en.wikipedia.org/wiki/Time_series",
  },
  temporalMonthlyDistribution: {
    text: "Count of records per month (January through December). Useful for identifying seasonal patterns and monthly trends in your data.",
    link: "https://en.wikipedia.org/wiki/Seasonality",
  },
  temporalDayOfWeekDistribution: {
    text: "Count of records per day of week (Sunday through Saturday). Helps identify business patterns, such as weekday vs. weekend activity.",
    link: "https://en.wikipedia.org/wiki/Time_series",
  },
  temporalQuarterlyDistribution: {
    text: "Count of records per quarter (Q1-Q4 by year). Useful for business analysis and identifying quarterly patterns.",
    link: "https://en.wikipedia.org/wiki/Fiscal_quarter",
  },
  temporalValidDates: {
    text: "Number of rows whose value is a date: a Qlik date, or text in one of the date forms profiling reads. A field gets a temporal analysis when nine in ten of its rows with a value are dates.",
    link: "https://en.wikipedia.org/wiki/Data_quality",
  },
  temporalInvalidDates: {
    text: "Number of rows whose value isn't a date: other text, a number, or a date that doesn't exist, such as 31.02.2023. High counts may indicate formatting issues or data quality problems.",
    link: "https://en.wikipedia.org/wiki/Data_quality",
  },
  temporalValidPercentage: {
    text: "Percentage of total values that are valid dates. Higher percentages indicate better data quality. Values below 80% may need investigation.",
    link: "https://en.wikipedia.org/wiki/Data_quality",
  },

  // String Analysis Metrics
  stringMinLength: {
    text: "The shortest string length found in the field. Useful for validating minimum data requirements or detecting empty values that weren't caught as nulls.",
    link: "https://en.wikipedia.org/wiki/String_(computer_science)",
  },
  stringMaxLength: {
    text: "The longest string length found in the field. Important for database schema design and identifying potential truncation issues or outliers.",
    link: "https://en.wikipedia.org/wiki/String_(computer_science)",
  },
  stringAvgLength: {
    text: "The average (mean) length of all strings in the field. Helps understand typical string size and detect unusual patterns.",
    link: "https://en.wikipedia.org/wiki/Average",
  },
  stringMostCommonLength: {
    text: "The string length that appears most frequently, with its occurrence count. Indicates the most typical string size in your data.",
    link: "https://en.wikipedia.org/wiki/Mode_(statistics)",
  },
  stringCommonPrefixes: {
    text: "The longest starts, of 2 to 10 characters, that different values share, and the rows that have them. A shorter one is listed too when its rows are split between longer ones. At least 1 row in 50 has each, and it is at most half the length of most of its values.\n\nExample: 'PROD-' prefix might indicate production items.",
    link: "https://en.wikipedia.org/wiki/Substring",
  },
  stringCommonSuffixes: {
    text: "The longest endings, of 2 to 10 characters, that different values share, and the rows that have them. A shorter one is listed too when its rows are split between longer ones. At least 1 row in 50 has each, and it is at most half the length of most of its values.\n\nExample: '.com' suffix indicates website domains.",
    link: "https://en.wikipedia.org/wiki/Substring",
  },
  stringAlphanumeric: {
    text: "Percentage of all characters in the field that are letters or digits, in any script. High percentages indicate clean, standardized data without special characters.",
    link: "https://en.wikipedia.org/wiki/Alphanumeric",
  },
  stringAlphabetic: {
    text: "Percentage of all characters in the field that are letters, in any script: å, é and 東 as well as A-Z. Useful for validating name fields or text-only data.",
    link: "https://en.wikipedia.org/wiki/Alphabetic",
  },
  stringNumeric: {
    text: "Percentage of all characters in the field that are digits. High values may indicate numeric data stored as text, which could be converted for better analysis.",
    link: "https://en.wikipedia.org/wiki/Numerical_digit",
  },
  stringSpecialChars: {
    text: "Percentage of all characters in the field that are neither letters, digits nor whitespace: punctuation, symbols and emoji. High values may indicate formatting codes, HTML, or data quality issues.",
    link: "https://en.wikipedia.org/wiki/Special_characters",
  },
  stringWhitespace: {
    text: "Percentage of all characters in the field that are whitespace (spaces, tabs, newlines). Helps identify multi-word fields or potential formatting issues.",
    link: "https://en.wikipedia.org/wiki/Whitespace_character",
  },
  stringNonAscii: {
    text: "Percentage of all characters in the field that are outside ASCII: accented letters, other scripts, emoji. They are counted as letters, digits or special characters too. Important for internationalization and encoding considerations.",
    link: "https://en.wikipedia.org/wiki/ASCII",
  },
  stringLeadingWhitespace: {
    text: "Count of strings that start with whitespace. Often indicates data quality issues or inconsistent data entry that may affect sorting and matching.",
    link: "https://en.wikipedia.org/wiki/Whitespace_character",
  },
  stringTrailingWhitespace: {
    text: "Count of strings that end with whitespace. Can cause issues with string comparisons and indicates potential data cleaning needs.",
    link: "https://en.wikipedia.org/wiki/Whitespace_character",
  },
  stringUppercase: {
    text: "Count and percentage of strings in all uppercase letters. Helps identify data entry conventions or potential standardization opportunities.",
    link: "https://en.wikipedia.org/wiki/Letter_case",
  },
  stringLowercase: {
    text: "Count and percentage of strings in all lowercase letters. Can indicate data entry style or suggest need for title case conversion.",
    link: "https://en.wikipedia.org/wiki/Letter_case",
  },
  stringMixedCase: {
    text: "Count and percentage of strings with mixed uppercase and lowercase letters. Most natural for names and descriptive text.",
    link: "https://en.wikipedia.org/wiki/Letter_case",
  },
  stringTitleCase: {
    text: "Count and percentage of strings in title case (first letter of each word capitalized). Common for proper names, titles, and formatted text.",
    link: "https://en.wikipedia.org/wiki/Title_case",
  },
  stringEmailFormat: {
    text: "Count and percentage of strings matching email address patterns. Helps validate email fields and identify potential PII (Personally Identifiable Information).",
    link: "https://en.wikipedia.org/wiki/Email_address",
  },
  stringPhoneFormat: {
    text: "Count and percentage of rows that are phone numbers: with a country code (+46 70 174 06 05), or as a country writes its own (070-174 06 05, 555-123-4567). Digits alone count only when nine in ten of the field's look like phone numbers. Important for contact data validation and PII identification.",
    link: "https://en.wikipedia.org/wiki/Telephone_number",
  },
  stringSsnFormat: {
    text: "Count and percentage of rows that are personal ID numbers of the Nordic countries, the US, UK, Germany, France, the Netherlands or Belgium. A date in one must exist. Digits alone count only when nine in ten of the field's values of that length are valid. Critical for identifying sensitive PII that may need protection.",
    link: "https://en.wikipedia.org/wiki/Social_Security_number",
  },
  stringPhoneCountries: {
    text: "Rows of phone numbers by country, from the country code or the way the number is written. National is a number that starts with 0 and has no country code, as several countries write them the same way. Other is a country code of another country.",
    link: "https://en.wikipedia.org/wiki/List_of_country_calling_codes",
  },
  stringIdCountries: {
    text: "Rows of ID numbers by country. Swedish and Danish numbers have the same form, and are told apart by their dates, their check digits and the rest of the field. SE or DK means that none of those tell.",
    link: "https://en.wikipedia.org/wiki/National_identification_number",
  },
  stringIdCheckDigits: {
    text: "Rows of ID numbers whose check digit is valid, and those whose isn't, for the kinds that have one. A few that aren't may be typing errors, and some genuine Danish and new Icelandic numbers don't follow the check. Many suggest made-up numbers.",
    link: "https://en.wikipedia.org/wiki/Check_digit",
  },
  stringUnconfirmedIds: {
    text: "Rows that look like ID numbers, with a date that exists, but aren't counted as such: the field has at least 10 of the form, and fewer than half of them have a valid check digit. Often order numbers that start with a date. Made-up ID numbers in test data look the same.",
    link: "https://en.wikipedia.org/wiki/Check_digit",
  },
  stringUrlFormat: {
    text: "Count and percentage of rows that are URLs: they start with http://, https:// or www., or are a site's name with a common ending, such as example.com. A name that ends like a site's, such as art.no, counts too. Useful for identifying web links and validating URL fields.",
    link: "https://en.wikipedia.org/wiki/URL",
  },
  stringDateFormat: {
    text: "Count and percentage of strings that appear to contain dates in text format. May indicate dates stored as strings that could be converted to proper date types.",
    link: "https://en.wikipedia.org/wiki/ISO_8601",
  },
};

/**
 * Create help icon HTML with tooltip: the one place both webviews' help icons are
 * written, the editor page's through helpIconsHtml()
 * @param {string} metricKey - The metric key to look up help content
 * @returns {import('./client/html.js').HtmlMarkup} The help icon and its tooltip,
 *   or nothing for a metric without help
 */
export function createHelpIconHtml(metricKey) {
  const help = metricHelpContent[metricKey];
  if (!help) return html``;

  return html`<span class="quality-metric-help">?
      <span class="quality-metric-tooltip">
          ${help.text}
          <br/><br/>
          <a href="${help.link}" target="_blank" rel="noopener noreferrer">Learn more →</a>
      </span>
  </span>`;
}

/**
 * Every metric's help icon, for a page's script to show
 * @returns {Object<string, string>} Each icon's HTML, by metric key
 */
export function helpIconsHtml() {
  return Object.fromEntries(
    Object.keys(metricHelpContent).map((key) => [key, String(createHelpIconHtml(key))])
  );
}
