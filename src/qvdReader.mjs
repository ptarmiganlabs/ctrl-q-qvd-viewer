import { QvdDataFrame } from 'qvdjs';
import { realpath, stat } from 'fs/promises';
import { dirname } from 'path';
import { createReadQueue } from './readQueue.mjs';
import { pagesFirst } from './pagesFirst.mjs';
import { budgetOfCheck, describeReadRefusal, knownBudget, memoryRefusalOf, rememberBudget } from './memoryGuard.mjs';

/**
 * The lanes reads wait in, whichever editor asks: one at a time in each, in the whole
 * extension host
 * Pages of the Data tab have a lane of their own, so that they don't wait for a search
 * or a sort, an export or profiling, each of which reads every row in the large one.
 */
export const readLanes = { large: createReadQueue(), small: createReadQueue() };

// Headers of files read lately, so that a file's later reads, such as Load
// More, Export and Profile on an open file, price themselves without opening it
// an extra time
const headers = new Map();
const HEADERS_KEPT = 32;

/**
 * A file's header, as far as pricing a read needs it
 * @typedef {{key: string|null, rowCount: number, columnCount: number, fields: Array<{name: string, symbols: number, bytes: number, tags: Array<string>}>, view: {metadata: object, columns: Array<string>}}} Header
 *   key: which version of the file it is, or null when the file can't be looked at;
 *   fields: each field's name, symbol count, symbol area's size in bytes, and tags;
 *   view: the header as the viewer shows it, for a file whose rows then fail to read
 */

/**
 * Which version of a file this is: its inode, size and modification time
 * @param {string} realFilePath - The file's real path
 * @returns {Promise<string|null>} The version, or null when the file can't be looked at
 */
export async function fileVersion(realFilePath) {
  const stats = await stat(realFilePath).catch(() => null);
  return stats ? `${stats.ino}:${stats.size}:${stats.mtimeMs}` : null;
}

/**
 * A field's tags, such as $numeric and $timestamp, as a list
 * @param {object} field - The field, as qvdjs reads it from the header
 * @returns {Array<string>} Its tags, none for a field without
 */
function tagsOf(field) {
  const tags = field.tags?.String;
  if (!tags) {
    return [];
  }
  return Array.isArray(tags) ? tags : [tags];
}

/**
 * The file's header, from the files read lately when it hasn't changed since
 * @param {string} filePath - Path to the QVD file
 * @param {string} realFilePath - Its real path
 * @param {string} allowedDir - The directory qvdjs may read in
 * @param {AbortSignal} [signal] - Gives the read up
 * @returns {Promise<Header>} The header
 */
export async function headerOf(filePath, realFilePath, allowedDir, signal) {
  const key = await fileVersion(realFilePath);
  const kept = headers.get(realFilePath);
  if (key && kept?.key === key) {
    return kept;
  }

  const metadata = await QvdDataFrame.readMetadata(filePath, { allowedDir, signal });
  const header = {
    key,
    rowCount: metadata.rowCount,
    columnCount: metadata.columns.length,
    fields: metadata.fields.map((field) => ({
      name: field.fieldName,
      symbols: Number(field.noOfSymbols) || 0,
      bytes: Number(field.length) || 0,
      tags: tagsOf(field),
    })),
    view: {
      metadata: viewerMetadata(metadata.fileMetadata || {}, metadata.fields),
      columns: metadata.columns,
    },
  };
  if (key) {
    headers.delete(realFilePath);
    headers.set(realFilePath, header);
    if (headers.size > HEADERS_KEPT) {
      headers.delete(headers.keys().next().value);
    }
  }
  return header;
}

/**
 * qvdjs's budget: asked once, since neither the heap limit nor a container's
 * memory limit changes. A read of one row of the file's smallest field makes
 * qvdjs report it, walking no more than that field's symbols. It is asked again
 * next time if the reads in progress held all of it, as then only part of it shows.
 * @param {string} filePath - Path to the QVD file
 * @param {string} allowedDir - The directory qvdjs may read in
 * @param {Header} header - The file's header
 * @param {AbortSignal} [signal] - Gives the read up
 * @returns {Promise<import('./memoryGuard.mjs').Budget|null>} The budget, or null
 *   for a file with no fields, whose read needs none
 */
export async function budgetFor(filePath, allowedDir, header, signal) {
  const known = knownBudget();
  if (known || header.fields.length === 0) {
    return known;
  }
  const smallest = header.fields.reduce((a, b) => (b.bytes < a.bytes ? b : a));
  const { budget } = await QvdDataFrame.checkRead(filePath, {
    allowedDir,
    maxRows: 1,
    fields: [smallest.name],
    signal,
  });
  const { budget: found, whole } = budgetOfCheck(budget);
  if (whole) {
    rememberBudget(found);
  }
  return found;
}

/**
 * Refuse an option that isn't a count, the way qvdjs refuses its own
 * @param {*} value - The option's value
 * @param {string} name - Its name
 * @param {boolean} [whole=false] - Whether it must be a whole number
 * @param {number} [most=Infinity] - The largest value allowed
 * @throws {Error} A QvdValidationError with context.reason "option"
 */
export function requireCount(value, name, whole = false, most = Infinity) {
  const count =
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= most &&
    (!whole || Number.isInteger(value));
  if (!count) {
    const range = most === Infinity ? "of 0 or more" : `from 0 to ${most}`;
    throw Object.assign(
      new Error(`${name} must be ${whole ? "a whole number" : "a number"} ${range}, not ${String(value)}`),
      { name: "QvdValidationError", context: { reason: "option", option: name } }
    );
  }
}

/**
 * The operating system's code for why a file couldn't be opened or read
 * qvdjs puts it in a QvdIOError's context.code, with Node's own error as its cause,
 * and an error from Node itself carries it as its code. qvdjs's own codes, such as
 * QVD_IO_ERROR, and Node's ERR_ codes are not the system's.
 * @param {Error} error - What was thrown
 * @returns {string|null} Such as ENOENT, EACCES or EBUSY; null when there is none
 */
function systemCodeOf(error) {
  for (const code of [error?.context?.code, error?.cause?.code, error?.code]) {
    if (typeof code === "string" && /^E[A-Z0-9]+$/.test(code)) {
      return code;
    }
  }
  return null;
}

/**
 * What a failed read's error says about itself, so that a caller can tell a
 * missing or locked file, a refusal and damage apart
 * @param {Error} error - What was thrown
 * @returns {{errorName: string|null, errorReason: string|null, errorCode: string|null, errorOption: string|null}}
 *   errorName: the error's class, such as QvdIOError, QvdCorruptedError or AbortError;
 *   errorReason: qvdjs's context.reason, such as "memory" or "option", or "aborted"
 *   for a read given up; errorCode: the system's code, such as ENOENT; errorOption:
 *   the option refused, when errorReason is "option"
 */
export function errorFacts(error) {
  const reason = error?.name === "AbortError" ? "aborted" : error?.context?.reason ?? null;
  return {
    errorName: error?.name ?? null,
    errorReason: reason,
    errorCode: systemCodeOf(error),
    errorOption: reason === "option" ? error.context.option ?? null : null,
  };
}

/**
 * Whether an error is the reader's account of the file, rather than the viewer's own failure
 * qvdjs's errors, the system's, and the viewer's own refusals of a read, a page, or
 * a search or sort it won't make, are about the file; anything else thrown while it is read, such as a TypeError, is the viewer's.
 * @param {Error} error - What was thrown
 * @returns {boolean} Whether it is
 */
export function isReadError(error) {
  const { errorName, errorCode, errorReason } = errorFacts(error);
  return (
    Boolean(errorCode) || errorReason === "view" || (typeof errorName === "string" && errorName.startsWith("Qvd"))
  );
}

/**
 * Why a read failed, as describeReadFailure() takes it
 * @param {Error} error - What was thrown
 * @returns {{error: string, errorName: string|null, errorReason: string|null, errorCode: string|null, errorOption: string|null, refusal: import('./memoryGuard.mjs').Refusal|null}}
 *   error: the message to show; errorName to errorOption: as errorFacts() gives them;
 *   refusal: the refusal, for a read refused for memory
 */
export function failedRead(error) {
  const facts = errorFacts(error);
  const aborted = facts.errorReason === "aborted";
  const refusal = aborted ? null : memoryRefusalOf(error);
  let message;
  if (aborted) {
    message = "The read was given up, because its editor was closed.";
  } else if (refusal && (error.page || error.view)) {
    // A page, or a search or sort, of the viewer's grid, whose refusal says what was asked, and what is left
    message = error.message;
  } else if (refusal) {
    message = describeReadRefusal(refusal);
  } else {
    message = error?.message ?? String(error);
  }
  return { error: message, ...facts, refusal };
}

/**
 * A file's metadata as the viewer shows it, from qvdjs's account of its header
 * @param {object} fileMetadata - The file's own metadata, as qvdjs gives it
 * @param {Array<object>} fields - Each field's, as qvdjs gives them
 * @returns {object} The metadata
 */
function viewerMetadata(fileMetadata, fields) {
  return {
    qvBuildNo: fileMetadata.qvBuildNo || "",
    creatorDoc: fileMetadata.creatorDoc || "",
    createUtcTime: fileMetadata.createUtcTime || "",
    sourceCreateUtcTime: fileMetadata.sourceCreateUtcTime || "",
    sourceFileUtcTime: fileMetadata.sourceFileUtcTime || "",
    sourceFileSize: fileMetadata.sourceFileSize || "",
    staleUtcTime: fileMetadata.staleUtcTime || "",
    tableName: fileMetadata.tableName || "",
    tableCreator: fileMetadata.tableCreator || "",
    compression: fileMetadata.compression || "",
    recordByteSize: fileMetadata.recordByteSize || "",
    noOfRecords: parseInt(fileMetadata.noOfRecords) || 0,
    offset: parseInt(fileMetadata.offset) || 0,
    length: parseInt(fileMetadata.length) || 0,
    comment: fileMetadata.comment || "",
    encryptionInfo: fileMetadata.encryptionInfo || "",
    tableTags: fileMetadata.tableTags || "",
    profilingData: fileMetadata.profilingData || "",
    lineage: fileMetadata.lineage || [],
    fields: fields.map((field) => {
      return {
        name: field.fieldName || "",
        noOfSymbols: parseInt(field.noOfSymbols) || 0,
        offset: parseInt(field.offset) || 0,
        length: parseInt(field.length) || 0,
        bitOffset: parseInt(field.bitOffset) || 0,
        bitWidth: parseInt(field.bitWidth) || 0,
        bias: parseInt(field.bias) || 0,
        numberFormat: field.numberFormat
          ? {
              type: field.numberFormat.Type || "",
              nDec: field.numberFormat.nDec || "",
              useThou: field.numberFormat.UseThou || "",
              fmt: field.numberFormat.Fmt || "",
              dec: field.numberFormat.Dec || "",
              thou: field.numberFormat.Thou || "",
            }
          : null,
        tags: tagsOf(field),
        comment: field.comment || "",
      };
    }),
  };
}

/**
 * Reads what a QVD's header says: its metadata, its fields and its number of rows
 * Its rows are read a page at a time by qvdPager.mjs, and field by field or a chunk at a
 * time by profiling and exports.
 */
class QvdReader {
  /**
   * The number of rows in a QVD, from its header alone
   * @param {string} filePath - Path to the QVD file
   * @param {{signal?: AbortSignal}} [options] - signal: gives it up
   * @returns {Promise<number>} The rows
   * @throws {Error} What reading the header throws
   */
  async rowCount(filePath, { signal } = {}) {
    const realFilePath = await realpath(filePath).catch(() => filePath);
    const header = await headerOf(filePath, realFilePath, dirname(realFilePath), signal);
    return header.rowCount;
  }

  /**
   * A QVD's header as the viewer shows it, without its rows
   * The header of a file whose rows can't be read, because they are damaged or
   * too many for the memory left, usually still reads: in milliseconds, whatever
   * the file's size, and not at all when a read has just read it and the file
   * hasn't changed since. It isn't queued, as reads are.
   * @param {string} filePath - Path to the QVD file
   * @param {{signal?: AbortSignal}} [options] - signal: gives it up
   * @returns {Promise<{metadata: object, columns: Array<string>, totalRows: number, key: string|null}>}
   *   metadata: as the Metadata tab shows it; columns: the field names, in file order;
   *   totalRows: the rows it says the file has; key: which version of the file it is, null
   *   when the file can't be looked at
   * @throws {Error} What reading the header throws
   */
  async readHeader(filePath, { signal } = {}) {
    const header = await pagesFirst.first(async () => {
      const realFilePath = await realpath(filePath).catch(() => filePath);
      // A read that failed has just read it, and kept it unless the file has changed since
      return await headerOf(filePath, realFilePath, dirname(realFilePath), signal);
    }, signal);
    // A copy, so that a caller can't change the one kept
    const { metadata, columns } = structuredClone(header.view);
    return { metadata, columns, totalRows: metadata.noOfRecords, key: header.key };
  }
}

export default QvdReader;
