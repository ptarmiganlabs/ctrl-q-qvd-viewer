/**
 * Trend Analysis
 * Fits a straight line to a field's rows per calendar period (#169)
 */

import { DAY_MS, FEWEST_DAYS, UNITS } from "./cadence.mjs";

// The fewest complete periods a trend is fitted to
const FEWEST_PERIODS = 3;

/**
 * The calendar unit a field's rows are counted in for a trend: by day over a month or
 * less, by week over a year or less, by month beyond; never finer than the cadence
 * @param {number} spanDays - Days from the first date's day to the last date's
 * @param {import("./cadence.mjs").CalendarUnit|null} cadenceUnit - The field's cadence, null for none
 * @returns {import("./cadence.mjs").CalendarUnit} The unit
 */
export function trendUnit(spanDays, cadenceUnit) {
  const bySpan = spanDays <= 31 ? UNITS.day : spanDays <= 365 ? UNITS.week : UNITS.month;
  return cadenceUnit !== null && cadenceUnit.rank < bySpan.rank ? cadenceUnit : bySpan;
}

/**
 * Analyze time series trends
 * The rows are counted per period of the trend's unit, every period from the first
 * date's to the last date's, an empty one as none. A first or last period the dates
 * may not fill is left out: one where a step of the cadence (a day for no cadence)
 * before the first date, or after the last, is still in that period. Counted by day,
 * the first and last days of timestamps with a time of day are left out too: an
 * extract of them most often starts and ends at some time of day, not at midnight.
 * Timestamps all at midnight have whole days, as dates do.
 * @param {{days: Array<number>, rows: Array<number>, first: Array<number>, last: Array<number>}} calendar -
 *   The field's distinct calendar days, in ascending order, each one's rows, and the
 *   time of its first and last date: see calendarDays()
 * @param {import("./cadence.mjs").CalendarUnit|null} cadenceUnit - The field's cadence, null for none
 * @param {boolean} [timestamps] - Whether the dates are timestamps
 * @returns {Object} Trend analysis results
 */
export function analyzeTimeSeries({ days, rows, first, last }, cadenceUnit, timestamps = false) {
  const insufficient = {
    hasTrend: false,
    trendType: "insufficient_data",
    description: "Insufficient data for trend analysis",
  };
  if (days.length < FEWEST_DAYS) {
    return insufficient;
  }

  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const unit = trendUnit(lastDay - firstDay, cadenceUnit);
  const groupUnit = unit.name;
  const firstPeriod = unit.period(firstDay);
  const lastPeriod = unit.period(lastDay);
  const counts = new Float64Array(lastPeriod - firstPeriod + 1);
  for (let i = 0; i < days.length; i++) {
    counts[unit.period(days[i]) - firstPeriod] += rows[i];
  }

  const step = cadenceUnit ?? UNITS.day;
  const timed = timestamps && first.some((time, i) => time % DAY_MS !== 0 || last[i] % DAY_MS !== 0);
  const byDay = timed && (unit.name === "day" || unit.name === "weekday");
  const partialFirst = byDay || unit.period(step.step(firstDay, -1)) === firstPeriod;
  const partialLast = byDay || unit.period(step.step(lastDay, 1)) === lastPeriod;
  const periodRows = counts.subarray(partialFirst ? 1 : 0, counts.length - (partialLast ? 1 : 0));
  const n = periodRows.length;
  const meanY = periodRows.reduce((sum, y) => sum + y, 0) / n;
  if (n < FEWEST_PERIODS || !(meanY > 0)) {
    return { ...insufficient, groupUnit, periodCount: Math.max(n, 0), partialFirst, partialLast };
  }

  // The slope by least squares, the periods numbered from 0
  const meanX = (n - 1) / 2;
  let numerator = 0;
  let denominator = 0;
  for (let x = 0; x < n; x++) {
    numerator += (x - meanX) * (periodRows[x] - meanY);
    denominator += (x - meanX) ** 2;
  }
  const slope = numerator / denominator;

  // Determine trend type based on slope
  let trendType;
  let description;
  const relativeSlope = Math.abs(slope) / meanY;

  if (relativeSlope < 0.05) {
    trendType = "constant";
    description = "Relatively constant over time";
  } else if (slope > 0) {
    if (relativeSlope > 0.2) {
      trendType = "strong_growth";
      description = "Strong growth trend detected";
    } else {
      trendType = "moderate_growth";
      description = "Moderate growth trend detected";
    }
  } else {
    if (relativeSlope > 0.2) {
      trendType = "strong_decline";
      description = "Strong decline trend detected";
    } else {
      trendType = "moderate_decline";
      description = "Moderate decline trend detected";
    }
  }

  return {
    hasTrend: trendType !== "constant",
    trendType,
    description,
    slope,
    groupUnit,
    periodCount: n,
    partialFirst,
    partialLast,
  };
}
