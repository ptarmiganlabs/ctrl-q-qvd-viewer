/**
 * What a real editor shows, for the tests that open one in VS Code: the pages the extension
 * sets, what it and its pages tell each other, and what is drawn in them
 *
 * The extension VS Code runs is the built one, and its pages are out of a test's reach. But
 * every webview is of one class, so a test can wrap two of its public members: html, to see
 * each page that is set and add a script to it, and postMessage(), to see what the page is
 * told. The script reports what the page's DOM holds each time it changes.
 */

const assert = require("assert");
const vscode = require("vscode");

// How long a test waits for something to show. What it waits for ends the wait, so only a
// failure takes it all. A test's own limit must be longer than its waits together, or Mocha
// ends it before the wait says what the page last showed.
const PATIENCE_MS = 30_000;
// The message the added script posts, which the extension doesn't know and takes no notice of
const SHOWS = "testShows";

/**
 * The script added to a page, before the page's own. It runs in the page, so it can't use
 * anything from here. It hears of changes from a MutationObserver, as Chromium slows a
 * page's timers down when its window is hidden.
 * @param {string} command - The message to post
 */
/* global acquireVsCodeApi */
function report(command) {
  // A page can ask for VS Code's API once only, so the page's script is given this one
  const api = acquireVsCodeApi();
  window.acquireVsCodeApi = () => api;
  const errors = [];
  const textsOf = (parent, selector) => [...(parent?.querySelectorAll(selector) ?? [])].map((found) => found.textContent.trim());
  const cellsOf = (row) => row && textsOf(row, ".tabulator-cell");
  const tell = () => {
    const grid = document.getElementById("data-table");
    const failure = document.querySelector(".read-failure");
    const rows = [...(grid?.querySelectorAll(".tabulator-row") ?? [])];
    api.postMessage({
      command,
      shows: {
        headings: textsOf(grid, ".tabulator-col-title"),
        rowCount: rows.length,
        firstRow: cellsOf(rows[0]) ?? null,
        lastRow: cellsOf(rows.at(-1)) ?? null,
        counter: textsOf(grid, ".tabulator-page-counter")[0] ?? null,
        placeholder: textsOf(grid, ".tabulator-placeholder")[0] ?? null,
        failure: failure && {
          kind: failure.dataset.kind,
          title: textsOf(failure, ".read-failure-title")[0],
          buttons: textsOf(failure, "button"),
        },
        errors,
      },
    });
  };
  window.addEventListener("error", (event) => {
    errors.push(event.message);
    tell();
  });
  new MutationObserver(tell).observe(document, { childList: true, subtree: true, characterData: true });
  window.addEventListener("load", tell);
}

/**
 * A page with the script added, run before its own, which its policy allows by the nonce
 * @param {string} html - The page
 * @returns {string} The page; as it was if it runs no script
 */
function withReport(html) {
  const nonce = /<script nonce="([^"]+)"/.exec(html)?.[1];
  // A function, as $& and the like in the text put in would mean something
  return html.replace("<script", () => `<script nonce="${nonce}">(${report})(${JSON.stringify(SHOWS)});</script>\n<script`);
}

/**
 * A page an editor was set to
 * @typedef {object} ShownPage
 * @property {string} html - Its HTML, as the extension made it
 * @property {Array<object>} told - What the extension posted to it
 * @property {Array<object>} asked - What it posted to the extension
 * @property {object|null} shows - What it showed last, as report() tells it
 */

/**
 * Watch every webview's pages, until stop() is called
 * @returns {{open: function(string): Promise<ShownPage>, until: function(ShownPage, function(ShownPage): *, string): Promise<void>, stop: function(): Promise<void>}}
 *   open: opens a QVD in the extension's editor, and gives its page once it is set; until:
 *   waits until something holds of a page; stop: closes the editors opened, and watches no more
 */
function watchPages() {
  const pages = [];
  const opened = [];
  // The page each webview shows
  const current = new Map();

  const panel = vscode.window.createWebviewPanel("test", "Test", { viewColumn: vscode.ViewColumn.Active, preserveFocus: true });
  const webviews = Object.getPrototypeOf(panel.webview);
  panel.dispose();
  const members = Object.getOwnPropertyDescriptors(webviews);
  assert.ok(members.html?.set && members.postMessage, "VS Code's webviews have the members to watch");

  Object.defineProperty(webviews, "html", {
    ...members.html,
    set(html) {
      const page = { html, told: [], asked: [], shows: null };
      if (!current.has(this)) {
        this.onDidReceiveMessage((message) => {
          const shown = current.get(this);
          if (message.command === SHOWS) {
            shown.shows = message.shows;
          } else {
            shown.asked.push(message);
          }
        });
      }
      current.set(this, page);
      pages.push(page);
      members.html.set.call(this, withReport(html));
    },
  });
  Object.defineProperty(webviews, "postMessage", {
    ...members.postMessage,
    value(message) {
      current.get(this)?.told.push(message);
      return members.postMessage.value.call(this, message);
    },
  });

  const tabsOpened = () =>
    vscode.window.tabGroups.all
      .flatMap(({ tabs }) => tabs)
      .filter(({ input }) => opened.some((uri) => uri.toString() === input?.uri?.toString()));

  /** What a page last said, for a failure: CI's log is all there is to go by */
  const lastSaid = (page) =>
    JSON.stringify(
      page && {
        shows: page.shows,
        asked: page.asked.map(({ command, level, message }) => [command, level, message].filter(Boolean).join(" ")),
        told: page.told.map(({ command }) => command),
      },
      null,
      2
    );

  async function waitFor(holds, what, page) {
    const start = Date.now();
    while (!holds()) {
      assert.ok(Date.now() - start < PATIENCE_MS, `${what} never showed. ${pages.length} page(s) were set. The page last said: ${lastSaid(page())}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  return {
    async open(filePath) {
      const uri = vscode.Uri.file(filePath);
      const before = pages.length;
      opened.push(uri);
      await vscode.commands.executeCommand("vscode.openWith", uri, "ctrl-q-qvd-viewer.qvdEditor");
      await waitFor(() => pages.length > before, `A page for ${filePath}`, () => pages.at(-1));
      return pages[before];
    },
    until: (page, holds, what) => waitFor(() => page.shows && holds(page), what, () => page),
    async stop() {
      // First, so that the suites after this one get VS Code's own, whatever happens next
      Object.defineProperty(webviews, "html", members.html);
      Object.defineProperty(webviews, "postMessage", members.postMessage);
      await vscode.window.tabGroups.close(tabsOpened());
    },
  };
}

module.exports = { PATIENCE_MS, watchPages };
