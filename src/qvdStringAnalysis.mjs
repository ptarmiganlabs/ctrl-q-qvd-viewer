/**
 * QVD String/Text Field Analysis
 * Computes comprehensive text analysis for string fields
 *
 * What is counted, a distinct value at a time, is in stringFeatures.mjs.
 */

import { summarizeRows } from "./fieldSummary.mjs";

/**
 * Whether a field of rows held in memory is text, as profiling decides a field's kind:
 * see Kinds in fieldSummary.mjs
 * @param {Array<Object>} data - Array of data rows
 * @param {string} fieldName - Field name to check
 * @returns {boolean} True if profiling gives it a string analysis
 */
export function isStringField(data, fieldName) {
  if (!data || data.length === 0) {
    return false;
  }
  return summarizeRows(data, fieldName).kinds.string;
}

/**
 * Calculate comprehensive string analysis for a field
 * @param {Array<Object>} data - Array of data rows
 * @param {string} fieldName - Field name to analyze
 * @returns {Object} String analysis results
 */
export function calculateStringAnalysis(data, fieldName) {
  if (!data || data.length === 0) {
    return {
      isString: false,
      error: "No data available",
    };
  }
  return summarizeRows(data, fieldName, { kinds: { numeric: false, date: false, string: true } }).strings;
}
