import { rowsPerChunk } from "../memoryGuard.mjs";
import { writeChunks, writeFileAtomically } from "./atomicWrite.mjs";
import { sourceOf } from "../exportSource.mjs";

// Rows turned into script text at a time, so a large export never holds the whole
// script as one string
export const CHUNK_ROWS = 10000;

// At most as many cells as CHUNK_ROWS rows of chicago_taxi_rides_2016_03.qvd's 20
// fields, on which a chunk's stall was measured, so a wider QVD has fewer rows a chunk
export const CHUNK_CELLS = CHUNK_ROWS * 20;

/**
 * Heap a Qlik inline script export builds, a chunk of rows at a time, for the memory
 * guard. With every row in one chunk it needed 9.2 bytes per cell, and in its own
 * chunks up to 5.2 per character of a chunk's text: three runs needed 3.1 to 5.2.
 * Only its largest chunk is priced. Measured by the smallest heap that let
 * 1,000,000 rows of chicago_taxi_rides_2016_03.qvd export in one chunk, against
 * reading them alone, and 50,000 rows of four unique 400-character values for the
 * cost per character. All of the million rows, in its own chunks, needed nothing
 * measurable beyond reading them. See DataExporter.memoryCost() for the margins.
 */
export const memoryCost = {
  bytesPerCell: 14,
  bytesPerTextChar: 11,
  chunkRows: CHUNK_ROWS,
  chunkCells: CHUNK_CELLS,
};

/**
 * The lines a script sets Verbatim to 1 with before its INLINE loads. Qlik takes the
 * blanks at either end of a value away, in quotes too, unless Verbatim is 1 (#253). The
 * script is pasted into the user's own, so what Verbatim was is kept, as a copy rather
 * than as text to expand, for VERBATIM_BACK to put back after the loads
 */
export const VERBATIM_ON = [
  "// Verbatim keeps the blanks at either end of the values below. It is put back after them",
  "LET vCtrlQVerbatim = Verbatim;",
  "SET Verbatim = 1;",
];

/**
 * The lines that put Verbatim back as VERBATIM_ON found it. Reloads on Qlik Sense showed
 * it as before when it was 1, 0 or never set, neither variable left in the app in the
 * last case, and the same with both sets of lines twice in a script (#253)
 */
export const VERBATIM_BACK = ["LET Verbatim = vCtrlQVerbatim;", "LET vCtrlQVerbatim = Null();"];

/**
 * Times a character appears in a text
 * @param {string} text - The text
 * @param {string} char - The character
 * @returns {number} How many times
 */
function occurrences(text, char) {
  let count = 0;
  for (let at = text.indexOf(char); at !== -1; at = text.indexOf(char, at + 1)) {
    count++;
  }
  return count;
}

/**
 * A text on one line, for a script: a line break, \r\n, \n or \r alone, is a space. A
 * line break would end a row of an INLINE table, or a comment (#250)
 * @param {string} text - The text
 * @returns {string} The text, on one line
 */
export function oneLine(text) {
  return text.replace(/\r\n|\r|\n/g, " ");
}

/**
 * The INLINE table's field names, each on one line as oneLine() puts it, and each of its
 * own (#250). A name with a line break can then read as another field's name does, as
 * Order⏎Date and Order Date do, and Qlik refuses a table with a name twice. So a name
 * oneLine() changes gets _2, _3 and so on after it, as Avro's names do, when it is
 * taken. A name it leaves as it is keeps it, whatever comes before it.
 * @param {Array<string>} columns - The columns' names
 * @returns {Array<string>} Each column's name in the INLINE table, in the same order
 */
export function inlineFieldNames(columns) {
  const taken = new Set(columns.filter((name) => oneLine(name) === name));
  return columns.map((name) => {
    const base = oneLine(name);
    if (base === name) {
      return name;
    }
    let candidate = base;
    for (let n = 2; taken.has(candidate); n++) {
      candidate = `${base}_${n}`;
    }
    taken.add(candidate);
    return candidate;
  });
}

/**
 * A field of the INLINE table as Qlik reads it back, a field name or a value
 * It is put on one line, as oneLine() does, and a "]", which would end the table, is
 * doubled. A field whose first non-blank character is a quote, double or single, is put
 * in double quotes, as is one holding the delimiter, with a double quote in it doubled.
 * Qlik takes a field's quotes away when they are its first and last non-blank
 * characters, and a field that only starts with one runs on past the delimiter to the
 * next quote of its kind: a reload on Qlik Sense showed 's-Hertogenbosch take the field
 * after it, it's, into itself (#250).
 * One that starts or ends with a blank or a tab is put in double quotes too, as Qlik takes
 * both away from a field without them. In quotes a tab stays, and a blank does while
 * Verbatim is 1: see VERBATIM_ON (#253). Hard spaces stay without quotes.
 * @param {string} text - The field's text
 * @param {string} char - The delimiter
 * @returns {string} The field
 */
export function inlineField(text, char) {
  const field = oneLine(text).replace(/\]/g, "]]");
  const first = field.trimStart()[0];
  const quoted = first === '"' || first === "'" || field.includes(char) || /^[ \t]|[ \t]$/.test(field);
  return quoted ? `"${field.replace(/"/g, '""')}"` : field;
}

/**
 * A line of the INLINE table: its fields, as inlineField() writes them, joined with the
 * delimiter. Qlik takes the blanks at the start of a line away, and a tab with them: a
 * reload on Qlik Sense showed a row whose first field was empty, with the tab delimiter,
 * load one column to the left (#250). So a first field that is empty, or blank without
 * the quotes inlineField() gives blanks, is put in double quotes, and the line never
 * starts with the delimiter
 * @param {Array<string|number>} fields - The line's fields
 * @param {string} char - The delimiter
 * @returns {string} The line
 */
export function inlineLine(fields, char) {
  const [first, ...rest] = fields;
  const lead = typeof first === "string" && first.trim() === "" ? `"${first}"` : first;
  return [lead, ...rest].join(char);
}

/**
 * Auto-detect the best delimiter for the data
 * Every cell of text counts, as the source sums them: from a QVD, each distinct value
 * once, times the rows it is in.
 * @param {import("../exportSource.mjs").ExportSource} source - The rows to export
 * @returns {Promise<Object>} Delimiter object with char and escapeChar
 */
async function autoDetectDelimiter(source) {
  const delimiters = [
    { name: "tab", char: "\t", escapeChar: "\\t", priority: 1 },
    { name: "pipe", char: "|", escapeChar: "|", priority: 2 },
    { name: "semicolon", char: ";", escapeChar: ";", priority: 3 },
    { name: "comma", char: ",", escapeChar: ",", priority: 4 },
  ];

  // Count occurrences of each delimiter in the data
  const sums = await source.sumOverText(
    (text) => delimiters.map((d) => occurrences(text, d.char)),
    delimiters.length
  );
  const counts = delimiters.map((d, index) => ({
    ...d,
    count: sums[index],
  }));

  // Find delimiter with lowest occurrence (best option)
  // If tied, use priority (tab > pipe > semicolon > comma)
  counts.sort((a, b) => {
    if (a.count === b.count) {
      return a.priority - b.priority;
    }
    return a.count - b.count;
  });

  return counts[0];
}

/**
 * Get delimiter configuration
 * @param {string} delimiterChoice - User's delimiter choice
 * @param {import("../exportSource.mjs").ExportSource} source - The rows to export (for auto-detect)
 * @returns {Promise<Object>} Delimiter object with char and escapeChar
 */
async function getDelimiterConfig(delimiterChoice, source) {
  const delimiters = {
    tab: { char: "\t", escapeChar: "\\t", description: "Tab" },
    pipe: { char: "|", escapeChar: "|", description: "Pipe (|)" },
    comma: { char: ",", escapeChar: ",", description: "Comma (,)" },
    semicolon: { char: ";", escapeChar: ";", description: "Semicolon (;)" },
  };

  if (delimiterChoice === "auto-detect") {
    return autoDetectDelimiter(source);
  }

  return delimiters[delimiterChoice] || delimiters.tab;
}

/**
 * Export data to Qlik Sense inline load script format
 * @param {Array<Object>|import("../exportSource.mjs").ExportSource} data - Row objects, or a source of them
 * @param {string} filePath - Destination file path
 * @param {number} maxRows - Maximum number of rows to include (0 = all)
 * @param {string} delimiter - Delimiter choice ('tab', 'pipe', 'comma', 'semicolon', 'auto-detect')
 * @param {object} [options]
 * @param {number} [options.chunkRows] - Rows turned into text at a time: a whole number
 *   of 1 or more. By default CHUNK_ROWS, or fewer for a QVD of more than 20 fields
 * @returns {Promise<void>}
 */
export async function exportToQlikInline(
  data,
  filePath,
  maxRows = 0,
  delimiter = "tab",
  { chunkRows: rowsOption } = {}
) {
  const source = sourceOf(data);
  try {
    // A QVD with no rows still has its fields: its INLINE table has their header row and
    // no rows (#161). Rows with no columns at all have nothing to load
    if (source.columns.length === 0) {
      await writeFileAtomically(filePath, (file) => file.writeFile("// No data to export"));
      return;
    }

    // Limit data if maxRows is specified
    const exportData = maxRows > 0 ? source.first(maxRows) : source;

    // Get delimiter configuration
    // Get column names from first row
    const columns = exportData.columns;
    const chunkRows = rowsPerChunk(memoryCost, columns.length, rowsOption);

    const delimiterConfig = await getDelimiterConfig(delimiter, exportData);

    // Build the inline load script
    const lines = [];

    // Add header comment
    lines.push("// Qlik Sense Inline Load Script");
    lines.push("// Created by: Ctrl-Q QVD Viewer for VS Code");
    lines.push(
      "// VS Code Extension: https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer"
    );
    lines.push("// GitHub: https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer");
    lines.push(`// Generated: ${new Date().toISOString()}`);
    lines.push(`// Rows: ${exportData.length}`);
    lines.push(
      `// Delimiter: ${
        delimiterConfig.description || delimiterConfig.name || delimiter
      }`
    );
    lines.push("");
    lines.push(VERBATIM_ON.join("\n"));
    lines.push("");

    // Start the LOAD statement
    lines.push("DataTable:");
    lines.push("LOAD * INLINE [");

    // Add column headers (with chosen delimiter), each on one line as a value is, and
    // each of its own (#250)
    lines.push(
      inlineLine(
        inlineFieldNames(columns).map((name) => inlineField(name, delimiterConfig.char)),
        delimiterConfig.char
      )
    );

    // A row's line, with the chosen delimiter, a first field with no value in quotes (#250)
    const rowLine = (row) =>
      inlineLine(
        columns.map((col) => {
          const value = row[col];

          // Handle different value types
          if (value === null || value === undefined) {
            return "";
          } else if (typeof value === "string") {
            // A value holding the delimiter is quoted, as a field name is, rather than
            // having it made a space (#160), and is put on one line
            return inlineField(value, delimiterConfig.char);
          } else if (value instanceof Date) {
            return value.toISOString();
          } else {
            return String(value);
          }
        }),
        delimiterConfig.char
      );

    // The script so far, then its rows a chunk at a time, a line apart as they are
    await writeFileAtomically(filePath, async (file) => {
      await file.writeFile(lines.join("\n"));
      await writeChunks(file, exportData, chunkRows, (rows) => `\n${rows.map(rowLine).join("\n")}`);

      // Close the inline load with proper delimiter syntax, and put Verbatim back
      await file.writeFile(
        [`\n] (Delimiter is '${delimiterConfig.escapeChar}');`, "", ...VERBATIM_BACK].join("\n")
      );
    });
  } catch (error) {
    throw new Error(`Qlik Sense inline script export failed: ${error?.message ?? error}`, { cause: error });
  }
}
