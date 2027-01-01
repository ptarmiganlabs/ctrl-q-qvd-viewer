/**
 * How a date of the temporal analysis is written, for the extension and the QVD editor's
 * page alike. The extension imports this file, by way of src/qvdTemporalAnalysis.mjs, and
 * the page inlines it.
 */

/* exported shownDate */

/**
 * A date of the temporal analysis, as its wall clock: a date is held in its UTC fields,
 * whatever the time zone (#158)
 * @param {string|number|Date|null} date - The date
 * @param {boolean} timestamps - Whether to show its time of day too
 * @returns {string} YYYY-MM-DD, or YYYY-MM-DD hh:mm:ss; N/A for none
 */
function shownDate(date, timestamps) {
  if (date === null || date === undefined) {
    return "N/A";
  }
  const iso = new Date(date).toISOString();
  return timestamps ? iso.slice(0, 19).replace("T", " ") : iso.slice(0, 10);
}

if (typeof module !== "undefined") {
  module.exports = { shownDate };
}
