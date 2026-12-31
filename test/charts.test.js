const assert = require("assert");
const path = require("path");
const vscode = require("vscode");
const { fakePage } = require("./fakePage");
const { recordingWebview } = require("./fakes");
const themes = require("./themes");

let getHtmlForWebview;
let getVisualAnalysisHtml;
let profileFields;

const root = path.join(__dirname, "..");

const DARK = themes["Dark Modern"];

// Numbers, and text of which some rows have no value: a field of each kind of chart
const ROWS = Array.from({ length: 60 }, (_, i) => ({ Amount: i * 1.5, Name: i % 6 === 0 ? null : `name ${i % 6}` }));

/**
 * The QVD editor's page, loaded in a theme
 * @param {Object<string, string>} theme - The theme's variables
 * @returns {object} The page, as fakePage() makes it
 */
function editorPage(theme) {
  const metadata = { fields: [{ name: "Amount", length: 600 }, { name: "Name", length: 200 }], offset: 0, length: 150, lineage: [] };
  const context = { extensionPath: root, extensionUri: vscode.Uri.file(root) };
  const html = getHtmlForWebview({ metadata, columns: ["Amount", "Name"], totalRows: 60, fileSize: 1000 }, recordingWebview(), context);
  const page = fakePage(theme);
  page.load(html);
  page.dispatch("DOMContentLoaded");
  return page;
}

/**
 * The visual-analysis panel's page for a field, loaded in a theme
 * @param {Object<string, string>} theme - The theme's variables
 * @param {number} [field] - Which of the profiled fields
 * @returns {object} The page
 */
function panelPage(theme, field = 0) {
  const page = fakePage(theme);
  page.load(getVisualAnalysisHtml(root, profiled().fields[field], "plain.qvd"));
  return page;
}

/**
 * Both kinds of field, profiled as the extension does it
 * @returns {{fields: Array<object>}} The results
 */
function profiled() {
  return profileFields(ROWS, ["Amount", "Name"]);
}

/**
 * Show profiling results on the editor's page, as a run does
 * @param {object} page - The page
 */
function showResults(page) {
  // The buttons of the cards before go with their cards
  for (const id of [...page.elements.keys()].filter((id) => id.startsWith("btn-"))) {
    page.elements.delete(id);
  }
  page.dispatch("message", { data: { command: "profilingResults", results: profiled() } });
  assert.match(page.byId("profiling-status").textContent, /^✅ Profiling complete/);
}

suite("Charts Test Suite", () => {
  suiteSetup(async () => {
    ({ getHtmlForWebview } = await import("../src/webview/templates/mainTemplate.mjs"));
    ({ getVisualAnalysisHtml } = await import("../src/webview/templates/visualAnalysisTemplate.mjs"));
    ({ profileFields } = await import("../src/qvdProfiler.mjs"));
  });

  test("Clear Results and a new run leave no chart or table of the runs before", () => {
    const page = editorPage(DARK);
    const [structure] = page.charts();
    const tables = page.liveTables();
    const other = (list, known) => list.filter((one) => !known.includes(one));
    for (let run = 0; run < 3; run++) {
      showResults(page);
      assert.strictEqual(page.charts().length, 3, `run ${run}: the structure's, and one for each field`);
      assert.strictEqual(other(page.liveTables(), tables).length, 2);
      // To and fro between the chart types
      for (const button of ["btn-frequency-0", "btn-histogram-0", "btn-frequency-0"]) {
        page.click(page.byId(button));
        assert.strictEqual(page.charts().length, 3);
        assert.strictEqual(other(page.liveTables(), tables).length, 2);
      }
    }
    page.click(page.byId("clear-profiling-btn"));
    assert.deepStrictEqual(page.charts().map(({ id }) => id), [structure.id]);
    assert.deepStrictEqual(page.liveTables(), tables);

    const panel = panelPage(DARK);
    for (const button of ["btn-frequency", "btn-histogram"]) {
      panel.click(panel.byId(button));
      assert.deepStrictEqual([panel.charts().length, panel.liveTables().length], [1, 1]);
    }
  });

  test("Making the page writes nothing about the file's structure to the log", () => {
    // The extension host's console ignores a method that is just assigned
    const log = Object.getOwnPropertyDescriptor(console, "log");
    const lines = [];
    Object.defineProperty(console, "log", { configurable: true, value: (...line) => lines.push(line) });
    try {
      console.log("heard");
      editorPage(DARK);
    } finally {
      Object.defineProperty(console, "log", log);
    }
    assert.deepStrictEqual(lines, [["heard"]]);
  });
});
