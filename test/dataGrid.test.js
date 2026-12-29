const assert = require("assert");
const { createDataGrid, cellText, sortOf } = require("../src/webview/client/dataGrid.js");

/**
 * An element, as much of one as the grid uses: its children, text, class and
 * buttons. HTML set on it makes a button for each data-command it holds.
 * @param {string} [tagName] - Its tag
 * @returns {object} The element
 */
function fakeElement(tagName = "div") {
  const listeners = {};
  let markup = "";
  const element = {
    tagName: tagName.toUpperCase(),
    children: [],
    className: "",
    hidden: true,
    textContent: "",
    dataset: {},
    buttons: [],
    // Shown, and inside a wrapper that scrolls, unless a test says otherwise
    offsetParent: {},
    parentElement: null,
    scrollTop: 0,
    scrollLeft: 0,
    querySelector: () => null,
    dispatch(type) {
      (listeners[type] ?? []).forEach((listener) => listener({}));
    },
    replaceChildren() {
      this.children = [];
      this.buttons = [];
    },
    append(...children) {
      this.children.push(...children);
    },
    addEventListener(type, listener) {
      (listeners[type] ??= []).push(listener);
    },
    click() {
      (listeners.click ?? []).forEach((listener) => listener({}));
    },
    querySelectorAll() {
      return this.buttons;
    },
    get innerHTML() {
      return markup;
    },
    set innerHTML(value) {
      markup = value;
      this.buttons = [...value.matchAll(/data-command="([^"]+)"(?: data-setting="([^"]+)")?/g)].map(
        ([, command, setting]) => Object.assign(fakeElement("button"), { dataset: setting ? { command, setting } : { command } })
      );
    },
  };
  return element;
}

/**
 * The text of an element and its children
 * @param {object} element - The element
 * @returns {string} The text
 */
function textOf(element) {
  return [element.textContent, ...element.children.map(textOf)].join(" ").trim();
}

/**
 * A Tabulator that keeps its options, filter and page
 */
class FakeTabulator {
  constructor(element, options) {
    this.element = element;
    this.options = options;
    this.filter = null;
    this.pagesSet = [];
    this.listeners = {};
    this.sorters = [];
    this.sortsSet = [];
  }
  getSorters() {
    return this.sorters;
  }
  setSort(field, dir) {
    this.sorters = [{ field, dir }];
    this.sortsSet.push([field, dir]);
  }
  clearSort() {
    this.sorters = [];
    this.sortsSet.push(null);
  }
  on(event, listener) {
    this.listeners[event] = listener;
  }
  setFilter(filter) {
    this.filter = filter;
  }
  clearFilter() {
    this.filter = null;
  }
  getPage() {
    return 3;
  }
  setPage(page) {
    this.pagesSet.push(page);
  }
  getPageSize() {
    return this.options.paginationSize;
  }
  redraw() {}
}

/**
 * A Tabulator that asks for its pages as the real one does: at once, at each change of
 * its page, page size or sort, the last two of which go to page 1
 */
class AskingTabulator extends FakeTabulator {
  constructor(element, options) {
    super(element, options);
    this.page = options.paginationInitialPage;
    this.size = options.paginationSize;
    this.sorters = options.initialSort.map(({ column, dir }) => ({ field: column, dir }));
    this.columns = options.columns.map((column) => column.field);
    this.lastLoad = 0;
    this.rows = null;
  }
  load() {
    const load = ++this.lastLoad;
    this.options.ajaxRequestFunc("", {}, { page: this.page, size: this.size, sort: this.sorters }).then((answer) => {
      // The real one reads the last page from every answer, a late one too
      assert.strictEqual(load, this.lastLoad, "only the last request is answered");
      this.lastPage = answer.last_page;
      this.rows = answer.data;
    });
  }
  getPage() {
    return this.page;
  }
  setPage(page) {
    this.page = page;
    this.load();
  }
  getPageSize() {
    return this.size;
  }
  setPageSize(size) {
    this.size = size;
    this.setPage(1);
  }
  setSort(field, dir) {
    super.setSort(field, dir);
    this.setPage(1);
  }
  clearSort() {
    super.clearSort();
    this.setPage(1);
  }
  getColumns() {
    return this.columns.map((field) => ({ getField: () => field }));
  }
}

/** Let every promise that is ready run */
function settled() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * A grid whose table asks for its pages itself, and an extension that answers them
 * @param {object} [options] - view, totalRows, pageSize, pageSizes, searchAsYouType
 * @returns {object} The grid and its parts, with answer() to answer the last request
 *   with rows, or with another message
 */
function askingGrid({ view = null, totalRows = 1234, pageSize = 100, pageSizes = [25, 50, 100], searchAsYouType = false } = {}) {
  const posted = [];
  const deferred = [];
  const holder = fakeElement();
  const element = Object.assign(fakeElement(), { parentElement: fakeElement(), querySelector: () => holder });
  const status = fakeElement();
  const searchInput = Object.assign(fakeElement("input"), { value: "" });
  const grid = createDataGrid({
    element,
    status,
    searchInput,
    defer: (fn, ms) => deferred.push({ fn, ms }),
    fields: ["Id", "Name", "Sales [2026]"],
    totalRows,
    pageSize,
    pageSizes,
    view,
    searchAsYouType,
    vscode: { postMessage: (message) => posted.push(message) },
    Tabulator: AskingTabulator,
  });
  grid.table.load();
  const asked = () => posted.filter((message) => message.command === "page");
  return {
    grid,
    table: grid.table,
    status,
    posted,
    asked,
    searchInput,
    element,
    holder,
    /** Run what waits for the grid to be drawn */
    drawn: () => deferred.splice(0).forEach(({ fn, ms }) => ms === 0 && fn()),
    async answer(message = {}) {
      const { requestId, offset, limit } = asked().at(-1);
      const { rows: found = totalRows, ...rest } = message;
      grid.handleMessage({
        command: "pageRows",
        requestId,
        offset,
        rows: Array.from({ length: Math.max(0, Math.min(limit, found - offset)) }, (_row, index) => [offset + index, "a", 1]),
        totalRows: found,
        ...rest,
      });
      await settled();
    },
  };
}

/** A KeptView, with what a test says */
function keptView(parts) {
  return { firstRow: 0, pageSize: null, search: "", typed: "", sort: null, order: null, scroll: { top: 0, left: 0 }, ...parts };
}

/**
 * A grid of a file with the fields given, with what it posts
 * @param {object} [options] - fields, totalRows, pageSize
 * @returns {{grid: object, table: FakeTabulator, status: object, posted: Array<object>}} The grid
 */
function makeGrid({ fields = ["Id", "Name"], totalRows = 1234, pageSize = 100 } = {}) {
  const posted = [];
  const status = fakeElement();
  const searchInput = fakeElement("input");
  // Run later, when the test says
  const deferred = [];
  const grid = createDataGrid({
    element: fakeElement(),
    status,
    searchInput,
    defer: (fn) => deferred.push(fn),
    fields,
    totalRows,
    pageSize,
    pageSizes: [25, 50, 100],
    vscode: { postMessage: (message) => posted.push(message) },
    Tabulator: FakeTabulator,
    progressDelayMs: 60000,
  });
  return { grid, table: grid.table, status, posted, searchInput, deferred };
}

suite("Data Grid Test Suite", () => {
  let savedDocument;

  suiteSetup(() => {
    savedDocument = globalThis.document;
    globalThis.document = {
      createElement: fakeElement,
      createTextNode: (data) => ({ nodeType: 3, data }),
    };
  });

  suiteTeardown(() => {
    globalThis.document = savedDocument;
  });

  test("The columns are the file's fields in file order, keyed by their place, titled as text", () => {
    // A name that is a number would go first among an object's keys, and one with a dot is a path to Tabulator
    const { table } = makeGrid({ fields: ["Name", "2023", "Orders.Amount", "<b>x</b>"] });
    const columns = table.options.columns;
    assert.deepStrictEqual(
      columns.map((column) => [column.field, column.title]),
      [
        ["c0", "Name"],
        ["c1", "2023"],
        ["c2", "Orders.Amount"],
        ["c3", "<b>x</b>"],
      ]
    );
    assert.deepStrictEqual(columns[3].titleFormatter(), { nodeType: 3, data: "<b>x</b>" });
    assert.ok(columns.every((column) => column.headerSort === true && column.formatter === undefined));
    assert.strictEqual(table.options.nestedFieldSeparator, false);
    assert.strictEqual(table.options.paginationMode, "remote");
    // Sorted by the extension, one field at a time
    assert.strictEqual(table.options.sortMode, "remote");
    assert.strictEqual(table.options.columnHeaderSortMulti, false);
    assert.strictEqual(table.options.paginationSize, 100);
    assert.deepStrictEqual(table.options.paginationSizeSelector, [25, 50, 100]);
    assert.strictEqual(table.options.dataLoader, false);
  });

  test("A page is asked for by offset, and its rows answer Tabulator's request", async () => {
    const { grid, table, posted } = makeGrid({ totalRows: 1234 });
    const loading = table.options.ajaxRequestFunc("qvd:rows", {}, { page: 3, size: 50 });
    assert.deepStrictEqual(posted, [
      { command: "page", requestId: 1, offset: 100, limit: 50, search: "", sort: null, headerKey: null },
    ]);
    // The rows the extension says there are, not those the page was made with
    assert.strictEqual(
      grid.handleMessage({ command: "pageRows", requestId: 1, offset: 100, rows: [[1, "a"], [2, null]], totalRows: 1260 }),
      true
    );
    assert.deepStrictEqual(await loading, {
      last_page: 26,
      last_row: 1260,
      data: [
        { c0: 1, c1: "a" },
        { c0: 2, c1: null },
      ],
    });
  });

  test("An answer to a request the grid no longer waits for is ignored", async () => {
    const { grid, table } = makeGrid();
    let firstSettled = false;
    table.options.ajaxRequestFunc("", {}, { page: 1, size: 100 }).then(() => (firstSettled = true));
    const second = table.options.ajaxRequestFunc("", {}, { page: 2, size: 100 });
    grid.handleMessage({ command: "pageRows", requestId: 1, rows: [[1, "old"]], totalRows: 1234 });
    grid.handleMessage({ command: "pageRows", requestId: 2, rows: [[2, "new"]], totalRows: 1234 });
    assert.deepStrictEqual((await second).data, [{ c0: 2, c1: "new" }]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(firstSettled, false);
    // Another tab's messages aren't the grid's
    assert.strictEqual(grid.handleMessage({ command: "profilingResults" }), false);
  });

  test("While the first page reads, the grid says how far it has got, and Cancel asks to give it up", async () => {
    const { grid, table, status, posted } = makeGrid();
    const loading = table.options.ajaxRequestFunc("", {}, { page: 1, size: 100 });
    grid.handleMessage({ command: "pageProgress", requestId: 1, text: "Reading field 3 of 21…", fraction: 3 / 21 });
    assert.strictEqual(status.hidden, false);
    assert.match(textOf(status), /Reading field 3 of 21…/);
    const cancel = status.children.find((child) => child.textContent === "Cancel");
    cancel.click();
    assert.deepStrictEqual(posted.at(-1), { command: "cancelPage", requestId: 1 });

    grid.handleMessage({ command: "pageCancelled", requestId: 1 });
    assert.deepStrictEqual((await loading).data, []);
    assert.match(textOf(status), /Cancelled/);
    // Read them asks for the page again
    status.children.find((child) => child.textContent === "Read them").click();
    assert.deepStrictEqual(table.pagesSet, [3]);
  });

  test("A page that failed shows the extension's notice, whose Retry asks for the page again", async () => {
    const { grid, table, status, posted } = makeGrid();
    const loading = table.options.ajaxRequestFunc("", {}, { page: 3, size: 100 });
    const html =
      '<div class="read-failure" data-kind="memory"><button data-command="retry">Retry</button>' +
      '<button data-command="openSettings" data-setting="ctrl-q-qvd-viewer.pageSize">Open Settings</button></div>';
    grid.handleMessage({ command: "pageFailed", requestId: 1, failure: { kind: "memory" }, html });
    assert.deepStrictEqual((await loading).data, []);
    assert.strictEqual(status.innerHTML, html);
    assert.strictEqual(status.hidden, false);

    const [retry, settings] = status.buttons;
    settings.click();
    assert.deepStrictEqual(posted.at(-1), { command: "openSettings", setting: "ctrl-q-qvd-viewer.pageSize" });
    retry.click();
    assert.deepStrictEqual(table.pagesSet, [3]);
    assert.strictEqual(status.hidden, true);
  });

  test("A search and a sort go to the extension with each page, and start at the first page", async () => {
    const { grid, table, posted, deferred } = makeGrid({ totalRows: 1234 });
    // A search asks for page 1 again, which then asks with the search
    grid.search("Åsa");
    assert.deepStrictEqual(table.pagesSet, [1]);
    const found = table.options.ajaxRequestFunc("", {}, { page: 1, size: 100 });
    assert.deepStrictEqual(posted.at(-1), { command: "page", requestId: 1, offset: 0, limit: 100, search: "Åsa", sort: null, headerKey: null });
    grid.handleMessage({ command: "pageRows", requestId: 1, offset: 0, rows: [[1, "Åsa"]], totalRows: 1, fileRows: 1234 });
    assert.deepStrictEqual(await found, { last_page: 1, last_row: 1, data: [{ c0: 1, c1: "Åsa" }] });
    // The same search again asks for nothing
    grid.search("Åsa");
    assert.deepStrictEqual(table.pagesSet, [1]);

    // A sort from a page other than the first asks for none, and goes to the first
    table.options.ajaxRequestFunc("", {}, { page: 4, size: 100, sort: [{ field: "c1", dir: "desc" }] });
    assert.strictEqual(posted.length, 1);
    deferred.splice(0).forEach((later) => later());
    assert.deepStrictEqual(table.pagesSet, [1, 1]);
    table.options.ajaxRequestFunc("", {}, { page: 1, size: 100, sort: [{ field: "c1", dir: "desc" }] });
    assert.deepStrictEqual(posted.at(-1), {
      command: "page",
      requestId: 2,
      offset: 0,
      limit: 100,
      search: "Åsa",
      sort: { fieldIndex: 1, descending: true },
      headerKey: null,
    });
    // Other pages of the same view are asked for as they are
    table.options.ajaxRequestFunc("", {}, { page: 3, size: 100, sort: [{ field: "c1", dir: "desc" }] });
    assert.strictEqual(posted.at(-1).offset, 200);
  });

  test("A cancelled search puts the search box and the view shown before back", async () => {
    const { grid, table, status, posted, searchInput } = makeGrid({ totalRows: 1234 });
    // Page 2 of every row is shown
    const shown = table.options.ajaxRequestFunc("", {}, { page: 2, size: 100 });
    grid.handleMessage({ command: "pageRows", requestId: 1, rows: [[1, "a"]], totalRows: 1234 });
    await shown;

    searchInput.value = "slow";
    grid.search("slow");
    const searching = table.options.ajaxRequestFunc("", {}, { page: 1, size: 100 });
    grid.handleMessage({ command: "pageProgress", requestId: 2, text: "Searching Name (field 2 of 2)…", fraction: 0.6 });
    assert.match(textOf(status), /Searching Name/);
    grid.handleMessage({ command: "pageCancelled", requestId: 2 });
    assert.deepStrictEqual((await searching).data, []);
    assert.match(textOf(status), /Search cancelled/);
    // The search box is as it was, and the page shown before is asked for again
    assert.strictEqual(searchInput.value, "");
    assert.deepStrictEqual(table.pagesSet, [1, 2]);
    table.options.ajaxRequestFunc("", {}, { page: 2, size: 100 });
    assert.deepStrictEqual(posted.at(-1), { command: "page", requestId: 3, offset: 100, limit: 100, search: "", sort: null, headerKey: null });
    // Its answer leaves the status saying why
    grid.handleMessage({ command: "pageRows", requestId: 3, rows: [[1, "a"]], totalRows: 1234 });
    assert.match(textOf(status), /Search cancelled/);
  });

  test("A refused sort shows why, and puts the sort shown before back", async () => {
    const { grid, table, status } = makeGrid();
    const sorting = table.options.ajaxRequestFunc("", {}, { page: 1, size: 100, sort: [{ field: "c0", dir: "asc" }] });
    table.sorters = [{ field: "c0", dir: "asc" }];
    grid.handleMessage({
      command: "pageFailed",
      requestId: 1,
      failure: { kind: "memory" },
      html: '<div class="read-failure" data-kind="memory"><button data-command="retry">Retry</button></div>',
    });
    assert.deepStrictEqual((await sorting).data, []);
    assert.match(status.innerHTML, /data-kind="memory"/);
    // File order again, which asks for its page
    assert.deepStrictEqual(table.sortsSet, [null]);
  });

  test("A sort cancelled from another page than the first goes back to that page", async () => {
    const { table, asked, answer } = askingGrid();
    await answer();
    table.setPage(3);
    await answer();
    table.setSort("c1", "asc");
    assert.strictEqual(asked().length, 3);
    await answer({ command: "pageCancelled" });
    // One request, for the page shown before, not one for each step back to it
    assert.strictEqual(asked().length, 4);
    assert.deepStrictEqual([asked()[3].offset, asked()[3].sort], [200, null]);
    await answer();
    assert.deepStrictEqual([table.page, table.sorters], [3, []]);
  });

  test("A grid made for a refreshed page starts from its view, with one request", async () => {
    const view = keptView({
      firstRow: 100,
      pageSize: 25,
      search: "Åsa",
      typed: "Åsa B",
      sort: { fieldIndex: 2, descending: true },
      order: [2, 0, 1],
      scroll: { top: 400, left: 30 },
    });
    const { table, asked, answer, searchInput, element, holder, drawn } = askingGrid({ view });
    assert.deepStrictEqual(
      asked().map(({ offset, limit, search, sort }) => [offset, limit, search, sort]),
      [[100, 25, "Åsa", { fieldIndex: 2, descending: true }]]
    );
    assert.deepStrictEqual(
      table.options.columns.map((column) => [column.field, column.titleFormatter().data]),
      [["c2", "Sales [2026]"], ["c0", "Id"], ["c1", "Name"]]
    );
    // Typed, but not searched for yet
    assert.strictEqual(searchInput.value, "Åsa B");
    await answer({ rows: 300 });
    assert.strictEqual(element.parentElement.scrollTop, 0, "not before the rows are drawn");
    drawn();
    assert.deepStrictEqual([element.parentElement.scrollTop, holder.scrollLeft], [400, 30]);
    assert.strictEqual(asked().length, 1);
  });

  test("A refreshed page's scroll waits until the grid's tab is shown", async () => {
    const { grid, answer, element, drawn } = askingGrid({ view: keptView({ scroll: { top: 400, left: 0 } }) });
    element.offsetParent = null;
    await answer();
    drawn();
    assert.strictEqual(element.parentElement.scrollTop, 0);
    // Refreshed again before that, it still isn't lost
    assert.deepStrictEqual(grid.state().scroll, { top: 400, left: 0 });
    element.offsetParent = {};
    grid.tabShown();
    assert.strictEqual(element.parentElement.scrollTop, 400);
  });

  test("A page past the last one is the last one, whether the rows are the file's or a search's", async () => {
    // The file has fewer rows than it had
    const fewer = askingGrid({ totalRows: 250, view: keptView({ firstRow: 900, scroll: { top: 400, left: 30 } }) });
    assert.deepStrictEqual(fewer.asked().map(({ offset }) => offset), [200]);
    // How far down the page that is gone was scrolled says nothing of this one; the columns are the same
    await fewer.answer({ rows: 250 });
    fewer.drawn();
    assert.deepStrictEqual([fewer.element.parentElement.scrollTop, fewer.holder.scrollLeft], [0, 30]);
    const none = askingGrid({ totalRows: 0, view: keptView({ firstRow: 900 }) });
    assert.deepStrictEqual(none.asked().map(({ offset }) => offset), [0]);
    // What a search finds is known only from its answer
    const search = askingGrid({ view: keptView({ firstRow: 900, search: "a" }) });
    assert.deepStrictEqual(search.asked().map(({ offset }) => offset), [900]);
    await search.answer({ rows: 120 });
    assert.deepStrictEqual(search.asked().map(({ offset }) => offset), [900, 100]);
    await search.answer({ rows: 120 });
    assert.strictEqual(search.table.rows.length, 20);
    assert.strictEqual(search.asked().length, 2);
  });

  test("Once the file has changed, the grid stays on the page, size, search and sort it shows", async () => {
    const { grid, table, status, asked, answer, searchInput, element, drawn } = askingGrid();
    await answer();
    searchInput.value = "a";
    grid.search("a");
    await answer({ rows: 700 });
    table.setSort("c1", "desc");
    await answer({ rows: 700 });
    table.setPage(3);
    await answer({ rows: 700 });
    const shown = table.rows;
    element.parentElement.scrollTop = 250;
    element.parentElement.dispatch("scroll");
    const before = grid.state();
    // Typed since, but not searched for
    searchInput.value = "ab";

    for (const [what, act] of [
      ["another page", () => table.setPage(5)],
      ["another page size", () => table.setPageSize(25)],
      ["another sort", () => table.setSort("c0", "asc")],
      ["no sort", () => table.clearSort()],
    ]) {
      const requests = asked().length;
      act();
      assert.strictEqual(asked().length, requests + 1, what);
      // Tabulator draws the rows again, which scrolls to the first
      element.parentElement.scrollTop = 0;
      await answer({ command: "pageStale" });
      drawn();
      assert.strictEqual(asked().length, requests + 1, `${what}: the way back is from memory`);
      assert.deepStrictEqual([table.page, table.size, table.sorters], [3, 100, [{ field: "c1", dir: "desc" }]], what);
      assert.strictEqual(table.rows, shown, what);
      assert.strictEqual(table.lastPage, 7, what);
      assert.strictEqual(element.parentElement.scrollTop, 250, what);
      assert.match(textOf(status), /The file has changed since these rows were read/, what);
      assert.strictEqual(searchInput.value, "ab", what);
      assert.deepStrictEqual({ ...grid.state(), typed: "a" }, before, what);
    }

    // Moved back, the file is the one shown after all
    grid.fileIsShown();
    assert.strictEqual(status.hidden, true);
    table.setPage(4);
    await answer({ rows: 700 });
    assert.strictEqual(table.page, 4);
  });

  test("A search the changed file can't answer stays in the search box, and is made on the refreshed page", async () => {
    const { grid, table, status, asked, answer, searchInput, element, drawn } = askingGrid();
    await answer();
    table.setPage(3);
    await answer();
    const shown = table.rows;
    element.parentElement.scrollTop = 250;
    element.parentElement.dispatch("scroll");
    searchInput.value = "inv";
    grid.search("inv");
    // Typed on, while the answer is on its way
    searchInput.value = "invo";
    await answer({ command: "pageStale" });
    drawn();
    assert.strictEqual(searchInput.value, "invo", "the text isn't taken from under the user's hands");
    assert.deepStrictEqual([table.rows, table.page, element.parentElement.scrollTop], [shown, 3, 250]);
    // This page searches at Enter only, and nobody has asked for the longer text
    assert.deepStrictEqual([grid.state().search, grid.state().typed, grid.state().firstRow], ["", "invo", 200]);

    searchInput.value = "invoice";
    grid.search("invoice");
    await answer({ command: "pageStale" });
    drawn();
    // The new page starts with the search asked for, at its first row
    const { search, typed, firstRow, scroll } = grid.state();
    assert.deepStrictEqual({ search, typed, firstRow, scroll }, { search: "invoice", typed: "invoice", firstRow: 0, scroll: { top: 0, left: 0 } });
    // One that empties the box is a search too
    const cleared = askingGrid({ view: keptView({ search: "a", typed: "a" }) });
    await cleared.answer({ rows: 50 });
    cleared.searchInput.value = "";
    cleared.grid.search("");
    await cleared.answer({ command: "pageStale" });
    assert.strictEqual(cleared.grid.state().search, "");

    // Moved back, the file is the one shown after all: the search is made now
    const requests = asked().length;
    grid.fileIsShown();
    assert.strictEqual(status.hidden, true);
    assert.strictEqual(asked().length, requests + 1);
    assert.deepStrictEqual([asked().at(-1).search, asked().at(-1).offset], ["invoice", 0]);
    // Once it is answered, the same text typed later is only text until Enter is pressed
    await answer();
    searchInput.value = "";
    grid.search("");
    await answer();
    searchInput.value = "invoice";
    assert.deepStrictEqual([grid.state().search, grid.state().typed], ["", "invoice"]);
  });

  test("A page that searches as the user types is refreshed with what was typed just now", async () => {
    const { grid, table, answer, searchInput } = askingGrid({ searchAsYouType: true });
    await answer();
    table.setPage(3);
    await answer();
    assert.deepStrictEqual([grid.state().search, grid.state().firstRow], ["", 200]);
    // Refresh is clicked before the pause in typing that starts the search
    searchInput.value = "abc";
    assert.deepStrictEqual([grid.state().search, grid.state().typed, grid.state().firstRow], ["abc", "abc", 0]);
  });

  test("A page that was cancelled or failed is where the grid is, for a refresh and for a new page size", async () => {
    for (const command of ["pageCancelled", "pageFailed"]) {
      const { grid, table, asked, answer, element } = askingGrid({ totalRows: 100_000 });
      await answer();
      element.parentElement.scrollTop = 250;
      element.parentElement.dispatch("scroll");
      table.setPage(50);
      await answer({ command, html: "" });
      const { firstRow, scroll } = grid.state();
      assert.deepStrictEqual([firstRow, scroll], [4900, { top: 0, left: 0 }], command);
      grid.handleMessage({ command: "pageSize", size: 50, sizes: [25, 50, 100] });
      assert.deepStrictEqual([asked().at(-1).offset, asked().at(-1).limit], [4900, 50], command);
      await answer();
      assert.strictEqual(grid.state().firstRow, 4900, command);
      // Once the file has changed too, the grid goes back to rows it has
      table.setPage(3);
      await answer({ command, html: "" });
      grid.retry();
      await answer({ command: "pageStale" });
      assert.deepStrictEqual([table.page, grid.state().firstRow], [99, 4900], command);
    }
  });

  test("A refreshed page's scroll is for the rows it was kept for, not for others asked for before they came", async () => {
    const view = () => keptView({ firstRow: 100, scroll: { top: 400, left: 30 } });
    for (const [what, act] of [
      ["another page", ({ table }) => table.setPage(3)],
      ["another page size", ({ table }) => table.setPageSize(25)],
      ["a search", ({ grid }) => grid.search("a")],
      ["a sort", ({ table }) => table.setSort("c1", "asc")],
    ]) {
      const page = askingGrid({ view: view() });
      act(page);
      await page.answer();
      page.drawn();
      assert.deepStrictEqual([page.element.parentElement.scrollTop, page.holder.scrollLeft], [0, 0], what);
    }
    // The same page asked for again is still that page
    const again = askingGrid({ view: view() });
    await again.answer({ command: "pageCancelled" });
    again.grid.retry();
    await again.answer();
    again.drawn();
    assert.strictEqual(again.element.parentElement.scrollTop, 400);
  });

  test("A file that changed before the first page was read says so, and is read once it is the one shown", async () => {
    const view = keptView({ firstRow: 200, search: "a", typed: "a" });
    const { grid, table, status, asked, answer } = askingGrid({ view });
    await answer({ command: "pageStale" });
    assert.deepStrictEqual(table.rows, []);
    assert.match(textOf(status), /The file has changed since this page was made/);
    // The page made next starts from the view this one never got to show
    assert.deepStrictEqual([grid.state().firstRow, grid.state().search], [200, "a"]);
    grid.fileIsShown();
    assert.strictEqual(status.hidden, true);
    assert.deepStrictEqual(asked().map(({ offset, search }) => [offset, search]), [[200, "a"], [200, "a"]]);
    // A status about something else isn't its to clear
    await answer({ rows: 900 });
    table.setPage(4);
    await answer({ command: "pageCancelled" });
    grid.fileIsShown();
    assert.match(textOf(status), /Cancelled/);
  });

  test("A new page size reaches the grid, which keeps its first row in view", async () => {
    const { grid, table, asked, answer } = askingGrid();
    await answer();
    table.setPage(4);
    await answer();
    assert.strictEqual(grid.handleMessage({ command: "pageSize", size: 40, sizes: [25, 40, 50, 100] }), true);
    // Row 301 is on page 8 of 40 rows each
    assert.strictEqual(asked().length, 3);
    assert.deepStrictEqual([asked()[2].offset, asked()[2].limit], [280, 40]);
    await answer();
    assert.deepStrictEqual([table.page, table.size], [8, 40]);
    assert.deepStrictEqual(table.options.paginationSizeSelector, [25, 40, 50, 100]);
    assert.strictEqual(grid.state().pageSize, null, "the setting's own isn't the user's pick");
    // The same again, as when the tab is shown, asks for nothing
    grid.handleMessage({ command: "pageSize", size: 40, sizes: [25, 40, 50, 100] });
    assert.strictEqual(asked().length, 3);
  });

  test("A page size the user picked below the grid stays, whatever the setting becomes", async () => {
    const { grid, table, asked, answer } = askingGrid();
    await answer();
    table.setPageSize(25);
    await answer();
    grid.handleMessage({ command: "pageSize", size: 50, sizes: [25, 50, 100] });
    assert.strictEqual(asked().length, 2);
    assert.strictEqual(table.size, 25);
    assert.strictEqual(grid.state().pageSize, 25);
    // So does one that was picked before the page was refreshed
    const refreshed = askingGrid({ pageSize: 50, view: keptView({ pageSize: 25 }) });
    await refreshed.answer();
    refreshed.grid.handleMessage({ command: "pageSize", size: 100, sizes: [25, 50, 100] });
    assert.strictEqual(refreshed.table.size, 25);
  });

  test("A page size that couldn't take effect, as the file had changed, isn't taken for one the user picked", async () => {
    const { grid, table, answer } = askingGrid();
    await answer();
    grid.handleMessage({ command: "pageSize", size: 40, sizes: [25, 40, 50, 100] });
    await answer({ command: "pageStale" });
    // The rows shown are 100 a page still, but the page made next has the setting's 40
    assert.strictEqual(table.size, 100);
    assert.strictEqual(grid.state().pageSize, null);
    // Nor by another page of 100, once the file is the one shown after all
    table.setPage(2);
    await answer();
    assert.strictEqual(grid.state().pageSize, null);
    // And another value of the setting is taken too
    grid.handleMessage({ command: "pageSize", size: 50, sizes: [25, 50, 100] });
    await answer();
    assert.strictEqual(table.size, 50);
    assert.strictEqual(grid.state().pageSize, null);
  });

  test("The grid's state names its fields, and is the view it waits for while it waits", async () => {
    const { grid, table, answer, searchInput } = askingGrid();
    await answer();
    assert.deepStrictEqual(grid.state(), {
      firstRow: 0,
      pageSize: null,
      search: "",
      typed: "",
      sort: null,
      order: ["Id", "Name", "Sales [2026]"],
      scroll: { top: 0, left: 0 },
    });
    table.columns = ["c2", "c0", "c1"];
    table.setSort("c2", "desc");
    await answer();
    searchInput.value = "a";
    grid.search("a");
    const { search, sort, order } = grid.state();
    assert.deepStrictEqual([search, sort, order], ["a", { field: "Sales [2026]", descending: true }, ["Sales [2026]", "Id", "Name"]]);
  });

  test("The sort a page asks for is the first of Tabulator's, by its field's place", () => {
    assert.deepStrictEqual(sortOf([{ field: "c12", dir: "desc" }]), { fieldIndex: 12, descending: true });
    assert.deepStrictEqual(sortOf([{ field: "c0", dir: "asc" }, { field: "c1", dir: "desc" }]), {
      fieldIndex: 0,
      descending: false,
    });
    assert.strictEqual(sortOf([]), null);
    assert.strictEqual(sortOf(undefined), null);
    assert.strictEqual(sortOf([{ field: "Name", dir: "asc" }]), null);
  });

  test("A null cell's text is nothing, so copying it copies nothing", () => {
    assert.strictEqual(cellText(null), "");
    assert.strictEqual(cellText(undefined), "");
    assert.strictEqual(cellText(0), "0");
    assert.strictEqual(cellText(false), "false");
  });
});
