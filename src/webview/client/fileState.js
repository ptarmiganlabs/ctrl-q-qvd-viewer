/**
 * What the QVD editor's page says once its file has changed on disk, and what it keeps
 * when the user refreshes it. The editor page inlines this file: it is copied into
 * dist/webview when the extension is built, see copyWebviewLibsPlugin in esbuild.js.
 *
 * The extension looks at the file, and tells the page what it is now with
 * {command: "fileState", state}: see src/webview/fileFollower.mjs, which describes the
 * messages, and src/fileWatch.mjs, which describes the states. The page never changes
 * under the user's hands, even when it shows no rows: it says that the file has changed,
 * and shows the new one when the user asks for it. Showing it makes the whole page anew,
 * so what the user had on it goes to the extension, which writes it into the new page.
 */

/* exported createFileNotice, whatToKeep, putBack */

// How long a notice stays that only answers a click
const ANSWER_MS = 5000;

/**
 * What the notice says of a file on disk, and of a version that isn't on disk, such as
 * HEAD's. The page of a version is served from the viewer's own copy of it, so other rows,
 * searches and sorts need no refresh.
 */
const FILE_TEXTS = {
  onDisk: {
    button: "Show the file as it is on disk now",
    changed:
      "This file has changed on disk. The page shows it as it was before. " +
      "Other rows, searches and sorts need a refresh.",
    clears: "Refreshing clears the profiling results, as they describe the old file.",
    writing: "This file is being written. The page shows it as it was before.",
    incomplete:
      "This file has changed on disk, but it isn't complete, or can't be opened. " +
      "The page shows it as it was before. Refresh looks at it again.",
    gone:
      "This file isn't there any more, or can't be reached. The page shows it as it was before. " +
      "Refresh looks for it again.",
    same: "This file hasn't changed since it was read.",
  },
  version: {
    button: "Show this version as it is now",
    changed:
      "This version has changed, such as after a commit. The page still shows the one it read, " +
      "and its searches, exports and profiling use that one too.",
    clears: "Refreshing clears the profiling results, as they describe the old one.",
    writing: "This version is changing. The page still shows the one it read.",
    incomplete: "This version has changed, but the new one can't be shown. The page still shows the one it read.",
    gone:
      "This version isn't there any more, or can't be reached now. The page still shows the one it read. " +
      "Refresh looks for it again.",
    same: "This version hasn't changed since it was read.",
  },
};

/**
 * Create the page's notice about its file, and its Refresh button
 * @param {object} options
 * @param {HTMLElement} options.element - Where the notice goes
 * @param {HTMLButtonElement} options.button - The page's Refresh button
 * @param {{postMessage: function(object): void}} options.vscode - The page's VS Code API
 * @param {function(): object} options.keep - What to put back on the new page, as whatToKeep() gives it
 * @param {function(): boolean} options.hasResults - Whether the page shows profiling results
 * @param {function(): void} options.onShown - Called when the file turns out to be the one shown
 * @param {boolean} [options.isVersion] - Whether the page shows a version that isn't on disk
 * @param {function(function(), number): *} [options.defer] - Runs a function later, setTimeout unless a test says otherwise
 * @returns {{handleMessage: function(object): boolean, refresh: function(): void, setProfiling: function(boolean): void, update: function(): void}}
 *   handleMessage takes a message from the extension, and says whether it was the
 *   notice's; refresh shows the file as it is now, if it has changed; setProfiling says
 *   whether profiling runs, which a new page would lose; update writes the notice again,
 *   once there are profiling results or none
 */
function createFileNotice(options) {
  const { element, button, vscode, keep, hasResults, onShown } = options;
  const defer = options.defer || setTimeout;
  const texts = options.isVersion ? FILE_TEXTS.version : FILE_TEXTS.onDisk;

  // What the file is, once it isn't the one shown: a state of the extension's
  let state = null;
  // Why it can't be shown, when the extension has said so
  let reason = "";
  // Whether the user has asked for the file as it is now, and no answer has come yet
  let asked = false;
  let profiling = false;
  // Raised with each notice, so that one that goes by itself doesn't take a later one with it
  let notices = 0;

  /**
   * Whether Refresh can be clicked now, and why not
   */
  function updateButton() {
    button.disabled = asked || profiling;
    button.title = profiling
      ? "Wait for profiling to finish, or cancel it, before you refresh"
      : texts.button;
  }

  /**
   * Say something about the file, or nothing
   * @param {string} text - What; none hides the notice
   * @param {string} [action] - A button to refresh, and what it says
   */
  function say(text, action) {
    notices++;
    element.replaceChildren();
    element.hidden = text === "";
    if (text === "") {
      return;
    }
    const label = document.createElement("span");
    label.className = "file-notice-text";
    label.textContent = text;
    element.append(label);
    if (action) {
      const refreshButton = document.createElement("button");
      refreshButton.type = "button";
      refreshButton.className = "file-notice-button";
      refreshButton.textContent = action;
      refreshButton.disabled = button.disabled;
      refreshButton.title = button.title;
      refreshButton.addEventListener("click", refresh);
      element.append(refreshButton);
    }
  }

  /**
   * Say something that only answers a click, and take it away after a while
   * @param {string} text - What
   */
  function answer(text) {
    say(text);
    const notice = notices;
    defer(function () {
      if (notice === notices) {
        update();
      }
    }, ANSWER_MS);
  }

  /**
   * Write the notice for what the file is now
   */
  function update() {
    updateButton();
    switch (state) {
      case "changed":
        say(texts.changed + (hasResults() ? " " + texts.clears : ""), "Refresh");
        break;
      case "writing":
        say(texts.writing);
        break;
      case "incomplete":
        say(texts.incomplete + (reason ? " " + reason : ""), "Refresh");
        break;
      case "gone":
        say(texts.gone, "Refresh");
        break;
      default:
        say("");
    }
  }

  /**
   * Show the file as it is now: the version the extension has told of, or else whatever
   * it finds when it looks
   */
  function refresh() {
    if (profiling) {
      answer("Profiling is running. Wait for it to finish, or cancel it, before you refresh.");
      return;
    }
    if (asked) {
      return;
    }
    asked = true;
    if (state === "changed") {
      vscode.postMessage({ command: "showFile", keep: keep() });
    } else {
      vscode.postMessage({ command: "refresh" });
    }
    update();
  }

  /**
   * Take what the extension says the file is now
   * @param {string} now - The state
   * @param {string} [why] - For incomplete: why it can't be shown
   */
  function take(now, why) {
    const wasAsked = asked;
    asked = false;
    if (now === "same" && !wasAsked && state === null) {
      // Nothing new, so an answer to a click stays
      updateButton();
      onShown();
      return;
    }
    state = now === "same" ? null : now;
    reason = why || "";
    if (now === "changed" && !profiling && wasAsked) {
      refresh();
      return;
    }
    update();
    if (now === "same") {
      onShown();
      if (wasAsked) {
        answer(texts.same);
      }
    }
  }

  updateButton();
  button.addEventListener("click", refresh);

  return {
    handleMessage: function (message) {
      switch (message && message.command) {
        case "fileState":
          take(message.state, message.text);
          return true;
        case "refreshAsked":
          refresh();
          return true;
        default:
          return false;
      }
    },
    refresh: refresh,
    setProfiling: function (runs) {
      if (runs !== profiling) {
        profiling = runs;
        update();
      }
    },
    update: update,
  };
}

/**
 * The search boxes of the tabs with a table of their own, by tab
 */
const SEARCH_BOXES = { schema: "schema-search", metadata: "metadata-search", lineage: "lineage-search" };

/**
 * What the user has on the page, for the page made from the new file
 * @param {object|null} grid - The Data tab's grid
 * @returns {object} As src/webview/keptView.mjs reads it
 */
function whatToKeep(grid) {
  const active = document.querySelector(".tab-button.active");
  const searches = {};
  Object.keys(SEARCH_BOXES).forEach(function (tab) {
    const box = document.getElementById(SEARCH_BOXES[tab]);
    searches[tab] = box ? box.value : "";
  });
  return Object.assign({}, grid ? grid.state() : {}, {
    tab: active ? active.getAttribute("data-tab") : null,
    ticked: Array.from(document.querySelectorAll('input[name="field-checkbox"]:checked')).map(function (box) {
      return box.value;
    }),
    searches: searches,
  });
}

/**
 * Put back what the user had on the page before this one, the tab and the Data tab's
 * grid aside: the page is made with the tab, and the grid starts from its view
 * @param {object|null} kept - A KeptView, as src/webview/keptView.mjs describes it
 * @param {object} tables - Each tab's table, and what filters it: {schema: {table, filter}, …}
 */
function putBack(kept, tables) {
  if (!kept) {
    return;
  }
  document.querySelectorAll('input[name="field-checkbox"]').forEach(function (box) {
    box.checked = kept.ticked.includes(box.value);
  });
  Object.keys(SEARCH_BOXES).forEach(function (tab) {
    const box = document.getElementById(SEARCH_BOXES[tab]);
    const text = kept.searches[tab];
    const table = tables[tab] && tables[tab].table;
    if (box && text && table) {
      box.value = text;
      table.on("tableBuilt", function () {
        tables[tab].filter(text);
      });
    }
  });
}

if (typeof module !== "undefined") {
  module.exports = { createFileNotice, whatToKeep, putBack };
}
