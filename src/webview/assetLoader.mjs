import { readFileSync } from "fs";
import { join } from "path";

/**
 * Utility functions for loading webview assets
 *
 * The libraries the webview inlines are copied from their npm packages into
 * dist/webview when the extension is built: see copyWebviewLibsPlugin in
 * esbuild.js.
 */

/**
 * Generate a random nonce for CSP (Content Security Policy)
 * @returns {string} A random 32-character string
 */
export function getNonce() {
  let text = "";
  const possible =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

/**
 * Get Tabulator library inlined as string
 * @param {string} extensionPath - The extension path
 * @returns {string} Tabulator JS library content
 */
export function getTabulatorJs(extensionPath) {
  const tabulatorPath = join(
    extensionPath,
    "dist",
    "webview",
    "tabulator.min.js"
  );
  return readFileSync(tabulatorPath, "utf8");
}

/**
 * Get Tabulator CSS inlined as string
 * @param {string} extensionPath - The extension path
 * @returns {string} Tabulator CSS content
 */
export function getTabulatorCss(extensionPath) {
  const tabulatorCssPath = join(
    extensionPath,
    "dist",
    "webview",
    "tabulator.min.css"
  );
  return readFileSync(tabulatorCssPath, "utf8");
}

/**
 * Get Chart.js library inlined as string
 * @param {string} extensionPath - The extension path
 * @returns {string} Chart.js library content
 */
export function getChartJs(extensionPath) {
  const chartPath = join(extensionPath, "dist", "webview", "chart.umd.js");
  return readFileSync(chartPath, "utf8");
}

/**
 * Get the charts' colours, which follow the theme, shared by both webviews,
 * inlined as string: see src/webview/client/chartColors.js
 * @param {string} extensionPath - The extension path
 * @returns {string} Script content
 */
export function getChartColorsJs(extensionPath) {
  const scriptPath = join(extensionPath, "dist", "webview", "chartColors.js");
  return readFileSync(scriptPath, "utf8");
}

/**
 * Get the profiling histogram's chart and table script, shared by both
 * webviews, inlined as string
 * @param {string} extensionPath - The extension path
 * @returns {string} Script content
 */
export function getHistogramViewJs(extensionPath) {
  const scriptPath = join(extensionPath, "dist", "webview", "histogramView.js");
  return readFileSync(scriptPath, "utf8");
}

/**
 * Get escapeHtml() and the html tag, which the extension uses too, inlined as
 * string: see src/webview/client/html.js
 * @param {string} extensionPath - The extension path
 * @returns {string} Script content
 */
export function getHtmlJs(extensionPath) {
  const scriptPath = join(extensionPath, "dist", "webview", "html.js");
  return readFileSync(scriptPath, "utf8");
}

/**
 * Get the Data tab's grid, which asks the extension for a page of rows at a
 * time, inlined as string: see src/webview/client/dataGrid.js
 * @param {string} extensionPath - The extension path
 * @returns {string} Script content
 */
export function getDataGridJs(extensionPath) {
  const scriptPath = join(extensionPath, "dist", "webview", "dataGrid.js");
  return readFileSync(scriptPath, "utf8");
}

/**
 * Get the notice that the file has changed on disk, and what a refresh keeps of the
 * page, inlined as string: see src/webview/client/fileState.js
 * @param {string} extensionPath - The extension path
 * @returns {string} Script content
 */
export function getFileStateJs(extensionPath) {
  const scriptPath = join(extensionPath, "dist", "webview", "fileState.js");
  return readFileSync(scriptPath, "utf8");
}
