const assert = require("assert");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

let createCopies;

const moduleUrl = pathToFileURL(path.join(__dirname, "..", "src", "versionCopies.mjs")).href;
const bytes = Buffer.from("a QVD's bytes");

/**
 * Another extension host: a process that writes a copy, and runs until it is killed
 * @param {string} root - The temporary folder
 * @returns {Promise<{copy: string, crash: function(): Promise<void>}>} Its copy, and what ends it
 */
async function otherHost(root) {
  const code = `import(${JSON.stringify(moduleUrl)}).then(async ({ createCopies }) => {
    const copy = await createCopies({ root: ${JSON.stringify(root)} }).write(Buffer.from("x"));
    console.log("copy " + copy.path);
    setInterval(() => {}, 1000);
  });`;
  // VS Code's extension host runs as Node with this
  const host = spawn(process.execPath, ["-e", code], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  const ended = new Promise((resolve) => host.once("exit", resolve));
  let output = "";
  const copy = await new Promise((resolve, reject) => {
    host.stderr.on("data", (data) => (output += data));
    host.stdout.on("data", (data) => {
      output += data;
      const written = /copy (.*)\r?\n/.exec(output);
      if (written) {
        resolve(written[1]);
      }
    });
    ended.then(() => reject(new Error(`It ended: ${output}`)));
  });
  return {
    copy,
    crash: async () => {
      host.kill("SIGKILL");
      await ended;
    },
  };
}

suite("Version Copies Test Suite", () => {
  let root;

  suiteSetup(async () => {
    ({ createCopies } = await import("../src/versionCopies.mjs"));
  });

  setup(() => {
    // In full, as fs.promises.realpath() gives it: Windows' temporary folder may have a short
    // name. And with a letter like those in users' names, which are in that folder's path
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-copies-å-")));
  });

  teardown(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test("A copy is the user's alone, and stays until it is dropped and nothing holds it", async () => {
    const copies = createCopies({ root });
    const [first, second] = await Promise.all([copies.write(bytes), copies.write(bytes)]);
    assert.deepStrictEqual(fs.readFileSync(first.path), bytes);
    assert.notStrictEqual(first.path, second.path);
    assert.deepStrictEqual(fs.readdirSync(root).length, 1, "one folder for all of them");
    if (process.platform !== "win32") {
      assert.strictEqual(fs.statSync(first.path).mode & 0o777, 0o600);
      assert.strictEqual(fs.statSync(path.dirname(first.path)).mode & 0o777, 0o700);
    }

    const releases = [first.hold(), first.hold()];
    first.drop();
    releases[0]();
    // Letting go twice counts once
    releases[0]();
    second.drop();
    await second.gone;
    assert.ok(!fs.existsSync(second.path));
    assert.ok(fs.existsSync(first.path), "it is still held");
    releases[1]();
    await first.gone;
    assert.ok(!fs.existsSync(first.path));
  });

  test("A copy that is given up, or that can't be written, leaves no file", async () => {
    const copies = createCopies({ root });
    const controller = new AbortController();
    const writing = copies.write(Buffer.alloc(2 ** 24), { signal: controller.signal });
    controller.abort();
    await assert.rejects(writing, { name: "AbortError" });
    await assert.rejects(copies.write(bytes, { signal: controller.signal }), { name: "AbortError" });
    fs.readdirSync(root).forEach((folder) => assert.deepStrictEqual(fs.readdirSync(path.join(root, folder)), []));
    await assert.rejects(createCopies({ root: path.join(root, "missing") }).write(bytes), { code: "ENOENT" });
  });

  test("A folder the system has cleaned away is made again", async () => {
    const copies = createCopies({ root });
    const first = await copies.write(bytes);
    fs.rmSync(path.dirname(first.path), { recursive: true });
    const second = await copies.write(bytes);
    assert.deepStrictEqual(fs.readFileSync(second.path), bytes);
    // The paths of both are known
    assert.strictEqual(copies.withoutPaths(`${first.path} ${second.path}`, "it"), "it it");
  });

  test("A text is freed of a copy's path, its real one and the one its folder was made by", async function () {
    const real = path.join(root, "real (1)");
    const link = path.join(root, "link");
    fs.mkdirSync(real);
    try {
      fs.symlinkSync(real, link, "junction");
    } catch {
      this.skip();
    }
    const copies = createCopies({ root: link });
    const { path: copy } = await copies.write(bytes);
    assert.ok(copy.startsWith(real), "a copy's own path is the real one");
    const made = copy.replace(real, link);
    const folder = path.dirname(copy);
    assert.strictEqual(
      copies.withoutPaths(`ENOENT, open '${copy}', '${made}', in ${folder} and ${path.dirname(made)}.`, "$& a.qvd"),
      "ENOENT, open '$& a.qvd', '$& a.qvd', in $& a.qvd and $& a.qvd."
    );
    assert.strictEqual(copies.withoutPaths(`nothing of ${root}`, "a.qvd"), `nothing of ${root}`);
  });

  test("Stopping deletes every copy at once, held or not, and lets no other be made", async () => {
    const copies = createCopies({ root });
    const copy = await copies.write(bytes);
    copy.hold();
    const writing = copies.write(Buffer.alloc(2 ** 24));
    copies.removeAll();
    assert.deepStrictEqual(fs.readdirSync(root), []);
    await assert.rejects(writing);
    await assert.rejects(copies.write(bytes), { name: "AbortError" });
    assert.deepStrictEqual(fs.readdirSync(root), []);
    // One whose folder is being made when it stops
    const late = createCopies({ root });
    const making = late.write(bytes);
    late.removeAll();
    await assert.rejects(making, { name: "AbortError" });
    assert.deepStrictEqual(fs.readdirSync(root), []);
  });

  test("What a crashed extension host left is deleted at the next start, and nothing else", async function () {
    this.timeout(60_000);
    const copies = createCopies({ root });
    const [own, crashed, running] = await Promise.all([copies.write(bytes), otherHost(root), otherHost(root)]);
    try {
      await crashed.crash();
      const crashedFolder = path.dirname(crashed.copy);
      assert.ok(fs.existsSync(crashed.copy), "it left its copy");
      const pid = /-(\d+)-/.exec(path.basename(crashedFolder))[1];
      // Others may name what they like so in a shared temporary folder
      const target = path.join(root, "someone else's");
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "file"), "");
      const link = path.join(root, `ctrl-q-qvd-viewer-${pid}-LINKED`);
      const file = path.join(root, `ctrl-q-qvd-viewer-${pid}-aFILE1`);
      const other = path.join(root, `ctrl-q-qvd-viewer-${pid}-notes`);
      fs.symlinkSync(target, link, "junction");
      fs.writeFileSync(file, "");
      fs.mkdirSync(other);

      assert.deepStrictEqual(await copies.removeAbandoned(), [crashedFolder]);
      assert.ok(!fs.existsSync(crashedFolder));
      for (const kept of [own.path, running.copy, link, path.join(target, "file"), file, other]) {
        assert.ok(fs.existsSync(kept), kept);
      }
      assert.deepStrictEqual(await copies.removeAbandoned(), []);
    } finally {
      await running.crash();
    }
    assert.deepStrictEqual(await createCopies({ root: path.join(root, "missing") }).removeAbandoned(), []);
  });
});
