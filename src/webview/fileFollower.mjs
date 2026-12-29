/**
 * Follows the file one editor shows, and tells its page when it has changed on disk
 *
 * src/fileWatch.mjs says what the file is now; this module gives it its reasons to look,
 * from VS Code, and takes what it finds to the page, which src/webview/client/fileState.js
 * shows. The messages are:
 * - to the page, {command: "fileState", state, version, text}: what a look found, as
 *   fileWatch.mjs's FileState says it; text, why a version that isn't on disk can't be shown;
 * - to the page, {command: "refreshAsked"}: the user ran the Refresh command;
 * - from the page, {command: "fileState"}: it has loaded, and asks what was told before;
 * - from the page, {command: "refresh"}: the user asked for the file as it is now;
 * - from the page, {command: "showFile", keep}: show the version told as changed, with
 *   what the page holds put back, as src/webview/keptView.mjs checks it.
 *
 * A page that says why the file can't be read has nothing to lose, so the file is shown
 * there as soon as it can be, without a word.
 *
 * A version that isn't on disk, such as HEAD's, is followed by what followedVersion.mjs
 * finds it to be. Its page is served from a copy, which stays right when the version moves,
 * so nothing but the notice comes of that: rows, exports and profiling go on. A commit's
 * version never changes, and its editor has no follower.
 */
import { createFileWatch, fileOnDisk } from "../fileWatch.mjs";
import logger from "../logger.mjs";

/**
 * The path for VS Code to watch
 * Watching a link inside a workspace hears nothing of the file it points to, so the
 * file's real path is watched. On macOS a name may be written in two Unicode forms, and
 * VS Code reports the composed one. A mapped drive's real path is the share's, which
 * VS Code may not be allowed to read, so there the drive's own is watched.
 * @param {string} filePath - The file, as the editor was given it
 * @param {string|null} realPath - Its real path; null when it can't be resolved
 * @param {string} [platform] - The system
 * @returns {string} The path
 */
export function pathToWatch(filePath, realPath, platform = process.platform) {
  const isUnc = (path) => path.startsWith("\\\\");
  const path = !realPath || (isUnc(realPath) && !isUnc(filePath)) ? filePath : realPath;
  return platform === "darwin" ? path.normalize("NFC") : path;
}

/**
 * Follow the file one editor shows
 * @param {object} options
 * @param {object} options.vscode - The VS Code API
 * @param {string} options.filePath - The file; for one that isn't on disk, what the log calls it
 * @param {import('../followedVersion.mjs').FollowedVersion} [options.file] - One that isn't on disk
 * @param {object} options.webviewPanel - The editor's panel
 * @param {AbortSignal} options.signal - Aborted once the editor is closed
 * @param {function({keep?: object, onlyVersion?: string}): Promise<void>} options.showFile - Shows
 *   the file. With onlyVersion, that version or nothing: startOver() when it isn't there.
 * @param {function(): void} [options.onDiffers] - Told as soon as the file on disk is
 *   another version than the one shown
 * @param {function(): void} [options.onLocked] - Told when another program holds the file,
 *   whatever version it is
 * @param {object} [options.clock] - The time, for tests to replace
 * @returns {FileFollower} The follower
 *
 * @typedef {object} FileFollower
 * @property {function(): Promise<string>} version - The version of the file now, for shown()
 * @property {function(string, {failed?: boolean, forGood?: boolean}): void} shown - The page is
 *   made: from this version of the file, or, with failed, to say why this version can't be
 *   read; forGood, that a version that isn't on disk never can be
 * @property {function(): Promise<string>} compare - What the file is now, next to the version
 *   shown: "same", "changed", "gone" or "locked"
 * @property {function(): void} wake - The file may have changed
 * @property {function(): void} startOver - What was told no longer holds: look again
 * @property {function(string, string, boolean): void} notShown - The page asked for this version
 *   of a file that isn't on disk, and stays as it is: why, in words, and whether that is so
 *   for good
 * @property {function(): void} foundChanged - A page of rows found another version: the page is
 *   told what the file is, even if that turns out to be the version shown
 * @property {function(object): Promise<void>} take - Takes a message from the page
 * @property {function(): Promise<void>} refreshAsked - The user ran the Refresh command
 * @property {function(boolean): void} visible - Whether the editor's tab is shown
 * @property {function(): void} dispose - Stop following
 */
export function createFileFollower({
  vscode,
  filePath,
  file: notOnDisk = null,
  webviewPanel,
  signal,
  showFile,
  onDiffers,
  onLocked,
  clock,
}) {
  let watcher = null;
  let watched = null;
  // Whether the page says why the file can't be read
  let failed = false;
  let hidden = false;
  let disposed = false;
  // Why versions that aren't on disk couldn't be shown
  const reasons = new Map();

  /**
   * Hear VS Code's events for the file at this path, and no longer those for another
   * The file itself is watched, for "*": as a pattern for its folder, a name such as
   * Sales [2026].qvd means other names.
   * @param {string} path - The path
   */
  function watchPath(path) {
    if (disposed || path === watched) {
      return;
    }
    watched = path;
    watcher?.dispose();
    watcher = null;
    try {
      watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path), "*"));
      watcher.onDidChange(watch.wake);
      watcher.onDidCreate(watch.wake);
      watcher.onDidDelete(watch.wake);
    } catch (error) {
      // The file is still looked at when its tab is shown or the window gets focus
      logger.warn(`VS Code can't watch ${path}: ${error?.message ?? error}`);
    }
  }

  const file = notOnDisk ?? fileOnDisk(filePath, (realPath) => watchPath(pathToWatch(filePath, realPath)));
  const watch = createFileWatch({ file, onState: tell, onDiffers, onLocked, clock });
  notOnDisk?.onChange(watch.wake);
  const focus = vscode.window.onDidChangeWindowState?.((state) => {
    if (state.focused) {
      watch.wake();
    }
  });

  /**
   * Post a message to the page, unless the editor has closed
   * @param {object} message - The message
   */
  function post(message) {
    if (disposed || signal.aborted) {
      return;
    }
    Promise.resolve(webviewPanel.webview.postMessage(message)).catch((error) =>
      logger.log(`The page of ${filePath} didn't take ${message.command}: ${error?.message ?? error}`)
    );
  }

  /**
   * Show the file, and say in the log when that fails
   * @param {object} [options] - As showFile() takes them
   * @returns {Promise<void>} Resolves once it is shown, or not
   */
  async function show(options) {
    if (disposed || signal.aborted) {
      return;
    }
    try {
      await showFile(options);
    } catch (error) {
      logger.error(`Showing ${filePath} again failed:`, error);
    }
  }

  /**
   * Post what a look found to the page
   * @param {import('../fileWatch.mjs').FileState} state - What
   */
  function postState(state) {
    const text = state.state === "incomplete" ? reasons.get(state.version) : undefined;
    post({ command: "fileState", ...state, ...(text && { text }) });
  }

  /**
   * Take what a look found to the page
   * @param {import('../fileWatch.mjs').FileState} state - What
   */
  function tell(state) {
    if (!failed) {
      postState(state);
    } else if (state.state === "changed" || state.state === "gone" || state.state === "incomplete") {
      logger.log(`${filePath} is ${state.state}, so its error page is made again`);
      show();
    }
  }

  /**
   * Tell the page once more what it was told last: a page that loads hasn't heard it, and
   * VS Code may drop what is posted to a tab that isn't shown. That the file is the one
   * shown is told too, as the page may wait for that answer.
   */
  function tellAgain() {
    const state = watch.told();
    if (!failed && state) {
      postState(state);
    }
  }

  return {
    async version() {
      const version = await file.version();
      if (watched === null && !notOnDisk) {
        // It has no real path, as there is no such file: VS Code hears of it once it is made
        watchPath(pathToWatch(filePath, null));
      }
      return version;
    },
    shown(version, options = {}) {
      failed = Boolean(options.failed);
      if (options.forGood) {
        notOnDisk?.refuse(version);
      }
      watch.shown(version, options);
    },
    compare: watch.compare,
    wake: watch.wake,
    startOver: watch.startOver,
    notShown(version, why, forGood) {
      reasons.set(version, why);
      if (forGood) {
        notOnDisk?.refuse(version);
      }
      watch.notShown(version);
    },
    foundChanged() {
      watch.look({ answer: true });
    },
    async take(message) {
      switch (message.command) {
        case "fileState":
          tellAgain();
          break;
        case "refresh":
          await watch.look({ answer: true });
          break;
        case "showFile": {
          const told = watch.told();
          if (told?.state === "changed") {
            await show({ keep: message.keep, onlyVersion: told.version });
          } else {
            watch.startOver();
          }
          break;
        }
      }
    },
    async refreshAsked() {
      if (failed) {
        await show();
      } else {
        // The page knows what there is to keep, and whether profiling runs
        post({ command: "refreshAsked" });
      }
    },
    visible(isVisible) {
      if (isVisible && hidden) {
        tellAgain();
        watch.show();
      } else if (!isVisible) {
        watch.hide();
      }
      hidden = !isVisible;
    },
    dispose() {
      disposed = true;
      watch.stop();
      watcher?.dispose();
      focus?.dispose();
      notOnDisk?.dispose();
    },
  };
}
