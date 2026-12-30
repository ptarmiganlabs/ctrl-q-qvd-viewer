const assert = require("assert");
const { createFileNotice, whatToKeep, putBack } = require("../src/webview/client/fileState.js");

/**
 * An element, as much of one as the notice uses
 * @returns {object} The element
 */
function fakeElement() {
  const listeners = [];
  return {
    children: [],
    hidden: true,
    disabled: false,
    textContent: "",
    replaceChildren() {
      this.children = [];
    },
    append(...children) {
      this.children.push(...children);
    },
    addEventListener(_type, listener) {
      listeners.push(listener);
    },
    // As in a browser, a button that is disabled hears no click
    click() {
      if (!this.disabled) {
        listeners.forEach((listener) => listener({}));
      }
    },
  };
}

/**
 * A page's notice, with what it posts and says
 * @param {object} [options] - What else createFileNotice() is given
 * @returns {object} The notice, and what a test sets and reads
 */
function makeNotice(options) {
  const page = {
    element: fakeElement(),
    button: fakeElement(),
    posted: [],
    deferred: [],
    results: false,
    shown: 0,
    text: () => (page.element.hidden ? null : page.element.children[0].textContent),
    /** The notice's own button, if it has one */
    action: () => page.element.children[1],
    is: (state, text) => page.notice.handleMessage({ command: "fileState", state, text }),
  };
  page.notice = createFileNotice({
    element: page.element,
    button: page.button,
    vscode: { postMessage: (message) => page.posted.push(message) },
    keep: () => ({ tab: "schema" }),
    hasResults: () => page.results,
    onShown: () => page.shown++,
    defer: (fn) => page.deferred.push(fn),
    ...options,
  });
  return page;
}

suite("File State Test Suite", () => {
  let savedDocument;

  suiteSetup(() => {
    savedDocument = globalThis.document;
    globalThis.document = { createElement: fakeElement };
  });

  suiteTeardown(() => {
    globalThis.document = savedDocument;
  });

  test("A changed file is a notice with a Refresh button, and nothing is shown until it is clicked", () => {
    const page = makeNotice();
    assert.strictEqual(page.text(), null);
    assert.strictEqual(page.is("changed"), true);
    assert.match(page.text(), /^This file has changed on disk\. The page shows it as it was before\. Other rows, searches and sorts need a refresh\.$/);
    // However often the file changes
    page.is("writing");
    page.is("changed");
    assert.deepStrictEqual(page.posted, []);
    page.action().click();
    assert.deepStrictEqual(page.posted, [{ command: "showFile", keep: { tab: "schema" } }]);
    // It is on its way: neither button sends another
    assert.deepStrictEqual([page.button.disabled, page.action().disabled], [true, true]);
    page.action().click();
    page.button.click();
    assert.strictEqual(page.posted.length, 1);
  });

  test("The notice says that refreshing clears profiling results, as soon as there are any", () => {
    const page = makeNotice();
    page.is("changed");
    assert.doesNotMatch(page.text(), /profiling/);
    page.results = true;
    page.notice.update();
    assert.match(page.text(), /Refreshing clears the profiling results/);
    page.results = false;
    page.notice.update();
    assert.doesNotMatch(page.text(), /profiling/);
  });

  test("Each state has words of its own, and the file as it was takes the notice away", () => {
    const page = makeNotice();
    page.is("writing");
    assert.match(page.text(), /is being written/);
    assert.strictEqual(page.action(), undefined, "nothing to do but wait");
    page.is("incomplete");
    assert.match(page.text(), /isn't complete, or can't be opened.*Refresh looks at it again/);
    page.is("gone");
    assert.match(page.text(), /isn't there any more.*Refresh looks for it again/);
    page.action().click();
    assert.deepStrictEqual(page.posted, [{ command: "refresh" }]);
    // Asked for, it is answered; and the grid hears that its file is back
    page.is("same");
    assert.match(page.text(), /hasn't changed/);
    assert.strictEqual(page.shown, 1);
    page.is("gone");
    page.is("same");
    assert.strictEqual(page.text(), null, "not asked for, it is quiet");
    assert.strictEqual(page.shown, 2);
  });

  test("A version that isn't on disk is told of in words of its own, with why it can't be shown", () => {
    const page = makeNotice({ isVersion: true });
    assert.strictEqual(page.button.title, "Show this version as it is now");
    const said = ["changed", "writing", "gone", "incomplete"].map((state) => {
      page.is(state);
      return page.text();
    });
    assert.match(said[0], /has changed, such as after a commit.*searches, exports and profiling use that one too/);
    said.forEach((text) => assert.doesNotMatch(text, /disk|before|need a refresh/));
    page.results = true;
    page.is("changed");
    assert.match(page.text(), /Refreshing clears the profiling results/);

    // Asked for, it couldn't be shown: the page stays, and says why
    page.action().click();
    page.is("incomplete", "Git has only a pointer.");
    assert.match(page.text(), /the new one can't be shown\. .* Git has only a pointer\.$/);
    assert.strictEqual(page.button.disabled, false);
    // A reason isn't kept for the next one
    page.is("incomplete");
    assert.doesNotMatch(page.text(), /pointer/);
    page.action().click();
    page.is("same");
    assert.strictEqual(page.text(), "This version hasn't changed since it was read.");
  });

  test("Refresh looks first, says when nothing has changed, and shows what has", () => {
    const page = makeNotice();
    page.button.click();
    assert.deepStrictEqual(page.posted, [{ command: "refresh" }]);
    assert.strictEqual(page.button.disabled, true);
    page.is("same");
    assert.match(page.text(), /^This file hasn't changed since it was read\.$/);
    assert.strictEqual(page.button.disabled, false);
    // It goes by itself, unless something else has been said since
    page.deferred.shift()();
    assert.strictEqual(page.text(), null);

    page.button.click();
    page.is("same");
    page.is("writing");
    page.deferred.shift()();
    assert.match(page.text(), /being written/);

    // Asked for, the new file needs no second click
    const asked = makeNotice();
    asked.button.click();
    asked.is("changed");
    assert.deepStrictEqual(asked.posted.map(({ command }) => command), ["refresh", "showFile"]);
    // One still being written does, once it is whole
    const early = makeNotice();
    early.button.click();
    early.is("writing");
    early.is("changed");
    assert.deepStrictEqual(early.posted.map(({ command }) => command), ["refresh"]);
  });

  test("An answer stays when the page is told once more that the file is the one shown", () => {
    const page = makeNotice();
    page.button.click();
    page.is("same");
    page.is("same");
    assert.match(page.text(), /hasn't changed/);
    assert.strictEqual(page.button.disabled, false);
  });

  test("The Refresh command does what the button does", () => {
    const page = makeNotice();
    assert.strictEqual(page.notice.handleMessage({ command: "refreshAsked" }), true);
    page.is("changed");
    assert.deepStrictEqual(page.posted.map(({ command }) => command), ["refresh", "showFile"]);
    assert.strictEqual(page.notice.handleMessage({ command: "jobState" }), false);
    assert.strictEqual(page.notice.handleMessage(undefined), false);
  });

  test("While profiling runs, Refresh waits, whichever way it is asked for", () => {
    const page = makeNotice();
    page.is("changed");
    page.notice.setProfiling(true);
    assert.deepStrictEqual([page.button.disabled, page.action().disabled], [true, true]);
    assert.match(page.button.title, /Wait for profiling to finish/);
    page.notice.handleMessage({ command: "refreshAsked" });
    assert.match(page.text(), /^Profiling is running/);
    page.deferred.shift()();
    assert.match(page.text(), /has changed/);
    assert.deepStrictEqual(page.posted, []);
    page.notice.setProfiling(false);
    page.action().click();
    assert.strictEqual(page.posted.length, 1);

    // Started between the click and its answer
    const between = makeNotice();
    between.button.click();
    between.notice.setProfiling(true);
    between.is("changed");
    assert.deepStrictEqual(between.posted, [{ command: "refresh" }]);
    assert.match(between.text(), /has changed/);
  });

  test("What the user has on the page is kept, and put back on the next one", () => {
    const boxes = {
      "schema-search": { value: "num" },
      "metadata-search": { value: "" },
      // No lineage-search: a file without lineage has no such box
    };
    const ticks = [{ value: "Id", checked: false }, { value: "Name", checked: true }, { value: "Gone", checked: true }];
    globalThis.document = {
      createElement: fakeElement,
      getElementById: (id) => boxes[id] ?? null,
      querySelector: (selector) => (selector === ".tab-button.active" ? { getAttribute: () => "profiling" } : null),
      querySelectorAll: (selector) => (selector.endsWith(":checked") ? ticks.filter((box) => box.checked) : ticks),
    };
    try {
      const kept = whatToKeep({ state: () => ({ firstRow: 200, search: "a" }) });
      assert.deepStrictEqual(kept, {
        firstRow: 200,
        search: "a",
        tab: "profiling",
        ticked: ["Name", "Gone"],
        searches: { schema: "num", metadata: "", lineage: "" },
      });

      boxes["schema-search"].value = "";
      ticks[1].checked = false;
      ticks[2].checked = false;
      const filtered = [];
      let built = null;
      putBack(
        { ...kept, ticked: ["Name"] },
        {
          schema: { table: { on: (event, listener) => (built = [event, listener]) }, filter: (text) => filtered.push(text) },
          metadata: { table: { on: () => assert.fail("nothing to put back") }, filter: () => {} },
          lineage: { table: undefined, filter: () => {} },
        }
      );
      assert.deepStrictEqual(ticks.map((box) => box.checked), [false, true, false]);
      assert.strictEqual(boxes["schema-search"].value, "num");
      // Tabulator filters once it is built
      assert.deepStrictEqual(filtered, []);
      assert.strictEqual(built[0], "tableBuilt");
      built[1]();
      assert.deepStrictEqual(filtered, ["num"]);
      // The first page a file gets has nothing to put back
      putBack(null, {});
    } finally {
      globalThis.document = { createElement: fakeElement };
    }
  });
});

suite("Kept View Test Suite", () => {
  let checkedKeptView;
  const FIELDS = ["Id", "Name", "Amount", "Date"];

  suiteSetup(async () => {
    ({ checkedKeptView } = await import("../src/webview/keptView.mjs"));
  });

  test("What fits the new file is taken, with its fields by their new place", () => {
    const kept = checkedKeptView(
      {
        tab: "profiling",
        firstRow: 300,
        pageSize: 25,
        search: "</script><b>",
        typed: "more",
        sort: { field: "Amount", descending: true },
        order: ["Date", "Id", "Name", "Amount"],
        scroll: { top: 400, left: 20 },
        ticked: ["Name", "Date"],
        searches: { schema: "num", metadata: "x", lineage: "y" },
      },
      FIELDS
    );
    assert.deepStrictEqual(kept, {
      tab: "profiling",
      firstRow: 300,
      pageSize: 25,
      search: "</script><b>",
      typed: "more",
      sort: { fieldIndex: 2, descending: true },
      order: [3, 0, 1, 2],
      scroll: { top: 400, left: 20 },
      ticked: ["Name", "Date"],
      searches: { schema: "num", metadata: "x", lineage: "y" },
    });
  });

  test("Fields that are gone are left out, and new ones go after the field before them in the file", () => {
    const kept = checkedKeptView(
      {
        tab: "data",
        firstRow: 300,
        sort: { field: "Gone", descending: false },
        order: ["Amount", "Gone", "Id"],
        scroll: { top: 400, left: 20 },
        ticked: ["Gone", "Id"],
      },
      FIELDS
    );
    assert.strictEqual(kept.sort, null);
    assert.strictEqual(kept.firstRow, 0, "the rows of a sort that is gone are other rows");
    assert.deepStrictEqual(kept.scroll, { top: 0, left: 20 }, "and how far down they were scrolled goes with them");
    // Name after Id, Date after Amount
    assert.deepStrictEqual(kept.order.map((index) => FIELDS[index]), ["Amount", "Date", "Id", "Name"]);
    assert.deepStrictEqual(kept.ticked, ["Id"]);
    // In the file's own order there is nothing to keep, and a first field that is new goes first
    assert.strictEqual(checkedKeptView({ order: ["Id", "Name", "Amount", "Date"] }, FIELDS).order, null);
    assert.strictEqual(checkedKeptView({ order: ["Name", "Date"] }, FIELDS).order, null);
    assert.strictEqual(checkedKeptView({ order: ["Gone"] }, FIELDS).order, null);
    // A sort that wasn't there loses nothing
    const unsorted = checkedKeptView({ firstRow: 300, sort: null, scroll: { top: 400, left: 0 } }, FIELDS);
    assert.deepStrictEqual([unsorted.firstRow, unsorted.scroll.top], [300, 400]);
  });

  test("What isn't what the page sends is left out, whatever it is", () => {
    const nothing = {
      tab: "data",
      firstRow: 0,
      pageSize: null,
      search: "",
      typed: "",
      sort: null,
      order: null,
      scroll: { top: 0, left: 0 },
      ticked: [],
      searches: { schema: "", metadata: "", lineage: "" },
    };
    for (const keep of [
      {},
      [],
      { tab: "settings", firstRow: -1, pageSize: 0, search: 5, typed: null, sort: "Id", order: "Id", scroll: 5, ticked: "Id", searches: [] },
      { tab: ["data"], firstRow: 1.5, pageSize: 1001, search: ["a"], typed: {}, sort: { field: 0 }, order: [0, null, {}], scroll: { top: "1", left: NaN } },
      { tab: "__proto__", firstRow: "5", pageSize: Infinity, search: "a".repeat(10_001), sort: { field: "__proto__" }, ticked: [0, "toString"] },
      { firstRow: 2 ** 60, pageSize: "25", searches: { schema: 1, metadata: "a".repeat(10_001) } },
    ]) {
      assert.deepStrictEqual(checkedKeptView(keep, FIELDS), nothing, JSON.stringify(keep)?.slice(0, 100));
    }
    for (const keep of [undefined, null, "data", 5]) {
      assert.strictEqual(checkedKeptView(keep, FIELDS), null);
    }
    // Three fields are the most that can be profiled at a time
    assert.strictEqual(checkedKeptView({ ticked: FIELDS }, FIELDS).ticked.length, 3);
    // A field twice in the order is one column
    assert.deepStrictEqual(checkedKeptView({ order: ["Name", "Name", "Id", "Amount", "Date"] }, FIELDS).order, [1, 0, 2, 3]);
  });
});
