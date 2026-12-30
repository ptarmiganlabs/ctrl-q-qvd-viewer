/**
 * Template for the page an editor shows while it waits for a file that isn't on disk
 */
import { getNonce } from "../assetLoader.mjs";
import { escapeHtml } from "./escaping.mjs";

/**
 * The page that says what is being fetched
 * @param {string} text - What, such as "Getting sales.qvd (HEAD~1), 380 MiB…"
 * @returns {string} The page's HTML, which runs no script
 */
export function getLoadingHtml(text) {
  const nonce = getNonce();
  return `<!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none';">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Ctrl-Q QVD File Viewer</title>
            <style nonce="${nonce}">
                body {
                    font-family: var(--vscode-font-family);
                    font-size: var(--vscode-font-size);
                    color: var(--vscode-foreground);
                    background-color: var(--vscode-editor-background);
                    padding: 20px;
                }
            </style>
        </head>
        <body>
            <p role="status">${escapeHtml(text)}</p>
        </body>
        </html>`;
}
