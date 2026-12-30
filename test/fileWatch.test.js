const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const testData = path.join(__dirname, "..", "test-data");
const colors = path.join(testData, "lego", "colors.qvd");
const sets = path.join(testData, "lego", "sets.qvd");

/**
 * A clock that moves only when a test says so
 * @returns {object} The clock, with pass(ms) to move it, and waiting() for the timers set
 */
function movedClock() {
  let time = 0;
  let last = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimeout(fn, ms) {
      timers.set(++last, { at: time + ms, fn });
      return last;
    },
    clearTimeout: (id) => timers.delete(id),
    waiting: () => [...timers.values()].map(({ at }) => at - time),
    /** Move the clock, run what is due on the way in order, and let each finish */
    async pass(ms) {
      const until = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, { at }]) => at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) {
          break;
        }
        timers.delete(due[0]);
        time = due[1].at;
        due[1].fn();
        await settled();
      }
      time = until;
    },
  };
}

/** Let every promise that is ready run */
function settled() {
  return new Promise((resolve) => setImmediate(resolve));
}

suite("File Watch Test Suite", () => {
  let createFileWatch;
  let fileOnDisk;
  let GONE;
  let LOCKED;
  let QvdReader;

  suiteSetup(async () => {
    ({ createFileWatch, fileOnDisk, GONE, LOCKED } = await import("../src/fileWatch.mjs"));
    ({ default: QvdReader } = await import("../src/qvdReader.mjs"));
  });

  /**
   * A watch of a file whose version and wholeness a test sets
   * @returns {object} The watch, the file, the clock, and what was told and when it was looked at
   */
  function watched() {
    const clock = movedClock();
    const file = { now: "v1", whole: true, looks: [], opens: 0 };
    const told = [];
    let differs = 0;
    let locked = 0;
    const watch = createFileWatch({
      file: {
        version: async () => {
          file.looks.push(clock.now());
          return file.now;
        },
        isWhole: async () => {
          file.opens++;
          return file.whole;
        },
      },
      onState: (state) => told.push(state),
      onDiffers: () => differs++,
      onLocked: () => locked++,
      clock,
    });
    return { watch, file, clock, told, differs: () => differs, locked: () => locked };
  }

  test("While the file is the one shown, one look ten seconds after the page is made or another look is all there is", async () => {
    const { watch, file, clock, told, differs } = watched();
    watch.shown("v1");
    await clock.pass(3_600_000);
    assert.deepStrictEqual(file.looks, [10_000]);
    assert.deepStrictEqual(told, []);
    assert.strictEqual(differs(), 0);
    assert.strictEqual(file.opens, 0);
    // An event that means nothing costs two
    watch.wake();
    await settled();
    await clock.pass(3_600_000);
    assert.deepStrictEqual(file.looks, [10_000, 3_600_000, 3_610_000]);
    assert.deepStrictEqual(clock.waiting(), []);
    assert.deepStrictEqual(told, []);
  });

  test("The one more look follows the last event, however many there are", async () => {
    const { watch, file, clock } = watched();
    watch.shown("v1");
    await clock.pass(2000);
    watch.wake();
    await settled();
    await clock.pass(5000);
    watch.wake();
    await settled();
    await clock.pass(3_600_000);
    assert.deepStrictEqual(file.looks, [2000, 7000, 17_000]);
  });

  test("A file stored again with the size it had is told as changed, whenever a look falls while it is written", async () => {
    // As Qlik Sense stores one on a network share: cut to nothing, then it grows, with the
    // old time until it is over, or some seconds longer as the share tells of it late.
    // Nothing but the one look says that anything goes on.
    const start = 60_000;
    const end = start + 10_000;
    for (const [size, late] of [
      [1000, 0],
      [1000, 6000],
      // Larger than the old one, whose size it passes on the way
      [1500, 6000],
    ]) {
      for (let lookAt = start; lookAt <= end; lookAt += 500) {
        const { watch, clock, told, file } = watched();
        const versionNow = () => {
          const now = clock.now();
          const written = now < start ? 1000 : Math.min(size, Math.floor((size * (now - start)) / 9000));
          return `${written}:${now < end + late ? "old" : "new"}`;
        };
        Object.defineProperties(file, {
          now: { get: versionNow },
          whole: { get: () => clock.now() >= end },
        });
        watch.shown("1000:old");
        await clock.pass(lookAt);
        watch.wake();
        await settled();
        await clock.pass(120_000);
        const what = `size ${size}, ${late} ms late, looked at ${lookAt - start} ms into it`;
        assert.strictEqual(told.at(-1)?.state, "changed", what);
        assert.deepStrictEqual(clock.waiting(), [], what);
      }
    }
  });

  test("A rewritten file is told as changed once two looks agree, and only then opened", async () => {
    const { watch, file, clock, told, differs } = watched();
    watch.shown("v1");
    file.now = "v2";
    watch.wake();
    await settled();
    // The first look says nothing, but lets the old file go at once
    assert.deepStrictEqual(told, []);
    assert.strictEqual(differs(), 1);
    assert.strictEqual(file.opens, 0);
    await clock.pass(999);
    assert.deepStrictEqual(told, []);
    await clock.pass(1);
    assert.deepStrictEqual(told, [{ state: "changed", version: "v2" }]);
    assert.strictEqual(file.opens, 1);
    assert.deepStrictEqual(clock.waiting(), [], "nothing runs once it is told");
  });

  test("A file being written is told as that, looked at more and more seldom, then as changed", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.now = "w0";
    file.whole = false;
    watch.wake();
    await settled();
    // Written for a minute, with no event to say so, as on a network share
    for (let second = 1; second <= 60; second++) {
      file.now = `w${second}`;
      await clock.pass(1000);
    }
    assert.deepStrictEqual(told, [{ state: "writing" }]);
    const gaps = file.looks.slice(1).map((at, index) => at - file.looks[index]);
    assert.deepStrictEqual(gaps, [1000, 2000, 4000, 8000, 10_000, 10_000, 10_000, 10_000]);
    assert.strictEqual(file.opens, 0, "not opened while it changes");
    file.whole = true;
    await clock.pass(20_000);
    assert.deepStrictEqual(told, [{ state: "writing" }, { state: "changed", version: "w60" }]);
  });

  test("Events while a file is written bring the next look forward, but never closer than a second", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.whole = false;
    for (let tick = 0; tick < 100; tick++) {
      file.now = `w${tick}`;
      watch.wake();
      await settled();
      await clock.pass(100);
    }
    const gaps = file.looks.slice(1).map((at, index) => at - file.looks[index]);
    assert.ok(gaps.every((gap) => gap >= 1000 && gap <= 1100), gaps.join());
    // Its last event makes sure it isn't found late
    file.whole = true;
    await clock.pass(2000);
    assert.deepStrictEqual(told.at(-1), { state: "changed", version: "w99" });
  });

  test("A file that stays half written is told as incomplete after thirty seconds, and the looks end", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.now = "half";
    file.whole = false;
    watch.wake();
    await settled();
    await clock.pass(1000);
    assert.deepStrictEqual(told, [{ state: "writing" }]);
    await clock.pass(60_000);
    assert.deepStrictEqual(told, [{ state: "writing" }, { state: "incomplete" }]);
    assert.deepStrictEqual(clock.waiting(), []);
    // Asked again, it says so again; whole by then, it is told as changed
    await watch.look({ answer: true });
    assert.deepStrictEqual(told.slice(2), [{ state: "incomplete" }]);
    file.now = "whole";
    file.whole = true;
    await watch.look({ answer: true });
    await clock.pass(1000);
    assert.deepStrictEqual(told.slice(3), [{ state: "changed", version: "whole" }]);
  });

  test("A file another program holds is being written, not damaged, and isn't opened", async () => {
    const { watch, file, clock, told, differs, locked } = watched();
    watch.shown("v1");
    file.now = LOCKED;
    watch.wake();
    await settled();
    assert.strictEqual(locked(), 0, "a moment's lock doesn't close the file");
    await clock.pass(1000);
    assert.deepStrictEqual(told, [{ state: "writing" }]);
    assert.strictEqual(locked(), 1, "one that stays may be a delete that waits for it");
    assert.strictEqual(file.opens, 0);
    file.now = "v1";
    await clock.pass(5000);
    assert.deepStrictEqual(told, [{ state: "writing" }, { state: "same" }]);
    assert.strictEqual(differs(), 0, "it was the version shown all along, so what read it went on");
  });

  test("A file that goes is told as gone at the second look; one made again at once never is", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.now = GONE;
    watch.wake();
    await settled();
    file.now = "v2";
    await clock.pass(5000);
    assert.ok(!told.some(({ state }) => state === "gone"));

    file.now = GONE;
    watch.wake();
    await settled();
    await clock.pass(1000);
    assert.deepStrictEqual(told.at(-1), { state: "gone" });
    assert.deepStrictEqual(clock.waiting(), [], "nobody looks for a file that is gone");
    // The one shown, moved back
    file.now = "v1";
    watch.wake();
    await settled();
    assert.deepStrictEqual(told.at(-1), { state: "same" });
  });

  test("A version that never can be shown is told as that at once, and isn't waited for", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.now = "v2";
    file.whole = null;
    watch.wake();
    await settled();
    await clock.pass(1000);
    assert.deepStrictEqual(told, [{ state: "incomplete", version: "v2" }]);
    assert.deepStrictEqual(clock.waiting(), []);
    // Nor on the page that says why it can't be shown
    watch.shown("v2", { failed: true });
    await clock.pass(1000);
    assert.deepStrictEqual(clock.waiting(), []);
    assert.strictEqual(told.length, 1);
  });

  test("A version the page asked for and didn't get is told as that, until it is another one or somebody asks", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.now = "v2";
    watch.wake();
    await settled();
    await clock.pass(1000);
    assert.deepStrictEqual(told.splice(0), [{ state: "changed", version: "v2" }]);
    watch.notShown("v2");
    assert.deepStrictEqual(told.splice(0), [{ state: "incomplete", version: "v2" }]);
    await clock.pass(3_600_000);
    assert.deepStrictEqual(told, [], "it isn't tried again by itself");
    // Nor is why taken away by whatever wakes the watch, a look that ran meanwhile included
    watch.wake();
    await settled();
    await clock.pass(5000);
    assert.deepStrictEqual(told, []);
    // Whatever stood in its way may be gone, for whoever asks
    await watch.look({ answer: true });
    assert.deepStrictEqual(told.splice(0), [{ state: "changed", version: "v2" }]);
    watch.notShown("v2");
    told.length = 0;
    file.now = "v3";
    watch.wake();
    await settled();
    await clock.pass(1000);
    assert.deepStrictEqual(told.splice(0), [{ state: "changed", version: "v3" }], "another version is news");
    file.now = "v2";
    watch.notShown("v2");
    // One that was refused for good is told once more to whoever asks, and to nobody else
    file.whole = null;
    watch.notShown("v2");
    told.length = 0;
    watch.wake();
    await settled();
    await clock.pass(5000);
    assert.deepStrictEqual(told, []);
    await watch.look({ answer: true });
    assert.deepStrictEqual(told, [{ state: "incomplete", version: "v2" }]);
  });

  test("Whoever asks is answered, whether or not there is news", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    await watch.look({ answer: true });
    assert.deepStrictEqual(told, [{ state: "same" }]);
    file.now = "v2";
    await watch.look({ answer: true });
    assert.strictEqual(told.length, 1, "it may still be being written");
    await clock.pass(1000);
    assert.deepStrictEqual(told.slice(1), [{ state: "changed", version: "v2" }]);
    await watch.look({ answer: true });
    assert.deepStrictEqual(told.slice(2), [{ state: "changed", version: "v2" }]);
  });

  test("A tab that isn't shown looks at nothing, and being shown is a look", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.now = "v2";
    watch.wake();
    await settled();
    watch.hide();
    const looks = file.looks.length;
    watch.wake();
    await watch.look({ answer: true });
    await clock.pass(3_600_000);
    assert.strictEqual(file.looks.length, looks);
    assert.deepStrictEqual(told, []);
    watch.show();
    await settled();
    assert.strictEqual(file.looks.length, looks + 1);
    await clock.pass(1000);
    assert.deepStrictEqual(told, [{ state: "changed", version: "v2" }]);
  });

  test("What a look finds after its editor closed, was hidden, or showed another page comes to nothing", async () => {
    for (const [what, act] of [
      ["closed", (watch) => watch.stop()],
      ["hidden", (watch) => watch.hide()],
      ["shown again", (watch) => watch.shown("v2")],
    ]) {
      for (const step of ["version", "isWhole"]) {
        const clock = movedClock();
        const told = [];
        let differs = 0;
        // Stops at the step, until the test lets it go on
        let goOn = null;
        const file = {
          version: async () => (step === "version" && goOn === null ? new Promise((r) => (goOn = () => r("v2"))) : "v2"),
          isWhole: () => new Promise((resolve) => (goOn = () => resolve(true))),
        };
        const watch = createFileWatch({ file, onState: (state) => told.push(state), onDiffers: () => differs++, clock });
        watch.shown("v1");
        watch.wake();
        await settled();
        if (step === "isWhole") {
          await clock.pass(1000);
        }
        assert.ok(goOn, `${what}: the look is at ${step}`);
        const before = differs;
        act(watch);
        goOn();
        await settled();
        assert.deepStrictEqual(told, [], `${what} during ${step}`);
        assert.strictEqual(differs, before, `${what} during ${step}`);
        assert.deepStrictEqual(clock.waiting(), what === "shown again" ? [10_000] : [], `${what} during ${step}`);
      }
    }
  });

  test("Starting over looks again, and tells what it finds even if it was told before", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    file.now = "v2";
    watch.wake();
    await settled();
    await clock.pass(1000);
    watch.startOver();
    await settled();
    assert.strictEqual(watch.told(), null);
    await clock.pass(1000);
    assert.deepStrictEqual(told, [
      { state: "changed", version: "v2" },
      { state: "changed", version: "v2" },
    ]);
  });

  test("Comparing says what the file is now, and looks into another version", async () => {
    const { watch, file, clock, told } = watched();
    watch.shown("v1");
    assert.strictEqual(await watch.compare(), "same");
    file.now = LOCKED;
    assert.strictEqual(await watch.compare(), "locked");
    // Another version may come from under the lock
    await settled();
    await clock.pass(1000);
    assert.deepStrictEqual(told, [{ state: "writing" }]);
    file.now = GONE;
    assert.strictEqual(await watch.compare(), "gone");
    file.now = "v2";
    assert.strictEqual(await watch.compare(), "changed");
    await settled();
    await clock.pass(5000);
    assert.deepStrictEqual(told.at(-1), { state: "changed", version: "v2" });
  });

  test("A page that says a file can't be read hears of it once it can, or is gone, and never of the same failure", async () => {
    // Half written when it was opened, whole later
    const half = watched();
    half.file.now = "half";
    half.file.whole = false;
    half.watch.shown("half", { failed: true });
    await half.clock.pass(3000);
    assert.deepStrictEqual(half.told, []);
    half.file.now = "whole";
    half.file.whole = true;
    await half.clock.pass(20_000);
    assert.deepStrictEqual(half.told.at(-1), { state: "changed", version: "whole" });

    // Whole, but held by another program when it was opened: its version stays as it was
    const held = watched();
    held.file.whole = false;
    held.watch.shown("v1", { failed: true });
    await held.clock.pass(1000);
    held.file.whole = true;
    await held.clock.pass(20_000);
    assert.deepStrictEqual(held.told, [{ state: "changed", version: "v1" }]);
    // Shown again, it fails again, for a reason of the viewer's own: once is enough
    held.watch.shown("v1", { failed: true });
    await held.clock.pass(3_600_000);
    assert.strictEqual(held.told.length, 1);

    // Damaged for good, not there, or held for good: the looks end, and nothing is told
    for (const version of ["damaged", GONE, LOCKED]) {
      const { watch, file, clock, told } = watched();
      file.now = version;
      file.whole = false;
      watch.shown(version, { failed: true });
      await clock.pass(3_600_000);
      assert.ok(!told.some(({ state }) => state !== "writing"), version);
      assert.ok(file.looks.length < 10, version);
      assert.deepStrictEqual(clock.waiting(), [], version);
    }
  });

  suite("A file on disk", () => {
    let dir;

    setup(() => {
      // In full, as fs.promises.realpath() gives it: Windows' temporary folder may have a short name
      dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "qvd-viewer-watch-")));
    });

    teardown(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test("Its version is the header's, another once it is rewritten, and none once it is gone", async () => {
      const filePath = path.join(dir, "Sales [2026].qvd");
      fs.copyFileSync(colors, filePath);
      const file = fileOnDisk(filePath);
      const { key } = await new QvdReader().readHeader(filePath);
      assert.strictEqual(await file.version(), key);
      fs.copyFileSync(sets, filePath);
      const rewritten = await file.version();
      assert.notStrictEqual(rewritten, key);
      fs.rmSync(filePath);
      assert.strictEqual(await file.version(), GONE);
      // Its folder too, as when a share is disconnected
      fs.rmSync(dir, { recursive: true });
      assert.strictEqual(await file.version(), GONE);
    });

    test("It is whole once it is as long as its header says, and isn't kept open", async () => {
      const filePath = path.join(dir, "a.qvd");
      const bytes = fs.readFileSync(sets);
      const file = fileOnDisk(filePath);
      for (const [length, whole] of [
        [0, false],
        [100, false],
        [bytes.length - 1, false],
        [bytes.length, true],
      ]) {
        fs.writeFileSync(filePath, bytes.subarray(0, length));
        assert.strictEqual(await file.isWhole(), whole, `${length} bytes`);
        // On Windows a file that is open can't be renamed
        fs.renameSync(filePath, `${filePath}.moved`);
        fs.renameSync(`${filePath}.moved`, filePath);
      }
      fs.rmSync(filePath);
      assert.strictEqual(await file.isWhole(), false);
    });

    test("A link's real path is told, and told again once it points elsewhere", async function () {
      const first = path.join(dir, "first.qvd");
      const second = path.join(dir, "second.qvd");
      const link = path.join(dir, "link.qvd");
      fs.copyFileSync(colors, first);
      fs.copyFileSync(sets, second);
      try {
        fs.symlinkSync(first, link);
      } catch {
        // Windows makes links only for an administrator, or in developer mode
        this.skip();
      }
      const paths = [];
      const file = fileOnDisk(link, (realPath) => paths.push(realPath));
      const before = await file.version();
      assert.strictEqual(await file.version(), before);
      fs.rmSync(link);
      assert.strictEqual(await file.version(), before, "the last path known still has the file");
      fs.symlinkSync(second, link);
      assert.notStrictEqual(await file.version(), before);
      assert.deepStrictEqual(paths, [first, second]);
    });
  });
});
