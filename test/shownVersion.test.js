const assert = require("assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pageDataOf } = require("./fakePage");
const { fakePanel, filesNotOnDisk, recordingWebview } = require("./fakes");

const root = path.join(__dirname, "..");
const lego = path.join(root, "test-data", "lego");
// 135 rows, and 11,673
const colors = path.join(lego, "colors.qvd");
const sets = path.join(lego, "sets.qvd");

// The ESM modules, imported in suiteSetup, and VS Code's API as they import it
let vscode;
let QvdEditorProvider;
let QvdReader;
let readLanes;
let createCopies;
let createPageServer;
let describeFailure;
let followedVersion;
let GONE;
let LOADING_PAGE_MS;
let openVersion;
let setupMessageHandler;
let versionNameOf;
let MOST_BYTES;

const LFS_POINTER =
  "version https://git-lfs.github.com/spec/v1\n" +
  "oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 398458880\n";
const HASH = "0123456789abcdef0123456789abcdef01234567";

/**
 * A promise, settled from outside
 * @returns {{promise: Promise<*>, resolve: Function, reject: Function}} It
 */
function later() {
  const parts = {};
  parts.promise = new Promise((resolve, reject) => Object.assign(parts, { resolve, reject }));
  return parts;
}

/**
 * An event of VS Code's
 * @returns {{event: Function, fire: function(*): void, listeners: Set<Function>}} It, and what fires it
 */
function fakeEvent() {
  const listeners = new Set();
  return {
    listeners,
    event: (listener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    fire: (what) => listeners.forEach((listener) => listener(what)),
  };
}

/**
 * Wait until something holds
 * @param {function(): *} holds - Whether it does
 * @param {string} what - What it is, for the failure
 * @returns {Promise<void>}
 */
async function until(holds, what) {
  const start = Date.now();
  while (!holds()) {
    assert.ok(Date.now() - start < 15_000, `${what} never came`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const versionOf = (html) => pageDataOf(html).headerKey;
const isViewer = (html) => pageDataOf(html) !== null;
const isGetting = (html) => html.includes('<p role="status">Getting ');
const kindOf = (html) => /data-kind="([^"]+)"/.exec(html)?.[1];

suite("Shown Version Test Suite", () => {
  let dir;

  suiteSetup(async function () {
    this.timeout(60_000);
    vscode = await import("vscode");
    ({ default: QvdEditorProvider, LOADING_PAGE_MS } = await import("../src/qvdEditorProvider.mjs"));
    ({ default: QvdReader, readLanes } = await import("../src/qvdReader.mjs"));
    ({ createCopies } = await import("../src/versionCopies.mjs"));
    ({ createPageServer } = await import("../src/webview/pageServer.mjs"));
    ({ describeFailure } = await import("../src/webview/readFailure.mjs"));
    ({ followedVersion } = await import("../src/followedVersion.mjs"));
    ({ GONE } = await import("../src/fileWatch.mjs"));
    ({ setupMessageHandler } = await import("../src/webview/messageHandler.mjs"));
    ({ openVersion, versionNameOf, MOST_BYTES } = await import("../src/shownVersion.mjs"));
    await vscode.extensions.getExtension("ptarmiganlabs.ctrl-q-qvd-viewer").activate();
  });

  setup(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-version-")));
  });

  teardown(async () => {
    // Not rmSync(), which failed on a Git repository on Windows with VS Code 1.151's Node 24:
    // Git's objects are read-only there, which this one makes sure to delete
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  suite("What is fetched", () => {
    let closing;
    let copies;

    setup(() => {
      closing = new AbortController();
      copies = createCopies({ root: dir });
    });

    teardown(() => {
      closing.abort();
      copies.removeAll();
    });

    /** The copies there are now */
    const written = () =>
      fs.readdirSync(dir, { recursive: true }).filter((name) => path.basename(name).endsWith(".qvd"));

    /** A URI as Git's extension makes it */
    const gitUri = (filePath, ref, scheme = "git") =>
      vscode.Uri.file(filePath).with({ scheme, query: JSON.stringify({ path: filePath, ref }) });

    /**
     * Open a version whose bytes and size a test gives
     * @param {function(): *} readFile - Gives its bytes
     * @param {object} [options]
     * @param {number|Error} [options.size] - What stat says
     * @param {vscode.Uri} [options.uri] - Its URI
     * @param {number} [options.mostBytes] - As openVersion() takes it
     * @returns {object} The version
     */
    function versionOn(readFile, { size = 0, uri = gitUri(path.join(dir, "data.qvd"), "HEAD~1"), mostBytes } = {}) {
      const stat = async () => {
        if (size instanceof Error) {
          throw size;
        }
        return { size };
      };
      const api = { workspace: { fs: { stat, readFile: async () => readFile() } } };
      return openVersion({ vscode: api, uri, signal: closing.signal, copies, mostBytes });
    }

    test("A version is called what Git's extension means by its URI", () => {
      const nameOf = (ref, scheme = "git") => versionNameOf({ scheme, query: JSON.stringify({ path: "/a.qvd", ref }) });
      const names = {
        "HEAD~1": "HEAD~1",
        "origin/main": "origin/main",
        "": "Index",
        "~": "Index",
        "~1": "Base",
        ":2": "Ours",
        "~3": "Theirs",
        [HASH]: "0123456",
        [`${HASH}^`]: "0123456^",
        // Marks that turn the direction of writing, and line breaks, would make it read as another
        "a\u202Eb\nc\u200Bd": "abcd",
        "\n": null,
      };
      for (const [ref, name] of Object.entries(names)) {
        assert.strictEqual(nameOf(ref), name, JSON.stringify(ref));
      }
      const long = nameOf("x".repeat(500));
      assert.strictEqual(long.length, 100);
      assert.ok(long.endsWith("…"));
      // Only Git's extension calls the index that
      assert.strictEqual(nameOf("", "gitlens"), null);
      assert.strictEqual(nameOf(HASH, "gitlens"), "0123456");
      for (const query of ["", "ref=HEAD", "null", "{}", '{"ref":1}']) {
        let name;
        try {
          name = versionNameOf({ scheme: "git", query });
        } catch (error) {
          name = error;
        }
        assert.strictEqual(name, null, query);
      }
    });

    test("Its names say which version it is, wherever they are used", () => {
      const filePath = path.join(dir, "Sales 1.5.qvd");
      const git = versionOn(() => null, { uri: gitUri(filePath, "origin/main") });
      assert.strictEqual(git.name, "Sales 1.5.qvd (origin/main)");
      // A file's name
      assert.strictEqual(git.stem, "Sales 1.5 (origin-main)");
      assert.strictEqual(git.where, `${gitUri(filePath, "").fsPath} (origin/main)`);
      // Next to the working copy, if there is such a folder
      assert.strictEqual(path.relative(git.folder(), dir), "");
      assert.strictEqual(versionOn(() => null, { uri: gitUri(path.join(dir, "no", "a.qvd"), "HEAD") }).folder(), null);

      // The path of a file elsewhere means nothing on this computer, and its address may hold secrets
      const remote = vscode.Uri.parse("ftp://user:secret@example.com/folder/sales.qvd?token=secret#secret");
      const other = versionOn(() => null, { uri: remote });
      assert.deepStrictEqual(
        [other.name, other.stem, other.where, other.folder()],
        ["sales.qvd", "sales", "ftp://example.com/folder/sales.qvd", null]
      );
    });

    test("Its own bytes are read into a copy, which goes once another takes its place", async () => {
      const contents = [colors, sets].map((file) => fs.readFileSync(file));
      let next = 0;
      const version = versionOn(() => contents[next++]);
      assert.strictEqual(version.hold(), null);
      const first = await version.fetch(version.newAttempt());
      assert.deepStrictEqual(fs.readFileSync(first.path), contents[0]);
      assert.strictEqual(first.size, contents[0].length);
      version.use(first, "first");
      const held = version.hold();
      assert.strictEqual(held.path, first.path);

      const second = await version.fetch(version.newAttempt());
      assert.strictEqual(version.key, "first", "the first is shown until the page is made from the other");
      version.use(second, "second");
      assert.strictEqual(version.key, "second");
      assert.strictEqual(held.isShown(), false);
      assert.strictEqual(written().length, 2, "the first is still held");
      held.release();
      await until(() => written().length === 1, "the first copy's end");
      assert.deepStrictEqual(fs.readFileSync(version.hold().path), contents[1]);
    });

    test("Each reason it can't be fetched is told in its own words, by its bytes rather than its size", async () => {
      const { FileSystemError } = vscode;
      const fails = (error) => () => {
        throw error;
      };
      const cases = {
        missing: [fails(FileSystemError.FileNotFound()), {}, /can't be found/, /found no data\.qvd \(HEAD~1\)/],
        unavailable: [fails(FileSystemError.Unavailable()), {}, /can't be fetched now/, /No extension/],
        permission: [fails(FileSystemError.NoPermissions()), {}, /permission/, /wasn't allowed/],
        unknown: [fails(new Error("git said no")), {}, /couldn't be fetched/, /failed to get/],
        empty: [() => new Uint8Array(0), { size: 5 }, /is empty/, /nothing in it/],
        lfs: [() => Buffer.from(LFS_POINTER), {}, /Git LFS/, /only a pointer to data\.qvd \(HEAD~1\).*380 MiB/, "git worktree add"],
        // A size told is believed, as reading it would take the memory
        large: [() => assert.fail("it isn't read"), { size: MOST_BYTES + 1 }, /too large/, /1\.0 GiB.*up to 1 GiB/, "git worktree add"],
      };
      for (const [problem, [readFile, options, title, summary, advice = ""]] of Object.entries(cases)) {
        const version = versionOn(readFile, options);
        const error = await version.fetch(version.newAttempt()).then(() => assert.fail(problem), (thrown) => thrown);
        assert.strictEqual(error.problem, problem);
        const failure = describeFailure(error, version);
        assert.strictEqual(failure.kind, "version");
        assert.match(failure.title, title);
        assert.match(failure.summary, summary);
        assert.ok(failure.advice.some((line) => line.includes(advice)), problem);
        // Windows PowerShell writes a command's output to a file as text, which damages a QVD
        assert.ok(!failure.advice.some((line) => / > |git show/.test(line)), problem);
        assert.ok(failure.advice.length > 0 && failure.actions.some(({ command }) => command === "retry"), problem);
      }
      assert.match(describeFailure(new Error("x"), versionOn(() => null)).summary, /data\.qvd \(HEAD~1\)/);

      // One whose size wasn't told, or was told wrong
      const version = versionOn(() => new Uint8Array(11), { mostBytes: 10, size: FileSystemError.Unavailable() });
      await assert.rejects(version.fetch(version.newAttempt()), { problem: "large", size: 11 });
      // A file that only starts like a pointer is no pointer
      const text = versionOn(() => Buffer.from(LFS_POINTER + " ".repeat(2000)));
      await text.fetch(text.newAttempt());
    });

    test("One for which there isn't memory enough is refused, with what is left", async () => {
      const { constrainedMemory } = process;
      // A container that has 100 MiB left
      process.constrainedMemory = () => process.memoryUsage().rss + 100 * 2 ** 20;
      try {
        const version = versionOn(() => assert.fail("it isn't read"), { size: 60 * 2 ** 20 });
        const error = await version.fetch(version.newAttempt()).catch((thrown) => thrown);
        assert.strictEqual(error.problem, "large");
        assert.match(describeFailure(error, version).summary, /is 60 MiB\. .* has (9\d|100) MiB left/);
        const fits = versionOn(() => fs.readFileSync(colors), { size: 20 * 2 ** 20 });
        await fits.fetch(fits.newAttempt());
      } finally {
        process.constrainedMemory = constrainedMemory;
      }
    });

    test("A copy that can't be written says why", async () => {
      const full = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
      copies = { ...copies, write: async () => Promise.reject(full) };
      const version = versionOn(() => fs.readFileSync(colors));
      const error = await version.fetch(version.newAttempt()).catch((thrown) => thrown);
      const failure = describeFailure(error, version);
      assert.match(failure.title, /couldn't be written to a temporary file/);
      assert.match(failure.summary, /The system said ENOSPC/);
    });

    test("Large ones are fetched one at a time, and one that hangs holds up no small one", async () => {
      const large = { size: 100 * 2 ** 20 };
      const hanging = later();
      let started = 0;
      const first = versionOn(() => (started++, hanging.promise), large);
      const firstFetch = first.fetch(first.newAttempt());
      firstFetch.catch(() => {});
      const second = versionOn(() => (started++, fs.readFileSync(sets)), large);
      const secondFetch = second.fetch(second.newAttempt());
      const small = versionOn(() => fs.readFileSync(colors), { size: 1000 });
      await small.fetch(small.newAttempt());
      assert.strictEqual(started, 1, "the second large one waits");
      hanging.resolve(fs.readFileSync(colors));
      await Promise.all([firstFetch, secondFetch]);
      assert.strictEqual(started, 2);
    });

    test("Closing the editor while it is fetched, or starting afresh, ends the fetch at once and leaves no file", async () => {
      const bytes = fs.readFileSync(sets);
      for (const end of ["close", "afresh"]) {
        const reading = later();
        const asked = later();
        const version = versionOn(() => (asked.resolve(), reading.promise));
        const fetching = version.fetch(version.newAttempt());
        await asked.promise;
        if (end === "close") {
          closing.abort();
        } else {
          version.newAttempt();
        }
        await assert.rejects(fetching, { name: "AbortError" });
        // Its bytes come after that
        reading.resolve(bytes);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.deepStrictEqual(written(), [], end);
        closing = new AbortController();
      }

      // One that was written just as the editor closed
      const wrote = later();
      const { write } = copies;
      copies = {
        ...copies,
        write: async (...args) => {
          const copy = await write(args[0]);
          closing.abort();
          wrote.resolve(copy);
          return copy;
        },
      };
      const version = versionOn(() => bytes);
      await assert.rejects(version.fetch(version.newAttempt()), { name: "AbortError" });
      await (await wrote.promise).gone;
      assert.deepStrictEqual(written(), []);
    });
  });

  suite("What is followed", () => {
    const gitUri = (ref, scheme = "git") =>
      vscode.Uri.file("/repository/data.qvd").with({ scheme, query: JSON.stringify({ path: "/repository/data.qvd", ref }) });

    test("A commit's version never changes, so only others are followed", () => {
      const isFollowed = (ref, scheme) => {
        const followed = followedVersion({ vscode, uri: gitUri(ref, scheme) });
        followed?.dispose();
        return followed !== null;
      };
      for (const ref of [HASH, `${HASH}^`, `${HASH}~2^`, HASH + HASH.slice(0, 24)]) {
        assert.strictEqual(isFollowed(ref), false, ref);
      }
      // A branch may be called what a short hash looks like
      for (const ref of ["HEAD", "HEAD~1", "main", "", "~", ":1", "abcdef0", `${HASH}0`, "stash@{0}"]) {
        assert.strictEqual(isFollowed(ref), true, ref);
      }
      assert.strictEqual(isFollowed("abcdef0", "gitlens"), false);
      assert.strictEqual(isFollowed("HEAD", "gitlens"), true);
    });

    test("Git's extension is asked for the file's hash, and heard when its repository changes", async () => {
      const opened = fakeEvent();
      const changed = fakeEvent();
      const asked = [];
      const objects = { "": "in the index", HEAD: "in HEAD", ":2": "ours" };
      const repository = {
        rootUri: vscode.Uri.file("/repository"),
        state: { onDidChange: changed.event },
        getObjectDetails: async (treeish, filePath) => {
          asked.push([treeish, filePath]);
          if (!objects[treeish]) {
            throw new Error("Unknown path");
          }
          return { mode: "100644", object: objects[treeish], size: 1 };
        },
      };
      let repositories = [];
      const found = fakeEvent();
      const shut = fakeEvent();
      const git = {
        state: "uninitialized",
        onDidChangeState: found.event,
        onDidOpenRepository: opened.event,
        onDidCloseRepository: shut.event,
        getRepository: () => repositories[0] ?? null,
      };
      const api = {
        Uri: vscode.Uri,
        extensions: { getExtension: () => ({ activate: async () => ({ getAPI: () => git }) }) },
      };
      const follow = (ref) => followedVersion({ vscode: api, uri: gitUri(ref) });
      const head = follow("HEAD");
      let woken = 0;
      head.onChange(() => woken++);
      // As in a window that is being restored: it waits for the extension, as reading does
      let answer = null;
      const first = head.version().then((version) => (answer = version));
      await until(() => found.listeners.size === 1, "that it waits");
      assert.strictEqual(answer, null);
      git.state = "initialized";
      found.fire(git.state);
      assert.strictEqual(await first, GONE);
      assert.strictEqual(found.listeners.size, 0);
      // A repository opened later
      repositories = [repository];
      opened.fire();
      assert.strictEqual(woken, 1);
      assert.strictEqual(await head.version(), "in HEAD");
      await head.version();
      assert.strictEqual(changed.listeners.size, 1, "it listens once");
      changed.fire();
      assert.strictEqual(woken, 2);
      assert.deepStrictEqual(asked[0], ["HEAD", vscode.Uri.file("/repository/data.qvd").fsPath]);
      // Closed and opened again, the repository is another object, which tells of its own changes
      const changedAgain = fakeEvent();
      repositories = [{ ...repository, state: { onDidChange: changedAgain.event } }];
      shut.fire(repository);
      opened.fire();
      await head.version();
      woken = 0;
      changedAgain.fire();
      assert.strictEqual(woken, 1);
      head.dispose();
      for (const { listeners } of [opened, shut, changed, changedAgain]) {
        assert.strictEqual(listeners.size, 0);
      }
      repositories = [repository];

      const versions = {};
      for (const ref of ["", "~", "~2", "no-such-branch"]) {
        const followed = follow(ref);
        versions[ref] = await followed.version();
        followed.dispose();
      }
      assert.deepStrictEqual(versions, { "": "in the index", "~": "in the index", "~2": "ours", "no-such-branch": GONE });

      // Closed before Git's extension has answered
      const closed = follow("HEAD");
      const asking = closed.version();
      closed.dispose();
      await asking;
      assert.deepStrictEqual([opened.listeners.size, changed.listeners.size], [0, 0]);

      // Turned off, as in a folder that isn't trusted
      const off = followedVersion({
        vscode: { Uri: vscode.Uri, extensions: { getExtension: () => undefined } },
        uri: gitUri("HEAD"),
      });
      assert.strictEqual(await off.version(), GONE);

      // A URI another extension made, which Git's can't read
      const noPath = followedVersion({ vscode: api, uri: gitUri("main").with({ query: '{"ref":"main"}' }) });
      assert.strictEqual(await noPath.version(), GONE);
    });

    test("Another file system's file goes by its size and time, or its size alone where the time tells nothing", async () => {
      let file = { size: 10, mtime: 1 };
      const follow = (stat) =>
        followedVersion({ vscode: { workspace: { fs: { stat } } }, uri: vscode.Uri.parse("remote://host/a.qvd") });
      const followed = follow(async () => file);
      const first = await followed.version();
      assert.strictEqual(await followed.version(), first);
      file = { size: 10, mtime: 2 };
      assert.notStrictEqual(await followed.version(), first);
      file = null;
      assert.strictEqual(await followed.version(), GONE);

      let time = 0;
      let size = 10;
      const asked = follow(async () => ({ size, mtime: time++ }));
      const before = await asked.version();
      assert.strictEqual(await asked.version(), before);
      size = 11;
      assert.notStrictEqual(await asked.version(), before);
    });
  });

  suite("In an editor", () => {
    const SCHEME = "qvd-viewer-test";
    let files;
    let open;
    let restore;
    // The one Git's extension has opened, if a test had it do so
    let repository = null;
    // What the user is told outside the pages: messages, progress, suggested names
    let told;
    // Answers a dialog: gives where to save
    let saveTo;

    suiteSetup(() => {
      files = filesNotOnDisk(vscode, SCHEME);
    });

    suiteTeardown(() => files.dispose());

    setup(() => {
      open = [];
      told = [];
      saveTo = () => undefined;
      const { window } = vscode;
      const saved = {};
      const answers = {
        showErrorMessage: async (message) => void told.push(message),
        showInformationMessage: async (message) => void told.push(message),
        showWarningMessage: async (message) => void told.push(message),
        showQuickPick: async (items) => items[0],
        showSaveDialog: async (options) => {
          told.push(options.defaultUri.fsPath);
          const target = await saveTo(options);
          return target && vscode.Uri.file(target);
        },
        withProgress: async (options, task) => {
          told.push(options.title);
          return task(
            { report: ({ message }) => told.push(message ?? "") },
            { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) }
          );
        },
      };
      for (const [name, answer] of Object.entries(answers)) {
        saved[name] = window[name];
        window[name] = answer;
      }
      restore = () => Object.assign(window, saved);
    });

    teardown(async () => {
      open.forEach((panel) => panel.close());
      restore();
      if (repository) {
        // Git's extension watches its folder, which is to be deleted
        await vscode.commands.executeCommand("git.close", repository);
        repository = null;
      }
    });

    const newProvider = () =>
      new QvdEditorProvider({ extensionPath: root, extensionUri: vscode.Uri.file(root) });

    /**
     * Open a file in an editor of its own, as far as VS Code waits for it: its page may still
     * be the one that says that the file is being fetched
     * @param {vscode.Uri} uri - The file
     * @param {object} [provider] - The provider
     * @returns {Promise<object>} Its panel
     */
    async function openingEditorOn(uri, provider = newProvider()) {
      const panel = fakePanel();
      open.push(panel);
      await provider.resolveCustomEditor({ uri }, panel, {});
      return panel;
    }

    /**
     * Open a file in an editor of its own, and wait for the page that shows it or says why not
     * Any file takes a while on a busy computer, and its editor then first says that it is
     * being fetched. The panel's pages are without that one, so that tests needn't expect it.
     * @param {vscode.Uri} uri - The file
     * @param {object} [provider] - The provider
     * @returns {Promise<object>} Its panel
     */
    async function editorOn(uri, provider) {
      const start = performance.now();
      const panel = await openingEditorOn(uri, provider);
      const shown = () => panel.pages.findIndex((html) => !isGetting(html));
      await until(() => shown() >= 0, "the file's page");
      if (panel.pages.splice(0, shown()).length > 0) {
        // A timer may be a little early
        assert.ok(performance.now() - start > LOADING_PAGE_MS - 5, "a file that comes at once has no page before its own");
      }
      return panel;
    }

    /** Ask for a page of rows as the panel's page would, and give its answer */
    async function rowsOf(panel, { requestId = 1, headerKey = versionOf(panel.pages.at(-1)), limit = 10 } = {}) {
      await panel.send({ command: "page", requestId, offset: 0, limit, headerKey });
      return panel.messages.filter((message) => message.requestId === requestId && message.command !== "pageProgress").at(-1);
    }

    /** This extension host's copies, those there are now */
    const copiesNow = () =>
      fs
        .readdirSync(os.tmpdir())
        .filter((name) => name.startsWith(`ctrl-q-qvd-viewer-${process.pid}-`))
        .flatMap((name) => fs.readdirSync(path.join(os.tmpdir(), name)).map((file) => path.join(os.tmpdir(), name, file)));

    /** The working copy, with other rows than any version of it */
    function workingCopy(name = "data.qvd") {
      const filePath = path.join(dir, name);
      fs.copyFileSync(sets, filePath);
      return filePath;
    }

    test("An older version shows its own rows, and says which it is, not the file at the same path", async () => {
      files.set('{"ref":"HEAD~1"}', fs.readFileSync(colors));
      const before = copiesNow();
      const panel = await editorOn(files.uri(workingCopy(), '{"ref":"HEAD~1"}'));
      const [html] = panel.pages;
      assert.strictEqual(panel.pages.length, 1);
      assert.ok(isViewer(html));
      assert.strictEqual(panel.title, "data.qvd (HEAD~1)");
      assert.match(html, /<div class="file-source">data\.qvd \(HEAD~1\), read through VS Code [^<]*\d{4}[^<]*<\/div>/);
      const answer = await rowsOf(panel);
      assert.deepStrictEqual([answer.command, answer.fileRows, answer.rows.length], ["pageRows", 135, 10]);

      // A file on disk has neither the line nor a title of ours
      const onDisk = await editorOn(vscode.Uri.file(workingCopy("other.qvd")));
      assert.ok(!onDisk.pages[0].includes('<div class="file-source">'));
      assert.strictEqual(onDisk.title, undefined);
      assert.strictEqual((await rowsOf(onDisk)).fileRows, 11673);

      // Its copy goes with its editor
      assert.strictEqual(copiesNow().length, before.length + 1);
      panel.close();
      await until(() => copiesNow().length === before.length, "the copy's end");
    });

    test("Git's own older versions, index and working copy each show their rows", async function () {
      this.timeout(60_000);
      const git = (...args) =>
        execFileSync(
          "git",
          ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args],
          { cwd: dir, stdio: "pipe" }
        );
      const filePath = path.join(dir, "data.qvd");
      git("init", "-q");
      fs.copyFileSync(colors, filePath);
      git("add", "data.qvd");
      git("commit", "-qm", "colors");
      fs.copyFileSync(sets, filePath);
      git("commit", "-qam", "sets");
      fs.copyFileSync(path.join(lego, "themes.qvd"), filePath);
      git("add", "data.qvd");
      fs.copyFileSync(colors, filePath);

      const extension = vscode.extensions.getExtension("vscode.git");
      if (!extension) {
        this.skip();
      }
      const api = (await extension.activate()).getAPI(1);
      if (api.state !== "initialized") {
        await new Promise((resolve) => api.onDidChangeState((state) => state === "initialized" && resolve()));
      }
      // Before VS Code 1.151 Git's extension asks before it opens one outside the open folders
      const settings = () => vscode.workspace.getConfiguration("git");
      const parents = settings().inspect("openRepositoryInParentFolders").globalValue;
      await settings().update("openRepositoryInParentFolders", "always", vscode.ConfigurationTarget.Global);
      try {
        repository = await api.openRepository(vscode.Uri.file(dir));
        assert.ok(repository, "Git's extension opens the repository");
      } finally {
        await settings().update("openRepositoryInParentFolders", parents, vscode.ConfigurationTarget.Global);
      }
      const uri = vscode.Uri.file(filePath);
      const rows = {};
      for (const ref of ["HEAD~1", "HEAD", ""]) {
        rows[ref] = (await rowsOf(await editorOn(api.toGitUri(uri, ref)))).fileRows;
      }
      // Before anything is committed below
      const [, head] = open;
      const last = await editorOn(api.toGitUri(uri, git("rev-parse", "HEAD").toString().trim()));
      rows.workingCopy = (await rowsOf(await editorOn(uri))).fileRows;
      const themes = await new QvdReader().readHeader(path.join(lego, "themes.qvd"));
      assert.deepStrictEqual(rows, { "HEAD~1": 135, HEAD: 11673, "": themes.totalRows, workingCopy: 135 });
      const [html] = open[0].pages;
      assert.match(html, /<div class="file-source">data\.qvd \(HEAD~1\), read from source control /);

      const missing = await editorOn(api.toGitUri(uri, "no-such-branch"));
      assert.strictEqual(kindOf(missing.pages[0]), "version");
      assert.match(missing.pages[0], /This version can&#0?39;t be found/);

      // A commit's version never changes; HEAD's page is told of a commit made meanwhile, by
      // whoever, and shows it when it is asked to
      assert.ok(!last.pages[0].includes('id="refresh-btn"'));
      assert.ok(head.pages[0].includes('id="refresh-btn"'));
      const states = (panel) => panel.messages.filter(({ command }) => command === "fileState").map(({ state }) => state);
      assert.deepStrictEqual(states(head), []);
      git("commit", "-qm", "themes");
      await until(() => states(head).at(-1) === "changed", "the commit");
      assert.strictEqual(head.pages.length, 1);
      assert.strictEqual((await rowsOf(head, { requestId: 2 })).fileRows, 11673, "its rows are still the old one's");
      await head.send({ command: "showFile", keep: { tab: "schema" } });
      assert.strictEqual(head.pages.length, 2);
      assert.match(head.pages[1], /class="tab-button active" data-tab="schema"/);
      assert.strictEqual((await rowsOf(head, { requestId: 3 })).fileRows, themes.totalRows);
      assert.deepStrictEqual(states(last), []);
      // The looks don't make Git's extension tell of a change, which would go on forever
      const told = states(head).length;
      await new Promise((resolve) => setTimeout(resolve, 2500));
      assert.strictEqual(states(head).length, told);
    });

    test("One that takes a while says so, and then shows its rows or why not", async () => {
      const reading = later();
      files.set("slow", () => reading.promise);
      const failing = later();
      files.set("fails slowly", () => failing.promise);
      const [slow, fails] = await Promise.all([
        openingEditorOn(files.uri(workingCopy(), "slow")),
        openingEditorOn(files.uri(workingCopy("<b>.qvd".replace(/[<>]/g, process.platform === "win32" ? "" : "$&")), "fails slowly")),
      ]);
      // The editor is VS Code's to show now, though its file hasn't come
      assert.strictEqual(slow.pages.length, 1);
      assert.match(slow.pages[0], /<p role="status">Getting data\.qvd…<\/p>/);
      assert.ok(!fails.pages[0].includes("<b>.qvd"));
      reading.resolve(fs.readFileSync(colors));
      failing.resolve(new Uint8Array(0));
      await until(() => slow.pages.length === 2 && fails.pages.length === 2, "the page after it");
      assert.strictEqual((await rowsOf(slow)).fileRows, 135);
      assert.match(fails.pages[1], /This version is empty/);

      // The viewer's own failure comes after the editor has opened, too
      const provider = newProvider();
      const breaking = later();
      provider.showVersion = async (_version, _webview, { onLoading }) => {
        onLoading();
        await breaking.promise;
      };
      const broken = await openingEditorOn(files.uri(workingCopy(), "slow"), provider);
      assert.strictEqual(broken.pages.length, 0);
      breaking.reject(new Error("broken"));
      await until(() => broken.pages.length === 1, "why it failed");
      assert.strictEqual(kindOf(broken.pages[0]), "viewer");
      assert.ok(broken.pages[0].includes('data-command="retry"'));

      // Closed meanwhile, it shows nothing and leaves nothing
      const before = copiesNow();
      const never = later();
      files.set("closed", () => never.promise);
      const closed = await openingEditorOn(files.uri(workingCopy(), "closed"));
      closed.close();
      never.resolve(fs.readFileSync(colors));
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.strictEqual(closed.pages.length, 1);
      assert.deepStrictEqual(copiesNow(), before);
    });

    test("Retry fetches it again, in one step, and the page before it gets no more answers", async () => {
      let next = new Uint8Array(0);
      files.set("again", () => next);
      const panel = await editorOn(files.uri(workingCopy(), "again"));
      assert.match(panel.pages[0], /This version is empty/);
      next = fs.readFileSync(colors);
      await panel.send({ command: "retry" });
      assert.strictEqual(panel.pages.length, 2, "with no page in between");
      const firstKey = versionOf(panel.pages[1]);
      assert.strictEqual((await rowsOf(panel)).fileRows, 135);

      // Until the other has come, the page shown is served from its own copy
      const reading = later();
      next = reading.promise;
      const retried = panel.send({ command: "retry" });
      assert.strictEqual((await rowsOf(panel, { requestId: 2 })).fileRows, 135);
      const [firstCopy] = copiesNow();
      reading.resolve(fs.readFileSync(sets));
      await retried;
      assert.strictEqual(panel.pages.length, 3);
      assert.strictEqual(await rowsOf(panel, { requestId: 3, headerKey: firstKey }), undefined);
      assert.strictEqual((await rowsOf(panel, { requestId: 3 })).fileRows, 11673);
      await until(() => !fs.existsSync(firstCopy), "the first copy's end");
    });

    test("An export goes on from the copy it started with, whatever the page shows by then", async function () {
      this.timeout(60_000);
      let next = fs.readFileSync(colors);
      files.set('{"ref":"main"}', () => next);
      const panel = await editorOn(files.uri(workingCopy(), '{"ref":"main"}'));
      const [firstCopy] = copiesNow();
      const target = path.join(dir, "exported.csv");
      const asked = later();
      const answer = later();
      saveTo = () => (asked.resolve(), answer.promise);
      const exporting = panel.send({ command: "exportData", format: "csv" });
      await asked.promise;
      next = fs.readFileSync(sets);
      await panel.send({ command: "retry" });
      assert.strictEqual((await rowsOf(panel)).fileRows, 11673);
      assert.ok(fs.existsSync(firstCopy), "the export holds it");
      answer.resolve(target);
      await exporting;
      assert.strictEqual(fs.readFileSync(target, "utf8").split("\n").length, 136);
      await until(() => !fs.existsSync(firstCopy), "the first copy's end");
      assert.ok(told.includes("Exporting data.qvd (main) to CSV"), told.join("\n"));
      assert.ok(told.some((name) => path.basename(name) === "data (main).csv"), told.join("\n"));

      // The same bytes as the file itself gives
      const onDisk = path.join(dir, "colors.qvd");
      fs.copyFileSync(colors, onDisk);
      const disk = await editorOn(vscode.Uri.file(onDisk));
      saveTo = () => path.join(dir, "disk.csv");
      await disk.send({ command: "exportData", format: "csv" });
      assert.deepStrictEqual(fs.readFileSync(path.join(dir, "disk.csv")), fs.readFileSync(target));
      assert.ok(told.some((name) => path.basename(name) === "colors.csv"));
    });

    test("Profiling describes the version, and what is made of it names the version", async function () {
      this.timeout(60_000);
      files.set('{"ref":"v1"}', () => fs.readFileSync(colors));
      const panel = await editorOn(files.uri(workingCopy(), '{"ref":"v1"}'));
      await panel.send({ command: "profileFields", fieldNames: ["name"] });
      const { fields: results } = panel.messages.at(-2).results;
      assert.strictEqual(results[0].totalRows, 135);
      assert.deepStrictEqual(panel.messages.slice(-1).map(({ command }) => command), ["jobState"]);

      const target = path.join(dir, "script.qvs");
      saveTo = () => target;
      await panel.send({ command: "exportProfilingQvs", profilingResults: results });
      assert.match(fs.readFileSync(target, "utf8"), /^\/\/ Source QVD: data\.qvd \(v1\)$/m);
      // Its folder isn't on this computer, so the script is suggested elsewhere, under its version's name
      const suggested = told.find((name) => name.endsWith("_profiling.qvs"));
      assert.strictEqual(path.basename(suggested), "data (v1)_profiling.qvs");
      assert.ok(fs.statSync(path.dirname(suggested)).isDirectory());
      assert.ok(!suggested.includes("ctrl-q-qvd-viewer-"));

      const documents = [];
      const { openTextDocument } = vscode.workspace;
      const { showTextDocument } = vscode.window;
      vscode.workspace.openTextDocument = async (options) => void documents.push(options.content);
      vscode.window.showTextDocument = async () => {};
      try {
        await panel.send({ command: "openProfilingInWindow", fieldResult: results[0] });
      } finally {
        vscode.workspace.openTextDocument = openTextDocument;
        vscode.window.showTextDocument = showTextDocument;
      }
      assert.match(documents[0], /\*\*Source:\*\* data.*qvd.*\(v1\)/);
    });

    test("Results of profiling a copy the page no longer shows are dropped", async function () {
      this.timeout(60_000);
      let next = fs.readFileSync(sets);
      files.set("profiled", () => next);
      const panel = await editorOn(files.uri(workingCopy(), "profiled"));
      // Profiling runs in the queue of large reads, which here keeps its results back until the
      // page is made again: however fast either is, the results are always the later
      const replaced = later();
      const { run } = readLanes.large;
      let results;
      readLanes.large.run = (task, options) =>
        run(async () => {
          results = await task();
          await replaced.promise;
          return results;
        }, options);
      try {
        const profiling = panel.send({ command: "profileFields", fieldNames: ["set_num", "name"] });
        next = fs.readFileSync(colors);
        await panel.send({ command: "retry" });
        replaced.resolve();
        await profiling;
      } finally {
        replaced.resolve();
        readLanes.large.run = run;
      }
      assert.deepStrictEqual(results.fields.map(({ totalRows }) => totalRows), [11673, 11673], "the first copy was profiled");
      assert.strictEqual(panel.pages.length, 2);
      assert.ok(!panel.messages.some(({ command }) => command.startsWith("profiling")), "nothing is told");
      assert.strictEqual(panel.messages.at(-1).busy, null);
    });

    test("No failure names the temporary copy, in a page, a message or what VS Code is thrown", async function () {
      this.timeout(120_000);
      files.set('{"ref":"HEAD"}', () => fs.readFileSync(sets));
      files.set("damaged", () => Buffer.from("not a QVD"));
      const truncated = () => {
        const bytes = fs.readFileSync(sets);
        return bytes.subarray(0, bytes.length - 1000);
      };
      files.set("truncated", truncated);
      const said = [];
      const ruin = {
        deleted: (copy) => fs.rmSync(copy),
        "its folder deleted": (copy) => fs.rmSync(path.dirname(copy), { recursive: true }),
        rewritten: (copy) => fs.copyFileSync(colors, copy),
        "cut short": (copy) => fs.truncateSync(copy, 20_000),
        "made a folder": (copy) => (fs.rmSync(copy), fs.mkdirSync(copy)),
      };
      const actions = {
        page: (panel) => rowsOf(panel),
        "a later page": async (panel) => rowsOf(panel, { requestId: 2, limit: 500 }),
        export: (panel) => panel.send({ command: "exportData", format: "csv" }),
        "export of some rows": (panel) => panel.send({ command: "exportData", format: "qlik" }),
        profiling: (panel) => panel.send({ command: "profileFields", fieldNames: ["name"] }),
      };
      saveTo = () => path.join(dir, "never.csv");
      for (const [how, spoil] of Object.entries(ruin)) {
        for (const [what, act] of Object.entries(actions)) {
          const before = copiesNow();
          const panel = await editorOn(files.uri(workingCopy(), '{"ref":"HEAD"}'));
          const [copy] = copiesNow().filter((file) => !before.includes(file));
          if (what === "a later page") {
            await rowsOf(panel);
          }
          told.length = 0;
          panel.messages.length = 0;
          spoil(copy);
          await act(panel);
          const texts = [...told, ...panel.messages.map((message) => JSON.stringify(message))];
          said.push(...texts.map((text) => [`${what}, ${how}`, text]));
          if (what === "page") {
            const answer = panel.messages.find(({ requestId }) => requestId === 1);
            assert.strictEqual(answer.command, "pageFailed", how);
            assert.match(answer.failure.title, /copy of this version can't be read/, how);
            // Its Retry fetches the version again: the grid's own asks the same copy for the page
            assert.ok(!answer.html.includes('data-command="retry"'));
            await panel.send({ command: /data-command="(fetch\w+)"/.exec(answer.html)[1] });
            assert.strictEqual((await rowsOf(panel, { requestId: 9 })).fileRows, 11673, how);
          }
          panel.close();
          // A folder in the copy's place isn't the viewer's to delete
          fs.rmSync(copy, { recursive: true, force: true });
        }
      }
      for (const query of ["damaged", "truncated", "none such"]) {
        const panel = await editorOn(files.uri(workingCopy(), query));
        if (isViewer(panel.pages[0])) {
          await rowsOf(panel);
        }
        said.push(...panel.pages.map((page) => [query, page]), ...panel.messages.map((m) => [query, JSON.stringify(m)]));
      }
      // The viewer's own failure, which VS Code is thrown
      const broken = newProvider();
      broken.context.extensionPath = path.join(dir, "nothing here");
      const panel = await editorOn(files.uri(workingCopy(), '{"ref":"HEAD"}'), broken);
      assert.strictEqual(kindOf(panel.pages.at(-1)), "viewer");
      said.push(["no libraries", panel.pages.at(-1)]);

      assert.ok(said.length > 40, `${said.length} things were said`);
      for (const [when, text] of said) {
        assert.ok(!/ctrl-q-qvd-viewer-\d+-/.test(text), `${when}: ${text.slice(0, 2000)}`);
      }
      // A damaged version isn't blamed on a reload that runs
      const damaged = said.find(([query]) => query === "damaged")[1];
      assert.match(damaged, /gitattributes/);
      assert.ok(!/reload/.test(damaged));
    });

    test("A version's page asks for rows of its own copy only, whatever has a request under way", async () => {
      // A page server on a version whose pages wait until they are given up
      const messages = [];
      const asked = later();
      const file = {
        onDisk: false,
        name: "a.qvd (HEAD)",
        where: "a.qvd (HEAD)",
        key: "old",
        released: 0,
        hold: () => ({ path: "copy.qvd", release: () => file.released++, isShown: () => true }),
        clean: (text) => text,
      };
      let progress;
      const pages = createPageServer({
        filePath: file,
        webview: recordingWebview(messages),
        openPager: async () => ({
          header: { key: file.key },
          page: ({ signal, onProgress }) => {
            progress = onProgress;
            asked.resolve();
            return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
          },
          close: async () => {},
        }),
      });
      const waiting = pages.servePage({ requestId: 1, offset: 0, limit: 10, headerKey: "old" });
      await asked.promise;
      await pages.startOver();
      file.key = "new";
      progress({ text: "Reading", fraction: 0.5 });
      await waiting;
      await pages.servePage({ requestId: 1, offset: 0, limit: 10, headerKey: "old" });
      assert.deepStrictEqual(messages, [], "the page that asked is gone");
      assert.strictEqual(file.released, 1);
      await pages.close();
    });

    /**
     * A version that moves when the test says so
     * @param {string} query - Its name
     * @param {Uint8Array} bytes - What it is first
     * @returns {function(Uint8Array): void} Makes it another
     */
    function movingVersion(query, bytes) {
      let mtime = 1;
      files.set(query, () => bytes);
      files.times.set(query, () => mtime);
      return (next) => {
        bytes = next;
        mtime++;
      };
    }

    /** What the panel's page was told of its file, in order */
    const statesOf = (panel) => panel.messages.filter(({ command }) => command === "fileState");

    test("Refresh in the middle of an export and a search changes neither, and keeps the user's place", async function () {
      this.timeout(60_000);
      const move = movingVersion('{"ref":"main"}', fs.readFileSync(colors));
      const provider = newProvider();
      const panel = await editorOn(files.uri(workingCopy(), '{"ref":"main"}'), provider);
      assert.ok(panel.pages[0].includes('title="Show this version as it is now"'));
      assert.strictEqual(pageDataOf(panel.pages[0]).isVersion, true);
      const [firstCopy] = copiesNow();
      const asked = later();
      const answer = later();
      saveTo = () => (asked.resolve(), answer.promise);
      const exporting = panel.send({ command: "exportData", format: "csv" });
      await asked.promise;

      move(fs.readFileSync(sets));
      panel.send({ command: "refresh" });
      await until(() => statesOf(panel).at(-1)?.state === "changed", "that it has moved");
      // Everything goes on from the copy: rows, a search, profiling
      const rows = await rowsOf(panel, { requestId: 2 });
      assert.deepStrictEqual([rows.command, rows.fileRows], ["pageRows", 135]);
      await panel.send({ command: "page", requestId: 3, offset: 0, limit: 10, search: "Blue", headerKey: versionOf(panel.pages[0]) });
      assert.strictEqual(panel.messages.at(-1).command, "pageRows");

      await provider.refreshActive();
      assert.strictEqual(panel.messages.at(-1).command, "refreshAsked");
      await panel.send({ command: "showFile", keep: { tab: "lineage" } });
      assert.strictEqual(panel.pages.length, 2);
      assert.match(panel.pages[1], /class="tab-button active" data-tab="lineage"/);
      assert.notStrictEqual(versionOf(panel.pages[1]), versionOf(panel.pages[0]));
      assert.strictEqual((await rowsOf(panel, { requestId: 4 })).fileRows, 11673);
      assert.ok(fs.existsSync(firstCopy), "the export holds it");
      answer.resolve(path.join(dir, "exported.csv"));
      await exporting;
      assert.strictEqual(fs.readFileSync(path.join(dir, "exported.csv"), "utf8").split("\n").length, 136);
      await until(() => !fs.existsSync(firstCopy), "the first copy's end");
      assert.ok(!panel.messages.some(({ command }) => command === "pageStale"));
    });

    test("Profiling after the version has moved describes the one on the page", async function () {
      this.timeout(60_000);
      const move = movingVersion("moves", fs.readFileSync(colors));
      const panel = await editorOn(files.uri(workingCopy(), "moves"));
      move(fs.readFileSync(sets));
      await panel.send({ command: "profileFields", fieldNames: ["name"] });
      const { results } = panel.messages.find(({ command }) => command === "profilingResults");
      assert.strictEqual(results.fields[0].totalRows, 135);
      assert.ok(!panel.messages.some(({ command }) => command === "profilingStale"));
    });

    test("A version that can't be shown leaves the page as it was, and says why", async function () {
      this.timeout(60_000);
      const move = movingVersion("breaks", fs.readFileSync(colors));
      const panel = await editorOn(files.uri(workingCopy(), "breaks"));
      const refresh = async (state) => {
        const before = statesOf(panel).length;
        panel.send({ command: "refresh" });
        await until(() => statesOf(panel).length > before, state);
        assert.strictEqual(statesOf(panel).at(-1).state, state);
      };
      const damaged = Buffer.from("not a QVD");
      const copies = copiesNow().length;
      for (const [bytes, why] of [
        [Buffer.from(LFS_POINTER), /only a pointer/],
        [new Uint8Array(0), /nothing in it/],
        [damaged, /damaged, or not a QVD/],
      ]) {
        move(bytes);
        await refresh("changed");
        await panel.send({ command: "showFile", keep: {} });
        assert.match(statesOf(panel).at(-1).text, why);
        // For good: asked again, it says so without another try
        const { length } = files.reads;
        await refresh("incomplete");
        assert.match(statesOf(panel).at(-1).text, why);
        assert.strictEqual(files.reads.length, length);
      }
      assert.strictEqual(panel.pages.length, 1);
      assert.strictEqual((await rowsOf(panel, { requestId: 5 })).fileRows, 135);
      assert.strictEqual(copiesNow().length, copies, "what couldn't be shown is gone");

      // What stood in its way may pass
      move(vscode.FileSystemError.Unavailable("later"));
      files.times.set("breaks", () => 100);
      await refresh("changed");
      await panel.send({ command: "showFile", keep: {} });
      assert.match(statesOf(panel).at(-1).text, /No extension/);
      move(fs.readFileSync(sets));
      await refresh("changed");
      await panel.send({ command: "showFile", keep: {} });
      assert.strictEqual(panel.pages.length, 2);
      assert.strictEqual((await rowsOf(panel, { requestId: 6 })).fileRows, 11673);
    });

    test("Bytes that came once the version had moved say nothing about the one it was", async function () {
      this.timeout(60_000);
      let mtime = 1;
      let give = () => fs.readFileSync(colors);
      files.set("flips", () => give());
      files.times.set("flips", () => mtime);
      const panel = await editorOn(files.uri(workingCopy(), "flips"));
      const last = () => statesOf(panel).at(-1);
      mtime = 2;
      give = () => ((mtime = 3), Buffer.from(LFS_POINTER));
      panel.send({ command: "refresh" });
      await until(() => last()?.state === "changed", "that it has moved");
      await panel.send({ command: "showFile", keep: {} });
      assert.match(last().text, /only a pointer/);
      mtime = 2;
      give = () => fs.readFileSync(sets);
      const { length } = statesOf(panel);
      panel.send({ command: "refresh" });
      await until(() => statesOf(panel).length > length, "an answer");
      assert.strictEqual(last().state, "changed");
      await panel.send({ command: "showFile", keep: {} });
      assert.strictEqual((await rowsOf(panel)).fileRows, 11673);
    });

    test("A version that can be told apart only once it was read isn't taken for another one", async function () {
      this.timeout(60_000);
      files.set("opens late", () => fs.readFileSync(colors));
      files.times.set("opens late", () => {
        // As Git's extension, which opens some repositories when a file of theirs is read
        if (!files.reads.includes("opens late")) {
          throw vscode.FileSystemError.FileNotFound();
        }
        return 1;
      });
      const panel = await editorOn(files.uri(workingCopy(), "opens late"));
      assert.ok(isViewer(panel.pages[0]));
      await panel.send({ command: "refresh" });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.deepStrictEqual(statesOf(panel).map(({ state }) => state), ["same"]);
    });

    test("A page that says why a version can't be shown is made again once the version is another", async function () {
      this.timeout(60_000);
      const move = movingVersion("mended", Buffer.from(LFS_POINTER));
      const panel = await editorOn(files.uri(workingCopy(), "mended"));
      assert.match(panel.pages[0], /kept in Git LFS/);
      const { length } = files.reads;
      // Nothing happens to it by itself
      await new Promise((resolve) => setTimeout(resolve, 2500));
      assert.deepStrictEqual([panel.pages.length, files.reads.length], [1, length]);
      move(fs.readFileSync(colors));
      panel.show(false);
      panel.show(true);
      await until(() => panel.pages.length === 2, "the page");
      assert.strictEqual((await rowsOf(panel)).fileRows, 135);
    });

    test("A commit's version isn't followed, and has no Refresh", async () => {
      const query = JSON.stringify({ ref: HASH });
      files.set(query, fs.readFileSync(colors));
      let watchers = 0;
      const { createFileSystemWatcher } = vscode.workspace;
      vscode.workspace.createFileSystemWatcher = (...args) => {
        watchers++;
        return createFileSystemWatcher.apply(vscode.workspace, args);
      };
      try {
        const provider = newProvider();
        const panel = await editorOn(files.uri(workingCopy(), query), provider);
        assert.strictEqual(watchers, 0);
        assert.match(panel.pages[0], /data\.qvd \(0123456\), read/);
        assert.ok(!panel.pages[0].includes('id="refresh-btn"'));
        for (const message of [{ command: "refresh" }, { command: "showFile", keep: {} }, { command: "fileState" }]) {
          await panel.send(message);
        }
        assert.strictEqual(panel.pages.length, 1);
        assert.ok(!panel.messages.some(({ command }) => command === "fileState"));
        await provider.refreshActive();
        assert.match(told.at(-1), /never changes, so there is nothing to refresh/);
      } finally {
        vscode.workspace.createFileSystemWatcher = createFileSystemWatcher;
      }
    });

    test("A script made of a version in source control is suggested next to the working copy", async () => {
      const filePath = workingCopy();
      const uri = vscode.Uri.file(filePath).with({ scheme: "git", query: JSON.stringify({ path: filePath, ref: "HEAD" }) });
      const closing = new AbortController();
      const version = openVersion({ vscode, uri, signal: closing.signal });
      const panel = { webview: recordingWebview() };
      setupMessageHandler(panel, version, new QvdReader(), {}, async () => {}, null);
      await panel.webview.listener({ command: "exportProfilingQvs", profilingResults: [] });
      assert.strictEqual(path.relative(dir, told.at(-1)), "data (HEAD)_profiling.qvs");
      closing.abort();
    });
  });
});
