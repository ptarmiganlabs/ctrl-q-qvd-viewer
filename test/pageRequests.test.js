// What the extension answers to what a page asks for, where the code behind the answer is
// tested without VS Code, in temporalCadence, views, memoryGuard and profileIdentity.test.js.
// The answers are sent by code that imports VS Code's API, which those can't if they are to
// run in test/runUnit.mjs, too.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { recordingWebview } = require("./fakes");
const { fixture } = require("./viewRows");

// The ESM modules, imported in suiteSetup
let createPageServer;
let profileFields;
let profileFile;
let profileReadFailure;
let QvdReader;
let setupMessageHandler;

const testData = path.join(__dirname, "..", "test-data");

suite("Page Requests Test Suite", () => {
  let dir;

  suiteSetup(async function () {
    this.timeout(60_000);
    ({ createPageServer } = await import("../src/webview/pageServer.mjs"));
    ({ profileFields, profileFile } = await import("../src/qvdProfiler.mjs"));
    ({ profileReadFailure, setupMessageHandler } = await import("../src/webview/messageHandler.mjs"));
    ({ default: QvdReader } = await import("../src/qvdReader.mjs"));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-requests-"));
  });

  suiteTeardown(() => {
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("The page server sorts and searches as the grid asks, and says how far it has got", async () => {
    const { QvdDataFrame, QvdDual } = await import("qvdjs");
    const file = path.join(dir, "views.qvd");
    const { columns, rows: written } = fixture((number, text) => new QvdDual(number, text));
    await new QvdDataFrame(written, columns).toQvd(file, { allowedDir: dir });
    const messages = [];
    const pages = createPageServer({ filePath: file, webview: recordingWebview(messages), locale: "sv" });
    try {
      await pages.servePage({ requestId: 1, offset: 0, limit: 5, search: "item", sort: { fieldIndex: 0 } });
      await pages.servePage({ requestId: 2, offset: 0, limit: 5, sort: { fieldIndex: 9 } });
    } finally {
      await pages.close();
    }
    const rows = messages.find((message) => message.command === "pageRows");
    assert.strictEqual(rows.requestId, 1);
    assert.strictEqual(rows.totalRows, 3);
    assert.strictEqual(rows.fileRows, 10);
    assert.deepStrictEqual(
      rows.rows.map((row) => row[0]),
      ["Item 9", "Item 9", "Item 10"]
    );
    const progress = messages.filter((message) => message.command === "pageProgress" && message.requestId === 1);
    assert.ok(progress.some((message) => /^Searching Name \(field 1 of 5\)…$/.test(message.text)));
    assert.ok(progress.some((message) => /^Sorting by Name/.test(message.text)));
    assert.ok(progress.every((message) => message.fraction >= 0 && message.fraction <= 1));
    // A field the file doesn't have
    const refused = messages.find((message) => message.requestId === 2);
    assert.strictEqual(refused.command, "pageFailed");
    assert.strictEqual(refused.failure.kind, "option");
  });

  /**
   * Ask the message handler to profile fields, as the page does
   * @param {string} file - The QVD
   * @param {Array<string>} fieldNames - The fields
   * @returns {Promise<object>} The message it answers with
   */
  async function profileThroughHandler(file, fieldNames) {
    let onMessage;
    const answers = [];
    const panel = {
      webview: {
        onDidReceiveMessage: (listener) => (onMessage = listener),
        postMessage: (message) => answers.push(message),
      },
    };
    setupMessageHandler(panel, file, null, {}, async () => {}, null);
    await onMessage({ command: "profileFields", fieldNames, maxUniqueValues: 1000 });
    // Besides its answer, the page is told its buttons are busy, and then free again
    const states = answers.filter((answer) => answer.command === "jobState").map((answer) => answer.busy);
    assert.deepStrictEqual(states, ["profile", null]);
    const others = answers.filter((answer) => answer.command !== "jobState");
    assert.strictEqual(others.length, 1);
    return others[0];
  }

  test("Profiling the file's fields answers with their results", async () => {
    const file = path.join(testData, "lego", "themes.qvd");
    const answer = await profileThroughHandler(file, ["name", "parent_id"]);

    assert.strictEqual(answer.command, "profilingResults");
    assert.deepStrictEqual(answer.results.fields.map(({ fieldName }) => fieldName), ["name", "parent_id"]);
    // Which profileIdentity.test.js compares with the reference's, for every field of this file
    assert.deepStrictEqual(answer.results, await profileFile(file, ["name", "parent_id"]));
  });

  test("A file that can't be read answers with why", async () => {
    const answer = await profileThroughHandler(path.join(testData, "misc", "damaged.qvd"), ["x"]);

    assert.strictEqual(answer.command, "profilingError");
    assert.ok(answer.error.startsWith("Failed to read QVD:"), answer.error);
  });

  test("Profile says what didn't fit, and offers no rows", () => {
    const refusal = { rows: 1975108, totalRows: 1975108, fitRows: 800000, forCaller: false };
    assert.ok(profileReadFailure({ error: "x", refusal }).startsWith("Failed to read QVD: Reading all"));
    assert.ok(!profileReadFailure({ error: "x", refusal }).includes("would fit"));
  });

  test("The Markdown report says what a field's gaps are counted in, as the visual-analysis panel does", async () => {
    const firstsOfMonths = Array.from({ length: 36 }, (_, month) => new Date(Date.UTC(2021, month, 1)).toISOString().slice(0, 10));
    const profiled = (dates) => profileFields(dates.map((date) => ({ date })), ["date"]).fields[0];
    const monthly = () => profiled(firstsOfMonths.filter((date) => date !== "2022-05-01" && date !== "2022-06-01"));
    const withFarDate = () => profiled([...firstsOfMonths, "9999-12-31"]);
    const scattered = () =>
      profiled(["2024-01-01", "2024-01-15", "2024-03-02", "2024-03-20", "2024-07-04", "2024-08-30"]);
    const report = async (fieldResult) => {
      const panel = { webview: recordingWebview() };
      const opened = [];
      const listening = vscode.workspace.onDidOpenTextDocument((document) => opened.push(document));
      try {
        setupMessageHandler(panel, path.join(__dirname, "monthly.qvd"), new QvdReader(), {}, async () => {}, null);
        await panel.webview.listener({ command: "openProfilingInWindow", fieldResult, displayType: "markdown" });
      } finally {
        listening.dispose();
      }
      const documents = opened.filter((document) => document.isUntitled && document.languageId === "markdown");
      assert.strictEqual(documents.length, 1);
      const text = documents[0].getText();
      await vscode.window.showTextDocument(documents[0]);
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
      return text;
    };
    // As the page sends it: its dates as text
    const text = await report(JSON.parse(JSON.stringify(monthly())));
    for (const line of ["| Cadence | Monthly |", "| Gap Count | 1 |", "| Coverage | 94.4% (34 of 36 months) |", "| Largest Gap | 2 missing months |"]) {
      assert.ok(text.includes(line), line);
    }
    const none = await report(JSON.parse(JSON.stringify(scattered())));
    for (const line of ["| Cadence | No regular calendar unit |", "| Has Gaps | Not counted: no cadence |"]) {
      assert.ok(none.includes(line), line);
    }
    assert.ok(!text.includes("Left Out") && !none.includes("Left Out"), "no dates left out, no line for them");
    const far = await report(JSON.parse(JSON.stringify(withFarDate())));
    assert.ok(far.includes("| Left Out | 1 date far from the rest: 9999-12-31 (1 row) |"));
  });
});
