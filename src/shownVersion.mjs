/**
 * A file that isn't on disk, for an editor to show
 *
 * VS Code opens a QVD's older Git revision with a git: URI, and other extensions have
 * schemes of their own: GitLens for its revisions, others for files on a server. Such a
 * URI has a path too, but the file at that path is another one, or none: for Git it is the
 * working copy. So VS Code is asked for the URI's own bytes, which are written to a
 * temporary copy that the viewer then reads as any QVD: see src/versionCopies.mjs.
 *
 * VS Code gives a file whole, and holds it twice while Git reads it. So a version larger
 * than MOST_BYTES is refused, and large ones are fetched one at a time. A fetch can't be
 * stopped, only left: one that hangs, as Git may while it asks a server, holds up no small
 * version, and no large one either once its editor is closed.
 */
import { statSync } from "fs";
import { dirname, extname, posix } from "path";
import { memoryLeftOutsideHeap } from "./memoryGuard.mjs";
import { createReadQueue } from "./readQueue.mjs";
import { copies as extensionCopies } from "./versionCopies.mjs";

/**
 * The largest version that is opened
 */
export const MOST_BYTES = 2 ** 30;

// Fetched one at a time from this size
const LARGE_BYTES = 64 * 2 ** 20;

// Memory a fetch takes at most, for each byte of the file: Git's output in pieces, then
// whole, which peaked at 2.1 times a file of 2.2 GB
const MEMORY_PER_BYTE = 2.5;

// A name longer than this is cut: it is whatever the URI says
const LONGEST_NAME = 100;
const LONGEST_STEM = 180;

// The schemes whose path is the working copy's
const WORKING_COPY_SCHEMES = new Set(["git", "gitlens"]);

// What Git's extension calls the versions that have no name in Git: the index, and the
// three sides of a merge. "~" is the index, or HEAD when nothing is staged, which the
// index then equals.
const GIT_NAMES = new Map([
  ["", "Index"],
  ["~", "Index"],
  ["~1", "Base"],
  [":1", "Base"],
  ["~2", "Ours"],
  [":2", "Ours"],
  ["~3", "Theirs"],
  [":3", "Theirs"],
]);

const largeFetches = createReadQueue();

/**
 * Why a version can't be shown
 */
export class VersionError extends Error {
  /**
   * @param {"missing"|"empty"|"lfs"|"large"|"unavailable"|"permission"|"unknown"|"copy"|"copyGone"} problem -
   *   missing: VS Code finds no such file; empty: it has no bytes; lfs: it is a Git LFS
   *   pointer; large: it is larger than MOST_BYTES, or than the memory left; unavailable:
   *   no extension provides it; unknown: getting it failed in another way; copy: its
   *   temporary copy couldn't be written; copyGone: that copy isn't there any more, or
   *   isn't what was written
   * @param {{cause?: Error, size?: number|null, leftBytes?: number}} [facts] - size: the
   *   file's, in bytes, or for lfs the size its pointer gives; leftBytes: the memory left,
   *   when that is what it is too large for
   */
  constructor(problem, { cause, size = null, leftBytes = null } = {}) {
    super(cause?.message ?? `The version can't be shown: ${problem}`, { cause });
    this.name = "VersionError";
    this.problem = problem;
    this.size = size;
    this.leftBytes = leftBytes;
  }
}

/**
 * Text from a URI, for messages: without what isn't seen, such as line breaks and marks
 * that turn the writing's direction, and not too long
 * @param {string} text - The text
 * @param {number} [longest] - Its most characters
 * @returns {string} The text
 */
function shownText(text, longest = LONGEST_NAME) {
  const characters = [...text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")];
  return characters.length > longest ? `${characters.slice(0, longest - 1).join("")}…` : characters.join("");
}

/**
 * The ref a URI names, as Git's extension and GitLens write one
 * @param {{query: string}} uri - The URI
 * @returns {string|null} Such as "HEAD~1", or "" for the index; null when it names none
 */
export function refOf(uri) {
  try {
    const { ref } = JSON.parse(uri.query);
    return typeof ref === "string" ? ref : null;
  } catch {
    return null;
  }
}

/**
 * The version a URI names, as Git's extension calls it
 * @param {{scheme: string, query: string}} uri - The URI
 * @returns {string|null} Such as "HEAD~1", "Index" or a commit's first seven digits; null
 *   when the URI names none
 */
export function versionNameOf(uri) {
  const ref = refOf(uri);
  if (ref === null) {
    return null;
  }
  const name = uri.scheme === "git" ? (GIT_NAMES.get(ref) ?? ref) : ref;
  return shownText(name.replace(/\b[0-9a-f]{40}(?:[0-9a-f]{24})?\b/g, (hash) => hash.slice(0, 7))) || null;
}

/**
 * The size of the file a Git LFS pointer stands for
 * @param {Uint8Array} bytes - A file
 * @returns {{size: number|null}|null} The size the pointer gives; null for a file that isn't one
 */
function lfsPointerOf(bytes) {
  // A pointer is shorter than this, by its specification
  if (bytes.length >= 1024) {
    return null;
  }
  const text = Buffer.from(bytes).toString("utf8");
  if (!text.startsWith("version https://git-lfs.github.com/spec/")) {
    return null;
  }
  const size = /^size (\d+)$/m.exec(text)?.[1];
  return { size: size ? Number(size) : null };
}

/**
 * Settle as a promise does, or reject once it is given up
 * @param {Promise<*>} asked - The promise
 * @param {AbortSignal} signal - Gives it up
 * @param {function(*): void} [drop] - Given what comes after that
 * @returns {Promise<*>} As the promise, or rejected with the signal's reason
 */
export function untilGivenUp(asked, signal, drop = () => {}) {
  return new Promise((resolve, reject) => {
    const giveUp = () => reject(signal.reason);
    if (signal.aborted) {
      giveUp();
    }
    signal.addEventListener("abort", giveUp, { once: true });
    asked
      .then((result) => (signal.aborted ? drop(result) : resolve(result)), reject)
      .finally(() => signal.removeEventListener("abort", giveUp));
  });
}

/**
 * Whether what couldn't be shown never can be: it is the version's own bytes that can't, not
 * what was done with them
 * @param {Error} error - Why it couldn't
 * @returns {boolean} Whether it is
 */
export function isRefusedForGood(error) {
  if (error instanceof VersionError) {
    return ["empty", "lfs"].includes(error.problem) || (error.problem === "large" && error.leftBytes === null);
  }
  return error?.name === "QvdCorruptedError" || error?.name === "QvdParseError";
}

/**
 * A size, for messages
 * @param {number} bytes - Bytes
 * @returns {string} Such as "1.4 GiB", "380 MiB" or "12 KiB"
 */
export function shownSize(bytes) {
  const mib = bytes / 2 ** 20;
  if (mib >= 1024) {
    return `${(mib / 1024).toFixed(1)} GiB`;
  }
  return mib >= 1 ? `${Math.round(mib)} MiB` : `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

/**
 * Open a file that isn't on disk
 * @param {object} options
 * @param {object} options.vscode - The VS Code API
 * @param {import('vscode').Uri} options.uri - The file, as VS Code gives it to the editor
 * @param {AbortSignal} options.signal - Aborted once the editor is closed
 * @param {ReturnType<typeof import('./versionCopies.mjs').createCopies>} [options.copies] -
 *   Keeps its temporary copies
 * @param {number} [options.mostBytes] - The largest version opened, for a test
 * @returns {ShownVersion} The file, nothing of it fetched yet
 *
 * @typedef {import('./shownFile.mjs').ShownFile & object} ShownVersion
 * @property {boolean} fromSourceControl - Whether it is a version of a file in source control
 * @property {string|null} key - Which copy the page shown was made from, as QvdReader's
 *   header says it
 * @property {function(): AbortSignal} newAttempt - Start to show the version afresh. The
 *   attempt before it is given up, and this one when the next starts or the editor closes.
 * @property {function(AbortSignal, function(number): void=): Promise<FetchedVersion>} fetch -
 *   Get the version as it is now, into a copy of its own. Told its size first, when that is known.
 * @property {function(FetchedVersion|null, string|null=): void} use - The page is now made from
 *   this copy, whose header has this key, or from none. The copy before it is dropped.
 *
 * @typedef {object} FetchedVersion
 * @property {string} path - Its copy
 * @property {number} size - Its size in bytes
 * @property {Date} readAt - When it was fetched
 * @property {function(): void} drop - It won't be shown
 */
export function openVersion({ vscode, uri, signal, copies = extensionCopies, mostBytes = MOST_BYTES }) {
  const baseName = shownText(posix.basename(uri.path), LONGEST_STEM) || "file.qvd";
  const version = versionNameOf(uri);
  const withVersion = (text) => (version === null ? text : `${text} (${version})`);
  const name = withVersion(baseName);
  // The version is in it, so that a file made from this one isn't given the name of one
  // made from the working copy
  const stem = withVersion(baseName.slice(0, baseName.length - extname(baseName).length)).replace(/[<>:"/\\|?*]/g, "-");
  const fromSourceControl = WORKING_COPY_SCHEMES.has(uri.scheme);
  // Without what may be a password or a key in it, as the log shows it
  const where = fromSourceControl
    ? withVersion(shownText(uri.fsPath, Infinity))
    : shownText(`${uri.scheme}://${uri.authority.replace(/^.*@/, "")}${uri.path}`, Infinity);

  // The copy the page shown is made from
  let current = null;
  let key = null;
  let attempt = null;

  /**
   * The version's size, as VS Code gives it before it is read
   * @returns {Promise<number>} Bytes; 0 when it isn't known, or isn't a number
   */
  async function sizeNow() {
    try {
      const { size } = await vscode.workspace.fs.stat(uri);
      return Number.isFinite(size) ? size : 0;
    } catch {
      // Reading it says why
      return 0;
    }
  }

  /**
   * The version's bytes
   * @returns {Promise<Uint8Array>} The bytes
   * @throws {VersionError} When VS Code can't give them
   */
  async function readBytes() {
    try {
      return await vscode.workspace.fs.readFile(uri);
    } catch (cause) {
      const problems = { FileNotFound: "missing", Unavailable: "unavailable", NoPermissions: "permission" };
      throw new VersionError(problems[cause?.code] ?? "unknown", { cause });
    }
  }

  /**
   * Fetch the version, at its turn if it is large
   * @param {AbortSignal} attemptSignal - Gives it up
   * @param {function(number): void} [onSize] - Told its size, when that is known before it is read
   * @returns {Promise<FetchedVersion>} The copy
   */
  async function fetchNow(attemptSignal, onSize) {
    const size = await sizeNow();
    attemptSignal.throwIfAborted();
    if (size > mostBytes) {
      throw new VersionError("large", { size });
    }
    if (size > 0) {
      onSize?.(size);
    }
    const get = () => {
      const leftBytes = memoryLeftOutsideHeap();
      if (size * MEMORY_PER_BYTE > leftBytes) {
        throw new VersionError("large", { size, leftBytes });
      }
      return getNow(attemptSignal);
    };
    // A large one's turn lasts until its bytes are written, as they are held until then
    return size >= LARGE_BYTES ? largeFetches.run(get, { signal: attemptSignal }) : get();
  }

  /**
   * Read the version, and write its copy
   * @param {AbortSignal} attemptSignal - Gives it up
   * @returns {Promise<FetchedVersion>} The copy
   */
  async function getNow(attemptSignal) {
    const bytes = await readBytes();
    attemptSignal.throwIfAborted();

    // By what came, not by the size given before it: some file systems give none
    if (bytes.length > mostBytes) {
      throw new VersionError("large", { size: bytes.length });
    }
    if (bytes.length === 0) {
      throw new VersionError("empty");
    }
    const pointer = lfsPointerOf(bytes);
    if (pointer) {
      throw new VersionError("lfs", { size: pointer.size });
    }
    const readAt = new Date();
    let copy;
    try {
      copy = await copies.write(bytes, { signal: attemptSignal });
    } catch (cause) {
      if (cause?.name === "AbortError") {
        throw cause;
      }
      throw new VersionError("copy", { cause });
    }
    return { path: copy.path, size: bytes.length, readAt, drop: copy.drop, hold: copy.hold };
  }

  const file = {
    onDisk: false,
    name,
    stem,
    where,
    fromSourceControl,
    folder() {
      if (!fromSourceControl) {
        return null;
      }
      const folder = dirname(uri.fsPath);
      try {
        return statSync(folder).isDirectory() ? folder : null;
      } catch {
        return null;
      }
    },
    hold() {
      const copy = current;
      return copy && { path: copy.path, release: copy.hold(), isShown: () => copy === current };
    },
    clean: (text) => copies.withoutPaths(text, name),
    get key() {
      return key;
    },
    newAttempt() {
      attempt?.abort();
      attempt = new AbortController();
      return AbortSignal.any([attempt.signal, signal]);
    },
    fetch: (attemptSignal, onSize) =>
      untilGivenUp(fetchNow(attemptSignal, onSize), attemptSignal, (fetched) => fetched.drop()),
    use(next, nextKey = null) {
      const before = current;
      current = next;
      key = nextKey;
      before?.drop();
    },
  };
  signal.addEventListener("abort", () => file.use(null), { once: true });
  return file;
}
