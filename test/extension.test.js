const assert = require("assert");
const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
const os = require("os");
const Papa = require("papaparse");
const { PATIENCE_MS, watchPages } = require("./shownPages");

const testData = path.join(__dirname, "..", "test-data");
const stockholm = path.join(testData, "stockholm_temp", "stockholm_temp.qvd");

/**
 * The extension, as VS Code has it
 * @returns {vscode.Extension} The extension
 */
function theExtension() {
  const extension = vscode.extensions.getExtension("ptarmiganlabs.ctrl-q-qvd-viewer");
  assert.ok(extension, "VS Code has the extension");
  return extension;
}

/**
 * What the grid says below its first page of 100 rows. The computer's language decides
 * what separates the thousands, if anything
 * @param {number} rows - The file's rows
 * @returns {RegExp} The text
 */
function counterOf(rows) {
  return new RegExp(`^Showing 1-100 of ${String(rows).replace(/\B(?=(\d{3})+$)/g, "\\D?")} rows$`);
}

suite("Extension Test Suite", () => {
  suiteSetup(() => theExtension().activate());

  test("A QVD's header gives its rows and its fields", async () => {
    const { default: QvdReader } = await import("../src/qvdReader.mjs");
    const { metadata, columns, totalRows } = await new QvdReader().readHeader(stockholm);

    // As the file's own XML header says, and as many rows as the CSV it was made from
    assert.strictEqual(totalRows, 98543);
    assert.strictEqual(metadata.noOfRecords, 98543);
    assert.deepStrictEqual(columns, ["date", "raw", "homo", "adjust", "site"]);
    assert.deepStrictEqual(
      metadata.fields.map(({ name, noOfSymbols }) => [name, noOfSymbols]),
      [
        ["date", 98543],
        ["raw", 513],
        ["homo", 507],
        ["adjust", 505],
        ["site", 3],
      ]
    );
  });

  test("QVD Reader - File Opened Through a Symlink", async function () {
    // qvdjs checks the file's real path, so a link in another directory must still open
    const target = path.join(__dirname, "..", "test-data", "lego", "colors.qvd");
    const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-link-"));
    const link = path.join(linkDir, "colors-link.qvd");

    try {
      try {
        fs.symlinkSync(target, link);
      } catch (error) {
        // Creating a symlink needs extra rights on Windows
        if (error.code === "EPERM") {
          this.skip();
        }
        throw error;
      }

      const { openPager } = await import("../src/qvdPager.mjs");
      const pager = await openPager(link);
      try {
        const page = await pager.page({ offset: 0, limit: 10 });
        assert.strictEqual(page.rows.length, 10);
      } finally {
        await pager.close();
      }
    } finally {
      fs.rmSync(linkDir, { recursive: true, force: true });
    }
  });

  test("The extension is active, and every command it contributes is there to run", async () => {
    const extension = theExtension();
    assert.strictEqual(extension.isActive, true);

    const contributed = extension.packageJSON.contributes.commands.map(({ command }) => command);
    assert.ok(contributed.includes("ctrl-q-qvd-viewer.about"));
    const commands = await vscode.commands.getCommands(true);
    assert.deepStrictEqual(contributed.filter((command) => !commands.includes(command)), []);
  });

  test("The logger writes each message to its output channel, with its level and data", () => {
    const { logger } = theExtension().exports;
    const channel = logger.getOutputChannel();
    assert.strictEqual(channel.name, "Ctrl-Q QVD Viewer");

    const lines = [];
    logger.outputChannel = { appendLine: (line) => lines.push(line) };
    try {
      logger.log("a message");
      logger.warn("a warning", { rows: 3 });
      logger.error("an error", new Error("why"));
    } finally {
      logger.outputChannel = channel;
    }
    const texts = lines.map((line) => line.replace(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\]/, "[time]"));
    assert.deepStrictEqual(texts.slice(0, 5), [
      "[time] [INFO] a message",
      "[time] [WARN] a warning",
      '  Data: {\n  "rows": 3\n}',
      "[time] [ERROR] an error",
      "  Error: why",
    ]);
    assert.match(texts[5], /^ {2}Stack: Error: why\n/);
    assert.strictEqual(texts.length, 6);
  });
});

// The built extension, in the VS Code window the tests run in: the other suites open their
// editors on stand-ins for VS Code's panel and for the page
suite("Integration Test Suite", () => {
  let editor;

  suiteSetup(() => theExtension().activate());

  setup(() => {
    editor = watchPages();
  });

  // Also after a test that failed or took too long
  teardown(() => editor.stop());

  /**
   * Check that a page is the viewer's, and that nothing went wrong in it
   * @param {object} page - The page
   */
  function assertNoFailure(page) {
    assert.strictEqual(page.shows.failure, null);
    assert.deepStrictEqual(page.shows.errors, []);
    assert.deepStrictEqual(page.asked.filter(({ level }) => level === "error"), []);
    assert.deepStrictEqual(page.told.filter(({ command }) => command === "pageFailed"), []);
  }

  test("A QVD opens with its fields and its first page of rows drawn", async function () {
    this.timeout(2 * PATIENCE_MS);
    const page = await editor.open(stockholm);
    await editor.until(page, ({ shows }) => shows.rowCount > 0 && shows.counter, "The rows");

    // The first and the hundredth row of stockholm_temp.csv
    const { headings, rowCount, firstRow, lastRow, counter } = page.shows;
    assert.deepStrictEqual(headings, ["date", "raw", "homo", "adjust", "site"]);
    assert.strictEqual(rowCount, 100);
    assert.deepStrictEqual(firstRow, ["1756-01-01", "-8.7", "-8.7", "-8.7", "1"]);
    assert.deepStrictEqual(lastRow, ["1756-04-09", "-999", "-0.2", "-0.2", "2"]);
    assert.match(counter, counterOf(98543));
    assertNoFailure(page);
  });

  test("A QVD with no rows opens with its fields, and says that it has none", async function () {
    this.timeout(2 * PATIENCE_MS);
    const page = await editor.open(path.join(testData, "misc", "empty_qvd.qvd"));
    await editor.until(page, ({ shows }) => shows.counter && shows.placeholder, "That there are no rows");

    const { headings, rowCount, counter, placeholder } = page.shows;
    assert.deepStrictEqual(headings, ["Country", "Year", "Sales"]);
    assert.strictEqual(rowCount, 0);
    assert.strictEqual(counter, "No rows");
    assert.strictEqual(placeholder, "This QVD has no rows.");
    assertNoFailure(page);
  });

  test("A damaged QVD opens with a page that says so, and no grid", async function () {
    this.timeout(2 * PATIENCE_MS);
    const page = await editor.open(path.join(testData, "misc", "damaged.qvd"));
    await editor.until(page, ({ shows }) => shows.failure, "Why it can't be shown");

    const { failure, headings, counter, errors } = page.shows;
    assert.deepStrictEqual(failure, {
      kind: "damaged",
      title: "This QVD file appears to be corrupted or damaged",
      buttons: ["Retry", "Show Logs"],
    });
    assert.deepStrictEqual(headings, []);
    assert.strictEqual(counter, null);
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(page.asked, [], "it asks for no rows");
  });

  test("QVDs opened one after another each show their own fields and rows", async function () {
    this.timeout(4 * PATIENCE_MS);
    for (const name of ["colors", "sets", "themes"]) {
      // The CSV each was made from
      const csv = fs.readFileSync(path.join(testData, "lego", `${name}.csv`), "utf8");
      const [fields, ...rows] = Papa.parse(csv, { skipEmptyLines: true }).data;
      const page = await editor.open(path.join(testData, "lego", `${name}.qvd`));
      await editor.until(page, ({ shows }) => shows.rowCount > 0 && shows.counter, `${name}'s rows`);

      const { headings, rowCount, firstRow, lastRow, counter } = page.shows;
      assert.deepStrictEqual(headings, fields, name);
      assert.strictEqual(rowCount, 100, name);
      assert.deepStrictEqual(firstRow, rows[0], name);
      assert.deepStrictEqual(lastRow, rows[99], name);
      assert.match(counter, counterOf(rows.length), name);
      assertNoFailure(page);
    }
  });
});
