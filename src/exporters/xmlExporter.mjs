import xmljs from "xml-js";
import { rowsPerChunk } from "../memoryGuard.mjs";
import { writeChunks, writeFileAtomically } from "./atomicWrite.mjs";
import { sourceOf } from "../exportSource.mjs";

// Rows turned into XML text at a time, so a large export never holds the whole
// file as one string
export const CHUNK_ROWS = 2500;

// At most as many cells as CHUNK_ROWS rows of chicago_taxi_rides_2016_03.qvd's 20
// fields, on which a chunk's stall was measured, so a wider QVD has fewer rows a chunk
export const CHUNK_CELLS = CHUNK_ROWS * 20;

/**
 * Heap an XML export builds, a chunk of rows at a time, for the memory guard.
 * With every row in one chunk it needed 92 bytes per cell, and in its own chunks
 * up to 10.5 per character of a chunk's text: xml-js makes about eight bytes of
 * short-lived strings per character as it builds a chunk, and three runs needed
 * 6.3 to 10.5. Only its largest chunk is priced. Measured by the smallest heap
 * that let 200,000 rows of chicago_taxi_rides_2016_03.qvd export in one chunk,
 * against reading them alone (a million in one chunk make a string longer than
 * V8's longest), and 50,000 rows of four unique 400-character values for the
 * cost per character. All of a million rows, in its own chunks, needed nothing
 * measurable beyond reading them. See DataExporter.memoryCost() for the margins.
 */
export const memoryCost = {
  bytesPerCell: 140,
  bytesPerTextChar: 21,
  chunkRows: CHUNK_ROWS,
  chunkCells: CHUNK_CELLS,
};

// How the head and every chunk are written
const XML_OPTIONS = { compact: true, spaces: 2, ignoreComment: false };

// The data element, around the records
const DATA_OPEN = "<data>";
const DATA_CLOSE = "\n</data>";

// XML 1.0's NameStartChar, less the colon, which namespaces give a meaning
const NAME_START =
  /[A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}]/u;
/**
 * Whether a character is one XML 1.0's NameChar adds to NameStartChar
 * By code point: the combining marks among them, in a regex, would read as marks
 * @param {string} char - One character
 * @returns {boolean} True for -, ., a digit, U+00B7, a combining mark or a tie
 */
function isNameChar(char) {
  const code = char.codePointAt(0);
  return (
    code === 0x2d ||
    code === 0x2e ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0xb7 ||
    (code >= 0x300 && code <= 0x36f) ||
    code === 0x203f ||
    code === 0x2040
  );
}
// What an encoded character looks like, so that a name holding such text is told apart
const ENCODED = /^_x(?:[0-9A-Fa-f]{4}|[0-9A-Fa-f]{8})_/;
// Characters XML 1.0 can't hold at all, not even as a reference
const NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
// The same, to look for one without replacing
const HOLDS_NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

/**
 * A field name as an XML element name, the way .NET's XmlConvert.EncodeLocalName
 * writes one: each character XML doesn't allow where it stands is _xHHHH_ (_xHHHHHHHH_
 * beyond the BMP), its code point in hex, and a _ that would start such text is
 * _x005F_. A valid name comes out as it was. Order Date is Order_x0020_Date, and 2019
 * is _x0032_019, which isn't integer-like either, so elements keep the columns' order (#159).
 * @param {string} name - The field's name
 * @returns {string} The element's name
 */
export function xmlElementName(name) {
  const chars = [...name];
  if (chars.length === 0) {
    return "_";
  }
  return chars
    .map((char, i) => {
      const rest = chars.slice(i).join("");
      if (char === "_" && ENCODED.test(rest)) {
        return "_x005F_";
      }
      const allowed = NAME_START.test(char) || (i > 0 && isNameChar(char));
      if (allowed) {
        return char;
      }
      const code = char.codePointAt(0).toString(16).toUpperCase();
      return `_x${code.padStart(code.length > 4 ? 8 : 4, "0")}_`;
    })
    .join("");
}

/**
 * Element names for keys, each of its own: what xmlElementName() gives, unless another
 * key has that name already. Two keys can share one, as the empty name and _ do, or
 * _x0001 and a control character after it, and x0001_ after that character. The
 * later one then gets _2, _3 and so on after it, as Avro's names do, so that no
 * field's values are written over another's. A key that is a valid name as it is
 * keeps it, whatever comes before it.
 * @param {Array<string>} columns - The columns, all of them named before any other key
 * @returns {function(string): string} The element name of a key: each new key gets its
 *   own, and a key named twice gets the same
 */
export function xmlElementNamer(columns) {
  // Every column's own name, so that one made with a number after it is none of them
  const taken = new Set(columns.map(xmlElementName));
  // Each key named so far, and the elements given to them
  const given = new Map();
  const held = new Set();
  const name = (key) => {
    let element = given.get(key);
    if (element !== undefined) {
      return element;
    }
    element = xmlElementName(key);
    if (held.has(element)) {
      const base = element;
      for (let n = 2; taken.has(element); n++) {
        element = `${base}_${n}`;
      }
    }
    taken.add(element);
    held.add(element);
    given.set(key, element);
    return element;
  };
  // A column whose name is valid as it is first, so that its name is never the one changed
  for (const key of columns.filter((column) => xmlElementName(column) === column)) {
    name(key);
  }
  return name;
}

/**
 * A value's text, without the characters XML 1.0 can't hold, such as U+0007: each is
 * U+FFFD, the replacement character, so the file stays well-formed (#159)
 * @param {string} text - The text
 * @returns {string} The text XML can hold
 */
function xmlText(text) {
  return HOLDS_NOT_XML.test(text) ? text.replace(NOT_XML, "\uFFFD") : text;
}

/**
 * Set an element of a record. Setting __proto__ would set no key, so that one is defined (#306)
 * @param {Object} record - The record, changed in place
 * @param {string} element - The element's name
 * @param {Object} content - What it holds, as xml-js's compact form has it
 * @returns {void}
 */
function setElement(record, element, content) {
  if (element === "__proto__") {
    Object.defineProperty(record, element, { value: content, enumerable: true, configurable: true, writable: true });
  } else {
    record[element] = content;
  }
}

/**
 * A row as xml-js's compact form of its record element
 * @param {Object} row - Row object
 * @param {Array<{key: string, element: string}>} elements - Each column and its element's
 *   name, in the order to write them: the columns', then keys a row has beyond them
 * @returns {Object} One element per field: its text, or nil="true" for a null
 */
function toRecord(row, elements) {
  const record = {};
  for (const { key, element } of elements) {
    // A key of the row's own: a column named as an Object.prototype member, such as
    // constructor, that a row lacks isn't that member
    if (!Object.hasOwn(row, key)) {
      continue;
    }
    const value = row[key];
    if (value === null || value === undefined) {
      setElement(record, element, { _attributes: { nil: "true" } });
    } else if (typeof value === "object" && value instanceof Date) {
      setElement(record, element, { _text: value.toISOString() });
    } else {
      setElement(record, element, { _text: xmlText(String(value)) });
    }
  }
  return record;
}

/**
 * The elements of a chunk's rows: the columns, then any key a row has beyond them
 * @param {Array<Object>} rows - The chunk's rows
 * @param {Array<{key: string, element: string}>} columnElements - The columns' elements
 * @param {boolean} uneven - Whether a row may have keys beyond the columns, as rows given
 *   as an array may; a QVD's rows have the columns alone
 * @param {function(string): string} elementName - The element name of a key, as
 *   xmlElementNamer() gives it
 * @returns {Array<{key: string, element: string}>} Each key and its element's name
 */
function elementsOf(rows, columnElements, uneven, elementName) {
  if (!uneven) {
    return columnElements;
  }
  const keys = new Set(columnElements.map(({ key }) => key));
  const extra = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!keys.has(key)) {
        keys.add(key);
        extra.push({ key, element: elementName(key) });
      }
    }
  }
  return extra.length === 0 ? columnElements : [...columnElements, ...extra];
}

/**
 * Export data to XML format
 *
 * The file is what xml-js writes for the declaration, a comment and a data element
 * of one record per row, written a chunk of rows at a time.
 * @param {Array<Object>|import("../exportSource.mjs").ExportSource} data - Row objects, or a source of them
 * @param {string} filePath - Destination file path
 * @param {object} [options]
 * @param {number} [options.chunkRows] - Rows turned into text at a time: a whole number
 *   of 1 or more. By default CHUNK_ROWS, or fewer for a QVD of more than 20 fields
 * @returns {Promise<void>}
 */
export async function exportToXML(data, filePath, { chunkRows: rowsOption } = {}) {
  const source = sourceOf(data);
  try {
    const chunkRows = rowsPerChunk(memoryCost, source.length > 0 ? source.columns.length : 0, rowsOption);
    // The file with no records, up to the data element's closing tag
    const head = xmljs.js2xml(
      {
        _declaration: {
          _attributes: {
            version: "1.0",
            encoding: "UTF-8",
          },
        },
        _comment: [
          "XML Data Export",
          "Created by: Ctrl-Q QVD Viewer for VS Code",
          "VS Code Extension: https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer",
          "GitHub: https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer",
          `Generated: ${new Date().toISOString()}`,
          `Rows: ${source.length}`,
        ].join("\n"),
        data: { record: [] },
      },
      XML_OPTIONS
    );

    // Each column's element name, worked out once, and none two columns share
    const elementName = xmlElementNamer(source.columns);
    const columnElements = source.columns.map((key) => ({ key, element: elementName(key) }));
    const uneven = !source.rowsHoldColumns;
    await writeFileAtomically(filePath, async (file) => {
      await file.writeFile(head.slice(0, -DATA_CLOSE.length));
      await writeChunks(file, source, chunkRows, (rows) => {
        // The chunk's records inside a data element of their own, at the depth the
        // file has them, without that element's tags
        const elements = elementsOf(rows, columnElements, uneven, elementName);
        const xml = xmljs.js2xml({ data: { record: rows.map((row) => toRecord(row, elements)) } }, XML_OPTIONS);
        return xml.slice(DATA_OPEN.length, -DATA_CLOSE.length);
      });
      await file.writeFile(DATA_CLOSE);
    });
  } catch (error) {
    throw new Error(`XML export failed: ${error?.message ?? error}`, { cause: error });
  }
}
