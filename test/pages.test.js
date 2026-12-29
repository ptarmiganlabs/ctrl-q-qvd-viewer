const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { recordingWebview } = require("./fakes");

// The ESM modules, imported in suiteSetup
let openPager;
let MAX_PAGE_ROWS;
let FileChangedError;
let createPageServer;
let setupMessageHandler;
let QvdReader;
let QvdEditorProvider;
let guard;
let pageSizeModule;

const root = path.join(__dirname, "..");
const testData = path.join(root, "test-data");
const inventoryParts = path.join(testData, "lego", "inventory_parts.qvd");
const stockholm = path.join(testData, "stockholm_temp", "stockholm_temp.qvd");
const colors = path.join(testData, "lego", "colors.qvd");
const sets = path.join(testData, "lego", "sets.qvd");

/**
 * Every row of a file, as a full read gives them, as arrays in field order
 * @param {string} filePath - The file
 * @returns {Promise<Array<Array<*>>>} The rows
 */
async function everyRow(filePath) {
  const result = await new QvdReader().read(filePath, 0);
  assert.strictEqual(result.error, null);
  const rows = result.data.map((row) => result.columns.map((column) => row[column]));
  result.release();
  return rows;
}

/**
 * A page server whose pager's pages wait until they are given up
 * @param {Array<object>} messages - Where the webview records what is posted
 * @returns {{pages: object, pager: object}} The server, and its pager
 */
function waitingServer(messages) {
  const pager = {
    closes: 0,
    page: ({ signal }) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new DOMException("Given up", "AbortError"));
          return;
        }
        signal.addEventListener("abort", () => reject(new DOMException("Given up", "AbortError")), {
          once: true,
        });
      }),
    close: async () => {
      pager.closes++;
    },
  };
  const pages = createPageServer({
    filePath: "waiting.qvd",
    webview: recordingWebview(messages),
    openPager: async () => pager,
  });
  return { pages, pager };
}

suite("Page Test Suite", () => {
  let dir;
  // Rows of the files the tests page through, read whole once
  const rows = {};

  suiteSetup(async function () {
    this.timeout(60000);
    ({ openPager, MAX_PAGE_ROWS, FileChangedError } = await import("../src/qvdPager.mjs"));
    ({ createPageServer } = await import("../src/webview/pageServer.mjs"));
    ({ setupMessageHandler } = await import("../src/webview/messageHandler.mjs"));
    ({ default: QvdReader } = await import("../src/qvdReader.mjs"));
    ({ default: QvdEditorProvider } = await import("../src/qvdEditorProvider.mjs"));
    guard = await import("../src/memoryGuard.mjs");
    pageSizeModule = await import("../src/webview/pageSize.mjs");
    rows.inventoryParts = await everyRow(inventoryParts);
    rows.stockholm = await everyRow(stockholm);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-pages-"));
  });

  suiteTeardown(() => {
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("A page holds the rows a full read has there, wherever it is in the file", async () => {
    for (const [filePath, all, offsets] of [
      [inventoryParts, rows.inventoryParts, [0, 100, 290000, 580200]],
      [stockholm, rows.stockholm, [0, 50000, 98500]],
    ]) {
      const pager = await openPager(filePath);
      try {
        assert.strictEqual(pager.totalRows, all.length);
        for (const offset of offsets) {
          const page = await pager.page({ offset, limit: 100 });
          assert.strictEqual(page.offset, offset);
          assert.strictEqual(page.totalRows, all.length);
          assert.deepStrictEqual(page.rows, all.slice(offset, offset + 100), `${filePath} from ${offset}`);
        }
      } finally {
        await pager.close();
      }
    }
  });

  test("A page past the last row is empty, and a page is a whole number of rows up to 1,000", async () => {
    const pager = await openPager(colors);
    try {
      const total = pager.totalRows;
      assert.deepStrictEqual((await pager.page({ offset: total, limit: 100 })).rows, []);
      assert.deepStrictEqual((await pager.page({ offset: total + 5000, limit: 100 })).rows, []);
      assert.strictEqual((await pager.page({ offset: 0, limit: MAX_PAGE_ROWS })).rows.length, Math.min(total, 1000));
      for (const [page, option] of [
        [{ offset: 0, limit: MAX_PAGE_ROWS + 1 }, "limit"],
        [{ offset: -1, limit: 100 }, "offset"],
        [{ offset: 0, limit: 2.5 }, "limit"],
        [{ offset: "0", limit: 100 }, "offset"],
      ]) {
        await assert.rejects(pager.page(page), (error) => {
          assert.strictEqual(error.name, "QvdValidationError");
          assert.deepStrictEqual(error.context, { reason: "option", option });
          return true;
        });
      }
    } finally {
      await pager.close();
    }
  });

  test("Opened afresh once it holds more than it may, a pager gives the same rows", async () => {
    // It may hold nothing, so each page after the first opens the file afresh
    const pager = await openPager(inventoryParts, { heldBytes: 1 });
    try {
      for (const offset of [0, 400000, 100, 580200]) {
        const page = await pager.page({ offset, limit: 100 });
        assert.deepStrictEqual(page.rows, rows.inventoryParts.slice(offset, offset + 100), `from ${offset}`);
        assert.ok(pager.heldBytes > 0, "what it holds is booked");
      }
    } finally {
      await pager.close();
    }
  });

  test("Closing a pager lets its memory go, and gives up its later pages", async () => {
    const mark = guard.bookingMark();
    const pager = await openPager(inventoryParts);
    await pager.page({ offset: 0, limit: 100 });
    assert.ok(guard.bookedSince(mark) > 0, "an open file's values are booked");
    await pager.close();
    assert.strictEqual(guard.bookedSince(mark), 0, "and let go once it is closed");
    assert.strictEqual(pager.closed, true);
    await assert.rejects(pager.page({ offset: 0, limit: 100 }), { name: "AbortError" });
    // Closing it again does nothing
    await pager.close();
  });

  test("A page given up before its turn is an AbortError, and holds nothing", async () => {
    const mark = guard.bookingMark();
    const pager = await openPager(colors);
    const given = new AbortController();
    given.abort();
    try {
      await assert.rejects(pager.page({ offset: 0, limit: 100, signal: given.signal }), { name: "AbortError" });
      assert.strictEqual(pager.heldBytes, 0);
    } finally {
      await pager.close();
    }
    assert.strictEqual(guard.bookedSince(mark), 0);
  });

  test("A file rewritten since it was opened is found changed, not read under its old header", async () => {
    const copy = path.join(dir, "rewritten.qvd");
    fs.copyFileSync(colors, copy);
    const pager = await openPager(copy);
    try {
      await pager.page({ offset: 0, limit: 10 });
      // As a reload storing the QVD again would
      fs.copyFileSync(sets, copy);
      await assert.rejects(pager.page({ offset: 0, limit: 10 }), (error) => {
        assert.ok(error instanceof FileChangedError);
        assert.strictEqual(error.name, "QvdFileChangedError");
        return true;
      });
    } finally {
      await pager.close();
    }
  });

  test("A page that doesn't fit in the memory left is refused, and fits once memory is free", async () => {
    // qvdjs's budget is known once a read has asked for it
    (await new QvdReader().read(colors, 1)).release();
    const pager = await openPager(sets);
    const release = guard.bookHeap(guard.knownBudget().bytes);
    try {
      await assert.rejects(pager.page({ offset: 200, limit: 50 }), (error) => {
        assert.strictEqual(error.name, "QvdValidationError");
        assert.strictEqual(error.context.reason, "memory");
        assert.strictEqual(guard.memoryRefusalOf(error)?.rows, 50);
        assert.match(error.message, /^Showing rows 201 to 250 needs about .+ of memory, and about .+ is left/);
        return true;
      });
      assert.strictEqual(pager.heldBytes, 0, "nothing is booked for a refused page");
    } finally {
      release();
    }
    try {
      assert.strictEqual((await pager.page({ offset: 200, limit: 50 })).rows.length, 50);
    } finally {
      await pager.close();
    }
  });

  test("The page server answers with the page's rows, after saying how far its first page got", async () => {
    const messages = [];
    const pages = createPageServer({ filePath: stockholm, webview: recordingWebview(messages) });
    try {
      await pages.servePage({ requestId: 7, offset: 98500, limit: 100 });
    } finally {
      await pages.close();
    }
    const answer = messages.at(-1);
    assert.strictEqual(answer.command, "pageRows");
    assert.strictEqual(answer.requestId, 7);
    assert.strictEqual(answer.offset, 98500);
    assert.strictEqual(answer.totalRows, rows.stockholm.length);
    assert.deepStrictEqual(answer.rows, rows.stockholm.slice(98500, 98600));
    // Every column walked, the last walk always told
    const progress = messages.filter((message) => message.command === "pageProgress");
    assert.ok(progress.length > 0);
    assert.ok(progress.every((message) => message.requestId === 7));
    assert.strictEqual(progress.at(-1).current, progress.at(-1).total);
    // VS Code sends each message as JSON
    assert.doesNotThrow(() => JSON.stringify(messages));
  });

  test("A page superseded by the next isn't answered, and a cancelled one is answered pageCancelled", async () => {
    const messages = [];
    const { pages } = waitingServer(messages);
    const first = pages.servePage({ requestId: 1, offset: 0, limit: 100 });
    const second = pages.servePage({ requestId: 2, offset: 100, limit: 100 });
    // Cancelling one that no longer runs does nothing
    pages.cancel(1);
    await new Promise((resolve) => setImmediate(resolve));
    pages.cancel(2);
    await Promise.all([first, second]);
    assert.deepStrictEqual(messages, [{ command: "pageCancelled", requestId: 2 }]);
  });

  test("Closing the page server gives up its page without an answer, and closes its file", async () => {
    const messages = [];
    const { pages, pager } = waitingServer(messages);
    const running = pages.servePage({ requestId: 1, offset: 0, limit: 100 });
    await new Promise((resolve) => setImmediate(resolve));
    await pages.close();
    await running;
    await pages.servePage({ requestId: 2, offset: 0, limit: 100 });
    assert.deepStrictEqual(messages, []);
    assert.strictEqual(pager.closes, 1);
  });

  test("A file that has gone says so, and one changed on disk is shown again", async () => {
    const messages = [];
    const gone = path.join(dir, "gone-since-it-opened.qvd");
    const missing = createPageServer({ filePath: gone, webview: recordingWebview(messages) });
    await missing.servePage({ requestId: 1, offset: 0, limit: 100 });
    await missing.close();
    const [answer] = messages;
    assert.strictEqual(answer.command, "pageFailed");
    assert.strictEqual(answer.failure.kind, "missing");
    assert.ok(answer.html.includes('data-kind="missing"'));
    assert.ok(answer.html.includes('data-command="retry"'));

    // A pager that finds its file changed is closed, and the file shown afresh
    const changed = [];
    let shownAgain = 0;
    let closes = 0;
    const pages = createPageServer({
      filePath: "changed.qvd",
      webview: recordingWebview(changed),
      onFileChanged: async () => shownAgain++,
      openPager: async () => ({
        page: async () => {
          throw new FileChangedError("changed.qvd");
        },
        close: async () => closes++,
      }),
    });
    await pages.servePage({ requestId: 1, offset: 0, limit: 100 });
    assert.deepStrictEqual(changed, []);
    assert.strictEqual(shownAgain, 1);
    assert.strictEqual(closes, 1);
    await pages.close();
  });

  test("A page that fails once its file has changed is stale, whatever it failed with, and other failures are told", async () => {
    // How a file being written again may fail to read, and what it is by then
    const short = Object.assign(new Error("The file is shorter than its header says"), { name: "QvdCorruptedError" });
    const missing = Object.assign(new Error("no such file"), { code: "ENOENT" });
    const held = Object.assign(new Error("in use"), { code: "EBUSY" });
    const viewers = new TypeError("Cannot read properties of undefined");
    for (const [error, now, command] of [
      [short, "changed", "pageStale"],
      [missing, "gone", "pageStale"],
      [new FileChangedError("a.qvd"), "same", "pageStale"],
      [short, "same", "pageFailed"],
      [held, "locked", "pageFailed"],
      // The viewer's own failure isn't put down to the file
      [viewers, "changed", "pageFailed"],
    ]) {
      const messages = [];
      let found = 0;
      let closes = 0;
      const pages = createPageServer({
        filePath: "a.qvd",
        webview: recordingWebview(messages),
        follower: { compare: async () => now, foundChanged: () => found++ },
        onFileChanged: async () => assert.fail("the page is told, not made again"),
        openPager: async () => ({
          page: async () => {
            throw error;
          },
          close: async () => closes++,
        }),
      });
      await pages.servePage({ requestId: 1, offset: 0, limit: 100 });
      const what = `${error.message}, ${now}`;
      assert.deepStrictEqual(messages.map((message) => [message.command, message.requestId]), [[command, 1]], what);
      // The grid is answered, and then the page is told what the file is
      assert.deepStrictEqual([found, closes], command === "pageStale" ? [1, 1] : [0, 0], what);
      await pages.close();
    }
  });

  test("A page superseded or closed while its failure is looked into isn't answered", async () => {
    for (const closing of [false, true]) {
      const messages = [];
      let compared;
      let asked;
      const comparing = new Promise((resolve) => (asked = resolve));
      let fails = true;
      const pages = createPageServer({
        filePath: "a.qvd",
        webview: recordingWebview(messages),
        follower: {
          compare: () => {
            asked();
            return new Promise((resolve) => (compared = resolve));
          },
          foundChanged: () => assert.fail("nobody waits for it"),
        },
        openPager: async () => ({
          page: async ({ offset }) => {
            if (fails) {
              fails = false;
              throw Object.assign(new Error("too short"), { name: "QvdCorruptedError" });
            }
            return { offset, rows: [], totalRows: 0, fileRows: 0 };
          },
          close: async () => {},
        }),
      });
      const first = pages.servePage({ requestId: 1, offset: 0, limit: 100 });
      await comparing;
      const next = closing ? pages.close() : pages.servePage({ requestId: 2, offset: 100, limit: 100 });
      compared("changed");
      await Promise.all([first, next]);
      assert.deepStrictEqual(messages.map(({ command, requestId }) => [command, requestId]), closing ? [] : [["pageRows", 2]]);
      await pages.close();
    }
  });

  test("A page given up because its file has changed is stale, whatever it fails with and whatever the file is by then", async () => {
    const short = () => Object.assign(new Error("too short"), { name: "QvdCorruptedError" });
    // Given up before it fails, or while its failure is looked into
    for (const whileCompared of [false, true]) {
      for (const now of ["locked", "same"]) {
        const messages = [];
        let failed;
        let compared;
        let asked;
        const comparing = new Promise((resolve) => (asked = resolve));
        let found = 0;
        const pages = createPageServer({
          filePath: "a.qvd",
          webview: recordingWebview(messages),
          follower: {
            compare: () => {
              asked();
              return new Promise((resolve) => (compared = () => resolve(now)));
            },
            foundChanged: () => found++,
          },
          openPager: async () => ({
            page: () => new Promise((_resolve, reject) => (failed = () => reject(short()))),
            close: async () => {},
          }),
        });
        const running = pages.servePage({ requestId: 1, offset: 0, limit: 100 });
        await new Promise((resolve) => setImmediate(resolve));
        if (whileCompared) {
          failed();
          await comparing;
          await pages.reset();
          compared();
        } else {
          await pages.reset();
          failed();
          await new Promise((resolve) => setImmediate(resolve));
          compared?.();
        }
        await running;
        const what = `${now}, ${whileCompared ? "while compared" : "before it failed"}`;
        assert.deepStrictEqual(messages, [{ command: "pageStale", requestId: 1 }], what);
        assert.strictEqual(found, 1, what);
        await pages.close();
      }
    }
  });

  test("While a page's failure is looked into, the next page keeps its file open, and Cancel is answered", async () => {
    const messages = [];
    const pagers = [];
    let compared;
    let asked;
    let comparing = new Promise((resolve) => (asked = resolve));
    const pages = createPageServer({
      filePath: "a.qvd",
      webview: recordingWebview(messages),
      follower: {
        compare: () => {
          asked();
          return new Promise((resolve) => (compared = resolve));
        },
        foundChanged() {},
      },
      openPager: async () => {
        const first = pagers.length === 0;
        const pager = {
          closes: 0,
          page: async ({ offset }) => {
            await new Promise((resolve) => setImmediate(resolve));
            if (first || offset === 0) {
              throw Object.assign(new Error("too short"), { name: "QvdCorruptedError" });
            }
            return { offset, rows: [], totalRows: 0, fileRows: 0 };
          },
          close: async () => pager.closes++,
        };
        pagers.push(pager);
        return pager;
      },
    });
    const old = pages.servePage({ requestId: 1, offset: 0, limit: 100 });
    await comparing;
    await pages.reset();
    const next = pages.servePage({ requestId: 2, offset: 100, limit: 100 });
    compared("changed");
    await Promise.all([old, next]);
    assert.deepStrictEqual(pagers.map(({ closes }) => closes), [1, 0]);
    assert.deepStrictEqual(messages.map(({ command, requestId }) => [command, requestId]), [["pageRows", 2]]);

    comparing = new Promise((resolve) => (asked = resolve));
    const cancelled = pages.servePage({ requestId: 3, offset: 0, limit: 100 });
    await comparing;
    pages.cancel(3);
    compared("same");
    await cancelled;
    assert.deepStrictEqual(messages.slice(1), [{ command: "pageCancelled", requestId: 3 }]);
    await pages.close();
  });

  test("A file known to have changed is closed at once, and what runs on it is answered as stale", async () => {
    const messages = [];
    const { pages, pager } = waitingServer(messages);
    const running = pages.servePage({ requestId: 1, offset: 0, limit: 100 });
    await new Promise((resolve) => setImmediate(resolve));
    await pages.reset();
    await running;
    assert.deepStrictEqual(messages, [{ command: "pageStale", requestId: 1 }]);
    assert.strictEqual(pager.closes, 1);
    // One the user cancelled just before is cancelled, and nothing runs twice
    const cancelled = pages.servePage({ requestId: 2, offset: 0, limit: 100 });
    await new Promise((resolve) => setImmediate(resolve));
    pages.cancel(2);
    await Promise.all([pages.reset(), cancelled]);
    await pages.reset();
    assert.deepStrictEqual(messages.slice(1), [{ command: "pageCancelled", requestId: 2 }]);
    await pages.close();
  });

  test("A page made from an older version of the file shows the file again, without its rows", async () => {
    const copy = path.join(dir, "rewritten-before-its-first-page.qvd");
    fs.copyFileSync(colors, copy);
    // The page was made from this version
    const { key } = await new QvdReader().readHeader(copy);
    // A reload stores it again before the grid's first page is read
    fs.copyFileSync(sets, copy);
    const messages = [];
    let shownAgain = 0;
    const pages = createPageServer({
      filePath: copy,
      webview: recordingWebview(messages),
      onFileChanged: async () => shownAgain++,
    });
    try {
      await pages.servePage({ requestId: 1, offset: 0, limit: 10, headerKey: key });
      assert.deepStrictEqual(messages, []);
      assert.strictEqual(shownAgain, 1);
      // The version shown now is read
      const { key: now } = await new QvdReader().readHeader(copy);
      await pages.servePage({ requestId: 2, offset: 0, limit: 10, headerKey: now });
      assert.strictEqual(messages.at(-1).command, "pageRows");
      assert.strictEqual(messages.at(-1).totalRows, 11673);
    } finally {
      await pages.close();
    }
  });

  test("A tab that isn't shown lets go of what its open file holds, and its next page reads it again", async () => {
    const mark = guard.bookingMark();
    const messages = [];
    const pages = createPageServer({ filePath: inventoryParts, webview: recordingWebview(messages) });
    try {
      await pages.servePage({ requestId: 1, offset: 0, limit: 100 });
      assert.ok(guard.bookedSince(mark) > 0);
      await pages.rest();
      assert.strictEqual(guard.bookedSince(mark), 0, "nothing is booked while it rests");
      await pages.servePage({ requestId: 2, offset: 290000, limit: 100 });
      assert.deepStrictEqual(messages.at(-1).rows, rows.inventoryParts.slice(290000, 290100));
    } finally {
      await pages.close();
    }
    assert.strictEqual(guard.bookedSince(mark), 0, "nothing is booked once it is closed");
  });

  test("Pages of one pager run one at a time, even past the read queue's grace for one given up", async () => {
    const pager = await openPager(inventoryParts);
    try {
      // Asked for together, each with a signal of its own: as many pages as a queue that let them all start would run
      const offsets = [0, 100000, 200000, 300000, 400000, 500000];
      const pages = await Promise.all(offsets.map((offset) => pager.page({ offset, limit: 50 })));
      pages.forEach((page, i) =>
        assert.deepStrictEqual(page.rows, rows.inventoryParts.slice(offsets[i], offsets[i] + 50), `from ${offsets[i]}`)
      );
      // Many pages, most of them without a check of their own, still give the file's rows
      for (let offset = 0; offset < 40 * 1000; offset += 1000) {
        const page = await pager.page({ offset, limit: 20 });
        assert.deepStrictEqual(page.rows, rows.inventoryParts.slice(offset, offset + 20), `from ${offset}`);
      }
      assert.ok(pager.heldBytes > 0);
    } finally {
      await pager.close();
    }
  });

  test("A failure of the viewer's own is the viewer's, not the file's", async () => {
    const messages = [];
    const pages = createPageServer({
      filePath: "fine.qvd",
      webview: recordingWebview(messages),
      openPager: async () => ({
        page: async () => {
          throw new TypeError("Cannot read properties of undefined (reading 'rows')");
        },
        close: async () => {},
      }),
    });
    await pages.servePage({ requestId: 3, offset: 0, limit: 100 });
    await pages.close();
    assert.strictEqual(messages[0].command, "pageFailed");
    assert.strictEqual(messages[0].failure.kind, "viewer");
  });

  test("The message handler takes the grid's page and cancelPage messages to the page server", async () => {
    const asked = [];
    const panel = { webview: recordingWebview() };
    const pages = {
      servePage: async (message) => asked.push(["page", message.requestId]),
      cancel: (requestId) => asked.push(["cancel", requestId]),
    };
    setupMessageHandler(panel, sets, new QvdReader(), {}, async () => {}, pages);
    await panel.webview.listener({ command: "page", requestId: 4, offset: 0, limit: 100 });
    await panel.webview.listener({ command: "cancelPage", requestId: 4 });
    assert.deepStrictEqual(asked, [
      ["page", 4],
      ["cancel", 4],
    ]);
  });

  test("Opening a file shows its header at once, and reads none of its rows", async () => {
    const provider = new QvdEditorProvider({ extensionPath: root, extensionUri: vscode.Uri.file(root) });
    const reader = provider.qvdReader;
    provider.qvdReader = {
      readHeader: (...args) => reader.readHeader(...args),
      read: async () => assert.fail("opening a file reads no rows"),
    };
    const messages = [];
    const webview = recordingWebview(messages);

    await provider.updateWebview(inventoryParts, webview);

    assert.ok(webview.html.includes("Ctrl-Q QVD File Viewer"));
    assert.ok(webview.html.includes("const totalRowsInFile = 580251;"));
    assert.ok(webview.html.includes("const pageSize = 100;"));
    assert.ok(webview.html.includes('const availableFields = ["inventory_id","part_num","color_id","quantity","is_spare"];'));
    // The grid asks for its rows; nothing is sent until it does
    assert.deepStrictEqual(messages, []);
    // Nor is there a Load More, or a wait for every row
    assert.ok(!webview.html.includes("loadMoreBtn") && !webview.html.includes('id="loading-indicator"'));
  });

  test("A header the viewer fails to read is the viewer's failure, and one the file fails is the file's", async () => {
    const provider = new QvdEditorProvider({ extensionPath: root, extensionUri: vscode.Uri.file(root) });
    const webview = recordingWebview();
    provider.qvdReader = {
      readHeader: async () => {
        throw new TypeError("Cannot read properties of undefined (reading 'String')");
      },
    };
    await provider.updateWebview(colors, webview);
    assert.ok(webview.html.includes('data-kind="viewer"'));

    provider.qvdReader = new QvdReader();
    await provider.updateWebview(path.join(dir, "not-there.qvd"), webview);
    assert.ok(webview.html.includes('data-kind="missing"'));
  });

  test("A file of more than a million rows is searched at Enter, a smaller one as the user types", async () => {
    const provider = new QvdEditorProvider({ extensionPath: root, extensionUri: vscode.Uri.file(root) });
    const webview = recordingWebview();
    await provider.updateWebview(path.join(testData, "chicago_taxi_rides", "chicago_taxi_rides_2016_01.qvd"), webview);
    assert.ok(webview.html.includes("const searchAsYouType = false;"));
    assert.ok(webview.html.includes("Search all rows, then press Enter"));
    await provider.updateWebview(inventoryParts, webview);
    assert.ok(webview.html.includes("const searchAsYouType = true;"));
  });

  test("Closing the editor while it opens leaves the closed panel alone", async () => {
    const provider = new QvdEditorProvider({ extensionPath: root, extensionUri: vscode.Uri.file(root) });
    // A header that waits until the editor's signal gives it up
    provider.qvdReader = {
      readHeader: (_path, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new DOMException("Given up", "AbortError")))
        ),
    };
    // VS Code's panel throws once it is disposed, as the real one does
    let disposed = false;
    let dispose;
    const webview = recordingWebview([]);
    const panel = {
      get webview() {
        if (disposed) {
          throw new Error("Webview is disposed");
        }
        return webview;
      },
      onDidDispose: (listener) => {
        dispose = listener;
        return { dispose: () => {} };
      },
    };

    const opening = provider.resolveCustomEditor({ uri: vscode.Uri.file(colors) }, panel, {});
    disposed = true;
    dispose();

    // It neither throws nor touches the panel
    await opening;
    assert.strictEqual(webview.html, "");
  });

  test("The page size comes from its setting, a whole number from 10 to 1,000", async () => {
    const { pageSizeFromSetting, pageSize, pageSizesOffered, PAGE_SIZE_SETTING } = pageSizeModule;
    assert.strictEqual(PAGE_SIZE_SETTING, "ctrl-q-qvd-viewer.pageSize");
    assert.strictEqual(pageSizeFromSetting(250), 250);
    assert.strictEqual(pageSizeFromSetting(33.4), 33);
    assert.strictEqual(pageSizeFromSetting(0), 10);
    assert.strictEqual(pageSizeFromSetting(5000), 1000);
    for (const value of [undefined, null, "500", NaN, Infinity]) {
      assert.strictEqual(pageSizeFromSetting(value), 100, String(value));
    }
    const withSetting = (value) => ({
      workspace: { getConfiguration: () => ({ get: (key) => (key === "pageSize" ? value : undefined) }) },
    });
    assert.strictEqual(pageSize(withSetting(40)), 40);
    assert.strictEqual(pageSize(withSetting(undefined)), 100);
    // The setting's own size is among those the grid offers
    assert.deepStrictEqual(pageSizesOffered(100), [25, 50, 100, 250, 500, 1000]);
    assert.deepStrictEqual(pageSizesOffered(40), [25, 40, 50, 100, 250, 500, 1000]);
  });
});
