/**
 * The colours of the charts, in the QVD editor and the visual-analysis panel alike.
 * Both pages inline this file, after Chart.js and before the scripts that draw: it is
 * copied into dist/webview when the extension is built, see copyWebviewLibsPlugin in
 * esbuild.js.
 *
 * The rest of a page takes its colours from the --vscode-* variables in CSS, and
 * follows the theme by itself. A chart is drawn on a canvas, which knows no CSS: it is
 * given colours, and keeps them until it is drawn again. So the charts' options take
 * each colour as a function, chartTheme.color("text"), which Chart.js calls whenever it
 * updates a chart, and chartTheme.follow() updates the charts when the theme changes.
 */

/* exported chartTheme */

const chartTheme = (() => {
  // What stands out: WCAG's least contrast for text, and for what isn't text
  const TEXT_CONTRAST = 4.5;
  const BAR_CONTRAST = 3;

  // How far apart a colour's red, green and blue are at least, of 255, for it not to be
  // taken for a grey: grey means rows with no value (#250)
  const LEAST_COLOURED = 64;

  /**
   * Bars in our own colours, for a light and for a dark background. The structure
   * chart's three always are: no three of VS Code's chart colours can be told apart in
   * every theme by readers who are colour blind, and these can. The other two are for
   * a theme whose own can't be used.
   */
  const OWN_BARS = [
    { header: "#0e7490", symbolTables: "#7c3aed", indexTable: "#dc2626", histogram: "#388a34", frequency: "#0063d3" },
    { header: "#22d3ee", symbolTables: "#a78bfa", indexTable: "#fb923c", histogram: "#89d185", frequency: "#59a4f9" },
  ];

  // The greys for rows with no value: the first that stands out
  const GREYS = ["#808080", "#a6a6a6", "#595959"];

  // The theme's colours, by what they are for, as read() gives them
  let colors = null;

  // A colour as Chart.js reads it: see its valid, rgb, clone(), alpha() and rgbString()
  const parse = (value) => Chart.helpers.color(value);

  /**
   * A colour with part of its opacity
   * @param {object} color - The colour
   * @param {number} part - The part, from 0 to 1
   * @returns {object} The colour
   */
  function faded(color, part) {
    return color.clone().alpha(color.rgb.a * part);
  }

  /**
   * A colour as it looks on what is behind it
   * @param {object} color - The colour
   * @param {object} behind - What shows through it, if it isn't opaque
   * @returns {object} The colour, opaque
   */
  function over(color, behind) {
    const { a } = color.rgb;
    const [r, g, b] = ["r", "g", "b"].map((part) => Math.round(color.rgb[part] * a + behind.rgb[part] * (1 - a)));
    return parse(`rgb(${r}, ${g}, ${b})`);
  }

  /**
   * A colour's relative luminance, as WCAG defines it, on what is behind it
   * @param {object} color - The colour
   * @param {object} behind - What shows through it, if it isn't opaque
   * @returns {number} From 0, black, to 1, white
   */
  function luminance(color, behind) {
    const seen = over(color, behind).rgb;
    const [r, g, b] = ["r", "g", "b"].map((part) => {
      const value = seen[part] / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /**
   * The contrast of a colour to its background, as WCAG defines it
   * @param {object} color - The colour
   * @param {object} background - The background
   * @returns {number} From 1, the same, to 21, black on white
   */
  function contrast(color, background) {
    const [darker, lighter] = [luminance(color, background), luminance(background, background)].sort((a, b) => a - b);
    return (lighter + 0.05) / (darker + 0.05);
  }

  /**
   * Whether a colour could be taken for the grey of the rows with no value
   * @param {object} color - The colour
   * @returns {boolean} Whether it could
   */
  function isGrey(color) {
    const { r, g, b } = color.rgb;
    return Math.max(r, g, b) - Math.min(r, g, b) < LEAST_COLOURED;
  }

  /**
   * The first colour that is there and stands out from its background, or else the one
   * that does so best, as none may on a background halfway from black to white
   * @param {number} least - The contrast that stands out
   * @param {object} background - The background
   * @param {Array<object|null>} candidates - The colours, the best first; at least one isn't null
   * @returns {object} The colour
   */
  function standingOut(least, background, candidates) {
    const there = candidates.filter(Boolean);
    return (
      there.find((color) => contrast(color, background) >= least) ??
      there.reduce((best, color) => (contrast(color, background) > contrast(best, background) ? color : best))
    );
  }

  /**
   * Read the theme's colours for the charts from the page, whose variables VS Code sets
   * @returns {Object<string, string>} Each colour, by what it is for
   */
  function read() {
    const style = getComputedStyle(document.body);
    // A colour of the theme, or null if it has none, or one that can't be seen at all
    const ofTheme = (name) => {
      const color = parse(style.getPropertyValue(`--vscode-${name}`).trim());
      return color.valid && color.rgb.a > 0 ? color : null;
    };

    // Both pages show their charts on the editor's background. Some have it transparent, for
    // a window that is seen through: what is behind it is then as dark or light as the theme.
    const isDark = ["vscode-dark", "vscode-high-contrast"].includes(document.body.dataset.vscodeThemeKind);
    const behind = parse(isDark ? "#000000" : "#ffffff");
    const background = over(ofTheme("editor-background") || behind, behind);
    const text = standingOut(TEXT_CONTRAST, background, [
      ofTheme("charts-foreground"),
      ofTheme("foreground"),
      // What the page's own text is in
      parse(style.color),
    ]);

    // High-contrast themes have a border colour of their own, and need lines that show
    const outline = ofTheme("contrastBorder");
    const lines = ofTheme("charts-lines") || faded(text, 0.5);
    const axis = outline || lines;

    // As the page's other tooltips, if the theme's text can be read on it. It is drawn on
    // top of bars and text, so nothing is to show through it.
    let tooltip = {
      background: over(ofTheme("editorHoverWidget-background") || background, background),
      text: ofTheme("editorHoverWidget-foreground") || text,
      border: ofTheme("editorHoverWidget-border") || axis,
    };
    if (contrast(tooltip.text, tooltip.background) < TEXT_CONTRAST) {
      tooltip = { background, text, border: axis };
    }

    // Our own bars, from the set that stands out most, which is as well as its worst bar does
    const ownSets = OWN_BARS.map((set) => Object.fromEntries(Object.entries(set).map(([bar, value]) => [bar, parse(value)])));
    const worst = (set) => Math.min(contrast(set.header, background), contrast(set.symbolTables, background), contrast(set.indexTable, background));
    const [own] = ownSets.sort((a, b) => worst(b) - worst(a));
    const blue = ofTheme("charts-blue");

    const found = {
      header: own.header,
      symbolTables: own.symbolTables,
      indexTable: own.indexTable,
      text,
      axis,
      grid: outline ? lines : faded(lines, 0.4),
      tooltipBackground: tooltip.background,
      tooltipText: tooltip.text,
      tooltipBorder: tooltip.border,
      histogram: standingOut(BAR_CONTRAST, background, [ofTheme("charts-green"), own.histogram]),
      frequency: standingOut(BAR_CONTRAST, background, [blue && isGrey(blue) ? null : blue, own.frequency]),
      noValue: standingOut(BAR_CONTRAST, background, GREYS.map(parse)),
    };
    return Object.fromEntries(Object.entries(found).map(([name, color]) => [name, color.rgbString()]));
  }

  /**
   * A colour for a chart's options, as the theme has it whenever the chart is updated
   * @param {string} name - What it is for, as read() names it
   * @returns {function(): string} The colour, for Chart.js to call
   */
  function color(name) {
    return () => (colors ??= read())[name];
  }

  /**
   * A chart's axis in the theme's colours
   * @param {object} [options] - Its other options
   * @returns {object} Its options
   */
  function axis(options = {}) {
    return {
      ...options,
      ticks: { ...options.ticks, color: color("text") },
      title: { ...options.title, color: color("text") },
      grid: { ...options.grid, color: color("grid") },
      border: { ...options.border, color: color("axis") },
    };
  }

  /**
   * A chart's tooltip in the theme's colours
   * @param {object} [options] - Its other options
   * @returns {object} Its options
   */
  function tooltip(options = {}) {
    return {
      ...options,
      titleColor: color("tooltipText"),
      bodyColor: color("tooltipText"),
      backgroundColor: color("tooltipBackground"),
      multiKeyBackground: color("tooltipBackground"),
      borderColor: color("tooltipBorder"),
      borderWidth: 1,
    };
  }

  /**
   * Keep the page's charts in the theme's colours from now on. Each chart stays the one
   * it is, so nothing the user has done on the page is lost, and one in a tab that isn't
   * showing is right when it is shown.
   * @param {function(Object<string, string>): void} [also] - Colours what else on the
   *   page has the charts' colours: called at once, and when they change
   */
  function follow(also) {
    colors = read();
    also?.(colors);
    // VS Code writes the variables of a new theme into the root element's style, once it
    // has written the body's class. It does so too for what isn't a colour, such as fonts.
    new MutationObserver(() => {
      const now = read();
      if (JSON.stringify(now) === JSON.stringify(colors)) {
        return;
      }
      colors = now;
      for (const chart of Object.values(Chart.instances)) {
        chart.update("none");
        // A tooltip that is open holds the colours of its bars until it is updated too
        chart.tooltip.update(true);
        chart.render();
      }
      also?.(colors);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  }

  return { color, axis, tooltip, follow };
})();

if (typeof module !== "undefined") {
  module.exports = { chartTheme };
}
