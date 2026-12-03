/**
 * QVD Temporal Analysis - Main Module
 * Provides specialized profiling for date and timestamp fields including
 * range analysis, temporal distribution, gap detection, and trend analysis
 *
 * This module orchestrates the various temporal analysis components.
 */

import { calculateDateRange } from "./temporal/dateRange.mjs";
import { calendarDays, inferCadence, unitOf } from "./temporal/cadence.mjs";
import { detectDateGaps } from "./temporal/gapDetection.mjs";
import { leaveOutFarDates } from "./temporal/outliers.mjs";
import { analyzeTimeSeries } from "./temporal/trendAnalysis.mjs";
import { summarizeRows } from "./fieldSummary.mjs";

/**
 * Whether a field of rows held in memory holds dates, as profiling decides a field's
 * kind: see Kinds in fieldSummary.mjs
 * @param {Array<Object>} data - Array of data rows
 * @param {string} fieldName - Field name to check
 * @returns {boolean} True if profiling gives it a temporal analysis
 */
export function isDateField(data, fieldName) {
  if (!data || data.length === 0) {
    return false;
  }
  return summarizeRows(data, fieldName).kinds.date;
}

/**
 * The temporal analysis of a date field, from its summary
 * @param {object} dates - The summary's dates: each distinct date's time and rows, their
 *   distribution, the valid, invalid and null rows, how they are written and whether
 *   they are timestamps: see FieldSummarizer.summary()
 * @returns {Object} Temporal analysis results
 */
export function temporalFrom(dates) {
  const { validCount, invalidCount, nullCount, totalRows, times, rows, distribution, format, timestamps } = dates;

  // A field is given its kind by its rows, nine in ten of them dates. Rows held in
  // memory may be analysed as dates whatever their kind, and need a date at least
  if (validCount === 0) {
    return {
      isDate: false,
      dateCount: validCount,
      invalidDateCount: invalidCount,
      nullCount,
    };
  }

  return {
    isDate: true,

    // Date range
    range: calculateDateRange(times, format, timestamps),

    // Temporal distribution, by year, month, day of week and quarter
    distribution,

    // The calendar unit the dates come in, the periods of it with no date, and the
    // trend of the rows per calendar period, the dates far from the rest left out
    ...cadenceAnalysis(times, rows, timestamps),

    // Data quality
    quality: {
      nullCount,
      invalidDateCount: invalidCount,
      validDateCount: validCount,
      totalRows,
      validPercentage: (validCount / totalRows) * 100,
    },
  };
}

/**
 * A field's cadence, gaps and trend, from its distinct dates (#169)
 * The dates far from the rest, such as 9999-12-31, are left out of them, and listed
 * @param {ArrayLike<number>} times - Each distinct date's wall clock, as milliseconds
 *   since 1970 in UTC, in ascending order
 * @param {ArrayLike<number>} rows - How many rows hold each
 * @param {boolean} timestamps - Whether they are timestamps rather than dates
 * @returns {{cadence: object, outliers: object|null, gaps: object|null, trends: object}} The
 *   cadence, the dates left out (null for none), the gaps in the cadence (null without
 *   one) and the trend
 */
export function cadenceAnalysis(times, rows, timestamps) {
  const { rest, outliers } = leaveOutFarDates(calendarDays(times, rows));
  const cadence = inferCadence(rest.days);
  const unit = unitOf(cadence);
  return {
    cadence,
    outliers,
    gaps: unit === null ? null : detectDateGaps(rest, unit),
    trends: analyzeTimeSeries(rest, unit, timestamps),
  };
}

/**
 * Calculate comprehensive temporal analysis for a date field
 * @param {Array<Object>} data - Array of data rows
 * @param {string} fieldName - Field name to analyze
 * @returns {Object} Temporal analysis results
 */
export function calculateTemporalAnalysis(data, fieldName) {
  if (!data || data.length === 0) {
    return {
      isDate: false,
      error: "No data available",
    };
  }
  const { dates } = summarizeRows(data, fieldName, { kinds: { numeric: false, date: true, string: false } });
  // Analysed as dates whatever its kind, a field is still one only when most of its
  // values with a date or not, 60% of them, are dates
  const { validCount, invalidCount, nullCount } = dates;
  if (validCount + invalidCount === 0 || validCount / (validCount + invalidCount) < 0.6) {
    return { isDate: false, dateCount: validCount, invalidDateCount: invalidCount, nullCount };
  }
  return temporalFrom(dates);
}

/**
 * A date of the temporal analysis, as its wall clock: a date is held in its UTC fields,
 * whatever the time zone (#158). The webview's script has its own copy
 * @param {string|number|Date|null} date - The date
 * @param {boolean} timestamps - Whether to show its time of day too
 * @returns {string} YYYY-MM-DD, or YYYY-MM-DD hh:mm:ss; N/A for none
 */
export function shownDate(date, timestamps) {
  if (date === null || date === undefined) {
    return "N/A";
  }
  const iso = new Date(date).toISOString();
  return timestamps ? iso.slice(0, 19).replace("T", " ") : iso.slice(0, 10);
}

/**
 * Format date for display
 * @param {Date} date - Date to format
 * @returns {string} Formatted date string
 */
export function formatDate(date) {
  if (!date || !(date instanceof Date) || isNaN(date.getTime())) {
    return "N/A";
  }
  return date.toISOString().split("T")[0];
}

/**
 * Format datetime for display
 * @param {Date} date - Date to format
 * @returns {string} Formatted datetime string
 */
export function formatDateTime(date) {
  if (!date || !(date instanceof Date) || isNaN(date.getTime())) {
    return "N/A";
  }
  return date.toISOString();
}
