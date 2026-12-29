/**
 * The QVD editor's Data tab: a Tabulator grid that asks the extension for one
 * page of rows at a time, wherever it is in the file. The editor page inlines
 * this file after Tabulator: it is copied into dist/webview when the extension
 * is built, see copyWebviewLibsPlugin in esbuild.js. The extension answers the
 * grid's requests in src/webview/pageServer.mjs, which says what each message
 * holds.
 *
 * The page's Content Security Policy allows no fetch, so the grid's remote
 * pagination asks through postMessage, with Tabulator's ajaxRequestFunc. Its
 * columns come from the file's field list, in file order, each keyed by its
 * position: a field's name is whatever the file says, and Tabulator would read a
 * name with a dot in it as a path, and puts a name that is a number first in an
 * object's keys.
 *
 * Search and sort cover every row of the file: each page asks for them, and the
 * extension makes the rows of the search, in the order of the sort, once.
 *
 * Once the file has changed on disk, no page can be read from it for this grid: it
 * stays on the rows it shows, and state() says what a page made anew starts from.
 */

/* exported createDataGrid */

/**
 * The key of a field's column in a row of the grid
 * @param {number} index - The field's position in the file
 * @returns {string} Its key
 */
function columnKey(index) {
  return "c" + index;
}

/**
 * A row of the grid, from the row as the extension sends it
 * @param {Array<*>} values - One value per field, in file order
 * @returns {Object} The row, keyed by columnKey()
 */
function rowObject(values) {
  const row = {};
  for (let i = 0; i < values.length; i++) {
    row[columnKey(i)] = values[i];
  }
  return row;
}

/**
 * The text a cell shows, which a copy copies: none for a null
 * @param {*} value - The cell's value
 * @returns {string} The text
 */
function cellText(value) {
  return value === null || value === undefined ? "" : String(value);
}

/**
 * The sort a page asks for, from Tabulator's
 * @param {Array<{field: string, dir: string}>|undefined} sorters - Tabulator's sorters, the first of which counts
 * @returns {{fieldIndex: number, descending: boolean}|null} The sort, null for file order
 */
function sortOf(sorters) {
  const sorter = sorters && sorters[0];
  if (!sorter || typeof sorter.field !== "string" || sorter.field.charAt(0) !== "c") {
    return null;
  }
  const fieldIndex = Number(sorter.field.slice(1));
  if (!Number.isInteger(fieldIndex) || fieldIndex < 0) {
    return null;
  }
  return { fieldIndex: fieldIndex, descending: sorter.dir === "desc" };
}

/**
 * The key a view is known by: two pages of the same view have the same key
 * @param {string} search - The search
 * @param {{fieldIndex: number, descending: boolean}|null} sort - The sort
 * @returns {string} The key
 */
function viewKey(search, sort) {
  return JSON.stringify([search, sort]);
}

/**
 * Create the Data tab's grid
 * @param {object} options
 * @param {HTMLElement} options.element - Where the grid goes
 * @param {HTMLElement} options.status - Where the grid says what it is waiting for,
 *   with a Cancel button, and why a page failed
 * @param {HTMLInputElement} [options.searchInput] - The search box, put back when a search is cancelled
 * @param {Array<string>} options.fields - The file's field names, in file order
 * @param {number} options.totalRows - Rows in the file
 * @param {number} options.pageSize - Rows a page shows, until the user picks another size
 * @param {Array<number>} options.pageSizes - The page sizes offered
 * @param {object|null} [options.view] - What to start from, rather than the file's first
 *   page: a KeptView, as src/webview/keptView.mjs describes it
 * @param {string|null} [options.headerKey] - The version of the file the page shows,
 *   sent with each request, so that the extension notices a file rewritten since
 * @param {{postMessage: function(object): void}} options.vscode - The page's VS Code API
 * @param {function} [options.Tabulator] - Tabulator, for tests to replace
 * @param {function(Event, object): void} [options.onCellContext] - Called on a cell's context menu
 * @param {boolean} [options.searchAsYouType] - Whether the page searches as the user types, not at Enter only
 * @param {number} [options.progressDelayMs=250] - How long a page may take before the grid says it waits
 * @param {function(function(), number): *} [options.defer] - Runs a function later, setTimeout unless a test says otherwise
 * @returns {object} table: Tabulator's; handleMessage(message): takes a message from the
 *   extension, and says whether it was the grid's; search(text): shows only the rows of
 *   the file with a cell that holds the text; retry(): asks for the page shown again;
 *   state(): what the grid shows, as a KeptView's parts, with fields by name;
 *   fileIsShown(): the file is the one shown after all; tabShown(): its tab is shown again
 */
function createDataGrid(options) {
  const {
    element,
    status,
    searchInput,
    fields,
    totalRows,
    pageSize,
    pageSizes,
    view = null,
    headerKey = null,
    vscode,
    onCellContext,
    searchAsYouType = false,
    progressDelayMs = 250,
  } = options;
  const TabulatorClass = options.Tabulator || Tabulator;
  const defer = options.defer || setTimeout;

  // Requests the extension hasn't answered: requestId -> the request
  const pending = new Map();
  let lastRequestId = 0;
  // The request the grid waits for: an older one's answer is for a page no longer shown
  let waitingFor = null;
  let progressTimer = null;
  // Rows a page shows until the user picks another size, and to begin with
  let defaultSize = pageSize;
  const firstSize = (view && view.pageSize) || pageSize;
  // The first page asked for. Where a search has it start past its last page, its answer says so.
  const firstSearch = view ? view.search : "";
  const firstSort = view ? view.sort : null;
  const pageWanted = Math.floor((view ? view.firstRow : 0) / firstSize) + 1;
  const firstPage = Math.min(
    pageWanted,
    firstSearch ? Infinity : Math.max(1, Math.ceil(totalRows / firstSize))
  );
  // The search the next page asks for
  let currentSearch = firstSearch;
  // The last page shown, with its rows once there is one, and the last page asked for
  // Each with whether the user picked its size: the setting may change after it is asked for
  const firstPicked = Boolean(view && view.pageSize);
  let shown = {
    key: viewKey("", null),
    search: "",
    sort: null,
    page: 1,
    size: firstSize,
    picked: firstPicked,
    rows: totalRows,
    data: null,
  };
  let asked = {
    key: viewKey(firstSearch, firstSort),
    search: firstSearch,
    sort: firstSort,
    page: firstPage,
    size: firstSize,
    picked: firstPicked,
  };
  // Whether the grid stands empty at the page asked for last, which was cancelled or failed
  let emptied = false;
  let lastKey = asked.key;
  // Whether the next request's answer leaves the status as it is: it puts back
  // the view shown before one that was cancelled or failed, which the status says
  let keepStatusNext = false;
  // Whether the next request is answered with the rows shown last, as the file they are from is gone
  let fromMemoryNext = false;
  // Whether requests come from one of several steps to a view, and only the last one counts
  let onTheWay = false;
  // How far the grid is scrolled, known while its tab is shown, and how far it is to be
  let scrolled = { top: 0, left: 0 };
  // How far down is for the page wanted, not for the last page of a file with fewer rows now
  const firstTop = view && firstPage === pageWanted ? view.scroll.top : 0;
  let scrollTo = view && (firstTop > 0 || view.scroll.left > 0) ? { top: firstTop, left: view.scroll.left } : null;
  // The last search that found the file changed, which the new file is to answer
  let refusedSearch = null;

  /**
   * Say what the grid waits for, with a Cancel button
   * @param {string} text - What it waits for
   * @param {number|null} fraction - How far it has got, from 0 to 1; null when not known
   */
  function showWaiting(text, fraction) {
    clearTimeout(progressTimer);
    status.replaceChildren();
    status.className = "data-grid-status waiting";
    const label = document.createElement("span");
    label.className = "data-grid-status-text";
    label.textContent = text;
    const bar = document.createElement("progress");
    bar.className = "data-grid-progress";
    if (fraction !== null) {
      bar.max = 1;
      bar.value = fraction;
    }
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "data-grid-cancel";
    cancel.textContent = "Cancel";
    const requestId = waitingFor;
    cancel.addEventListener("click", function () {
      vscode.postMessage({ command: "cancelPage", requestId: requestId });
    });
    status.append(label, bar, cancel);
    status.hidden = false;
  }

  /**
   * Say nothing: the page shown is the one asked for
   */
  function clearStatus() {
    clearTimeout(progressTimer);
    progressTimer = null;
    status.replaceChildren();
    status.className = "data-grid-status";
    status.hidden = true;
  }

  /**
   * Say why a page couldn't be read, with the notice the extension wrote
   * Its Retry asks for the page again; its other buttons post their commands.
   * @param {string} noticeHtml - The notice, from failureNoticeHtml(), every part of the failure escaped
   */
  function showFailure(noticeHtml) {
    clearStatus();
    status.className = "data-grid-status failed";
    // The extension's own markup, which escapes what the file says
    status.innerHTML = noticeHtml;
    status.querySelectorAll("button[data-command]").forEach(function (button) {
      button.addEventListener("click", function () {
        if (button.dataset.command === "retry") {
          retry();
          return;
        }
        const message = { command: button.dataset.command };
        if (button.dataset.setting) {
          message.setting = button.dataset.setting;
        }
        vscode.postMessage(message);
      });
    });
    status.hidden = false;
  }

  /**
   * Say why the grid shows other rows than those asked for
   * @param {string} text - Why
   * @param {string} [kind] - cancelled, or stale for a file that has changed
   */
  function showCancelled(text, kind = "cancelled") {
    clearStatus();
    status.className = "data-grid-status " + kind;
    const label = document.createElement("span");
    label.className = "data-grid-status-text";
    label.textContent = text;
    status.append(label);
    status.hidden = false;
  }

  /**
   * The answer Tabulator's remote pagination takes
   * @param {Array<Object>} data - The page's rows
   * @param {number} size - Rows a page shows
   * @param {number} rows - Rows there are to page through
   * @returns {{last_page: number, last_row: number, data: Array<Object>}} The answer
   */
  function answer(data, size, rows) {
    return {
      last_page: Math.max(1, Math.ceil(rows / size)),
      last_row: rows,
      data: data,
    };
  }

  /**
   * Go to a page of a view, whatever the search, sort and page size are now
   * Tabulator asks for a page at each step of the way: only the last one is asked for.
   * @param {{key: string, search: string, sort: object|null, page: number, size: number}} to - The page
   */
  function goTo(to) {
    if (searchInput && currentSearch !== to.search) {
      // Text typed since, but not searched for yet, stays
      searchInput.value = to.search;
    }
    currentSearch = to.search;
    // Asked for at its page, not taken for a new view, which starts at its first
    lastKey = to.key;
    onTheWay = true;
    try {
      if (table.getPageSize() !== to.size) {
        table.setPageSize(to.size);
      }
      if (viewKey("", sortOf(table.getSorters())) !== viewKey("", to.sort)) {
        if (to.sort) {
          table.setSort(columnKey(to.sort.fieldIndex), to.sort.descending ? "desc" : "asc");
        } else {
          table.clearSort();
        }
      }
    } finally {
      onTheWay = false;
    }
    table.setPage(to.page);
  }

  /**
   * Put the search box and the sort back as they were for the view shown, and ask
   * for its page again, once a view that was to take its place was cancelled or failed
   */
  function restoreShown() {
    keepStatusNext = true;
    goTo(shown);
  }

  /**
   * Ask the extension for a page, as Tabulator's ajaxRequestFunc
   * A request that is superseded is never answered: Tabulator ignores an answer
   * to a request older than its latest, but its pagination would read it first.
   * @param {string} _url - Unused: there is no URL to fetch
   * @param {object} _config - Unused
   * @param {{page: number, size: number, sort?: Array<object>}} params - The page,
   *   counted from 1, its size, and Tabulator's sort
   * @returns {Promise<object>} Resolves with the page, as answer() makes it
   */
  function requestPage(_url, _config, params) {
    if (onTheWay) {
      return new Promise(function () {});
    }
    const size = Number(params.size) || pageSize;
    const page = Math.max(1, Number(params.page) || 1);
    const search = currentSearch;
    const sort = sortOf(params.sort);
    const key = viewKey(search, sort);
    const keepStatus = keepStatusNext;
    keepStatusNext = false;
    pending.clear();
    if (fromMemoryNext) {
      fromMemoryNext = false;
      waitingFor = null;
      emptied = false;
      defer(putScrollBack, 0);
      return Promise.resolve(answer(shown.data, shown.size, shown.rows));
    }
    if (key !== lastKey && page !== 1) {
      // A new search or sort starts at its first page. Tabulator ignores this
      // request's answer once it asks for that page, so none is asked for.
      lastKey = key;
      keepStatusNext = keepStatus;
      defer(function () {
        table.setPage(1);
      }, 0);
      return new Promise(function () {});
    }
    lastKey = key;
    // A page as long as the one before it keeps what that was: picked, or the setting's then
    const before = viewNow();
    const picked = size === before.size ? before.picked : size !== defaultSize;
    if (key !== before.key || page !== before.page || size !== before.size) {
      // How far one page was scrolled says nothing of another
      scrollTo = null;
    }
    asked = { key: key, search: search, sort: sort, page: page, size: size, picked: picked };
    const requestId = ++lastRequestId;
    waitingFor = requestId;
    clearTimeout(progressTimer);
    if (!keepStatus) {
      progressTimer = defer(function () {
        if (waitingFor === requestId) {
          showWaiting(search || sort ? "Searching and sorting…" : "Reading rows…", null);
        }
      }, progressDelayMs);
    }
    return new Promise(function (resolve) {
      pending.set(requestId, Object.assign({ resolve: resolve, keepStatus: keepStatus }, asked));
      vscode.postMessage({
        command: "page",
        requestId: requestId,
        offset: (page - 1) * size,
        limit: size,
        search: search,
        sort: sort,
        headerKey: headerKey,
      });
    });
  }

  const inFileOrder = fields.map(function (_name, index) {
    return index;
  });

  const table = new TabulatorClass(element, {
    columns: ((view && view.order) || inFileOrder).map(function (index) {
      const name = fields[index];
      return {
        title: name,
        // The field's name as text: Tabulator sets a title as HTML
        titleFormatter: function () {
          return document.createTextNode(name);
        },
        field: columnKey(index),
        headerSort: true,
        // Ascending, descending, then file order again
        headerSortTristate: true,
        headerFilter: false,
      };
    }),
    // A key is a key: no column's is a path
    nestedFieldSeparator: false,
    layout: "fitDataStretch",
    pagination: true,
    paginationMode: "remote",
    // The extension sorts every row of the file, one field at a time
    sortMode: "remote",
    columnHeaderSortMulti: false,
    paginationSize: firstSize,
    paginationSizeSelector: pageSizes,
    paginationInitialPage: firstPage,
    initialSort: firstSort ? [{ column: columnKey(firstSort.fieldIndex), dir: firstSort.descending ? "desc" : "asc" }] : [],
    // As text: a search's text is whatever was typed
    paginationCounter: function (size, firstRow, _page, rows) {
      const last = Math.min(firstRow + size - 1, rows);
      let text =
        rows === 0
          ? "No rows"
          : "Showing " + firstRow.toLocaleString() + "-" + last.toLocaleString() + " of " + rows.toLocaleString() + " rows";
      if (shown.search) {
        text += " that hold “" + shown.search + "”, of " + totalRows.toLocaleString();
      }
      return document.createTextNode(text);
    },
    movableColumns: true,
    // Any URL: Tabulator loads remotely only when it has one, and asks requestPage() for it
    ajaxURL: "qvd:rows",
    ajaxRequestFunc: requestPage,
    // The grid says itself what it waits for, with a Cancel button
    dataLoader: false,
    placeholder: totalRows === 0 ? "This QVD has no rows." : "No rows to show.",
  });

  if (onCellContext) {
    table.on("cellContext", function (event, cell) {
      event.preventDefault();
      onCellContext(event, cell);
    });
  }

  if (view && searchInput) {
    searchInput.value = view.typed;
  }

  /**
   * What scrolls the grid: its wrapper up and down, Tabulator's own holder sideways
   * @returns {{up: HTMLElement, side: HTMLElement|null}|null} Them; null while the grid's tab isn't shown
   */
  function scrollers() {
    return element.offsetParent ? { up: element.parentElement, side: element.querySelector(".tabulator-tableholder") } : null;
  }

  // Scroll events don't bubble, but the wrapper hears its own and Tabulator's on their way down
  if (element.parentElement) {
    element.parentElement.addEventListener(
      "scroll",
      function () {
        const now = scrollers();
        if (now) {
          scrolled = { top: Math.round(now.up.scrollTop), left: now.side ? Math.round(now.side.scrollLeft) : 0 };
        }
      },
      true
    );
  }

  /**
   * Scroll to where the page before this one was, once there are rows and the tab is shown
   */
  function putScrollBack() {
    const now = scrollTo && shown.data ? scrollers() : null;
    if (now) {
      now.up.scrollTop = scrollTo.top;
      if (now.side) {
        now.side.scrollLeft = scrollTo.left;
      }
      scrollTo = null;
    }
  }

  /**
   * Stay on the rows shown, as the file they were read from has changed
   * @param {object} request - The request that can't be answered
   */
  function stayOnShown(request) {
    if (request.search !== shown.search) {
      refusedSearch = request.search;
    }
    if (!shown.data) {
      showCancelled("The file has changed since this page was made, so its rows can't be read.", "stale");
      request.resolve(answer([], request.size, totalRows));
      return;
    }
    showCancelled("The file has changed since these rows were read, so no others can be read from it.", "stale");
    // The request isn't answered: Tabulator would read its page's number into the one shown
    fromMemoryNext = true;
    // Drawing the rows again scrolls to the first
    scrollTo = scrollTo || scrolled;
    // The search box stays as it is: the user may be typing, and a refresh searches for its text
    currentSearch = shown.search;
    goTo(shown);
  }

  /**
   * Take a new page size from the setting, unless the user picked another one below the grid
   * The first row shown stays on the page.
   * @param {number} size - Rows a page shows
   * @param {Array<number>} sizes - The page sizes offered
   */
  function setDefaultSize(size, sizes) {
    if (size === defaultSize) {
      return;
    }
    const now = viewNow();
    defaultSize = size;
    // Tabulator reads the sizes from its options each time it lists them
    pageSizes.length = 0;
    sizes.forEach(function (offered) {
      pageSizes.push(offered);
    });
    if (!now.picked) {
      const firstRow = (now.page - 1) * now.size;
      goTo(Object.assign({}, now, { size: size, page: Math.floor(firstRow / size) + 1 }));
    }
  }

  /**
   * The page the grid is at: the one it waits for or stands empty at, or else the one it shows
   * @returns {{key: string, search: string, sort: object|null, page: number, size: number}} The page
   */
  function viewNow() {
    return waitingFor === null && shown.data && !emptied ? shown : asked;
  }

  /**
   * What the grid shows, for a page made anew to start from
   * @returns {object} The parts of a KeptView it has, with fields by name
   */
  function state() {
    const now = viewNow();
    const typed = searchInput ? searchInput.value : now.search;
    // Searched for on the new page: what the old file couldn't be searched for any more,
    // and, where typing searches, what was typed just now
    const search = searchAsYouType || typed === refusedSearch ? typed : now.search;
    const isShown = now === shown && search === shown.search;
    return {
      firstRow: search === now.search ? (now.page - 1) * now.size : 0,
      pageSize: now.picked ? now.size : null,
      search: search,
      typed: typed,
      sort: now.sort ? { field: fields[now.sort.fieldIndex], descending: now.sort.descending } : null,
      order: table.getColumns().map(function (column) {
        return fields[Number(column.getField().slice(1))];
      }),
      scroll: (search === now.search && scrollTo) || (isShown ? scrolled : { top: 0, left: 0 }),
    };
  }

  /**
   * Take a message from the extension
   * @param {object} message - The message
   * @returns {boolean} Whether it was the grid's
   */
  function handleMessage(message) {
    const request = pending.get(message && message.requestId);
    switch (message && message.command) {
      case "pageRows":
        if (request) {
          pending.delete(message.requestId);
          waitingFor = null;
          const lastPage = Math.max(1, Math.ceil(message.totalRows / request.size));
          if (request.page > lastPage) {
            // Fewer rows than the page before this one had: its last page, not an empty one
            keepStatusNext = request.keepStatus;
            table.setPage(lastPage);
            return true;
          }
          if (!request.keepStatus) {
            clearStatus();
          } else {
            clearTimeout(progressTimer);
          }
          shown = {
            key: request.key,
            search: request.search,
            sort: request.sort,
            page: request.page,
            size: request.size,
            picked: request.picked,
            rows: message.totalRows,
            data: message.rows.map(rowObject),
          };
          emptied = false;
          refusedSearch = null;
          request.resolve(answer(shown.data, shown.size, shown.rows));
          if (scrollTo) {
            // Tabulator draws the rows once its promises have run
            defer(putScrollBack, 0);
          }
        }
        return true;
      case "pageProgress":
        if (request && !request.keepStatus) {
          showWaiting(message.text, typeof message.fraction === "number" ? message.fraction : null);
        }
        return true;
      case "pageFailed":
        if (request) {
          pending.delete(message.requestId);
          waitingFor = null;
          showFailure(message.html);
          request.resolve(answer([], request.size, shown.rows));
          if (request.key !== shown.key) {
            restoreShown();
          } else {
            emptied = true;
          }
        }
        return true;
      case "pageCancelled":
        if (request) {
          pending.delete(message.requestId);
          waitingFor = null;
          request.resolve(answer([], request.size, shown.rows));
          if (request.key !== shown.key) {
            showCancelled(request.search ? "Search cancelled." : "Sort cancelled.");
            restoreShown();
          } else {
            emptied = true;
            showCancelled("Cancelled. The rows of this page weren't read.");
            const again = document.createElement("button");
            again.type = "button";
            again.className = "data-grid-retry";
            again.textContent = "Read them";
            again.addEventListener("click", retry);
            status.append(again);
          }
        }
        return true;
      case "pageStale":
        if (request) {
          pending.delete(message.requestId);
          waitingFor = null;
          stayOnShown(request);
        }
        return true;
      case "pageSize":
        setDefaultSize(message.size, message.sizes);
        return true;
      default:
        return false;
    }
  }

  /**
   * The file on disk is the one shown after all, such as when it was moved away and back
   */
  function fileIsShown() {
    if (/ stale$/.test(status.className)) {
      clearStatus();
      if (!shown.data) {
        retry();
      } else if (searchInput && searchInput.value === refusedSearch) {
        // The search box says so still, and now it can be done
        search(refusedSearch);
      }
    }
  }

  /**
   * Ask for the page shown again
   */
  function retry() {
    clearStatus();
    table.setPage(table.getPage() || 1);
  }

  /**
   * Show only the rows of the file with a cell that holds the text, whatever its case
   * @param {string} text - The text; none shows every row
   */
  function search(text) {
    const term = String(text || "");
    if (term === currentSearch) {
      return;
    }
    currentSearch = term;
    table.setPage(1);
  }

  return {
    table: table,
    handleMessage: handleMessage,
    search: search,
    retry: retry,
    state: state,
    fileIsShown: fileIsShown,
    tabShown: putScrollBack,
  };
}

if (typeof module !== "undefined") {
  module.exports = { createDataGrid, cellText, columnKey, rowObject, sortOf };
}
