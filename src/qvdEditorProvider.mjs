import * as vscode from "vscode";
import { stat } from "fs/promises";
import QvdReader, { errorFacts } from "./qvdReader.mjs";
import { shownFile } from "./shownFile.mjs";
import { isRefusedForGood, openVersion, shownSize, untilGivenUp } from "./shownVersion.mjs";
import { followedVersion } from "./followedVersion.mjs";
import { getErrorHtml } from "./webview/templates/errorTemplate.mjs";
import { getLoadingHtml } from "./webview/templates/loadingTemplate.mjs";
import { getHtmlForWebview } from "./webview/templates/mainTemplate.mjs";
import { setupMessageHandler } from "./webview/messageHandler.mjs";
import { createPageServer } from "./webview/pageServer.mjs";
import { GONE, isLockedCode } from "./fileWatch.mjs";
import { createFileFollower } from "./webview/fileFollower.mjs";
import { checkedKeptView } from "./webview/keptView.mjs";
import { PAGE_SIZE_SETTING, pageSize, pageSizeMessage } from "./webview/pageSize.mjs";
import { describeFailure, describeViewerFailure } from "./webview/readFailure.mjs";
import logger from "./logger.mjs";

/**
 * How long a file that isn't on disk may take to fetch before the editor says so
 */
export const LOADING_PAGE_MS = 300;

/**
 * A file's size, for the page's chart of the QVD's structure
 * @param {string} filePath - The file
 * @returns {Promise<number>} Its size, or 0 when it can't be looked at: the chart
 *   is left out, and the rows read are still shown
 */
function fileSizeOf(filePath) {
  return stat(filePath).then(
    (stats) => stats.size,
    () => 0
  );
}

/**
 * Provider for QVD file custom editor with tabbed interface and Tabulator
 * Using CustomReadonlyEditorProvider instead of CustomTextEditorProvider
 * to avoid VS Code trying to read large files into memory
 */
class QvdEditorProvider {
  static viewType = "ctrl-q-qvd-viewer.qvdEditor";

  constructor(context) {
    this.context = context;
    this.qvdReader = new QvdReader();
    // The editors open: each one's panel, and its follower if it has one
    this.editors = new Set();
  }

  /**
   * Open custom document - called first by VS Code
   * We return a simple document object that just holds the URI
   */
  async openCustomDocument(uri, _openContext, _token) {
    console.log("🔵 openCustomDocument called for:", uri.fsPath);
    // Return a minimal document object
    // We don't read the file here - just return the URI
    return {
      uri,
      dispose: () => {
        console.log("🔵 Document disposed:", uri.fsPath);
      },
    };
  }

  /**
   * Resolve custom editor (not text editor!)
   * This method is called after openCustomDocument to create the webview
   */
  async resolveCustomEditor(document, webviewPanel, _token) {
    console.log("🔵 resolveCustomEditor called for:", document.uri.fsPath);
    // This editor's reads are given up once it is closed, queued or running,
    // so they neither hold up other editors' reads nor run for nothing
    const closed = new AbortController();
    // The path of another kind of URI than a file's, such as a file's older Git revision,
    // is another file than the one it stands for: its own bytes are fetched
    const version =
      document.uri.scheme === "file" ? null : openVersion({ vscode, uri: document.uri, signal: closed.signal });
    const file = version ?? shownFile(document.uri.fsPath);
    const filePath = file.where;
    const show = (options = {}) =>
      version
        ? this.showVersion(version, webviewPanel.webview, { ...options, signal: closed.signal, pages, follower })
        : this.updateWebview(filePath, webviewPanel.webview, { ...options, signal: closed.signal, follower });
    // Tells the page when its file changes on disk, or its version comes to be another file. A
    // commit's version never does, and isn't followed. The pages of any version go on, as they
    // are read from its copy.
    const followed = version && followedVersion({ vscode, uri: document.uri });
    const follower =
      version && !followed
        ? null
        : createFileFollower({
            vscode,
            filePath,
            file: followed,
            webviewPanel,
            signal: closed.signal,
            showFile: show,
            ...(!version && {
              onDiffers: () =>
                pages.reset().catch((error) => logger.error(`Closing the old ${filePath} failed:`, error)),
              // It may still be the file shown: a search that runs goes on, and its copy closes after it
              onLocked: () => pages.rest().catch((error) => logger.error(`Resting ${filePath} failed:`, error)),
            }),
          });
    // The Data tab's pages, from one open copy of the file, closed with the editor
    const pages = createPageServer({
      filePath: file,
      webview: webviewPanel.webview,
      signal: closed.signal,
      // Text sorts as the language VS Code shows
      locale: vscode.env.language,
      follower,
    });
    const editor = { webviewPanel, follower };
    this.editors.add(editor);
    // VS Code drops what is posted to a tab that isn't shown: it is told once it is
    const tellPageSize = () => {
      if (!closed.signal.aborted && webviewPanel.visible !== false) {
        Promise.resolve(webviewPanel.webview.postMessage(pageSizeMessage(vscode))).catch(() => {});
      }
    };
    const settings = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(PAGE_SIZE_SETTING)) {
        tellPageSize();
      }
    });
    webviewPanel.onDidDispose(() => {
      closed.abort();
      this.editors.delete(editor);
      follower?.dispose();
      settings.dispose();
      pages.close().catch((error) => logger.error(`Closing ${filePath} failed:`, error));
    });
    webviewPanel.onDidChangeViewState?.(() => {
      if (closed.signal.aborted) {
        return;
      }
      follower?.visible(webviewPanel.visible);
      if (webviewPanel.visible) {
        tellPageSize();
      } else {
        // A tab that isn't shown lets go of what its open file holds, for other tabs,
        // exports and profiling; its next page opens the file again
        pages.rest().catch((error) => logger.error(`Resting ${filePath} failed:`, error));
      }
    });
    // Whether the page's buttons reach the extension
    let listening = false;
    const showFailure = (error) => {
      logger.error(`Fatal error in resolveCustomEditor for ${filePath}:`, error);
      // With buttons only when something hears them
      const failure = describeViewerFailure(error, { filePath, name: file.name });
      webviewPanel.webview.html = getErrorHtml(listening ? failure : { ...failure, actions: [] });
    };
    try {
      logger.log(`Opening QVD file: ${filePath}`);

      // Setup initial content for the webview
      webviewPanel.webview.options = {
        enableScripts: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.context.extensionUri, "media"),
        ],
      };

      // Before the first page, so that whatever page this editor shows can reach
      // it, an error page's Retry and Show Logs included. VS Code creates the
      // webview only once this method returns, so no message comes before then.
      setupMessageHandler(
        webviewPanel,
        file,
        this.qvdReader,
        this.context,
        () => show(),
        pages,
        closed.signal,
        follower
      );
      listening = true;

      if (version) {
        // VS Code's own title for the tab says which file, but not which version
        webviewPanel.title = version.name;
        await this.openOrWait(show, (error) => {
          if (!closed.signal.aborted) {
            showFailure(error);
          }
        });
        return;
      }
      // The file's header now; the Data tab asks for its rows a page at a time
      await show();
    } catch (error) {
      if (closed.signal.aborted) {
        // The editor was closed: there is no page to show the error on
        logger.log(`Editor closed while opening ${filePath}: ${error.message}`);
        return;
      }
      showFailure(error);
      // Re-throw so VS Code knows there was an error
      throw error;
    }
  }

  /**
   * Show a version, and wait until the editor has a page to show: the version's, or the one
   * that says it is being fetched. VS Code shows nothing of an editor before that.
   * @param {function({onLoading: function(): void}): Promise<void>} show - Shows the version
   * @param {function(Error): void} onLateFailure - Told of a failure once the editor is open,
   *   when nobody waits for this any more
   * @returns {Promise<void>} Resolves once there is a page
   */
  openOrWait(show, onLateFailure) {
    return new Promise((resolve, reject) => {
      let open = false;
      const onLoading = () => {
        open = true;
        resolve();
      };
      show({ onLoading }).then(resolve, (error) => (open ? onLateFailure(error) : reject(error)));
    });
  }

  /**
   * Show the file as it is now in the editor the user is in, as the Refresh command asks
   * @returns {Promise<void>} Resolves once it is asked for, or the user is told why it can't be
   */
  async refreshActive() {
    const editor = [...this.editors].find(({ webviewPanel }) => webviewPanel.active);
    if (!editor) {
      vscode.window.showInformationMessage("Open a QVD in Ctrl-Q QVD Viewer first, then refresh it.");
    } else if (!editor.follower) {
      vscode.window.showInformationMessage(
        "This editor shows a commit's version of the file, which never changes, so there is nothing to refresh."
      );
    } else {
      await editor.follower.refreshAsked();
    }
  }

  /**
   * Show the file: its header in every tab, and the Data tab's grid, which then
   * asks for its rows a page at a time
   * The header reads in milliseconds whatever the file's size, and not at all when
   * the file hasn't changed since it was last read. A header that can't be read is
   * the file's failure, and the error page says why.
   * @param {string} filePath - The QVD file path
   * @param {object} webview - The webview to fill
   * @param {object} [options]
   * @param {AbortSignal} [options.signal] - Aborted once the editor is closed
   * @param {import('./webview/fileFollower.mjs').FileFollower|null} [options.follower] -
   *   Follows the file, and is told which version of it the page shows
   * @param {object} [options.keep] - What the page shown now holds, to put back on the new one
   * @param {string} [options.onlyVersion] - Show this version of the file or none: the page
   *   stays as it is, and the follower looks again, when the file is another one by now
   * @returns {Promise<void>} Resolves once the page is set, or there is none to set
   */
  async updateWebview(filePath, webview, { signal, follower, keep, onlyVersion } = {}) {
    const start = performance.now();
    // Before the header is read, so that a file written while it is read is found changed
    const version = await follower?.version();
    if (signal?.aborted) {
      logger.log(`Editor closed before the header of ${filePath} was read`);
      return;
    }
    let header;
    try {
      header = await this.qvdReader.readHeader(filePath, { signal });
    } catch (error) {
      if (signal?.aborted) {
        logger.log(`Editor closed while the header of ${filePath} was read`);
        return;
      }
      const facts = errorFacts(error);
      logger.error(`Error reading the header of QVD file: ${filePath}`, {
        error: error?.message ?? String(error),
        name: facts.errorName,
        reason: facts.errorReason,
        code: facts.errorCode,
      });
      if (onlyVersion) {
        // A file that is being written again leaves the page as it is. One that stays the
        // version told of fails every time, so the page says why.
        const changing = isLockedCode(facts.errorCode) || (await follower.version()) !== onlyVersion;
        if (signal?.aborted) {
          return;
        }
        if (changing) {
          follower.startOver();
          return;
        }
      }
      // The file's failure, or the viewer's own while it read the header
      const file = shownFile(filePath);
      this.showPage(webview, () => getErrorHtml(describeFailure(error, file)), file, signal);
      follower?.shown(version, { failed: true });
      return;
    }

    // For the page's chart of the QVD's structure
    const fileSize = await fileSizeOf(filePath);
    if (signal?.aborted) {
      return;
    }
    if (onlyVersion && header.key !== onlyVersion) {
      logger.log(`${filePath} changed again before it was shown`);
      follower.startOver();
      return;
    }
    // The page and the follower go by one version, also when the header came without one, as
    // when the file couldn't be looked at just then: the page would never get its rows
    const key = header.key ?? version ?? null;
    const made = this.showPage(
      webview,
      () =>
        getHtmlForWebview(
          {
            ...header,
            key,
            fileSize,
            pageSize: pageSize(vscode),
            canRefresh: Boolean(follower),
            kept: checkedKeptView(keep, header.columns),
          },
          webview,
          this.context
        ),
      shownFile(filePath),
      signal
    );
    follower?.shown(key, { failed: !made });
    logger.log(
      `⏱️ [TIMING] Header page for ${filePath}: ${(performance.now() - start).toFixed(0)}ms, ` +
        `${header.totalRows.toLocaleString()} rows`
    );
  }

  /**
   * Show a file that isn't on disk, such as an older version from source control: fetch it
   * into a temporary copy, and show that as any file
   * The page before it stays until the new one takes its place, which happens in one step:
   * the grid's pages are then read from the new copy, and the old one is deleted once
   * nothing reads it.
   * The follower goes by which file the version was before it was fetched, so that one that
   * moves meanwhile is found to have moved.
   * @param {import('./shownVersion.mjs').ShownVersion} version - The file
   * @param {object} webview - The webview to fill
   * @param {object} options
   * @param {AbortSignal} options.signal - Aborted once the editor is closed
   * @param {ReturnType<typeof createPageServer>} options.pages - Reads the grid's pages
   * @param {import('./webview/fileFollower.mjs').FileFollower|null} [options.follower] - Follows
   *   the version, unless it never changes
   * @param {object} [options.keep] - What the page shown now holds, to put back on the new one
   * @param {string} [options.onlyVersion] - As updateWebview() takes it. The page also stays
   *   when that version can't be shown, and is told why.
   * @param {function(): void} [options.onLoading] - For an editor with no page yet: told once
   *   it has the one that says the file is being fetched, which takes a while
   * @returns {Promise<void>} Resolves once the page is set, or there is none to set
   */
  async showVersion(version, webview, { signal, pages, follower, keep, onlyVersion, onLoading }) {
    const start = performance.now();
    const attempt = version.newAttempt();
    let sizeText = "";
    let waits = false;
    const showLoading = () => {
      webview.html = getLoadingHtml(`Getting ${version.name}${sizeText}…`);
    };
    const timer =
      onLoading &&
      setTimeout(() => {
        if (!attempt.aborted) {
          waits = true;
          showLoading();
          onLoading();
        }
      }, LOADING_PAGE_MS);

    let now = null;
    let fetched = null;
    let header = null;
    let failed = null;
    // Whether this version never can be shown
    let forGood = false;
    try {
      now = follower && (await untilGivenUp(follower.version(), attempt));
      if (onlyVersion && now !== onlyVersion) {
        logger.log(`${version.where} changed again before it was shown`);
        follower.startOver();
        return;
      }
      fetched = await version.fetch(attempt, (size) => {
        sizeText = `, ${shownSize(size)}`;
        if (waits) {
          showLoading();
        }
      });
      if (now === GONE) {
        // Git's extension opens a repository outside the open folders once a file of it is read
        now = await untilGivenUp(follower.version(), attempt);
      }
      header = await this.qvdReader.readHeader(fetched.path, { signal: attempt });
    } catch (error) {
      failed = error;
      if (follower && isRefusedForGood(error)) {
        // The bytes may be another version's, if it has moved since it was asked for
        forGood = (await untilGivenUp(follower.version(), attempt).catch(() => null)) === now;
      }
    } finally {
      clearTimeout(timer);
    }
    if (attempt.aborted) {
      fetched?.drop();
      logger.log(`${version.where} isn't shown: its editor was closed, or asked for it again`);
      return;
    }

    if (failed) {
      fetched?.drop();
      logger.error(`Error reading ${version.where}`, failed);
    }
    if (failed && onlyVersion) {
      follower.notShown(now, describeFailure(failed, version).summary, forGood);
      return;
    }
    pages.startOver().catch((error) => logger.error(`Closing the old copy of ${version.where} failed:`, error));
    if (failed) {
      version.use(null);
      this.showPage(webview, () => getErrorHtml(describeFailure(failed, version)), version, signal);
      follower?.shown(now, { failed: true, forGood });
      return;
    }
    version.use(fetched, header.key);
    const made = this.showPage(
      webview,
      () =>
        getHtmlForWebview(
          {
            ...header,
            fileSize: fetched.size,
            pageSize: pageSize(vscode),
            canRefresh: Boolean(follower),
            source: this.sourceOf(version, fetched),
            kept: checkedKeptView(keep, header.columns),
          },
          webview,
          this.context
        ),
      version,
      signal
    );
    if (!made) {
      version.use(null);
    }
    follower?.shown(now, { failed: !made });
    logger.log(
      `⏱️ [TIMING] Header page for ${version.where}: ${(performance.now() - start).toFixed(0)}ms, ` +
        `${header.totalRows.toLocaleString()} rows`
    );
  }

  /**
   * Which version a page shows, for the line under its header
   * @param {import('./shownVersion.mjs').ShownVersion} version - The file
   * @param {import('./shownVersion.mjs').FetchedVersion} fetched - Its copy
   * @returns {string} Such as "sales.qvd (HEAD~1), read from source control Dec 29, 2026, 2:05:12 PM"
   */
  sourceOf({ name, fromSourceControl }, { readAt }) {
    const when = readAt.toLocaleString(vscode.env.language, { dateStyle: "medium", timeStyle: "medium" });
    return `${name}, read ${fromSourceControl ? "from source control" : "through VS Code"} ${when}`;
  }

  /**
   * Set the webview's page, or the error page when the viewer fails to make it
   * @param {object} webview - The webview
   * @param {function(): string} makePage - Makes the page's HTML
   * @param {import('./shownFile.mjs').ShownFile} file - The file
   * @param {AbortSignal} [signal] - Aborted once the editor is closed
   * @returns {boolean} Whether the page is the one made, not the error page
   */
  showPage(webview, makePage, file, signal) {
    try {
      webview.html = makePage();
      return true;
    } catch (error) {
      if (signal?.aborted) {
        // The editor is closed: there is no page left to show anything on
        logger.log(`Editor closed while showing ${file.where}: ${error?.message ?? error}`);
        return false;
      }
      logger.error(`Exception while showing QVD file: ${file.where}`, error);
      try {
        webview.html = getErrorHtml(describeViewerFailure(error, { filePath: file.where, name: file.name }));
      } catch (pageError) {
        logger.error(`The error page for ${file.where} couldn't be shown either:`, pageError);
      }
      return false;
    }
  }
}

export default QvdEditorProvider;
