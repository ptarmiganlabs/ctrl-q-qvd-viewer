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
 * Heap an XML export builds, a chunk of rows at a time, for the memory guard. Only its
 * largest chunk is priced. The numbers are from when xml-js wrote the records, which needed
 * 92 bytes per cell and up to 10.5 per character of a chunk's text, with the margins of
 * DataExporter.memoryCost(). Writing them here needs no more, so the numbers are kept, on
 * the safe side: by the smallest heap, the rows included, that let 50,000 rows of 20 fields be
 * written in one chunk, 64 MB where xml-js needed 112 MB, and the same 319 MB for 25,000
 * rows of four 400-character values.
 */
export const memoryCost = {
  bytesPerCell: 140,
  bytesPerTextChar: 21,
  chunkRows: CHUNK_ROWS,
  chunkCells: CHUNK_CELLS,
};

// How xml-js writes the head
const XML_OPTIONS = { compact: true, spaces: 2, ignoreComment: false };

// The end of the data element, after the records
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
 * A value's text as an element holds it, so that a parser reads back the same text. Text
 * that looks escaped already, such as &amp;, is escaped like any other, and a carriage
 * return is a reference, as a parser reads a plain one as a line feed (#306)
 * @param {string} text - The text
 * @returns {string} The text between an element's tags
 */
function escapedText(text) {
  if (!/[&<>\r]/.test(text)) {
    return text;
  }
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r/g, "&#xD;");
}

/**
 * A row as its record element, laid out as xml-js lays one out within the data element
 *
 * Not written by xml-js: as keys of its compact form, _text, _comment, _cdata, _doctype,
 * _declaration, _instruction and _attributes mean something else than an element of that
 * name, and hasOwnProperty fails, so fields of those names were lost (#306). Its other form
 * writes them, but needs twice the memory.
 * @param {Object} row - Row object
 * @param {Array<{key: string, element: string}>} elements - Each column and its element's
 *   name, in the order to write them: the columns', then keys a row has beyond them
 * @returns {string} The record, one element per field: its text, or nil="true" for a null
 */
function recordText(row, elements) {
  // Joined at once, as adding a field at a time to one text took nearly four times the memory
  const fields = [];
  for (const { key, element } of elements) {
    // A key of the row's own: a column named as an Object.prototype member, such as
    // constructor, that a row lacks isn't that member
    if (!Object.hasOwn(row, key)) {
      continue;
    }
    const value = row[key];
    if (value === null || value === undefined) {
      fields.push(`\n    <${element} nil="true"/>`);
    } else {
      const text = value instanceof Date ? value.toISOString() : xmlText(String(value));
      fields.push(`\n    <${element}>${escapedText(text)}</${element}>`);
    }
  }
  return fields.length === 0 ? "\n  <record/>" : `\n  <record>${fields.join("")}\n  </record>`;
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
 * The file is the declaration and a comment, which xml-js writes, and a data element of
 * one record per row, written a chunk of rows at a time.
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
        const elements = elementsOf(rows, columnElements, uneven, elementName);
        return rows.map((row) => recordText(row, elements)).join("");
      });
      await file.writeFile(DATA_CLOSE);
    });
  } catch (error) {
    throw new Error(`XML export failed: ${error?.message ?? error}`, { cause: error });
  }
}
