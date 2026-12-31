const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { fakePage } = require("./fakePage");
const { recordingWebview } = require("./fakes");

let getHtmlForWebview;
let getVisualAnalysisHtml;

const root = path.join(__dirname, "..");
const clientDir = path.join(root, "src", "webview", "client");
// The webviews' own scripts and styles, which the pages inline
const files = fs.readdirSync(clientDir).filter((name) => /\.(js|css)$/.test(name));

// Each page, by the client file that is its last script
const PAGES = {
  "editorPage.js": () => {
    const metadata = { fields: [{ name: "Amount", noOfSymbols: 2 }], offset: 0, length: 4, lineage: [] };
    const context = { extensionPath: root, extensionUri: vscode.Uri.file(root) };
    return getHtmlForWebview({ metadata, columns: ["Amount"], totalRows: 2, fileSize: 10 }, recordingWebview(), context);
  },
  "analysisPanel.js": () => {
    const values = { totalRows: 2, uniqueValues: 1, nullCount: 0, distributions: [{ value: "a", count: 2, percentage: 100 }] };
    return getVisualAnalysisHtml(root, { fieldName: "Name", ...values }, "plain.qvd");
  },
};

/**
 * The names a client file takes from the scripts around it: its global comments'
 * @param {string} name - The file
 * @returns {Array<string>} The names
 */
function namesTaken(name) {
  const source = fs.readFileSync(path.join(clientDir, name), "utf8");
  return [...source.matchAll(/\/\* global ([^*]*)\*\//g)].flatMap(([, names]) => names.split(",").map((taken) => taken.trim()));
}

suite("Client Files Test Suite", () => {
  suiteSetup(async () => {
    ({ getHtmlForWebview } = await import("../src/webview/templates/mainTemplate.mjs"));
    ({ getVisualAnalysisHtml } = await import("../src/webview/templates/visualAnalysisTemplate.mjs"));
  });

  test("The pages inline each of the webviews' own files as it is, and none can end the element it is in", () => {
    assert.ok(files.includes("html.js") && files.includes("dataGrid.js"), files.join(" "));
    for (const name of files) {
      const source = fs.readFileSync(path.join(clientDir, name), "utf8");
      assert.strictEqual(fs.readFileSync(path.join(root, "dist", "webview", name), "utf8"), source, `${name} is copied as it is`);
      assert.doesNotMatch(source, /<\/(script|style)|<!--/i, name);
    }
  });

  test("The build copies nothing else, but the libraries", () => {
    const copied = fs.readdirSync(path.join(root, "dist", "webview"));
    const libraries = ["chart.umd.js", "tabulator.min.css", "tabulator.min.js"];
    const extra = copied.filter((name) => ![...files, ...libraries].includes(name));
    assert.deepStrictEqual(extra, [], "delete dist and build again if these are left from another branch");
  });

  test("A rule both pages have is in the style sheet they share, before each page's own", () => {
    const rulesOf = (name) => {
      const source = fs.readFileSync(path.join(clientDir, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((rule) => rule[0].replace(/\s+/g, " ").trim());
    };
    const pages = { "editorPage.css": PAGES["editorPage.js"](), "analysisPanel.css": PAGES["analysisPanel.js"]() };
    const [editor, panel] = Object.keys(pages).map(rulesOf);
    assert.ok(editor.length > 50 && panel.length > 5 && rulesOf("shared.css").length > 40, "the rules are found");
    assert.deepStrictEqual(panel.filter((rule) => editor.includes(rule)), []);
    for (const [name, html] of Object.entries(pages)) {
      const placeOf = (file) => html.indexOf(fs.readFileSync(path.join(root, "dist", "webview", file), "utf8"));
      const places = ["tabulator.min.css", "shared.css", name].map(placeOf);
      assert.ok(places[0] >= 0 && places[0] < places[1] && places[1] < places[2], `${name}: ${places}`);
    }
  });

  for (const [last, pageHtml] of Object.entries(PAGES)) {
    // A page's scripts share one scope, and a second function of the same name takes the
    // place of the first, with no error
    test(`No script of ${last}'s page declares a function that one before it has`, () => {
      const page = fakePage();
      let before = {};
      page.load(pageHtml(), () => {
        const now = page.read(
          "Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(globalThis)).filter(([, { value }]) => typeof value === 'function').map(([name, { value }]) => [name, String(value)]))"
        );
        for (const [name, source] of Object.entries(before)) {
          assert.strictEqual(now[name], source, `${name}() is still the first script's`);
        }
        before = now;
      });
      assert.ok(before.createFieldView, "the page's functions are seen");
    });

    test(`${last}'s page has every name that its scripts take from each other`, () => {
      const page = fakePage();
      const html = pageHtml();
      page.load(html);
      const inlined = files.filter((name) => html.includes(`/* ${name} */`));
      assert.ok(inlined.includes(last), inlined.join(" "));
      for (const name of inlined) {
        for (const taken of namesTaken(name)) {
          assert.doesNotThrow(() => page.read(`[${taken}].length`), `${name} takes ${taken}`);
        }
      }
    });
  }

  test("The QVD editor's page hears and asks nothing until its last script, when all of them are there", () => {
    const page = fakePage();
    page.load(PAGES["editorPage.js"](), (left) => {
      if (left > 0) {
        assert.deepStrictEqual([page.listeners.message, page.posted], [undefined, []], `${left} scripts are left`);
      }
    });
    // Profiling's messages are heard from then on, and the state of the jobs asked for
    assert.strictEqual(page.listeners.message.length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted)), [{ command: "jobState" }]);
    page.dispatch("message", { data: { command: "jobState", busy: "profile", text: "Profiling" } });
    assert.strictEqual(page.byId("run-profiling-btn").disabled, true);
    // The grid's messages and the file's once the page is loaded
    page.dispatch("DOMContentLoaded");
    assert.strictEqual(page.listeners.message.length, 2);
  });
});
