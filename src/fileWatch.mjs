/**
 * Whether the file on disk is still the one an editor shows
 *
 * Something says the file may have changed: VS Code's file watcher, the tab being
 * shown, the window getting focus, a page of rows that found it changed, or the user.
 * That is only a reason to look. A look compares the file's version, fileVersion()'s
 * inode, size and modification time, with the version shown, so a reason too many
 * costs one stat and changes nothing.
 *
 * A file that differs may still be being written, for minutes when Qlik stores a large
 * one. The write is over once two looks a second or more apart find the same version,
 * and qvdjs then opens the file, which it refuses to do for one shorter than its header
 * says. Until then it is looked at again, more and more seldom. The looks end when the
 * file is whole, when it is gone, or when it hasn't changed for a while and still isn't
 * whole; the next reason to look starts them again. A look that finds the file shown is
 * followed by one more, as a file being written can read like that one for a moment: see
 * CHECK_AGAIN_MS. Then nothing runs, and nothing at all for a tab that isn't shown.
 *
 * This module doesn't import vscode, and its clock is passed in, so that tests can
 * drive it.
 */
import { QvdDataFrame } from "qvdjs";
import { realpath, stat } from "fs/promises";
import { dirname } from "path";
import { fileVersion } from "./qvdReader.mjs";

/**
 * The least time between two looks that agree, before a write counts as over
 */
export const SETTLED_MS = 1000;

/**
 * The most time between two looks while a file is being written
 */
export const SELDOM_MS = 10_000;

/**
 * How long a file that isn't whole is looked at after it last changed
 */
export const GIVE_UP_MS = 30_000;

/**
 * How long after the page is made, or after a look that found the file shown, it is looked
 * at once more. Qlik keeps the old modification time until a write is over, so a new file
 * that has grown to the old one's size reads like the old one until then. A network share's
 * client may also answer from what it knew some seconds ago, and VS Code's watcher takes a
 * while to start. Each can hide a write that nothing else tells of.
 */
export const CHECK_AGAIN_MS = 10_000;

/**
 * What a look finds when the file isn't there, and when another program holds it: no
 * version reads like these
 */
export const GONE = "gone";
export const LOCKED = "locked";

// The system's codes for a file another program holds, or won't share: Windows gives
// EPERM and EACCES for that as well as EBUSY, and for a file being deleted. macOS gives
// EAGAIN for a file on a network share, such as one Qlik is storing.
const LOCKED_CODES = new Set(["EBUSY", "EPERM", "EACCES", "EAGAIN"]);

/**
 * Whether the system's code for a failure says that another program holds the file
 * @param {string|null|undefined} code - The code
 * @returns {boolean} Whether it does
 */
export function isLockedCode(code) {
  return LOCKED_CODES.has(code);
}

/**
 * A file on disk, for createFileWatch() to look at
 * @param {string} filePath - The file, as the editor was given it
 * @param {function(string): void} [onRealPath] - Told the file's real path, when first
 *   found and whenever a link has come to point elsewhere
 * @returns {{version: function(): Promise<string>, isWhole: function(): Promise<boolean>}}
 *   version gives fileVersion()'s key, or GONE or LOCKED when there is none; isWhole
 *   says whether qvdjs can open the file, which is closed again at once
 */
export function fileOnDisk(filePath, onRealPath) {
  let known = null;

  /**
   * The file's real path, or the last one known when it can't be resolved
   * @returns {Promise<string>} The path
   */
  async function realFilePath() {
    const real = await realpath(filePath).catch(() => null);
    if (real && real !== known) {
      known = real;
      onRealPath?.(real);
    }
    return real ?? known ?? filePath;
  }

  return {
    async version() {
      const real = await realFilePath();
      const key = await fileVersion(real);
      if (key) {
        return key;
      }
      const code = await stat(real).then(
        () => null,
        (error) => error?.code ?? null
      );
      // With no code it is back since: the next look finds its version
      return code === null || isLockedCode(code) ? LOCKED : GONE;
    },
    async isWhole() {
      let file = null;
      try {
        file = await QvdDataFrame.open(filePath, { allowedDir: dirname(await realFilePath()) });
        return true;
      } catch {
        return false;
      } finally {
        // At once: a program that wants to write, rename or delete the file may not be
        // able to while it is open
        await file?.close().catch(() => {});
      }
    },
  };
}

/**
 * What a look found, once there is something to say
 * @typedef {object} FileState
 * @property {"same"|"writing"|"incomplete"|"gone"|"changed"} state - same: it is the file
 *   shown; writing: it is changing, or another program holds it; incomplete: it hasn't
 *   changed for a while, but isn't whole; gone: it isn't there, or can't be reached;
 *   changed: it is another version, and whole
 * @property {string} [version] - For changed: the version. For incomplete: the version, when
 *   it can't be shown however long it is waited for
 */

/**
 * Follow a file, and say when it is no longer the one shown
 * @param {object} options
 * @param {{version: function(): Promise<string>, isWhole: function(string): Promise<boolean|null>}} options.file -
 *   The file, as fileOnDisk() or followedVersion() makes it. isWhole is given the version
 *   found, and gives null for one that can't be shown however long it is waited for.
 * @param {function(FileState): void} options.onState - Told what a look found, when that is
 *   something else than it was told last, or an answer was asked for
 * @param {function(): void} [options.onDiffers] - Told at once when a look finds another
 *   version than the one shown, whole or not
 * @param {function(): void} [options.onLocked] - Told when another program holds the file for
 *   more than a moment: it may be the version shown, so nothing that reads it need stop
 * @param {{now: function(): number, setTimeout: Function, clearTimeout: Function}} [options.clock] - The time
 * @returns {FileWatch} The watch
 *
 * @typedef {object} FileWatch
 * @property {function(string|null, {failed?: boolean}): void} shown - The page now shows this
 *   version; with failed, it says why this version can't be read
 * @property {function({answer?: boolean}): Promise<void>} look - Look now; with answer, what is
 *   found is told even if it was told already
 * @property {function(): void} wake - The file may have changed
 * @property {function(): Promise<"same"|"changed"|"gone"|"locked">} compare - What the file is
 *   now, next to the version shown. Another version is looked into.
 * @property {function(): void} startOver - Forget what the looks found, and look
 * @property {function(string): void} notShown - The page asked for this version, and stays as
 *   it is, as the version couldn't be shown: that is told, and stays told until the file is
 *   another one, or an answer is asked for, which offers this version again
 * @property {function(): void} hide - The tab isn't shown: look no more
 * @property {function(): void} show - The tab is shown again: look
 * @property {function(): FileState|null} told - The last state told, null for none
 * @property {function(): void} stop - Look no more, ever
 */
export function createFileWatch({ file, onState, onDiffers, onLocked, clock = systemClock }) {
  // The version the page shows, undefined until there is a page
  let shownVersion;
  let shownAt = 0;
  // Whether the page says why the file can't be read, rather than showing it
  let shownFailed = false;
  // The version the page asked for and didn't get
  let refusedNow = null;
  // The version last told as changed because it can be read now, though it couldn't when shown
  let triedAgain = null;
  // What the last look found that isn't the version shown, since when, and whether it was whole
  let seen = null;
  let seenAt = 0;
  let whole = false;
  // Whether a look is planned to find out more about what was seen
  let following = false;
  // How long until the look after the next one
  let delay = SETTLED_MS;
  let timer = null;
  let dueAt = Infinity;
  // The look running, and whether the file may have changed since it started
  let looking = null;
  let wokenMeanwhile = false;
  let answerWanted = false;
  let hidden = false;
  let stopped = false;
  // Raised when what a look running now finds is out of date: another page is shown
  let generation = 0;
  let told = null;

  function cancelNext() {
    clock.clearTimeout(timer);
    timer = null;
    dueAt = Infinity;
  }

  /**
   * Look again later, or at the look already planned if that is sooner
   * @param {number} ms - When
   * @param {boolean} [last] - Whether that look plans no other when it finds the file shown
   */
  function lookIn(ms, last = false) {
    const at = clock.now() + ms;
    if (stopped || hidden || at >= dueAt) {
      return;
    }
    cancelNext();
    dueAt = at;
    timer = clock.setTimeout(() => {
      timer = null;
      dueAt = Infinity;
      look({ last });
    }, ms);
  }

  /**
   * Look again after the delay, which doubles each time until something wakes the watch
   */
  function lookLater() {
    lookIn(delay);
    delay = Math.min(delay * 2, SELDOM_MS);
  }

  /**
   * Say what was found, unless it was said already and nobody asked
   * @param {FileState} state - What
   */
  function tell(state) {
    // A page nothing was told about shows the file as it is
    const before = told ?? { state: "same" };
    told = state;
    if (answerWanted || state.state !== before.state || state.version !== before.version) {
      answerWanted = false;
      onState(state);
    }
  }

  /**
   * The file is the one shown, or reads like it: nothing to follow, but for one more look
   * @param {string} found - The version
   * @param {boolean} last - Whether this is that look
   * @param {function(): boolean} outOfDate - Whether the look has come to nothing
   * @returns {Promise<void>} Resolves once the next look is planned, if there is one
   */
  async function lookedTheSame(found, last, outOfDate) {
    seen = null;
    following = false;
    if (!shownFailed) {
      tell({ state: "same" });
      if (!last) {
        lookIn(CHECK_AGAIN_MS, true);
      }
      return;
    }
    // The program that held the file when it was opened may have let go of it. Told once
    // for a version, as a page that can't be made for another reason fails every time.
    if (found !== GONE && found !== triedAgain) {
      const opens = await file.isWhole(found);
      if (outOfDate() || opens === null) {
        return;
      }
      if (opens) {
        triedAgain = found;
        tell({ state: "changed", version: found });
        return;
      }
    }
    if (clock.now() - shownAt < GIVE_UP_MS) {
      lookLater();
    }
  }

  /**
   * Look once, and plan the next look if one is needed
   * @param {boolean} last - Whether to plan none when the file is the one shown
   * @returns {Promise<void>} Resolves once it has
   */
  async function lookOnce(last) {
    const current = generation;
    const outOfDate = () => stopped || hidden || current !== generation;
    const found = await file.version();
    if (outOfDate()) {
      return;
    }
    // A lock says nothing about the version under it
    if (found === shownVersion && found !== LOCKED) {
      await lookedTheSame(found, last, outOfDate);
      return;
    }
    if (found !== seen) {
      const first = !following;
      following = true;
      seen = found;
      seenAt = clock.now();
      whole = false;
      if (first) {
        delay = SETTLED_MS;
      }
      if (found !== LOCKED) {
        onDiffers?.();
      }
      // The first look says nothing yet: most writes are over by the next. Nor does one
      // that finds it gone, as it may be about to be made again.
      if (!first && found !== GONE) {
        tell({ state: "writing" });
      }
      lookLater();
      return;
    }
    // Whether it can't be shown however long it is waited for
    let never = false;
    const unchangedFor = clock.now() - seenAt;
    if (unchangedFor < SETTLED_MS) {
      lookIn(SETTLED_MS - unchangedFor);
      return;
    }
    if (found === GONE) {
      following = false;
      tell({ state: "gone" });
      return;
    }
    if (found === LOCKED) {
      // It may be a file that waits to be deleted until all who have it open close it
      onLocked?.();
    } else if (!whole) {
      const opens = await file.isWhole(found);
      if (outOfDate()) {
        return;
      }
      whole = opens === true;
      never = opens === null;
    }
    following = !whole && !never && unchangedFor < GIVE_UP_MS;
    if (whole && found === refusedNow && !answerWanted) {
      tell({ state: "incomplete", version: found });
    } else if (whole) {
      tell({ state: "changed", version: found });
    } else if (following) {
      tell({ state: "writing" });
      lookLater();
    } else if (!(shownFailed && found === shownVersion)) {
      tell(never ? { state: "incomplete", version: found } : { state: "incomplete" });
    }
  }

  function look({ answer = false, last = false } = {}) {
    answerWanted ||= answer;
    if (stopped || hidden || shownVersion === undefined) {
      return Promise.resolve();
    }
    if (looking) {
      wokenMeanwhile = true;
      return looking;
    }
    cancelNext();
    looking = lookOnce(last).finally(() => {
      looking = null;
      if (wokenMeanwhile) {
        wokenMeanwhile = false;
        lookIn(SETTLED_MS);
      }
    });
    return looking;
  }

  function wake() {
    delay = SETTLED_MS;
    if (seen !== null && timer !== null) {
      // It is being looked at already: events come many a second while it is written
      lookIn(SETTLED_MS);
    } else {
      look();
    }
  }

  return {
    shown(version, { failed = false } = {}) {
      generation++;
      shownVersion = version;
      shownFailed = failed;
      refusedNow = null;
      shownAt = clock.now();
      seen = null;
      following = false;
      delay = SETTLED_MS;
      told = null;
      answerWanted = false;
      cancelNext();
      if (failed) {
        lookLater();
      } else {
        lookIn(CHECK_AGAIN_MS, true);
      }
    },
    look,
    wake,
    async compare() {
      const found = await file.version();
      if (found === shownVersion && found !== LOCKED) {
        return "same";
      }
      wake();
      if (found === LOCKED) {
        return "locked";
      }
      return found === GONE ? "gone" : "changed";
    },
    startOver() {
      generation++;
      seen = null;
      following = false;
      told = null;
      // Whatever is found is news: the page waits for it
      answerWanted = true;
      look();
    },
    notShown(version) {
      refusedNow = version;
      seen = version;
      seenAt = clock.now();
      whole = false;
      following = false;
      cancelNext();
      answerWanted = true;
      tell({ state: "incomplete", version });
    },
    hide() {
      hidden = true;
      cancelNext();
    },
    show() {
      if (hidden) {
        hidden = false;
        wake();
      }
    },
    told: () => told,
    stop() {
      stopped = true;
      cancelNext();
    },
  };
}

const systemClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};
