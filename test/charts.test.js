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
const LIGHT = themes["Light Modern"];

// Numbers, and text of which some rows have no value: a field of each kind of chart
const ROWS = Array.from({ length: 60 }, (_, i) => ({ Amount: i * 1.5, Name: i % 6 === 0 ? null : `name ${i % 6}` }));

/**
 * The contrast of two opaque colours, as WCAG 2 defines it
 * @param {number[]} one - Red, green and blue, from 0 to 255
 * @param {number[]} other - The other colour's
 * @returns {number} From 1 to 21
 */
function contrast(one, other) {
  const [high, low] = [one, other]
    .map((rgb) => {
      const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    })
    .sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

/**
 * A colour's red, green and blue, and how opaque it is
 * @param {string} color - The colour, as #rrggbb, rgb() or rgba()
 * @returns {number[]} The four, the last from 0 to 1
 */
function parts(color) {
  if (color.startsWith("#")) {
    return [...[1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)), 1];
  }
  const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
  return [r, g, b, a];
}

/**
 * How well a colour stands out from the opaque one behind it
 * @param {string} color - The colour
 * @param {string} behind - What it is drawn on
 * @returns {number} The contrast
 */
function standsOut(color, behind) {
  const [r, g, b, a] = parts(color);
  const back = parts(behind).slice(0, 3);
  return contrast(
    [r, g, b].map((v, i) => v * a + back[i] * (1 - a)),
    back
  );
}

/**
 * The QVD editor's page, as HTML
 * @returns {string} The page
 */
function editorHtml() {
  const metadata = { fields: [{ name: "Amount", length: 600 }, { name: "Name", length: 200 }], offset: 0, length: 150, lineage: [] };
  const context = { extensionPath: root, extensionUri: vscode.Uri.file(root) };
  return getHtmlForWebview({ metadata, columns: ["Amount", "Name"], totalRows: 60, fileSize: 1000 }, recordingWebview(), context);
}

/**
 * The QVD editor's page, loaded in a theme
 * @param {Object<string, string>} theme - The theme's variables
 * @param {string} [kind] - The theme's kind, as VS Code tells it
 * @returns {object} The page, as fakePage() makes it, with the squares of its structure table
 */
function editorPage(theme, kind) {
  const page = fakePage(theme, kind);
  page.squares = ["header", "symbolTables", "indexTable"].map((color) => ({ dataset: { color }, style: {} }));
  page.queries.set(".color-indicator", page.squares);
  page.load(editorHtml());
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

/**
 * Draw a chart anew, and say what is drawn, and in which colours
 * @param {object} chart - The chart
 * @returns {Array<{what: string, color: string, text: string|undefined}>} What is drawn, in order
 */
function drawing(chart) {
  chart.ctx.drawn.length = 0;
  chart.draw();
  return JSON.parse(JSON.stringify(chart.ctx.drawn));
}

/**
 * Open a chart's tooltip, as when the pointer is on a bar
 * @param {object} chart - The chart
 * @param {number} index - Which bar
 */
function pointAt(chart, index) {
  chart.tooltip.setActiveElements([{ datasetIndex: 0, index }], { x: 50, y: 50 });
  chart.render();
}

/**
 * Check that a chart can be read: its text and bars, and those of its tooltip
 * @param {object} chart - The chart
 * @param {string} background - What the chart is drawn on
 * @param {string} where - The chart and the theme, for a message
 */
function assertReadable(chart, background, where) {
  const plain = drawing(chart);
  const texts = plain.filter(({ what }) => what === "text");
  assert.ok(texts.length > 3, `${where} has text`);
  for (const { color, text } of texts) {
    assert.ok(standsOut(color, background) >= 4.5, `${where}: "${text}" in ${color} on ${background}`);
  }
  // Lines are drawn fainter than text, but each can be seen
  for (const { color } of plain.filter(({ what }) => what === "line")) {
    assert.ok(standsOut(color, background) > 1.2, `${where}: a line in ${color} on ${background}`);
  }
  const bars = chart.data.datasets.flatMap((dataset, i) =>
    dataset.data.map((_, index) => chart.getDatasetMeta(i).data[index].options.backgroundColor)
  );
  for (const color of bars) {
    assert.ok(plain.some((drawn) => drawn.what === "fill" && drawn.color === color), `${where}: ${color} is drawn`);
    assert.ok(standsOut(color, background) >= 3, `${where}: a bar in ${color} on ${background}`);
  }

  // The tooltip is drawn last: first its box, then what is in it
  pointAt(chart, 0);
  const tooltip = drawing(chart).slice(plain.length);
  const [box, ...inside] = tooltip;
  assert.strictEqual(box.what, "fill", `${where}: the tooltip's box`);
  assert.strictEqual(parts(box.color)[3], 1, `${where}: nothing shows through the tooltip's ${box.color}`);
  const said = inside.filter(({ what }) => what === "text");
  assert.ok(said.length >= 2, `${where}: the tooltip has text`);
  for (const { color, text } of said) {
    assert.ok(standsOut(color, box.color) >= 4.5, `${where}: "${text}" in ${color} on the tooltip's ${box.color}`);
  }
}

suite("Charts Test Suite", () => {
  suiteSetup(async () => {
    ({ getHtmlForWebview } = await import("../src/webview/templates/mainTemplate.mjs"));
    ({ getVisualAnalysisHtml } = await import("../src/webview/templates/visualAnalysisTemplate.mjs"));
    ({ profileFields } = await import("../src/qvdProfiler.mjs"));
  });

  for (const [name, theme] of Object.entries(themes)) {
    test(`Every chart and its tooltip can be read in ${name}`, () => {
      const background = theme["editor-background"];
      const page = editorPage(theme);
      showResults(page);
      const [structure, histogram, frequency] = page.charts();
      assertReadable(structure, background, "structure");
      assertReadable(histogram, background, "histogram");
      assertReadable(frequency, background, "frequency");
      page.squares.forEach((square, i) => {
        assert.strictEqual(square.style.backgroundColor, structure.getDatasetMeta(i).data[0].options.backgroundColor);
      });
      assertReadable(panelPage(theme, 1).charts()[0], background, "the panel's");
    });
  }

  test("After a change of theme, the charts are as on a page opened in it, open tooltips and hidden charts too", () => {
    const show = (theme) => {
      const page = editorPage(theme);
      showResults(page);
      page.click(page.byId("btn-frequency-0"));
      return page;
    };
    for (const [from, to] of [
      [DARK, LIGHT],
      [LIGHT, DARK],
      [themes["Default High Contrast"], themes["Default High Contrast Light"]],
      [LIGHT, themes["Quiet Light, 1.107.0"]],
    ]) {
      const page = show(from);
      const other = show(to);
      const charts = page.charts();
      // The structure chart is in a tab that isn't showing, which has no size
      charts[0].resize(0, 0);
      charts.slice(1).forEach((chart) => pointAt(chart, 1));
      other.charts().slice(1).forEach((chart) => pointAt(chart, 1));
      charts.forEach((chart) => (chart.ctx.drawn.length = 0));

      page.setTheme(to);
      assert.ok(charts.slice(1).every((chart) => chart.ctx.drawn.length > 0), "they are drawn again at once");
      charts[0].resize(600, 300);
      charts.forEach((chart, i) => {
        assert.deepStrictEqual(drawing(chart), drawing(other.charts()[i]), `chart ${i}`);
      });
      assert.deepStrictEqual(page.squares, other.squares);

      const panel = panelPage(from);
      panel.setTheme(to);
      assert.deepStrictEqual(drawing(panel.charts()[0]), drawing(panelPage(to).charts()[0]), "the panel's");
    }
  });

  test("A change of theme makes no chart or table anew, and keeps what the user has hidden", () => {
    const page = editorPage(DARK);
    showResults(page);
    page.click(page.byId("btn-frequency-0"));
    const charts = page.charts();
    const tables = page.liveTables();
    // A part of the file switched off in the structure chart's legend
    charts[0].setDatasetVisibility(1, false);
    charts[0].update();

    page.setTheme(LIGHT);
    assert.deepStrictEqual(page.charts().map(({ id }) => id), charts.map(({ id }) => id));
    assert.deepStrictEqual(page.liveTables(), tables);
    assert.strictEqual(charts[0].isDatasetVisible(1), false);
    assert.match(charts[1].options.plugins.title.text, /Values by Frequency/);

    // What isn't a colour is written to the same place, and draws nothing
    charts.forEach((chart) => (chart.ctx.drawn.length = 0));
    page.setTheme({ ...LIGHT, "font-size": "15px" });
    assert.deepStrictEqual(charts.map((chart) => chart.ctx.drawn.length), [0, 0, 0]);
  });

  test("A theme without a colour, or with one that can't be seen, still has charts that can be read", () => {
    const without = (...names) => Object.fromEntries(Object.entries(DARK).filter(([name]) => !names.includes(name)));
    const cases = {
      "no chart colours": without("charts-foreground", "charts-lines", "charts-blue", "charts-green"),
      "no tooltip colours": without("editorHoverWidget-background", "editorHoverWidget-foreground", "editorHoverWidget-border"),
      "transparent colours": { ...LIGHT, "charts-blue": "rgba(0, 0, 0, 0)", "charts-green": "rgba(56, 138, 52, 0.3)", "charts-lines": "rgba(0, 0, 0, 0)" },
      "chart text as faint as lines": { ...LIGHT, "charts-foreground": "#cccccc" },
      "a tooltip that can't be read": { ...DARK, "editorHoverWidget-foreground": "#333333" },
      // White on black, were it opaque, but a grey on this theme's white
      "a tooltip that is seen through": { ...LIGHT, "editorHoverWidget-background": "rgba(0, 0, 0, 0.5)", "editorHoverWidget-foreground": "#ffffff" },
      // Where neither black nor white is far away
      "a grey background": { ...DARK, "editor-background": "#3f3f3f", foreground: "#dcdccc", "charts-foreground": "#dcdccc" },
    };
    for (const [name, theme] of Object.entries(cases)) {
      const page = editorPage(theme);
      showResults(page);
      page.charts().forEach((chart, i) => assertReadable(chart, theme["editor-background"], `${name}, chart ${i}`));
    }
    // A page with no variables at all: black on white, as a browser has it
    const bare = editorPage({});
    showResults(bare);
    bare.charts().forEach((chart, i) => assertReadable(chart, "#ffffff", `no variables, chart ${i}`));
  });

  test("Charts on an editor background that is seen through can be read on what is behind it: dark in a dark theme, light in a light one", () => {
    const dark = themes["Default High Contrast"];
    const light = themes["Default High Contrast Light"];
    const unreadable = { "editorHoverWidget-background": "#777777", "editorHoverWidget-foreground": "#777777" };
    for (const [theme, kind, background, seen] of [
      [DARK, "vscode-dark", "rgba(0, 0, 0, 0)", "#1f1f1f"],
      [LIGHT, "vscode-light", "rgba(0, 0, 0, 0)", "#ffffff"],
      [dark, "vscode-high-contrast", "rgba(0, 0, 0, 0)", "#000000"],
      [light, "vscode-high-contrast-light", "rgba(0, 0, 0, 0)", "#ffffff"],
      // Black, but hardly there, and white likewise
      [LIGHT, "vscode-light", "rgba(0, 0, 0, 0.1)", "#e6e6e6"],
      [DARK, "vscode-dark", "rgba(255, 255, 255, 0.1)", "#1a1a1a"],
      // The tooltip is then on the editor's background, and nothing shows through it either
      [{ ...DARK, ...unreadable }, "vscode-dark", "rgba(30, 30, 30, 0.5)", "#0f0f0f"],
      [{ ...LIGHT, ...unreadable }, "vscode-light", "rgba(255, 255, 255, 0.5)", "#ffffff"],
    ]) {
      const page = editorPage({ ...theme, "editor-background": background }, kind);
      showResults(page);
      page.charts().forEach((chart, i) => assertReadable(chart, seen, `${background} in ${kind}, chart ${i}`));
    }
  });

  test("On a background that no bar stands out from, each bar has the colour that does so best", () => {
    const background = "#989898";
    for (const theme of [DARK, LIGHT]) {
      const page = editorPage({ ...theme, "editor-background": background });
      showResults(page);
      const [, histogram, frequency] = page.charts();
      const bar = (chart, index) => standsOut(chart.getDatasetMeta(0).data[index].options.backgroundColor, background);
      const isNoValue = profiled().fields[1].distributions.map(({ nullOrEmpty }) => Boolean(nullOrEmpty));
      const best = (...colors) => Math.max(...colors.map((color) => standsOut(color, background)));
      assert.ok(bar(histogram, 0) >= best(theme["charts-green"]), "the histogram's");
      assert.ok(bar(frequency, isNoValue.indexOf(false)) >= best(theme["charts-blue"]), "the frequency chart's");
      assert.strictEqual(bar(frequency, isNoValue.indexOf(true)), best("#808080", "#a6a6a6", "#595959"), "a row's with no value");
    }
  });

  test("Rows with no value keep a colour of their own, in a theme whose blue is a grey too", () => {
    for (const blue of [DARK["charts-blue"], "#808080", "#8a8f94", "#c8c8c8"]) {
      const page = editorPage({ ...DARK, "charts-blue": blue });
      showResults(page);
      const chart = page.charts()[2];
      const colors = chart.getDatasetMeta(0).data.map((bar) => bar.options.backgroundColor);
      const isNoValue = profiled().fields[1].distributions.map(({ nullOrEmpty }) => Boolean(nullOrEmpty));
      assert.strictEqual(isNoValue.filter(Boolean).length, 1);
      const grey = colors[isNoValue.indexOf(true)];
      const [r, g, b] = parts(grey);
      assert.ok(r === g && g === b, `${grey} is a grey`);
      colors.forEach((color, i) => {
        if (!isNoValue[i]) {
          const [red, , blueish] = parts(color);
          assert.ok(blueish - red > 60, `${color} is a blue, where the theme's is ${blue}`);
        }
      });
    }
  });

  test("The names of the page's tabs can be read in a high-contrast theme, which has no colour for a tab that isn't active", () => {
    const html = editorHtml();
    // A colour of the page's CSS, as the browser works it out: a variable of the theme's, or what follows it
    const inTheme = (theme, value) => {
      const [, name, otherwise] = /^var\(--vscode-([\w-]+)(?:,\s*(.+))?\)$/.exec(value) ?? [];
      return name ? theme[name] ?? inTheme(theme, otherwise) : value;
    };
    const [, inactive] = /--tab-inactive-color: (.+);/.exec(html);
    for (const name of ["Default High Contrast", "Default High Contrast Light"]) {
      const theme = themes[name];
      const background = inTheme(theme, inactive);
      assert.ok(standsOut(theme.foreground, background) >= 7, `${name}: ${theme.foreground} on ${background}`);
    }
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
