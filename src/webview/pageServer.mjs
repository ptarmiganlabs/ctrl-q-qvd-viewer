import { FileChangedError, openPager as openQvdPager } from "../qvdPager.mjs";
import { failedRead, isReadError } from "../qvdReader.mjs";
import { describeReadFailure, describeViewerFailure } from "./readFailure.mjs";
import { failureNoticeHtml } from "./templates/errorTemplate.mjs";
import logger from "../logger.mjs";

/**
 * Answers the Data tab's requests for pages, for one editor
 *
 * The grid asks for a page with {command: "page", requestId, offset, limit,
 * search, sort, headerKey}: search, text a row must have a cell holding, whatever
 * its case; sort, {fieldIndex, descending} or null; headerKey, the version of the
 * file its page was made from, so that rows of a file rewritten since aren't shown
 * under its old fields. A search and a sort cover every row of the file. The grid
 * is answered with one of:
 * - {command: "pageRows", requestId, offset, rows, totalRows, fileRows}: rows, one
 *   array per row, one value per field in file order; totalRows, the rows the
 *   search found, or the file's; fileRows, the file's;
 * - {command: "pageFailed", requestId, failure, html}: why, as describeReadFailure()
 *   says it, and the notice that says so, written by failureNoticeHtml();
 * - {command: "pageCancelled", requestId}: the user cancelled it, with
 *   {command: "cancelPage", requestId};
 * - {command: "pageStale", requestId}: the file isn't the one the grid's page was made
 *   from any more, so its rows can't be shown there. What the file is now is told apart
 *   from the grid, by src/webview/fileFollower.mjs.
 * While a page walks the file's columns, the first time a page touches them, and
 * while a search or sort runs, the grid is told how far it has got with
 * {command: "pageProgress", requestId, text, fraction}: what it is doing, in
 * words, and how much is done, from 0 to 1.
 *
 * A request supersedes the one before it, which is given up without an answer:
 * the grid shows one page at a time. The file is opened once, by the first page,
 * and closed with close(), or with reset() once it has changed on disk.
 */

// Least time between two progress messages
const PROGRESS_MS = 100;

/**
 * Create the page server for one editor
 * @param {object} options
 * @param {string} options.filePath - The QVD file
 * @param {object} options.webview - The editor's webview, to answer
 * @param {AbortSignal} [options.signal] - Aborted once the editor is closed
 * @param {{compare: function(): Promise<string>, foundChanged: function(): void}} [options.follower] -
 *   Follows the file on disk, as createFileFollower() makes it, for a page that finds it changed
 * @param {function(): Promise<void>} [options.onFileChanged] - Without a follower: shows the
 *   file again, once a page finds it changed since it was opened
 * @param {string} [options.locale] - The language text sorts in, such as VS Code's
 * @param {typeof openQvdPager} [options.openPager] - Opens the file, for tests to replace
 * @returns {{servePage: function(object): Promise<void>, cancel: function(*): void, rest: function(): Promise<void>, reset: function(): Promise<void>, close: function(): Promise<void>}}
 *   servePage answers a page message; cancel gives up the request it names, and
 *   answers it pageCancelled; rest lets go of what the open file holds, for a tab
 *   that isn't shown; reset closes a file that has changed on disk, and answers what
 *   runs pageStale; close gives up what runs and closes the file
 */
export function createPageServer({
  filePath,
  webview,
  signal,
  follower,
  onFileChanged,
  locale,
  openPager = openQvdPager,
}) {
  // The pager, once a page has opened it, or while one opens it
  let pager = null;
  // The request running, if any: {requestId, controller, cancelled, stale}
  let current = null;
  let closed = false;

  /**
   * The pager, opened now if no page has opened it yet
   * A pager that fails to open is opened again by the next page.
   * @param {AbortSignal} requestSignal - Gives opening it up
   * @returns {Promise<import('../qvdPager.mjs').Pager>} The pager
   */
  function pagerFor(requestSignal) {
    if (!pager) {
      const opening = openPager(filePath, { signal: requestSignal, locale });
      pager = opening;
      opening.catch(() => {
        if (pager === opening) {
          pager = null;
        }
      });
    }
    return pager;
  }

  /**
   * Close the pager, if a page has opened it
   * @returns {Promise<void>} Resolves once it is closed
   */
  async function closePager() {
    const opening = pager;
    pager = null;
    const opened = await opening?.catch(() => null);
    await opened?.close();
  }

  /**
   * Post a message to the grid, unless the editor has closed
   * @param {object} message - The message
   * @returns {Promise<void>} Resolves once it is posted
   */
  async function post(message) {
    if (!closed && !signal?.aborted) {
      await webview.postMessage(message);
    }
  }

  /**
   * Whether a page failed because the file isn't the one it was made from any more
   * A file being written again fails in many ways before it is whole: too short, damaged,
   * held by the program that writes it, or not there.
   * @param {Error} error - What the page failed with
   * @returns {Promise<boolean>} Whether it did
   */
  async function hasChanged(error) {
    if (error?.name === "QvdFileChangedError") {
      return true;
    }
    if (!follower || !isReadError(error)) {
      return false;
    }
    const now = await follower.compare();
    return now === "changed" || now === "gone";
  }

  /**
   * Answer a request whose rows can't be shown, as the file has changed, and have the page
   * told what the file is now
   * @param {*} requestId - The request
   * @returns {Promise<void>} Resolves once it is answered
   */
  async function answerStale(requestId) {
    await post({ command: "pageStale", requestId });
    follower?.foundChanged();
  }

  /**
   * Answer a request for a page
   * @param {{requestId: *, offset: number, limit: number, search?: string, sort?: object, headerKey?: string|null}} message -
   *   The request
   * @returns {Promise<void>} Resolves once it is answered, or given up
   */
  async function servePage({ requestId, offset, limit, search, sort, headerKey }) {
    if (closed) {
      return;
    }
    current?.controller.abort();
    const request = { requestId, controller: new AbortController(), cancelled: false, stale: false };
    current = request;
    const requestSignal = signal
      ? AbortSignal.any([request.controller.signal, signal])
      : request.controller.signal;

    let lastProgress = 0;
    let lastText = null;
    const onProgress = ({ text, fraction }) => {
      const now = Date.now();
      // A new step, and the end of one, are always told
      if (text === lastText && fraction < 1 && now - lastProgress < PROGRESS_MS) {
        return;
      }
      lastProgress = now;
      lastText = text;
      post({ command: "pageProgress", requestId, text, fraction }).catch(() => {});
    };

    try {
      const opened = await pagerFor(requestSignal);
      // Superseded, cancelled or closed while the file opened
      requestSignal.throwIfAborted();
      // Opened since the page was made, the file may have been rewritten in between
      if (headerKey !== undefined && opened.header.key !== headerKey) {
        throw new FileChangedError(filePath);
      }
      const page = await opened.page({ offset, limit, search, sort, signal: requestSignal, onProgress });
      await post({
        command: "pageRows",
        requestId,
        offset: page.offset,
        rows: page.rows,
        totalRows: page.totalRows,
        fileRows: page.fileRows,
      });
    } catch (error) {
      if (error?.name === "AbortError") {
        // Superseded by the next page, or the editor closed: nobody waits for an answer
        if (request.cancelled) {
          await post({ command: "pageCancelled", requestId });
        } else if (request.stale) {
          await answerStale(requestId);
        }
        return;
      }
      // One given up because the file has changed may fail in another way before it stops
      const changed = request.stale || (await hasChanged(error));
      if (current !== request || closed || signal?.aborted) {
        // Superseded, or the editor closed, while that was found out. The pager is the next page's.
        return;
      }
      if (request.cancelled) {
        await post({ command: "pageCancelled", requestId });
        return;
      }
      if (changed || request.stale) {
        // Its rows, and maybe its fields, are not the ones the page shows
        await closePager();
        if (follower) {
          logger.log(`${filePath} changed on disk, found by its page from row ${offset}`);
          await answerStale(requestId);
        } else {
          logger.log(`${filePath} changed on disk, so it is shown again`);
          await onFileChanged?.();
        }
        return;
      }
      logger.error(`Page of ${filePath} failed, from row ${offset}:`, error);
      const failure = isReadError(error)
        ? describeReadFailure(failedRead(error), { filePath, headerRead: true })
        : describeViewerFailure(error, { filePath });
      await post({
        command: "pageFailed",
        requestId,
        failure,
        html: String(failureNoticeHtml(failure, { headerShown: true, heading: "h3" })),
      });
    } finally {
      if (current === request) {
        current = null;
      }
    }
  }

  /**
   * Give up the request named, if it is running, and answer it pageCancelled
   * @param {*} requestId - The request
   */
  function cancel(requestId) {
    if (current && current.requestId === requestId) {
      current.cancelled = true;
      current.controller.abort();
    }
  }

  /**
   * Let go of what the open file holds, until the next page: for a tab that isn't
   * shown, so that its memory is free for other tabs, exports and profiling
   * @returns {Promise<void>} Resolves once it is let go
   */
  async function rest() {
    const opened = await pager?.catch(() => null);
    await opened?.rest();
  }

  /**
   * Close a file that has changed on disk, which lets go of its memory, and of the file
   * itself, for whoever writes it. What runs is given up, and answered pageStale.
   * @returns {Promise<void>} Resolves once it is closed
   */
  async function reset() {
    if (current && !current.cancelled) {
      current.stale = true;
      current.controller.abort();
    }
    await closePager();
  }

  /**
   * Give up what runs, and close the file
   * @returns {Promise<void>} Resolves once the file is closed
   */
  async function close() {
    closed = true;
    current?.controller.abort();
    await closePager();
  }

  return { servePage, cancel, rest, reset, close };
}
