import { readFileSync } from "fs";
import { join } from "path";

/**
 * Utility functions for loading webview assets
 *
 * The libraries the webviews inline are copied from their npm packages into
 * dist/webview when the extension is built, and so are the webviews' own scripts and
 * styles, from src/webview/client: see copyWebviewLibsPlugin in esbuild.js.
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
 * One of the files the webviews inline, as a string
 * @param {string} extensionPath - The extension path
 * @param {string} name - Its name in dist/webview, such as tabulator.min.css or html.js
 * @returns {string} Its content
 */
export function getWebviewAsset(extensionPath, name) {
  return readFileSync(join(extensionPath, "dist", "webview", name), "utf8");
}

/**
 * Script elements for a page, one per script, which the page runs in their order. The
 * page's content security policy runs a script by its nonce only. The scripts share one
 * scope: what one declares at its top level, the ones after it can use.
 * @param {string} extensionPath - The extension path
 * @param {string} nonce - The page's nonce
 * @param {Array<string>} names - The scripts' names in dist/webview
 * @returns {string} The elements
 */
export function inlineScripts(extensionPath, nonce, names) {
  return names
    .map((name) => `<script nonce="${nonce}">/* ${name} */\n${getWebviewAsset(extensionPath, name)}\n</script>`)
    .join("\n");
}
