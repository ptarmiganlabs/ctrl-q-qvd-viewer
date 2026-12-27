/**
 * QVD Data Profiler
 * Computes value distribution statistics for QVD fields
 *
 * A field is profiled from its summary (fieldSummary.mjs): its rows read a chunk
 * at a time, a few numbers kept per distinct value. A QVD is read only for the
 * fields profiled, one after another, through its columns, so profiling needs
 * memory for the largest of those fields' distinct values, not for its rows.
 */

import { realpath } from "fs/promises";
import { dirname } from "path";
import { statisticsFrom } from "./qvdStatistics.mjs";
import { qualityMetricsFrom } from "./qvdDataQuality.mjs";
import { temporalFrom } from "./qvdTemporalAnalysis.mjs";
import {
  BASE_HEAP_BYTES,
  BYTES_PER_DISTINCT_VALUE,
  HEAP_BYTES,
  HEAP_BYTES_PER_DISTINCT_VALUE,
  HEAP_BYTES_PER_SYMBOL_BYTE,
  summarizeAsync,
  summarizeRows,
} from "./fieldSummary.mjs";
import { chunkRowsFor, openColumnScanner, shownValue } from "./columnScan.mjs";
import { budgetFor, fileVersion, headerOf } from "./qvdReader.mjs";
import { describeViewRefusal, memoryLeftOutsideHeap, tryBookHeap } from "./memoryGuard.mjs";
import { inlineField, inlineLine, oneLine, VERBATIM_BACK, VERBATIM_ON } from "./exporters/qlikInlineExporter.mjs";

/**
 * New values a profiling chunk decodes at most. qvdjs decodes a chunk's values in
 * one go, which took about a second for 250,000 duals; a fifth of that keeps each
 * chunk's wait short, for a third more time over the field.
 */
export const PROFILE_FRESH_VALUES = 50000;

/**
 * What a field of dates written with slashes is told, when no value says whether the day
 * or the month comes first (#158): profiling doesn't guess
 */
export const UNDECIDED_DATE_ORDER_NOTE =
  "These values look like dates written D/M/YYYY or M/D/YYYY, but no day or month is above 12, " +
  "so which comes first can't be told. They are profiled as text.";

/**
 * A field's profiling results, from its summary
 * @param {string} fieldName - The field
 * @param {import('./fieldSummary.mjs').FieldSummary} summary - Its summary
 * @param {number} maxUniqueValues - Values the distribution shows at most
 * @returns {Object} The field's results, as profileFields() gives them
 */
function fieldResultOf(fieldName, summary, maxUniqueValues) {
  const { totalRows, uniqueValues, kinds } = summary;

  // The most frequent values first, values as frequent in the order they first occur
  const sortedValues = summary.top.map(({ value, count }) => ({
    value,
    count,
    percentage: ((count / totalRows) * 100).toFixed(2),
  }));

  // Add null count if present, empty strings included. It is no value, so it is marked
  // as such, apart from a value that reads "(NULL/Empty)" (#250)
  const nullOrEmptyCount = summary.nullCount + summary.emptyStringCount;
  if (nullOrEmptyCount > 0) {
    sortedValues.push({
      value: "(NULL/Empty)",
      count: nullOrEmptyCount,
      percentage: ((nullOrEmptyCount / totalRows) * 100).toFixed(2),
      nullOrEmpty: true,
    });
  }

  return {
    fieldName,
    totalRows,
    uniqueValues,
    nullCount: nullOrEmptyCount,
    distributions: sortedValues,
    // The distribution shows the most frequent values only
    truncated: uniqueValues > maxUniqueValues,
    truncatedAt: maxUniqueValues,
    isNumeric: kinds.numeric,
    statistics: kinds.numeric ? statisticsFrom(summary.numbers) : null,
    isDate: kinds.date,
    temporalAnalysis: kinds.date ? temporalFrom(summary.dates) : null,
    isString: kinds.string,
    stringAnalysis: kinds.string ? summary.strings : null,
    typeNote: summary.undecidedDateOrder ? UNDECIDED_DATE_ORDER_NOTE : null,
    qualityMetrics: qualityMetricsFrom(summary),
  };
}

/**
 * Compute value frequency distribution for specified fields
 * @param {Array<Object>} data - Array of data rows
 * @param {Array<string>} fieldNames - Field names to profile
 * @param {number} maxUniqueValues - Values the distribution shows at most (default: 1000)
 * @returns {Object} Profiling results with frequency distributions
 */
export function profileFields(data, fieldNames, maxUniqueValues = 1000) {
  if (!data || data.length === 0) {
    return {
      error: "No data available for profiling",
      fields: [],
    };
  }

  const fields = fieldNames.map((fieldName) =>
    fieldResultOf(fieldName, summarizeRows(data, fieldName, { maxUniqueValues }), maxUniqueValues)
  );
  return {
    error: null,
    fields,
  };
}

/**
 * What profiling one field needs at most. In the heap: what a scan's open file holds
 * of its values, and what profiling holds whatever the field, up to HEAP_BYTES, which
 * a scan's open file stays within. Outside it, in typed arrays: a few numbers per
 * distinct value, about 4.4 GB for 50 million.
 * @param {{symbols: number, bytes: number}} field - The field, as the header has it
 * @returns {{heapBytes: number, outsideBytes: number}} Bytes
 */
function fieldMemory(field) {
  return {
    heapBytes: Math.min(
      HEAP_BYTES,
      BASE_HEAP_BYTES + field.symbols * HEAP_BYTES_PER_DISTINCT_VALUE + field.bytes * HEAP_BYTES_PER_SYMBOL_BYTE
    ),
    outsideBytes: field.symbols * BYTES_PER_DISTINCT_VALUE,
  };
}

/**
 * What profiling fields of a QVD needs at most: fields are profiled one at a time, so
 * the most any one of them needs, and which field that is
 * @param {import('./qvdReader.mjs').Header} header - The file's header
 * @param {Array<string>} fieldNames - The fields to profile
 * @returns {{heapBytes: number, outsideBytes: number, heapField: object|null, outsideField: object|null}}
 *   Bytes, and the field needing the most of each: null for none the file has
 */
export function profileMemory(header, fieldNames) {
  const needs = { heapBytes: fieldMemory({ symbols: 0, bytes: 0 }).heapBytes, outsideBytes: 0, heapField: null, outsideField: null };
  for (const field of header.fields) {
    if (!fieldNames.includes(field.name)) {
      continue;
    }
    const { heapBytes, outsideBytes } = fieldMemory(field);
    if (!needs.heapField || heapBytes > needs.heapBytes) {
      needs.heapBytes = heapBytes;
      needs.heapField = field;
    }
    if (!needs.outsideField || outsideBytes > needs.outsideBytes) {
      needs.outsideBytes = outsideBytes;
      needs.outsideField = field;
    }
  }
  return needs;
}

/**
 * The refusal of a profile that doesn't fit in the memory left
 * @param {object|null} field - The field that needs the memory, as the header has it;
 *   null for none
 * @param {number} neededBytes - Memory it needs
 * @param {number} leftBytes - Memory left
 * @param {{onComputer?: boolean}} [options] - onComputer: whether it is the computer's
 *   memory, outside the heap, that is short
 * @returns {Error} The error, with the message to show as profileMessage
 */
function profileRefusal(field, neededBytes, leftBytes, { onComputer = false } = {}) {
  const what = field
    ? `Profiling ${field.name}, a field of ${field.symbols.toLocaleString()} distinct values,`
    : "Profiling";
  const message = describeViewRefusal({ what, neededBytes, leftBytes }, { onComputer });
  return Object.assign(new Error(message), {
    name: "QvdValidationError",
    context: { reason: "memory" },
    pricing: { forCaller: true, neededBytes, leftBytes },
    profileMessage: message,
  });
}

/**
 * The error for a file that changed on disk while its fields were read: rows of
 * both versions would give numbers of neither
 * @returns {Error} The error, with the message to show as profileMessage
 */
function changedWhileProfiled() {
  const message =
    "The file changed on disk while it was profiled, so its results would mix two versions of it. Profile it again.";
  return Object.assign(new Error(message), {
    name: "QvdValidationError",
    context: { reason: "changed" },
    profileMessage: message,
  });
}


/**
 * Profile fields of a QVD, reading only those fields, a chunk of rows at a time
 * @param {string} filePath - The QVD file
 * @param {Array<string>} fieldNames - Field names to profile
 * @param {object} [options]
 * @param {number} [options.maxUniqueValues] - Values the distribution shows at most (default: 1000)
 * @param {AbortSignal} [options.signal] - Gives profiling up between chunks
 * @param {function({field: string, fieldIndex: number, fields: number, pass: number, passes: number, rows: number, totalRows: number}): void} [options.onProgress] -
 *   Told how far it has got: the field, the pass over its rows and the most passes it
 *   may take, and the rows read in it
 * @param {number} [options.heldBytes] - What a scan's open file may hold, for tests
 * @param {number} [options.chunkRows] - Rows a chunk holds, for tests
 * @returns {Promise<Object>} Profiling results, as profileFields() gives them
 * @throws {Error} What reading the file throws; an AbortError when given up; and,
 *   when the memory left is too little or the file changes while it is read, an
 *   error whose profileMessage says so
 */
export async function profileFile(filePath, fieldNames, { maxUniqueValues = 1000, signal, onProgress, heldBytes, chunkRows } = {}) {
  // As QvdReader.read() does: qvdjs resolves links before it checks the file is in
  // the directory it may read, so that directory is the real path's
  const realFilePath = await realpath(filePath).catch(() => filePath);
  const allowedDir = dirname(realFilePath);
  const header = await headerOf(filePath, realFilePath, allowedDir, signal);
  const totalRows = header.rowCount;
  if (totalRows === 0) {
    return {
      error: "No data available for profiling",
      fields: [],
    };
  }

  const budget = await budgetFor(filePath, allowedDir, header, signal);
  const { heapBytes, outsideBytes, heapField, outsideField } = profileMemory(header, fieldNames);
  const outsideLeft = memoryLeftOutsideHeap();
  if (outsideBytes > outsideLeft) {
    throw profileRefusal(outsideField, outsideBytes, outsideLeft, { onComputer: true });
  }
  const booked = tryBookHeap(heapBytes, budget ?? undefined);
  if (!("release" in booked)) {
    throw profileRefusal(heapField, heapBytes, booked.leftBytes);
  }

  const scanner = openColumnScanner({ filePath, allowedDir, heldBytes });
  // A file rewritten between passes, as a reload storing it again would, gives rows of both
  const unchanged = async () => {
    if (header.key && (await fileVersion(realFilePath)) !== header.key) {
      throw changedWhileProfiled();
    }
  };
  try {
    const fields = [];
    for (const [fieldIndex, fieldName] of fieldNames.entries()) {
      const field = header.fields.find((candidate) => candidate.name === fieldName);
      const options = { maxUniqueValues, totalRows };
      const progress = (pass, passes, rows) =>
        onProgress?.({ field: fieldName, fieldIndex, fields: fieldNames.length, pass, passes, rows, totalRows });
      let summary;
      if (field) {
        summary = await summarizeAsync(
          { ...options, symbolCount: field.symbols, toValue: shownValue, fieldTags: field.tags },
          async (summarizer, pass) => {
            const passes = summarizer.mostPasses;
            progress(pass, passes, 0);
            await scanner.scan({
              field: fieldName,
              symbols: field.symbols,
              totalRows,
              signal,
              chunkRows: chunkRows ?? chunkRowsFor(field.symbols, totalRows, PROFILE_FRESH_VALUES),
              onChunk: ({ codes, symbols }) => summarizer.takeAsync(codes, symbols, signal),
              onRows: (rows) => progress(pass, passes, rows),
            });
            await unchanged();
          },
          signal
        );
      } else {
        // A field the file doesn't have: no value in any row, as a row object without it
        summary = await summarizeAsync(
          { ...options, symbolCount: 0 },
          async (summarizer) => summarizer.takeNulls(totalRows),
          signal
        );
      }
      fields.push(fieldResultOf(fieldName, summary, maxUniqueValues));
    }
    return {
      error: null,
      fields,
    };
  } finally {
    // A failure to close mustn't hide what went wrong, or spoil results already read
    await scanner.close().catch(() => {});
    booked.release();
  }
}

/**
 * A value as a field of the INLINE table, as the Qlik inline export writes one (#160,
 * #250, #253): on one line, a "]" doubled so that it doesn't end the table, and quoted
 * where Qlik would otherwise take quotes, or blanks at either end, away or split it at the
 * delimiter
 * @param {*} value - The value
 * @param {string} delimiter - The delimiter
 * @returns {string} The field
 */
function escapeQvsValue(value, delimiter = "\t") {
  return inlineField(String(value), delimiter);
}

/**
 * A text as a Qlik string literal: in single quotes, with each single quote doubled
 * @param {string} text - The text
 * @returns {string} The literal
 */
function qlikString(text) {
  return `'${String(text).replaceAll("'", "''")}'`;
}

/**
 * A text as a Qlik string expression on one line, line breaks kept: each \r and \n is
 * Chr(13) or Chr(10), joined to the literals around it with &. A line break in a
 * literal would put the script on two lines, and a space for it would make a field name
 * one the QVD doesn't have (#250)
 * @param {string} text - The text
 * @returns {string} The expression
 */
function qlikText(text) {
  const parts = String(text)
    .split(/([\r\n])/)
    .filter((part) => part !== "")
    .map((part) => (part === "\r" ? "Chr(13)" : part === "\n" ? "Chr(10)" : qlikString(part)));
  return parts.length > 0 ? parts.join(" & ") : qlikString("");
}

/**
 * Get delimiter configuration for QVS export
 * @param {string} delimiterChoice - User's delimiter choice
 * @returns {Object} Delimiter object with char and escapeChar
 */
function getDelimiterConfig(delimiterChoice) {
  const delimiters = {
    tab: { char: "\t", escapeChar: "\\t", description: "Tab" },
    pipe: { char: "|", escapeChar: "|", description: "Pipe (|)" },
    comma: { char: ",", escapeChar: ",", description: "Comma (,)" },
    semicolon: { char: ";", escapeChar: ";", description: "Semicolon (;)" },
  };

  return delimiters[delimiterChoice] || delimiters.tab;
}

/**
 * Generate Qlik .qvs script for loading profiling data
 * @param {Array<Object>} profilingResults - Results from profileFields
 * @param {string} qvdFileName - Original QVD file name
 * @param {Object} options - Export options
 * @param {string} options.delimiter - Delimiter choice ('tab', 'pipe', 'comma', 'semicolon')
 * @param {number} options.maxRows - Maximum rows per field (0 = all, 20, 100, 1000, 10000)
 * @returns {string} QVS script content
 */
export function generateQvsScript(profilingResults, qvdFileName, options = {}) {
  // Every field's values go into one table, with the field's name in a column of its own
  // (#160). A table of each field's own, all with the same fields, would be added to the
  // first by Qlik, and which field a row came from would be lost.
  // A name is written on one line in a comment, as a line break would end the comment,
  // and with its line breaks as Chr() in the Field column, so that it is the QVD's (#250)
  const { delimiter = 'tab', maxRows = 0 } = options;
  const delimiterConfig = getDelimiterConfig(delimiter);
  const d = delimiterConfig.char;
  
  let script = `// QVD Profiling Data Export
// Generated: ${new Date().toISOString()}
// Source QVD: ${oneLine(qvdFileName)}
// Delimiter: ${delimiterConfig.description}
${maxRows > 0 ? `// Max rows per field: ${maxRows}\n` : ''}// 
// This script loads value distribution data for analyzed fields
//\n\n`;

  // Once around every field's load, as the setting is put back after the last (#253)
  if (profilingResults.length > 0) {
    script += `${VERBATIM_ON.join("\n")}\n\n`;
  }

  let first = true;
  for (const fieldResult of profilingResults) {
    const { fieldName, totalRows, uniqueValues, distributions, truncated } = fieldResult;
    // The rows with no value aren't a value: they are a row of their own, marked by
    // NullOrEmpty, with no Value, so that they count as no value of the field (#250).
    // They are kept whatever the row limit. The row's Value is written, and the LOAD
    // makes it null, so that no line starts with the delimiter: Qlik takes the blanks at
    // the start of a line away, and could take a tab away with them
    const values = distributions.filter((dist) => !dist.nullOrEmpty);
    const noValue = distributions.find((dist) => dist.nullOrEmpty);

    script += `// Field: ${oneLine(fieldName)}
// Total Rows: ${totalRows.toLocaleString()}
// Unique Values: ${uniqueValues.toLocaleString()}`;

    if (noValue) {
      script += `\n// Null or empty rows: ${noValue.count.toLocaleString()}`;
    }

    if (truncated) {
      script += `\n// WARNING: Distribution truncated to top ${values.length} values`;
    }
    
    // Limit distributions if maxRows is specified
    const exportValues = maxRows > 0 ? values.slice(0, maxRows) : values;
    
    if (maxRows > 0 && maxRows < values.length) {
      script += `\n// NOTE: Exporting top ${maxRows} values out of ${values.length} total`;
    }

    script += `\n\n`;
    script += first ? `Distribution:\n` : `Concatenate (Distribution)\n`;
    // A value that reads as a number with blanks or tabs at either end, such as " 12", is
    // loaded as text. Qlik would read it as 12, and shows one text for a number in a field,
    // the first it loads: every field's 12 could then show as " 12" (#253). The profile has
    // values as they are shown, so that goes for a number shown with a blank, too, such as
    // one formatted "12 ". Trim() takes tabs away as well
    script +=
      `LOAD If(NullOrEmpty = 1, Null(), If(Len(Value) > Len(Trim(Value)), Text(Value), Value)) AS Value, ` +
      `Count, Percentage, NullOrEmpty, ` +
      `${qlikText(fieldName)} AS Field INLINE [\n`;
    first = false;
    script += `Value${d}Count${d}Percentage${d}NullOrEmpty\n`;

    for (const dist of exportValues) {
      const escapedValue = escapeQvsValue(dist.value, d);
      script += `${inlineLine([escapedValue, dist.count, dist.percentage, 0], d)}\n`;
    }
    if (noValue) {
      const escapedValue = escapeQvsValue(noValue.value, d);
      script += `${inlineLine([escapedValue, noValue.count, noValue.percentage, 1], d)}\n`;
    }

    script += `] (Delimiter is '${delimiterConfig.escapeChar}');\n\n`;
  }

  if (profilingResults.length > 0) {
    script += `${VERBATIM_BACK.join("\n")}\n`;
  }

  return script;
}
