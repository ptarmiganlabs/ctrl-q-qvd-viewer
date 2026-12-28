const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { recordingWebview } = require("./fakes");

// The ESM modules, imported in suiteSetup
let QvdDataFrame;
let createPagesFirst;
let pagesFirst;
let openPager;
let createPageServer;
let columnScan;
let runExport;
let profileFile;
let mergeSort;
let nextTurn;
let openQvdSource;
let dir;

const legoData = path.join(__dirname, "..", "test-data", "lego");
const inventoryParts = path.join(legoData, "inventory_parts.qvd");
const colors = path.join(legoData, "colors.qvd");

/**
 * Give the event loop some turns
 * @param {number} [count] - How many
 */
async function turns(count = 10) {
  for (let i = 0; i < count; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Work that settles when a test says so, as a page does once its rows are read
 * @returns {{work: function(): Promise<string>, done: function(): void, fail: function(Error): void}} The work
 */
function pageToSettle() {
  const page = {};
  const settled = new Promise((resolve, reject) => {
    page.done = () => resolve("rows");
    page.fail = reject;
  });
  page.work = () => settled;
  return page;
}

/**
 * A job that says when it gets past each of its turns
 * @param {object} pages - What createPagesFirst() gives
 * @param {Array<string>} events - Where to record
 * @param {{chunks?: number, signal?: AbortSignal}} [options] - chunks: its turns
 * @returns {Promise<void>} Resolves once it is done
 */
async function recordedJob(pages, events, { chunks = 1, signal } = {}) {
  for (let chunk = 1; chunk <= chunks; chunk++) {
    await pages.nextTurn(signal);
    events.push(`chunk ${chunk}`);
  }
}

/**
 * The dialogs of an export, answered with their defaults
 * @param {string} target - Where to save it
 * @returns {object} What the export uses of VS Code
 */
function dialogsTo(target) {
  return {
    window: {
      showQuickPick: async (items) => items[0],
      showInputBox: async (input) => input.value,
      showSaveDialog: async () => ({ fsPath: target }),
    },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    Uri: { file: (fsPath) => ({ fsPath }) },
  };
}

suite("Pages First Test Suite", function () {
  this.timeout(60000);

  suiteSetup(async () => {
    ({ QvdDataFrame } = await import("qvdjs"));
    ({ createPagesFirst, pagesFirst } = await import("../src/pagesFirst.mjs"));
    ({ openPager } = await import("../src/qvdPager.mjs"));
    ({ createPageServer } = await import("../src/webview/pageServer.mjs"));
    columnScan = await import("../src/columnScan.mjs");
    ({ runExport } = await import("../src/exportRun.mjs"));
    ({ profileFile } = await import("../src/qvdProfiler.mjs"));
    ({ mergeSort } = await import("../src/viewSort.mjs"));
    ({ nextTurn } = await import("../src/memoryGuard.mjs"));
    ({ openQvdSource } = await import("../src/exportSource.mjs"));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-pages-first-"));
  });

  suiteTeardown(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Export the first rows of the parts file, a small page of the reader at a time
   * @param {string} format - The export format
   * @param {{maxRows?: number, signal?: AbortSignal, onProgress?: Function}} [options] - As runExport() takes them
   * @returns {Promise<*>} Resolves once it is written
   */
  const exportParts = (format, options = {}) =>
    runExport({
      filePath: inventoryParts,
      format,
      vscode: dialogsTo(path.join(dir, `parts.${format}`)),
      pageRows: 500,
      maxRows: 30000,
      ...options,
    });

  test("A job holds while a page is under way, and goes on once no page is", async () => {
    const pages = createPagesFirst();
    const events = [];
    const [first, second] = [pageToSettle(), pageToSettle()];
    const read = pages.first(first.work);
    pages.first(second.work);
    const job = recordedJob(pages, events);
    await turns();
    assert.deepStrictEqual(events, [], "the job holds");
    first.done();
    assert.strictEqual(await read, "rows", "a page gets what its work gives");
    await turns();
    assert.deepStrictEqual(events, [], "the job holds for the other page");
    events.push("pages done");
    second.done();
    await job;
    assert.deepStrictEqual(events, ["pages done", "chunk 1"]);
    assert.strictEqual(pages.holds, 1);
    // No page under way: a turn is all a job waits for
    await recordedJob(pages, events);
    assert.strictEqual(pages.holds, 1);
  });

  test("A job goes on after a page that fails, and one given up whose read never stops", async () => {
    const givenUp = new AbortController();
    const ways = {
      "a page that fails": (page) => page.fail(new Error("The file has gone")),
      "a page given up": () => givenUp.abort(),
    };
    for (const [way, end] of Object.entries(ways)) {
      const pages = createPagesFirst();
      const events = [];
      const page = pageToSettle();
      const read = pages.first(page.work, givenUp.signal);
      read.catch(() => {});
      const job = recordedJob(pages, events);
      await turns();
      assert.deepStrictEqual(events, [], way);
      end(page);
      await turns();
      assert.deepStrictEqual(events, ["chunk 1"], `${way} lets the job go on at once`);
      await job;
      assert.strictEqual(pages.waiting, 0, way);
    }
    // One given up before it starts was never waited for
    const pages = createPagesFirst();
    pages.first(pageToSettle().work, givenUp.signal);
    assert.strictEqual(pages.waiting, 0);
  });

  test("A page that never ends holds a job once, for as long as a page may", async () => {
    const pages = createPagesFirst({ maxHoldMs: 20 });
    const events = [];
    pages.first(pageToSettle().work);
    await recordedJob(pages, events, { chunks: 50 });
    assert.strictEqual(events.length, 50);
    assert.strictEqual(pages.holds, 1);
    assert.strictEqual(pages.waiting, 0, "jobs don't wait for it any more");
  });

  test("Editors that page without a pause can't keep a job from running", async () => {
    let now = 0;
    const pages = createPagesFirst({ now: () => now });
    // Two editors, each asking for a page as soon as it has the one before
    const reading = [pageToSettle(), pageToSettle()];
    reading.forEach(({ work }) => pages.first(work));
    const pageDone = async (editor) => {
      reading[editor].done();
      reading[editor] = pageToSettle();
      pages.first(reading[editor].work);
      await turns(2);
    };

    const events = [];
    const job = recordedJob(pages, events);
    await turns();
    now = 100;
    await pageDone(0);
    assert.deepStrictEqual(events, [], "the other editor's page, and then the next, hold the job");
    // Between two pages there is a moment with none: the job was held for 100 ms
    reading.forEach(({ done }) => done());
    await job;
    assert.deepStrictEqual(events, ["chunk 1"]);

    // So it now runs for 100 ms, whatever pages are under way
    for (const editor of [0, 1]) {
      reading[editor] = pageToSettle();
      pages.first(reading[editor].work);
    }
    for (now = 100; now < 200; now += 25) {
      await recordedJob(pages, events);
      await pageDone((now / 25) % 2);
    }
    assert.strictEqual(events.length, 5);
    assert.strictEqual(pages.holds, 1, "it isn't held again while it runs");
    // And may then be held again
    const heldAgain = recordedJob(pages, events);
    await turns();
    assert.strictEqual(events.length, 5);
    assert.strictEqual(pages.holds, 2);
    reading.forEach(({ done }) => done());
    await heldAgain;
  });

  test("A job that holds stops when it is given up", async () => {
    const pages = createPagesFirst();
    const events = [];
    const page = pageToSettle();
    pages.first(page.work);
    const given = new AbortController();
    const job = recordedJob(pages, events, { signal: given.signal });
    await turns();
    assert.deepStrictEqual(events, []);
    given.abort();
    await turns();
    assert.deepStrictEqual(events, ["chunk 1"]);
    await job;
    // Given up already, it doesn't hold at all
    await recordedJob(pages, events, { signal: given.signal });
    assert.strictEqual(pages.holds, 1);
    page.done();
  });

  test("A page alone never holds anything up, a page of a view included", async () => {
    // The first test here on the extension's own: one held lately isn't held again for a while
    const before = pagesFirst.holds;
    const pager = await openPager(inventoryParts);
    try {
      await pager.page({ offset: 0, limit: 1000 });
      await pager.page({ offset: 300000, limit: 1000 });
      const found = await pager.page({ offset: 0, limit: 1000, search: "3001", sort: { fieldIndex: 3, descending: true } });
      assert.ok(found.rows.length > 0);
      // Pages asked for while a search is made wait for it, so it mustn't hold for them
      const search = pager.page({ offset: 0, limit: 1000, search: "3002" });
      const waiting = pager.page({ offset: 0, limit: 1000, search: "3001", sort: { fieldIndex: 3, descending: true } });
      assert.ok((await search).rows.length > 0);
      assert.ok((await waiting).rows.length > 0);
    } finally {
      await pager.close();
    }
    assert.strictEqual(pagesFirst.holds, before);
  });

  test("An export given up while it holds after its last chunk isn't finished", async () => {
    for (const exporterHolds of [false, true]) {
      const given = new AbortController();
      const page = pageToSettle();
      const source = await openQvdSource(colors, {
        signal: given.signal,
        onChunk: () => {
          if (!exporterHolds) {
            // A page is asked for as the only chunk is made: the export holds for it
            const before = pagesFirst.holds;
            pagesFirst.first(page.work);
            turns().then(() => {
              assert.strictEqual(pagesFirst.holds, before + 1);
              given.abort();
            });
          }
        },
      });
      try {
        const chunks = source.chunks(1000)[Symbol.asyncIterator]();
        if (exporterHolds) {
          assert.ok((await chunks.next()).value.length > 0);
          given.abort();
        }
        await assert.rejects(chunks.next(), { name: "AbortError" });
      } finally {
        page.done();
        await source.close();
      }
    }
  });

  test("An export, profiling, a search and a sort all hold for a page", async () => {
    const pager = await openPager(inventoryParts);
    try {
      const jobs = {
        "a CSV export": () => exportParts("csv"),
        "a Parquet export, its census first": () => exportParts("parquet"),
        profiling: () => profileFile(inventoryParts, ["quantity"], { chunkRows: 50000 }),
        "a search": () => pager.page({ offset: 0, limit: 10, search: "no such text" }),
        "a sort": () => pager.page({ offset: 0, limit: 10, sort: { fieldIndex: 1 } }),
        "a sort's comparisons": () => mergeSort(Array.from({ length: 300000 }, (_, i) => (i * 7919) % 300007), (a, b) => a - b),
        "work that takes its turns from the memory guard": () => nextTurn(),
      };
      for (const [name, start] of Object.entries(jobs)) {
        const events = [];
        const before = pagesFirst.holds;
        // A page that is read once the job holds for it, as it would wait for ever otherwise
        const job = start().then(() => events.push("job done"));
        const page = pagesFirst.first(async () => {
          while (pagesFirst.holds === before && events.length === 0) {
            await turns(1);
          }
          await turns();
          events.push("page done");
        });
        await Promise.all([job, page]);
        assert.deepStrictEqual(events, ["page done", "job done"], name);
      }
    } finally {
      await pager.close();
    }
  });

  test("A page asked for during an export waits for the chunk under way, not for those after it", async () => {
    // It may hold nothing, so each page opens the file afresh and walks its columns, in many steps
    const pager = await openPager(inventoryParts, { heldBytes: 1 });
    try {
      await pager.page({ offset: 0, limit: 100 });
      for (const [format, pass] of [["csv", "rows"], ["parquet", "census"], ["parquet", "rows"]]) {
        let chunks = 0;
        const waited = [];
        let paging = Promise.resolve();
        let asked = 0;
        await exportParts(format, {
          onProgress: ({ pass: current, rows }) => {
            chunks++;
            // At three points of the pass
            if (current === pass && rows >= [5000, 12000, 20000][asked]) {
              const offset = 100000 * ++asked;
              paging = paging.then(async () => {
                const from = chunks;
                const page = await pager.page({ offset, limit: 100 });
                assert.strictEqual(page.rows.length, 100);
                waited.push(chunks - from);
              });
            }
          },
        });
        await paging;
        assert.strictEqual(waited.length, 3);
        // The least of the three: a job held just before runs for as long before it holds again.
        // Without holds, each page waits for two to four chunks
        assert.ok(Math.min(...waited) <= 1, `${format}, ${pass}: ${waited.join(", ")} chunks were read while the pages waited`);
      }
    } finally {
      await pager.close();
    }
  });

  test("However a page of the Data tab ends, jobs don't wait for it any more", async () => {
    const open = QvdDataFrame.open;
    // A file on a share that stopped answering: its page is read once the test lets it be
    let answer;
    let reading;
    const share = () => {
      const started = new Promise((resolve) => {
        reading = resolve;
      });
      QvdDataFrame.open = async () => ({
        check: async () => ({ fits: true, estimate: {} }),
        rows: () =>
          new Promise((resolve, reject) => {
            answer = { resolve, reject };
            reading();
          }),
        close: async () => {},
      });
      return started;
    };
    const page = { requestId: 1, offset: 0, limit: 10 };
    const ways = {
      failed: async () => {
        answer.reject(new Error("The share has gone"));
      },
      cancelled: async (pages) => {
        pages.cancel(1);
      },
      "superseded by the next": async (pages) => {
        pages.servePage({ ...page, requestId: 2 });
      },
      "of an editor that was closed": async (pages) => {
        await pages.close();
      },
    };
    try {
      for (const [way, end] of Object.entries(ways)) {
        const started = share();
        const pages = createPageServer({ filePath: colors, webview: recordingWebview([]) });
        const served = pages.servePage(page);
        await started;
        assert.strictEqual(pagesFirst.waiting, 1, `a page ${way} is under way`);
        const stuck = answer;
        await end(pages);
        await turns();
        assert.strictEqual(pagesFirst.waiting, 0, `a page ${way} isn't waited for`);
        // The read stops at last, so that the lane of small reads goes on
        stuck.reject(new Error("The share has gone"));
        await served;
        await pages.close();
      }
    } finally {
      QvdDataFrame.open = open;
    }
  });

  test("A page's fields are read in as many calls as their new values need, however many fields there are", () => {
    const { callsFor, CALL_VALUES } = columnScan;
    const fields = (count, unseen) => Array.from({ length: count }, (_, i) => ({ name: `f${i}`, unseen }));
    const sizes = (calls) => calls.map((names) => names.length);

    // Fields of few values share a call, in their order
    assert.deepStrictEqual(callsFor(fields(3, 100), 1000), [["f0", "f1", "f2"]]);
    // Two that together give too many get one each, and one that alone does too
    assert.deepStrictEqual(sizes(callsFor(fields(2, 60), 1000, 100)), [1, 1]);
    assert.deepStrictEqual(sizes(callsFor(fields(2, 1000), 1000, 100)), [1, 1]);
    // Small ones fill a call after a large one, rather than take one each
    assert.deepStrictEqual(
      sizes(callsFor([...fields(1, 1000), ...fields(50, 2)], 1000, 100)),
      [1, 50]
    );
    // Nothing new to read costs no call
    assert.deepStrictEqual(sizes(callsFor([...fields(1, 1000), ...fields(305, 0)], 1000, 100)), [306]);
    // Nor does a field whose last page gave few, as in a table in the order of its dates
    const inOrder = fields(300, 20000).map((field) => ({ ...field, newPerRow: 5 / 13333 }));
    assert.deepStrictEqual(sizes(callsFor(inOrder, 13333)), [300]);
    // A page of few rows holds few of a field's values
    assert.deepStrictEqual(sizes(callsFor(fields(100, 1_000_000), 10, 1000)), [100]);
    // No two calls after one another could have been one, so there are at most twice as many as needed, and one
    for (const [count, symbols, rows] of [[300, 20000, 13333], [100, 10000, 25000], [60, 20000, 66666], [10, 5000000, 172523]]) {
      const values = count * Math.min(symbols, rows);
      assert.ok(callsFor(fields(count, symbols), rows).length <= (2 * values) / CALL_VALUES + 1, `${count} fields`);
    }
    assert.deepStrictEqual(callsFor([], 1000), [[]]);
  });

  test("A scan expects of a page about as many new values as the page before gave", async () => {
    const open = QvdDataFrame.open;
    const [rowCount, chunkRows] = [1000, 100];
    /**
     * Scan ten fields of a file that isn't there, twice, 150 new values a call
     * @param {number} symbols - Each field's distinct values, which its rows hold in their order
     * @returns {Promise<Array<number>>} The calls each page of the two passes took
     */
    const callsAPage = async (symbols) => {
      const fields = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}`, symbols }));
      const calls = new Array((2 * rowCount) / chunkRows).fill(0);
      let page = 0;
      const column = (offset, limit) => ({
        codes: Int32Array.from({ length: limit }, (_, i) => Math.floor(((offset + i) * symbols) / rowCount)),
        symbols: Array.from({ length: symbols }, (_, i) => i),
      });
      QvdDataFrame.open = async () => ({
        columns: async ({ offset, limit }) => {
          calls[page]++;
          return { column: () => column(offset, limit) };
        },
        close: async () => {},
      });
      const scanner = columnScan.openColumnScanner({ filePath: "none.qvd", allowedDir: "." });
      for (let pass = 0; pass < 2; pass++) {
        await scanner.scanFields({ fields, to: rowCount, chunkRows, callValues: 150, onChunk: () => page++ });
      }
      await scanner.close();
      return calls;
    };
    try {
      const nine = new Array(9).fill(1);
      const seen = new Array(10).fill(1);
      // Every row has a value of its own: each page gives 100 new ones a field, more than one field a call
      assert.deepStrictEqual(await callsAPage(1000), [...new Array(10).fill(10), ...seen]);
      // Ten rows share a value. The first page could have given 100 a field, but gave 10
      assert.deepStrictEqual(await callsAPage(100), [10, ...nine, ...seen]);
    } finally {
      QvdDataFrame.open = open;
    }
  });

  test("A scan in many calls gives the values one call gives, and fewer calls once it has seen them", async () => {
    const open = QvdDataFrame.open;
    let calls = 0;
    QvdDataFrame.open = async (...args) => {
      const file = await open.apply(QvdDataFrame, args);
      const columns = file.columns.bind(file);
      file.columns = (options) => {
        calls++;
        return columns(options);
      };
      return file;
    };
    const pager = await openPager(inventoryParts);
    const { fields, rowCount } = pager.header;
    await pager.close();
    const scanned = async (callValues) => {
      const scanner = columnScan.openColumnScanner({ filePath: inventoryParts, allowedDir: legoData });
      const values = fields.map(() => []);
      const counts = [];
      try {
        for (let pass = 0; pass < 2; pass++) {
          calls = 0;
          await scanner.scanFields({
            fields,
            to: rowCount,
            chunkRows: 100000,
            callValues,
            onChunk: ({ columns }) =>
              columns.forEach(({ codes, symbols }, f) => codes.forEach((code) => values[f].push(code < 0 ? null : symbols[code]))),
          });
          counts.push(calls);
        }
      } finally {
        await scanner.close();
      }
      return { values, counts };
    };
    try {
      const pages = Math.ceil(rowCount / 100000);
      const whole = await scanned(Infinity);
      assert.deepStrictEqual(whole.counts, [pages, pages]);
      const split = await scanned(1000);
      assert.ok(split.counts[0] > pages, `${split.counts[0]} calls for ${pages} pages`);
      assert.strictEqual(split.counts[1], pages, "every value is seen: one call a page");
      split.values.forEach((column, f) => assert.deepStrictEqual(column, whole.values[f], fields[f].name));
    } finally {
      QvdDataFrame.open = open;
    }
  });
});
