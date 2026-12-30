/**
 * Which file a version that isn't on disk is now, for src/fileWatch.mjs to look at
 *
 * HEAD, a branch and the index name another file after a commit or a git add, though their
 * URI stays the same. For those Git's extension is asked for the file's hash, which says
 * whether its bytes are others. A file of another kind goes by the size and the time its
 * file system gives. A commit's own version never changes, so it isn't followed at all.
 *
 * Asking costs a short git command. Git's extension tells of commits, checkouts and the
 * like, whoever made them, which are the reasons to ask.
 */
import { GONE } from "./fileWatch.mjs";
import { refOf } from "./shownVersion.mjs";
import logger from "./logger.mjs";

// A commit's full hash, and what is counted back from it. GitLens writes shorter ones, too.
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?:\^|~\d+)*$/;
const GITLENS_COMMIT = /^[0-9a-f]{7,64}(?:\^|~\d+)*$/;

// Between two questions for a file's time, to tell a time that is only the time it is asked
const TIME_CHECK_MS = 5;

/**
 * A version's file, as createFileWatch() looks at one
 * @typedef {object} FollowedVersion
 * @property {function(): Promise<string>} version - Which file it is now: another string for
 *   other bytes, or GONE when there is none, or it can't be told
 * @property {function(string): Promise<true|null>} isWhole - Whether that file can be shown, as
 *   far as is known: null for one whose bytes were refused, which it stays
 * @property {function(string): void} refuse - This file's bytes can't be shown, ever
 * @property {function(function(): void): void} onChange - Takes what to call when it may have changed
 * @property {function(): void} dispose - Stop listening
 */

/**
 * Follow a version that isn't on disk
 * @param {object} options
 * @param {object} options.vscode - The VS Code API
 * @param {import('vscode').Uri} options.uri - The version
 * @returns {FollowedVersion|null} It; null for one that never changes
 */
export function followedVersion({ vscode, uri }) {
  const ref = refOf(uri);
  if (ref !== null && (uri.scheme === "gitlens" ? GITLENS_COMMIT : COMMIT).test(ref)) {
    return null;
  }
  const refused = new Set();
  const listeners = [];
  let wake = () => {};
  let disposed = false;
  const listen = (event, hear = () => wake()) => {
    if (!disposed) {
      listeners.push(event(hear));
    }
  };
  const nowOf = uri.scheme === "git" && ref !== null ? gitVersion(vscode, uri, ref, listen) : fileSystemVersion(vscode, uri);

  return {
    version: () => nowOf().catch(() => GONE),
    isWhole: async (version) => (refused.has(version) ? null : true),
    refuse: (version) => refused.add(version),
    onChange(callback) {
      wake = callback;
    },
    dispose() {
      disposed = true;
      listeners.splice(0).forEach((listener) => listener.dispose());
    },
  };
}

/**
 * Ask Git's extension which file a ref has at a path
 * @param {object} vscode - The VS Code API
 * @param {import('vscode').Uri} uri - The version
 * @param {string} ref - Its ref, as Git's extension writes it
 * @param {function(Function, function(*): void=): void} listen - Listens to an event, to wake
 *   the watch unless it is given something else to do
 * @returns {function(): Promise<string>} Gives the file's hash. It rejects when there is no
 *   such file, or no repository open that has it.
 */
function gitVersion(vscode, uri, ref, listen) {
  // The index is "" to git, and the sides of a merge :1 to :3. "~" is the index, or HEAD
  // when nothing is staged, which the index then equals.
  const treeish = ref === "~" ? "" : ref.replace(/^~([123])$/, ":$1");
  const heard = new Set();
  let asking = null;

  async function gitApi() {
    const extension = vscode.extensions.getExtension("vscode.git");
    if (!extension) {
      throw new Error("it is turned off, as in a folder that isn't trusted");
    }
    const api = (await extension.activate()).getAPI(1);
    listen(api.onDidOpenRepository);
    // One opened again tells of its changes itself, and the one before it no longer does
    listen(api.onDidCloseRepository, ({ rootUri }) => heard.delete(rootUri.toString()));
    // A window that is restored asks before the extension has found its repositories. Reading
    // the version waits for them too, so not to wait would find another version afterwards.
    if (api.state !== "initialized") {
      await new Promise((resolve) => {
        const listener = api.onDidChangeState((state) => {
          if (state === "initialized") {
            listener.dispose();
            resolve();
          }
        });
      });
    }
    return api;
  }

  return async () => {
    asking ??= gitApi().catch((error) => {
      logger.log(`Git's extension can't be asked: ${error?.message ?? error}`);
      asking = null;
      throw error;
    });
    // Git's extension reads the path here, not the URI's own, which may have more at its end
    const file = vscode.Uri.file(JSON.parse(uri.query).path);
    const repository = (await asking).getRepository(file);
    if (!repository) {
      throw new Error(`No repository is open for ${file.fsPath}`);
    }
    if (!heard.has(repository.rootUri.toString())) {
      heard.add(repository.rootUri.toString());
      listen(repository.state.onDidChange);
    }
    return (await repository.getObjectDetails(treeish, file.fsPath)).object;
  };
}

/**
 * Ask a file system which file a URI is
 * @param {object} vscode - The VS Code API
 * @param {import('vscode').Uri} uri - The file
 * @returns {function(): Promise<string>} Gives its size and time; only its size where the file
 *   system gives the time it is asked. It rejects when the file can't be looked at.
 */
function fileSystemVersion(vscode, uri) {
  let timeTells = null;
  return async () => {
    const { size, mtime } = await vscode.workspace.fs.stat(uri);
    if (timeTells === null) {
      await new Promise((resolve) => setTimeout(resolve, TIME_CHECK_MS));
      const again = await vscode.workspace.fs.stat(uri);
      timeTells ??= again.mtime === mtime;
    }
    return timeTells ? `${size}:${mtime}` : String(size);
  };
}
