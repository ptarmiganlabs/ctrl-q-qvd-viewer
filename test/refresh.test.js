const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakePanel } = require("./fakes");

const root = path.join(__dirname, "..");
const lego = path.join(root, "test-data", "lego");
const colors = path.join(lego, "colors.qvd");
const sets = path.join(lego, "sets.qvd");

// How long a test waits for something that may take a while, such as VS Code's watcher
// starting on a busy machine. What it waits for ends the wait, so only a failure takes it all.
const PATIENCE_MS = 45_000;
// How often a test writes a file again until its change is heard: a watcher hears nothing
// of what is written while it starts. Longer than it takes to tell that a write is over.
const AGAIN_MS = 2500;

// VS Code's API as the extension's modules import it: what require() gives is another
// object in VS Code 1.105, so what a test replaces there wouldn't reach them
let vscode;
let QvdEditorProvider;
let QvdReader;
let createFileFollower;
let pathToWatch;

/**
 * Wait until something holds
 * @param {function(): *} holds - Whether it does: anything but a falsy value
 * @param {string} what - What it is, for the failure
 * @param {function(): void} [again] - Done now and then meanwhile
 * @returns {Promise<*>} What holds gave
 */
async function until(holds, what, again) {
  const start = Date.now();
  let lastAgain = start;
  for (;;) {
    const value = holds();
    if (value) {
      return value;
    }
    assert.ok(Date.now() - start < PATIENCE_MS, `${what} never came`);
    if (again && Date.now() - lastAgain >= AGAIN_MS) {
      lastAgain = Date.now();
      again();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Rewrite a file, and wait until its editor's page is told
 * @param {string} filePath - The file
 * @param {function(): string|undefined} last - The state its page was told last
 * @returns {Promise<void>}
 */
async function rewritten(filePath, last) {
  const write = () => fs.copyFileSync(sets, filePath);
  write();
  await until(() => last() === "changed", "the change", write);
}

/** Let every promise and event that is ready run */
async function settled() {
  for (let turn = 0; turn < 20; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Open a file in an editor of its own, with VS Code's panel stood in for
 * @param {string|vscode.Uri} file - The file
 * @param {object} [provider] - The provider
 * @returns {Promise<{panel: object, provider: object, states: function(): Array<string>, last: function(): string|undefined}>}
 *   The editor. states: what its page was told of the file, in order
 */
async function openEditor(file, provider = newProvider()) {
  const panel = fakePanel();
  const uri = typeof file === "string" ? vscode.Uri.file(file) : file;
  await provider.resolveCustomEditor({ uri }, panel, {});
  const states = () => panel.messages.filter(({ command }) => command === "fileState").map(({ state }) => state);
  return { panel, provider, states, last: () => states().at(-1) };
}

function newProvider() {
  return new QvdEditorProvider({ extensionPath: root, extensionUri: vscode.Uri.file(root) });
}

/** The version of the file a page was made from */
const versionOf = (html) => JSON.parse(/const headerKey = (.*);/.exec(html)[1]);
const isViewer = (html) => html.includes("Ctrl-Q QVD File Viewer");
const kindOf = (html) => /data-kind="([^"]+)"/.exec(html)?.[1];

suite("Refresh Test Suite", () => {
  let dir;
  let open = [];

  suiteSetup(async function () {
    this.timeout(60_000);
    vscode = await import("vscode");
    ({ default: QvdEditorProvider } = await import("../src/qvdEditorProvider.mjs"));
    ({ default: QvdReader } = await import("../src/qvdReader.mjs"));
    ({ createFileFollower, pathToWatch } = await import("../src/webview/fileFollower.mjs"));
    await vscode.extensions.getExtension("ptarmiganlabs.ctrl-q-qvd-viewer").activate();
  });

  setup(function () {
    this.timeout(PATIENCE_MS + 15_000);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-refresh-")));
    open = [];
  });

  teardown(() => {
    open.forEach(({ panel }) => panel.close());
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /**
   * Open a file, to be closed after the test
   * @param {string|vscode.Uri} file - The file
   * @param {object} [provider] - The provider
   * @returns {Promise<object>} As openEditor() gives it
   */
  async function editorOn(file, provider) {
    const editor = await openEditor(file, provider);
    open.push(editor);
    return editor;
  }

  /**
   * A copy of a test QVD
   * @param {string} [name] - Its name
   * @param {string} [from] - The QVD
   * @returns {string} Its path
   */
  function copy(name = "a.qvd", from = colors) {
    const filePath = path.join(dir, name);
    fs.copyFileSync(from, filePath);
    return filePath;
  }

  test("VS Code's watcher tells of a file that is rewritten, deleted, made again and replaced, whatever its name", async function () {
    this.timeout(4 * PATIENCE_MS);
    // A clock without the look ten seconds after a page is made, so that only events count
    const clock = {
      now: () => performance.now(),
      setTimeout: (fn, ms) => (ms > 5000 ? null : setTimeout(fn, ms)),
      clearTimeout: (timer) => clearTimeout(timer),
    };
    const names = ["Sales [2026].qvd", "{a,b} (1).qvd", "Åäö 'x'.qvd"];
    await Promise.all(
      names.map(async (name) => {
        const filePath = copy(name);
        const closed = new AbortController();
        const panel = fakePanel();
        const follower = createFileFollower({
          vscode,
          filePath,
          webviewPanel: panel,
          signal: closed.signal,
          showFile: async () => {},
          clock,
        });
        const last = () => panel.messages.at(-1)?.state;
        try {
          follower.shown(await follower.version());
          // Again until it is heard: VS Code's watcher takes a moment to start
          await until(() => last() === "changed", `${name} rewritten`, () => fs.copyFileSync(sets, filePath));
          fs.rmSync(filePath);
          await until(() => last() === "gone", `${name} deleted`);
          fs.copyFileSync(colors, filePath);
          await until(() => last() === "changed", `${name} made again`);
          follower.shown(await follower.version());
          panel.messages.length = 0;
          const other = path.join(dir, `new ${name}`);
          fs.copyFileSync(sets, other);
          fs.renameSync(other, filePath);
          await until(() => last() === "changed", `${name} replaced`);
        } finally {
          closed.abort();
          follower.dispose();
        }
      })
    );
  });

  test("VS Code watches the file's real path, but a mapped drive's own", () => {
    const composed = "/data/\u00c5r.qvd";
    const decomposed = "/data/A\u030ar.qvd";
    assert.strictEqual(pathToWatch("/links/a.qvd", "/data/a.qvd", "linux"), "/data/a.qvd");
    assert.strictEqual(pathToWatch("/links/a.qvd", null, "linux"), "/links/a.qvd");
    // macOS takes the two for one name, and VS Code reports the composed one
    assert.strictEqual(pathToWatch(decomposed, decomposed, "darwin"), composed);
    assert.strictEqual(pathToWatch(decomposed, decomposed, "linux"), decomposed, "another file there");
    assert.strictEqual(pathToWatch("Z:\\a.qvd", "\\\\server\\share\\a.qvd", "win32"), "Z:\\a.qvd");
    assert.strictEqual(pathToWatch("\\\\server\\share\\a.qvd", "\\\\server\\share\\a.qvd", "win32"), "\\\\server\\share\\a.qvd");
    assert.strictEqual(pathToWatch("C:\\links\\a.qvd", "D:\\data\\a.qvd", "win32"), "D:\\data\\a.qvd");
  });

  test("A rewritten file is told of, and shown with what the page holds only once that is asked for", async function () {
    this.timeout(2 * PATIENCE_MS);
    const filePath = copy();
    const { panel, last } = await editorOn(filePath);
    assert.strictEqual(panel.pages.length, 1);
    assert.ok(panel.pages[0].includes('id="refresh-btn"'), "the page has a Refresh button");
    await rewritten(filePath, last);
    await settled();
    assert.strictEqual(panel.pages.length, 1, "the page is left as it was");

    const keep = { tab: "schema", firstRow: 300, search: "</script><b>", sort: { field: "name", descending: true }, ticked: ["year", "rgb"] };
    await panel.send({ command: "showFile", keep });
    assert.strictEqual(panel.pages.length, 2);
    const html = panel.pages[1];
    assert.strictEqual(versionOf(html), (await new QvdReader().readHeader(filePath)).key);
    assert.ok(html.includes("const totalRowsInFile = 11673;"));
    const kept = JSON.parse(/const kept = (.*);/.exec(html)[1]);
    assert.strictEqual(kept.tab, "schema");
    assert.strictEqual(kept.search, "</script><b>");
    assert.deepStrictEqual(kept.sort, { fieldIndex: 1, descending: true });
    assert.deepStrictEqual(kept.ticked, ["year"], "rgb was a field of the old file");
    assert.ok(!html.includes("</script><b>"));

    // Followed from the new version on: asked, nothing has changed
    panel.messages.length = 0;
    await panel.send({ command: "refresh" });
    assert.deepStrictEqual(panel.messages, [{ command: "fileState", state: "same" }]);
    assert.strictEqual(panel.pages.length, 2);
  });

  test("A file that changes again before it is shown leaves the page alone, and is told of anew", async function () {
    this.timeout(2 * PATIENCE_MS);
    const filePath = copy();
    const { panel, states, last } = await editorOn(filePath);
    await rewritten(filePath, last);
    for (const [what, write] of [
      ["half written", () => fs.writeFileSync(filePath, fs.readFileSync(sets).subarray(0, 100_000))],
      ["gone", () => fs.rmSync(filePath)],
      ["another version", () => fs.copyFileSync(colors, filePath)],
    ]) {
      const told = states().length;
      write();
      await panel.send({ command: "showFile", keep: {} });
      assert.strictEqual(panel.pages.length, 1, what);
      await until(() => states().length > told, `the state once ${what}`);
      assert.strictEqual(panel.pages.length, 1, what);
    }
    await until(() => last() === "changed", "the last version");
    await panel.send({ command: "showFile", keep: {} });
    assert.strictEqual(panel.pages.length, 2);
  });

  test("A new file whose header the viewer can't read says why, once, rather than being tried for ever", async function () {
    this.timeout(2 * PATIENCE_MS);
    const filePath = copy();
    const { panel, provider, states, last } = await editorOn(filePath);
    await rewritten(filePath, last);
    const { qvdReader } = provider;
    let error;
    provider.qvdReader = {
      readHeader: async () => {
        throw error;
      },
    };
    // Held by another program for now: the page stays, and is told once more. EAGAIN is
    // what macOS says of a file on a network share while Qlik stores it.
    for (const code of ["EBUSY", "EAGAIN"]) {
      error = Object.assign(new Error("in use"), { code });
      const told = states().length;
      await panel.send({ command: "showFile", keep: {} });
      assert.strictEqual(panel.pages.length, 1, code);
      await until(() => states().length > told, `the state after ${code}`);
    }
    error = new TypeError("Cannot read properties of undefined");
    await panel.send({ command: "showFile", keep: {} });
    assert.strictEqual(panel.pages.length, 2);
    assert.strictEqual(kindOf(panel.pages[1]), "viewer");
    provider.qvdReader = qvdReader;
  });

  test("A tab hidden while its answer was on the way is answered once it is shown", async function () {
    this.timeout(PATIENCE_MS);
    const { panel } = await editorOn(copy());
    await panel.send({ command: "refresh" });
    panel.messages.length = 0;
    panel.show(false);
    panel.show(true);
    assert.deepStrictEqual(panel.messages[0], { command: "fileState", state: "same" });
  });

  test("An error page shows the file by itself, once it is there and whole", async function () {
    this.timeout(3 * PATIENCE_MS);
    const filePath = path.join(dir, "late [1].qvd");
    const { panel } = await editorOn(filePath);
    assert.strictEqual(kindOf(panel.pages.at(-1)), "missing");
    const bytes = fs.readFileSync(sets);
    const viewer = (editor) => () => isViewer(editor.panel.pages.at(-1));
    const write = (to) => () => {
      fs.writeFileSync(to, bytes.subarray(0, 3000));
      fs.appendFileSync(to, bytes.subarray(3000));
    };
    write(filePath)();
    await until(viewer({ panel }), "the viewer", write(filePath));
    // It was never told what an error page has no use for
    assert.ok(!panel.messages.some(({ command }) => command === "fileState"));

    // Its header half written when it is opened, as while a reload stores it
    const half = path.join(dir, "half.qvd");
    fs.writeFileSync(half, bytes.subarray(0, 3000));
    const early = await editorOn(half);
    assert.strictEqual(kindOf(early.panel.pages.at(-1)), "damaged");
    write(half)();
    await until(viewer(early), "the viewer, once it was whole", write(half));

    // Gone, once an error page shows
    const other = path.join(dir, "damaged.qvd");
    fs.writeFileSync(other, "not a QVD");
    const damaged = await editorOn(other);
    assert.strictEqual(kindOf(damaged.panel.pages.at(-1)), "damaged");
    fs.rmSync(other);
    await until(() => kindOf(damaged.panel.pages.at(-1)) === "missing", "that it is gone");
  });

  test("A file opened once its header is there, but not all its rows, is told of when it is whole", async function () {
    this.timeout(2 * PATIENCE_MS);
    const filePath = path.join(dir, "rows to come.qvd");
    const bytes = fs.readFileSync(sets);
    fs.writeFileSync(filePath, bytes.subarray(0, 100_000));
    const { panel, last } = await editorOn(filePath);
    assert.ok(isViewer(panel.pages[0]));
    // Its rows can't be read yet
    const headerKey = versionOf(panel.pages[0]);
    await panel.send({ command: "page", requestId: 1, offset: 0, limit: 10, headerKey });
    assert.strictEqual(panel.messages.at(-1).command, "pageFailed");
    await rewritten(filePath, last);
    assert.strictEqual(panel.pages.length, 1);
  });

  test("A tab that isn't shown is told nothing until it is", async function () {
    this.timeout(2 * PATIENCE_MS);
    const filePath = copy();
    const shown = await editorOn(filePath);
    const hidden = await editorOn(filePath);
    hidden.panel.show(false);
    await rewritten(filePath, shown.last);
    assert.deepStrictEqual(hidden.states(), []);
    hidden.panel.show(true);
    await until(() => hidden.last() === "changed", "the change, once it is shown");
    // VS Code drops what it posts to a hidden tab, so it is told again
    const told = hidden.states().length;
    hidden.panel.show(false);
    hidden.panel.show(true);
    assert.deepStrictEqual(hidden.states().slice(told), ["changed"]);
    // As it is once its page loads again, in another window
    hidden.panel.messages.length = 0;
    await hidden.panel.send({ command: "fileState" });
    assert.deepStrictEqual(hidden.panel.messages.map(({ command, state }) => [command, state]), [
      ["pageSize", undefined],
      ["fileState", "changed"],
    ]);
  });

  test("Closing the editor at any step ends it all: no page, no message, no watcher", async function () {
    this.timeout(3 * PATIENCE_MS);
    // Every watcher and listener made, and whether it is still there
    const made = new Set();
    let watchers = 0;
    const counted = (owner, name) => {
      const original = owner[name];
      owner[name] = (...args) => {
        const disposable = original.apply(owner, args);
        const dispose = disposable.dispose.bind(disposable);
        made.add(disposable);
        watchers += name === "createFileSystemWatcher" ? 1 : 0;
        disposable.dispose = () => {
          made.delete(disposable);
          return dispose();
        };
        return disposable;
      };
      return () => (owner[name] = original);
    };
    const restore = [
      counted(vscode.workspace, "createFileSystemWatcher"),
      counted(vscode.workspace, "onDidChangeConfiguration"),
      counted(vscode.window, "onDidChangeWindowState"),
    ];
    try {
      const steps = {
        "once it is open": async () => {},
        "right after a change": async ({ filePath }) => fs.copyFileSync(sets, filePath),
        "while it looks": async ({ filePath, panel }) => {
          fs.copyFileSync(sets, filePath);
          panel.send({ command: "refresh" });
        },
        "once a change is told": async ({ filePath, last }) => {
          await rewritten(filePath, last);
        },
        "while the new file is read": async ({ filePath, last, panel, provider }) => {
          await rewritten(filePath, last);
          const { qvdReader } = provider;
          let reading;
          const read = new Promise((resolve) => (reading = resolve));
          provider.qvdReader = {
            readHeader: async (...args) => {
              const header = await qvdReader.readHeader(...args);
              reading();
              await settled();
              return header;
            },
          };
          panel.send({ command: "showFile", keep: {} });
          await read;
        },
        "while it is gone": async ({ filePath, last }) => {
          fs.rmSync(filePath);
          await until(() => last() === "gone", "that it is gone");
        },
        "while it is hidden": async ({ panel }) => panel.show(false),
        "on an error page": async ({ filePath, panel }) => {
          fs.writeFileSync(filePath, "not a QVD");
          await panel.send({ command: "retry" });
          assert.strictEqual(isViewer(panel.pages.at(-1)), false);
        },
      };
      const editors = await Promise.all(
        Object.entries(steps).map(async ([step, act], index) => {
          const filePath = copy(`${index}.qvd`);
          const editor = await openEditor(filePath);
          await act({ filePath, ...editor });
          const { panel } = editor;
          // As VS Code's panel, it throws on any use from now on
          panel.close();
          return { step, filePath, panel, pages: panel.pages.length, messages: panel.messages.length };
        })
      );
      assert.ok(watchers >= editors.length, "each editor watched its file");
      assert.strictEqual(made.size, 0, "every watcher and listener is gone");
      // The files change on; an editor that is open hears of each, after which the closed ones would have
      const witnesses = await Promise.all(editors.map(({ filePath }) => (fs.copyFileSync(colors, filePath), editorOn(filePath))));
      editors.forEach(({ filePath }) => fs.copyFileSync(sets, filePath));
      await Promise.all(witnesses.map(({ last }) => until(() => last() === "changed", "the change")));
      for (const { step, panel, pages, messages } of editors) {
        assert.deepStrictEqual([panel.pages.length, panel.messages.length], [pages, messages], step);
      }
    } finally {
      restore.forEach((putBack) => putBack());
    }
  });

  test("An editor that isn't on a file on disk isn't followed, and has no Refresh", async () => {
    const filePath = copy();
    let watchers = 0;
    const { createFileSystemWatcher } = vscode.workspace;
    vscode.workspace.createFileSystemWatcher = (...args) => {
      watchers++;
      return createFileSystemWatcher.apply(vscode.workspace, args);
    };
    try {
      const { panel } = await editorOn(vscode.Uri.file(filePath).with({ scheme: "git", query: "ref=HEAD~1" }));
      assert.strictEqual(watchers, 0);
      await editorOn(copy("followed.qvd"));
      assert.strictEqual(watchers, 1, "one on a file on disk is");
      assert.ok(isViewer(panel.pages[0]));
      assert.ok(!panel.pages[0].includes('id="refresh-btn"'));
      const headerKey = versionOf(panel.pages[0]);
      fs.copyFileSync(sets, filePath);
      for (const message of [{ command: "refresh" }, { command: "showFile", keep: {} }, { command: "fileState" }]) {
        await panel.send(message);
      }
      assert.strictEqual(panel.pages.length, 1);
      assert.ok(!panel.messages.some(({ command }) => command === "fileState"));
      // A page that finds it changed shows it again, as before
      await panel.send({ command: "page", requestId: 1, offset: 0, limit: 10, headerKey });
      assert.strictEqual(panel.pages.length, 2);
      assert.ok(!panel.messages.some(({ command }) => command === "pageStale"));
    } finally {
      vscode.workspace.createFileSystemWatcher = createFileSystemWatcher;
    }
  });

  test("A page of rows that finds the file changed is answered as stale, and the page is told what the file is", async function () {
    this.timeout(2 * PATIENCE_MS);
    const bytes = fs.readFileSync(sets);
    for (const [name, write, state] of [
      ["rewritten.qvd", (filePath) => fs.copyFileSync(sets, filePath), "changed"],
      // Half written, held or gone, it fails to read in ways that say nothing of the change
      ["half written.qvd", (filePath) => fs.writeFileSync(filePath, bytes.subarray(0, 100_000)), "writing"],
      ["deleted.qvd", (filePath) => fs.rmSync(filePath), "gone"],
    ]) {
      const filePath = copy(name);
      const { panel, states } = await editorOn(filePath);
      const headerKey = versionOf(panel.pages[0]);
      const ask = (requestId) => panel.send({ command: "page", requestId, offset: 0, limit: 10, headerKey });
      await ask(1);
      assert.strictEqual(panel.messages.at(-1).command, "pageRows");
      write(filePath);
      await ask(2);
      const answers = panel.messages.filter(({ requestId, command }) => requestId === 2 && command !== "pageProgress");
      assert.deepStrictEqual(answers, [{ command: "pageStale", requestId: 2 }], name);
      await until(() => states().includes(state), `${name}: ${state}`);
      assert.strictEqual(panel.pages.length, 1, name);
    }
  });

  test("Profiling doesn't start on another file than the page shows, even when that changes while it waits", async function () {
    this.timeout(2 * PATIENCE_MS);
    const { readLanes } = await import("../src/qvdReader.mjs");
    const filePath = copy();
    const { panel } = await editorOn(filePath);
    const profile = () => panel.send({ command: "profileFields", fieldNames: ["name"] });
    const answers = () => panel.messages.filter(({ command }) => command.startsWith("profiling")).map(({ command }) => command);
    await profile();
    assert.deepStrictEqual(answers(), ["profilingResults"]);

    // Another editor's large read holds the lane
    let letGo;
    const held = readLanes.large.run(() => new Promise((resolve) => (letGo = resolve)));
    const waiting = profile();
    await settled();
    fs.copyFileSync(sets, filePath);
    letGo();
    await Promise.all([held, waiting]);
    assert.deepStrictEqual(answers(), ["profilingResults", "profilingStale"]);
    await profile();
    assert.deepStrictEqual(answers(), ["profilingResults", "profilingStale", "profilingStale"]);
    // The editor is free for the next job each time
    assert.deepStrictEqual(panel.messages.filter(({ command }) => command === "jobState").at(-1), {
      command: "jobState",
      busy: null,
      text: "",
    });
    // A file that is gone says that itself
    fs.rmSync(filePath);
    await profile();
    assert.strictEqual(answers().at(-1), "profilingError");
  });

  test("Closing the editor while profiling looks at the file is quiet, whatever the file is by then", async function () {
    this.timeout(PATIENCE_MS);
    for (const [what, write] of [
      ["the one shown", () => {}],
      ["rewritten", (filePath) => fs.copyFileSync(sets, filePath)],
      ["gone", (filePath) => fs.rmSync(filePath)],
    ]) {
      const filePath = copy(`${what}.qvd`);
      const { panel } = await openEditor(filePath);
      write(filePath);
      const profiling = panel.send({ command: "profileFields", fieldNames: ["name"] });
      const told = panel.messages.length;
      panel.close();
      // VS Code's panel throws from now on: nothing may be left to reject
      await assert.doesNotReject(profiling, what);
      assert.strictEqual(panel.messages.length, told, what);
    }
    // Nor does a page that asks for its file's state as its editor closes
    const { panel } = await openEditor(copy("asks.qvd"));
    panel.close();
    await assert.doesNotReject(panel.send({ command: "fileState" }));
  });

  test("A header read while the file couldn't be looked at still gets its rows", async function () {
    this.timeout(PATIENCE_MS);
    const filePath = copy();
    const provider = newProvider();
    const { qvdReader } = provider;
    // As headerOf() gives it when the one stat fails
    provider.qvdReader = { readHeader: async (...args) => ({ ...(await qvdReader.readHeader(...args)), key: null }) };
    const { panel } = await editorOn(filePath, provider);
    const headerKey = versionOf(panel.pages[0]);
    assert.strictEqual(headerKey, (await qvdReader.readHeader(filePath)).key);
    await panel.send({ command: "page", requestId: 1, offset: 0, limit: 10, headerKey });
    assert.strictEqual(panel.messages.at(-1).command, "pageRows");
  });

  test("Open editors get a new page size: shown ones at once, hidden ones once they are shown", async function () {
    this.timeout(2 * PATIENCE_MS);
    const settings = () => vscode.workspace.getConfiguration("ctrl-q-qvd-viewer");
    const before = settings().inspect("pageSize").globalValue;
    const shown = await editorOn(copy("shown.qvd"));
    const hidden = await editorOn(copy("hidden.qvd"));
    const closed = await editorOn(copy("closed.qvd"));
    hidden.panel.show(false);
    closed.panel.close();
    const sizes = ({ panel }) => panel.messages.filter(({ command }) => command === "pageSize");
    try {
      await settings().update("pageSize", 40, vscode.ConfigurationTarget.Global);
      await until(() => sizes(shown).length > 0, "the page size");
      assert.deepStrictEqual(sizes(shown).at(-1), { command: "pageSize", size: 40, sizes: [25, 40, 50, 100, 250, 500, 1000] });
      assert.deepStrictEqual(sizes(hidden), []);
      hidden.panel.show(true);
      assert.strictEqual(sizes(hidden).at(-1).size, 40);
      assert.deepStrictEqual(sizes(closed), []);
    } finally {
      await settings().update("pageSize", before, vscode.ConfigurationTarget.Global);
    }
  });

  test("The Refresh command asks the active editor's page, and says why where there is nothing to refresh", async () => {
    const provider = newProvider();
    const infos = [];
    const { showInformationMessage } = vscode.window;
    vscode.window.showInformationMessage = async (message) => void infos.push(message);
    try {
      await provider.refreshActive();
      assert.match(infos.at(-1), /Open a QVD/);

      const filePath = copy();
      const editor = await editorOn(filePath, provider);
      const other = await editorOn(copy("other.qvd"), provider);
      other.panel.active = false;
      await provider.refreshActive();
      assert.deepStrictEqual(editor.panel.messages, [{ command: "refreshAsked" }]);
      assert.deepStrictEqual(other.panel.messages, []);

      // An error page has nothing to keep, and is made again
      fs.writeFileSync(filePath, "not a QVD");
      await editor.panel.send({ command: "retry" });
      const pages = editor.panel.pages.length;
      await provider.refreshActive();
      assert.ok(editor.panel.pages.length > pages);
      assert.ok(!isViewer(editor.panel.pages.at(-1)));

      editor.panel.active = false;
      await editorOn(vscode.Uri.file(filePath).with({ scheme: "git" }), provider);
      await provider.refreshActive();
      assert.match(infos.at(-1), /doesn't show a file on disk/);

      open.splice(0).forEach(({ panel }) => panel.close());
      infos.length = 0;
      await provider.refreshActive();
      assert.match(infos.at(-1), /Open a QVD/);
      assert.ok((await vscode.commands.getCommands(true)).includes("ctrl-q-qvd-viewer.refresh"));
    } finally {
      vscode.window.showInformationMessage = showInformationMessage;
    }
  });

  test("The Command Palette lists Refresh while a QVD editor is active, whatever its file is on", () => {
    const { contributes } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const { command, category, title } = contributes.commands.find(({ command: id }) => id.endsWith(".refresh"));
    assert.deepStrictEqual([command, category, title], ["ctrl-q-qvd-viewer.refresh", "QVD", "Refresh"]);
    // A file in a remote window isn't on the "file" scheme, so the clause says nothing of it
    assert.deepStrictEqual(
      contributes.menus.commandPalette.filter((entry) => entry.command === command),
      [{ command, when: `activeCustomEditorId == ${contributes.customEditors[0].viewType}` }]
    );
  });
});
