const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { recordingWebview } = require("./fakes.js");

let vscode;
let setupMessageHandler;
let QvdReader;
let QvdDataFrame;
let noticeText;

const root = path.join(__dirname, "..");
const LINK = "[Explorer](command:workbench.view.explorer)";
// What VS Code 1.107 and 1.151 make links of in a notification: parseLinkedText()
const LINK_REGEX = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^)\s]+)(?: (["'])(.+?)(\3))?\)/gi;
const linksIn = (text) => text.match(LINK_REGEX) ?? [];
const asRead = (text) => text.replaceAll("\u2060", "");

/**
 * Every file with the extension's own code
 * @param {string} folder - Where to look
 * @returns {Array<string>} Their paths
 */
const sourcesIn = (folder) =>
  fs
    .readdirSync(folder, { recursive: true })
    .map((name) => path.join(folder, name))
    .filter((name) => /\.m?js$/.test(name));

suite("Notices Test Suite", () => {
  let dir;
  let told;
  let saveTo;
  let restore;

  suiteSetup(async () => {
    vscode = await import("vscode");
    ({ setupMessageHandler } = await import("../src/webview/messageHandler.mjs"));
    ({ default: QvdReader } = await import("../src/qvdReader.mjs"));
    ({ QvdDataFrame } = await import("qvdjs"));
    ({ noticeText } = await import("../src/notices.mjs"));
  });

  setup(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-notices-")));
    told = [];
    const { window } = vscode;
    const tell = async (message) => void told.push(message);
    const answers = {
      showInformationMessage: tell,
      showWarningMessage: tell,
      showErrorMessage: tell,
      showSaveDialog: async () => saveTo && vscode.Uri.file(saveTo),
      showQuickPick: async (items) => items[0],
      withProgress: async ({ title }, task) => {
        const report = ({ message }) => told.push(`${title}: ${message}`);
        return task({ report }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) });
      },
    };
    const saved = Object.fromEntries(Object.keys(answers).map((name) => [name, window[name]]));
    Object.assign(window, answers);
    restore = () => Object.assign(window, saved);
  });

  teardown(() => {
    restore();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /**
   * A QVD whose one field has a link for its name, as the editor of a version whose name
   * has one shows it: Windows lets no file on disk be called that
   * @param {object} [options]
   * @param {string} [options.read] - What to read in its place
   * @param {Array<string>} [options.fields] - The names of its fields
   * @returns {Promise<{send: function(object): Promise<void>, field: string, posted: Array<object>, holds: function(): number}>}
   *   What sends a message from its page, the first field's name, what its page is told, and
   *   how many now hold the copy it is read from
   */
  async function editorWithLinks({ read, fields = [`Amount ${LINK}`] } = {}) {
    const [field] = fields;
    const copy = path.join(dir, "1.qvd");
    await new QvdDataFrame([1, 2, 2].map((value) => fields.map(() => value)), fields).toQvd(copy, { allowedDir: dir });
    let holds = 0;
    const file = {
      onDisk: false,
      name: `sales.qvd (${LINK})`,
      stem: "sales",
      where: `sales.qvd (${LINK})`,
      folder: () => null,
      hold: () => {
        holds++;
        return { path: read ?? copy, release: () => void holds--, isShown: () => true };
      },
      clean: (text) => text,
    };
    const posted = [];
    const webview = recordingWebview(posted);
    setupMessageHandler({ webview }, file, new QvdReader(), {}, async () => {}, null);
    return { send: (message) => webview.listener(message), field, posted, holds: () => holds };
  }

  test("A notification's text is plain text, never a link, and otherwise as it is", () => {
    const links = [
      LINK,
      `x ${LINK}${LINK}.qvd`,
      '[a](command:workbench.view.explorer "title")',
      "[a](https://example.com)",
      "[a](FILE:///a.txt)",
    ];
    for (const text of links) {
      assert.ok(linksIn(text).length > 0, `${text} is a link to begin with`);
      assert.deepStrictEqual(linksIn(noticeText(text)), [], text);
      assert.strictEqual(asRead(noticeText(text)), text);
    }
    for (const text of ["Data exported to C:\\data\\sales [2] (copy).csv", "Export failed: a] (b)", ""]) {
      assert.strictEqual(noticeText(text), text, "other text is left alone");
    }
    assert.strictEqual(noticeText(undefined), "undefined");
  });

  test("An export and profiling show the names of files, fields and folders as plain text", async () => {
    const { send, field } = await editorWithLinks();
    // Windows allows no colon in a name, so there the brackets alone are looked for
    const folder = path.join(dir, process.platform === "win32" ? "[a](b)" : LINK);
    fs.mkdirSync(folder);
    saveTo = path.join(folder, "sales.csv");
    await send({ command: "exportData", format: "csv" });
    await send({ command: "profileFields", fieldNames: [field] });
    saveTo = path.join(dir, "[a](b).qvs");
    const profilingResults = [
      { fieldName: field, totalRows: 3, uniqueValues: 2, nullCount: 0, distributions: [{ value: "2", count: 2, percentage: "66.67" }] },
    ];
    await send({ command: "exportProfilingQvs", profilingResults });
    // It can't be written where there is a folder already
    saveTo = folder;
    await send({ command: "exportData", format: "csv" });
    await send({ command: "exportProfilingQvs", profilingResults });

    const read = told.map(asRead);
    for (const [what, there] of Object.entries({
      "an export's progress": (text) => text.startsWith(`Exporting sales.qvd (${LINK}) to `),
      "where an export was saved": (text) => text === `Data exported to ${vscode.Uri.file(path.join(folder, "sales.csv")).fsPath}`,
      "a field being profiled": (text) => text.startsWith(`Profiling sales.qvd (${LINK}): Profiling ${field} (1 of 1)`),
      "where a script was saved": (text) => text === "Profiling script exported to [a](b).qvs",
      "a failed export": (text) => text.startsWith("Export failed: "),
      "a failed script": (text) => text.startsWith("Failed to export profiling script: "),
    })) {
      assert.ok(read.some(there), `${what} was told: ${JSON.stringify(read, null, 1)}`);
    }
    told.forEach((text) => assert.ok(!text.includes("]("), text));
  });

  test("What is wrong with a setting, or with reading a file, is told as plain text", async () => {
    // As the export says it of a time zone it doesn't know
    const { default: exporter } = await import("../src/exporters/index.mjs");
    const { exportData } = exporter;
    const { send } = await editorWithLinks();
    try {
      exporter.exportData = async () => {
        throw Object.assign(new Error(`The setting names "${LINK}", which isn't a time zone`), {
          setting: "ctrl-q-qvd-viewer.exportTimeZone",
        });
      };
      await send({ command: "exportData", format: "parquet" });
    } finally {
      exporter.exportData = exportData;
    }
    const missing = await editorWithLinks({ read: path.join(dir, "[a](b)", "none.qvd") });
    await missing.send({ command: "exportData", format: "csv" });
    await missing.send({ command: "exportData", format: "qlik" });
    const errors = told.map(asRead).filter((text) => /^(Export failed|Failed to read)/.test(text));
    assert.ok(errors.some((text) => text.includes(LINK)), JSON.stringify(told));
    assert.ok(errors.length >= 2, JSON.stringify(told));
    told.forEach((text) => assert.ok(!text.includes("]("), text));
  });

  test("A field's name in an export's failure is told as plain text", async () => {
    // As SQLite says it of a name that a table has already, which no export gives it now
    const { default: exporter } = await import("../src/exporters/index.mjs");
    const { exportData } = exporter;
    const { send, field } = await editorWithLinks({ fields: [LINK] });
    try {
      exporter.exportData = async () => {
        throw new Error(`SQLite export failed: duplicate column name: ${field}`);
      };
      await send({ command: "exportData", format: "sqlite" });
    } finally {
      exporter.exportData = exportData;
    }
    const failure = told.find((text) => text.startsWith("Export failed: "));
    assert.ok(failure && asRead(failure).toUpperCase().includes(LINK.toUpperCase()), JSON.stringify(told));
    assert.deepStrictEqual(linksIn(failure), []);
  });

  test("An export is over once its file is written, however long its message stays", async () => {
    const { send, field, posted, holds } = await editorWithLinks();
    // VS Code answers a message with a button once the button is clicked or the message closed
    const messages = [];
    vscode.window.showInformationMessage = (text, button) =>
      new Promise((answer) => messages.push({ text, button, answer }));
    const jobs = () => posted.filter(({ command }) => command === "jobState").map(({ busy }) => busy);

    saveTo = path.join(dir, "sales.csv");
    send({ command: "exportData", format: "csv" });
    const deadline = Date.now() + 10000;
    while (jobs().length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.deepStrictEqual(messages.map(({ button }) => button), ["Open Folder"], JSON.stringify(told));
    assert.deepStrictEqual(jobs(), ["export", null], "the page's buttons are free while the message shows");
    assert.strictEqual(holds(), 0, "nothing keeps the copy that was read");
    await send({ command: "profileFields", fieldNames: [field] });
    assert.ok(posted.some(({ command }) => command === "profilingResults"), "profiling runs while the message shows");
    saveTo = path.join(dir, "sales.json");
    await send({ command: "exportData", format: "json" });
    assert.ok(fs.existsSync(saveTo), "so does another export");
  });

  test("The button of a message about a saved file opens the file's folder, whenever it is clicked", async () => {
    const { send, field } = await editorWithLinks();
    const messages = [];
    vscode.window.showInformationMessage = (text, button) =>
      new Promise((answer) => messages.push({ text, button, answer }));
    const { executeCommand } = vscode.commands;
    const opened = [];
    vscode.commands.executeCommand = async (command, uri) => void opened.push([command, uri.fsPath]);
    try {
      const folders = ["first", "second", "third"].map((name) => path.join(dir, name));
      folders.forEach((folder) => fs.mkdirSync(folder));
      const profilingResults = [
        { fieldName: field, totalRows: 3, uniqueValues: 2, nullCount: 0, distributions: [{ value: "2", count: 2, percentage: "66.67" }] },
      ];
      for (const [i, message] of [
        { command: "exportData", format: "csv" },
        { command: "exportData", format: "json" },
        { command: "exportProfilingQvs", profilingResults },
      ].entries()) {
        saveTo = path.join(folders[i], "sales.txt");
        await send(message);
      }
      assert.deepStrictEqual(messages.map(({ button }) => button), Array(3).fill("Open Folder"), JSON.stringify(told));
      // The last first, and one closed without its button
      messages[2].answer("Open Folder");
      messages[1].answer(undefined);
      messages[0].answer("Open Folder");
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepStrictEqual(opened, [
        ["revealFileInOS", vscode.Uri.file(folders[2]).fsPath],
        ["revealFileInOS", vscode.Uri.file(folders[0]).fsPath],
      ]);
    } finally {
      vscode.commands.executeCommand = executeCommand;
    }
  });

  test("Every notification is shown by the module that makes its text plain", () => {
    const shows = /\.(show(Information|Warning|Error)Message|withProgress)\(/;
    const showing = sourcesIn(path.join(root, "src")).filter((file) => shows.test(fs.readFileSync(file, "utf8")));
    // withJobProgress() is handed what shows its notification
    assert.deepStrictEqual(showing.map((file) => path.basename(file)).sort(), ["editorJobs.mjs", "notices.mjs"]);
  });
});
