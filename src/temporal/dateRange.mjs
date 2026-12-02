/**
 * Date Range Analysis
 * Calculates date ranges and spans
 */

/**
 * Calculate date range analysis
 * @param {Float64Array} times - Each distinct date's wall clock, as milliseconds since
 *   1970 in UTC, in ascending order
 * @param {object} format - How the dates are written, as the field's summary found it
 * @param {boolean} timestamps - Whether they are timestamps rather than dates
 * @returns {Object} Date range analysis results
 */
export function calculateDateRange(times, format, timestamps) {
  if (times.length === 0) {
    return {
      earliest: null,
      latest: null,
      spanDays: 0,
      spanDescription: 'No valid dates',
      format,
      timestamps,
    };
  }

  const earliest = new Date(times[0]);
  const latest = new Date(times[times.length - 1]);

  // Calculate span
  const spanMs = latest - earliest;
  const spanDays = Math.floor(spanMs / (1000 * 60 * 60 * 24));

  // Generate span description
  // Note: Uses approximations (7 days/week, 30 days/month, 365 days/year) for readability
  let spanDescription;
  if (spanDays === 0) {
    spanDescription = 'Single day';
  } else if (spanDays < 7) {
    spanDescription = `${spanDays} day${spanDays > 1 ? 's' : ''}`;
  } else if (spanDays < 31) {
    const weeks = Math.floor(spanDays / 7);
    const remainingDays = spanDays % 7;
    spanDescription = `${weeks} week${weeks > 1 ? 's' : ''}`;
    if (remainingDays > 0) {
      spanDescription += `, ${remainingDays} day${remainingDays > 1 ? 's' : ''}`;
    }
  } else if (spanDays < 365) {
    const months = Math.floor(spanDays / 30);
    spanDescription = `${months} month${months > 1 ? 's' : ''}`;
  } else {
    const years = Math.floor(spanDays / 365);
    const remainingMonths = Math.floor((spanDays % 365) / 30);
    spanDescription = `${years} year${years > 1 ? 's' : ''}${remainingMonths > 0 ? `, ${remainingMonths} month${remainingMonths > 1 ? 's' : ''}` : ''}`;
  }

  return {
    earliest,
    latest,
    spanDays,
    spanDescription,
    format,
    timestamps,
  };
}
