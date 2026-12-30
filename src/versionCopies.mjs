/**
 * Temporary copies of files that aren't on disk, such as a QVD's older Git revision
 *
 * qvdjs reads a file by its path, so a version VS Code gives as bytes is written to a
 * file first. A QVD may hold confidential data, so a copy is kept from others, and no
 * longer than it is needed:
 * - All of an extension host's copies are in one folder of its own, in the system's
 *   temporary folder. On macOS and Linux only the user may open the folder and the
 *   copies; on Windows they are as private as the account's temporary folder is. Not in
 *   VS Code's own storage for extensions, which Windows may copy to a server with the
 *   user's profile, and which backups take.
 * - A copy is deleted once its editor has dropped it and nothing that reads it holds it.
 * - The folder is deleted when the extension stops: see removeAll().
 * - The folder of an extension host that crashed is deleted the next time the extension
 *   starts, in any window: see removeAbandoned(). It is known by the process's number in
 *   its name. A number another program has taken since makes it wait for a later start.
 *
 * This module doesn't import vscode, so that tests and scripts can use it as it is.
 */
import { rmSync } from "fs";
import { lstat, mkdtemp, readdir, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const FOLDER_PREFIX = "ctrl-q-qvd-viewer-";
const FOLDER_NAME = /^ctrl-q-qvd-viewer-(\d+)-[A-Za-z0-9]{6}$/;

// Windows can't delete a file while another program has it open, such as a virus
// scanner looking at a file that was just written
const RETRIES = { maxRetries: 5, retryDelay: 200 };

/**
 * A copy
 * @typedef {object} Copy
 * @property {string} path - Its file, by its real path
 * @property {function(): (function(): void)} hold - Keep it while something reads it: gives
 *   what lets go of it, once however often it is called
 * @property {function(): void} drop - It is no longer wanted: it is deleted once nothing holds it
 * @property {Promise<void>} gone - Resolves once it is deleted, or couldn't be
 */

/**
 * Whether a process runs
 * @param {number} pid - Its number
 * @returns {boolean} Whether it does; true when the system won't say
 */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM is a process that runs, but isn't this user's to signal
    return error?.code !== "ESRCH";
  }
}

/**
 * Keep an extension host's copies
 * @param {object} [options] - For tests to replace
 * @param {string} [options.root] - Where its folder is made
 * @param {number} [options.pid] - The extension host's process
 * @returns {{write: function(Uint8Array, {signal?: AbortSignal}=): Promise<Copy>, withoutPaths: function(string, string): string, removeAll: function(): void, removeAbandoned: function(): Promise<Array<string>>}}
 *   write makes a copy; withoutPaths gives a text with the path of every copy replaced;
 *   removeAll deletes every copy at once, and lets no other be made; removeAbandoned
 *   deletes what extension hosts that no longer run have left, and gives their folders
 */
export function createCopies({ root = tmpdir(), pid = process.pid } = {}) {
  // The folder, once a copy has asked for it: its real path, and the path it was made by
  let making = null;
  const made = [];
  let number = 0;
  let stopped = false;

  /**
   * Make the folder, for this user alone where the system has such a thing
   * @returns {Promise<string>} Its real path
   */
  async function makeFolder() {
    // mkdtemp() makes a new folder with mode 0700, never one that is there already
    const folder = await mkdtemp(join(root, `${FOLDER_PREFIX}${pid}-`));
    made.push(folder);
    if (stopped) {
      removeAll();
      throw stoppedError();
    }
    const real = await realpath(folder);
    if (real !== folder) {
      made.push(real);
    }
    return real;
  }

  function folderOf() {
    if (!making) {
      const now = makeFolder();
      making = now;
      now.catch(() => {
        if (making === now) {
          making = null;
        }
      });
    }
    return making;
  }

  /**
   * Write a file of its own in the folder
   * @param {Uint8Array} bytes - What
   * @param {AbortSignal} [signal] - Gives it up
   * @returns {Promise<string>} Its path
   */
  async function writeFileOf(bytes, signal) {
    const folder = await folderOf();
    // Not named after the QVD, so that the folder's listing says nothing
    const path = join(folder, `${++number}.qvd`);
    try {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600, signal });
      signal?.throwIfAborted();
      if (stopped) {
        throw stoppedError();
      }
    } catch (error) {
      await rm(path, { force: true, ...RETRIES }).catch(() => {});
      throw error;
    }
    return path;
  }

  async function write(bytes, { signal } = {}) {
    signal?.throwIfAborted();
    if (stopped) {
      throw stoppedError();
    }
    let path;
    try {
      path = await writeFileOf(bytes, signal);
    } catch (error) {
      if (error?.code !== "ENOENT" || stopped) {
        throw error;
      }
      // The system has cleaned its temporary folder since the last copy
      making = null;
      path = await writeFileOf(bytes, signal);
    }

    let holds = 0;
    let dropped = false;
    let toldGone;
    const gone = new Promise((resolve) => {
      toldGone = resolve;
    });
    const deleteIfDone = () => {
      if (dropped && holds === 0) {
        // One that can't be deleted now goes with the folder
        rm(path, { force: true, ...RETRIES }).then(toldGone, toldGone);
      }
    };
    return {
      path,
      hold() {
        holds++;
        let held = true;
        return () => {
          if (held) {
            held = false;
            holds--;
            deleteIfDone();
          }
        };
      },
      drop() {
        if (!dropped) {
          dropped = true;
          deleteIfDone();
        }
      },
      gone,
    };
  }

  function removeAll() {
    stopped = true;
    for (const folder of made) {
      try {
        // Now, as VS Code waits for a stopping extension only a while
        rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // Left for the next start, which finds that this process has ended
      }
    }
  }

  async function removeAbandoned() {
    const removed = [];
    for (const name of await readdir(root).catch(() => [])) {
      const owner = Number(FOLDER_NAME.exec(name)?.[1]);
      if (!owner || owner === pid || isRunning(owner)) {
        continue;
      }
      const folder = join(root, name);
      try {
        // Others may write to a shared temporary folder too: only a folder, not a link to
        // one, and only this user's own
        const stats = await lstat(folder);
        if (!stats.isDirectory() || (process.getuid && stats.uid !== process.getuid())) {
          continue;
        }
        await rm(folder, { recursive: true, force: true, ...RETRIES });
        removed.push(folder);
      } catch {
        // Tried again at the next start
      }
    }
    return removed;
  }

  return {
    write,
    withoutPaths(text, instead) {
      // On macOS a folder's real path, /private/var/…, holds the path it was made by,
      // /var/…, so the longest goes first
      return [...made]
        .sort((a, b) => b.length - a.length)
        .reduce(
          (clean, folder) =>
            clean.replace(new RegExp(`${folder.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}([\\\\/]+\\d+\\.qvd)?`, "g"), () => instead),
          text
        );
    },
    removeAll,
    removeAbandoned,
  };
}

/**
 * Why no copy is made once the extension stops
 * @returns {Error} An AbortError, as nobody waits for it
 */
function stoppedError() {
  return new DOMException("The extension is stopping", "AbortError");
}

/**
 * This extension host's copies
 */
export const copies = createCopies();
