import { getNonce, getWebviewAsset, inlineScripts } from "../assetLoader.mjs";
import { escapeHtml, html, scriptJson } from "./escaping.mjs";
import { createHelpIconHtml } from "../qualityMetricHelp.mjs";
import { shownDate } from "../../qvdTemporalAnalysis.mjs";
import profilingCards from "../client/profilingCards.js";

// What writes the field's figures, with this page's look
const cards = profilingCards.createProfilingCards({
  html,
  helpIcon: createHelpIconHtml,
  shownDate,
  look: {
    title: {
      tag: "h2",
      statistics: "margin: 0 0 15px 0; font-size: 1.2em;",
      temporal: "margin: 0 0 15px 0; font-size: 1.2em;",
      string: "margin: 0 0 15px 0; font-size: 1.2em;",
      quality: "margin: 0; font-size: 1.2em;",
    },
    section: {
      tag: "h3",
      first: "margin: 0 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);",
      next: "margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);",
      quality: "margin: 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);",
    },
    around: null,
    figures: {
      row: "stats-container",
      style: "margin-bottom: 15px;",
      tile: "stat-item",
      label: "stat-label",
      value: "stat-value",
    },
    suffixes: "margin-bottom: 15px;",
  },
});

/**
 * Generate HTML for visual analysis webview. The page loads nothing of the
 * webview's: its libraries are inlined, so it needs no webview resource URIs.
 * @param {string} extensionPath - The extension path
 * @param {object} fieldResult - The field profiling result
 * @param {string} qvdFileName - The QVD file name
 * @returns {string} HTML content for visual analysis
 */
export function getVisualAnalysisHtml(extensionPath, fieldResult, qvdFileName) {
  const nonce = getNonce();

  // The page's body is an html`...` literal, so every value in it is escaped, and
  // only HTML that html made, such as each help icon, goes in as it is. The field's
  // result comes back from the editor's page, and its text is the file's;
  // scriptJson() writes it into the script. Scripts and style elements run by nonce
  // only; style attributes are allowed, as the page's own markup sets many of them.
  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src-elem 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none';">
    <title>Profiling: ${escapeHtml(fieldResult.fieldName)}</title>
    <style nonce="${nonce}">
        ${getWebviewAsset(extensionPath, "tabulator.min.css")}
        ${getWebviewAsset(extensionPath, "shared.css")}
        ${getWebviewAsset(extensionPath, "analysisPanel.css")}
    </style>
</head>
<body>
    ${html`
    <h1>📊 ${fieldResult.fieldName}</h1>
    <div class="source">Source: ${qvdFileName}</div>
    
    <div class="stats-container">${cards.overview(fieldResult)}</div>
    ${cards.cardsOf(fieldResult).map(({ className, inside }) => html`<div class="${className}">${inside}</div>`)}
    
    ${
      fieldResult.isNumeric &&
      fieldResult.statistics &&
      fieldResult.statistics.isNumeric
        ? html`
    <div style="margin: 15px 0; display: flex; gap: 10px; justify-content: center;">
        <button id="btn-histogram" class="chart-toggle-btn active" style="padding: 8px 16px; border: 1px solid var(--vscode-button-border); background: var(--vscode-button-background); color: var(--vscode-button-foreground); cursor: pointer; border-radius: 3px;">Histogram</button>
        <button id="btn-frequency" class="chart-toggle-btn" style="padding: 8px 16px; border: 1px solid var(--vscode-button-border); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); cursor: pointer; border-radius: 3px;">Frequency Chart</button>
    </div>
    `
        : ""
    }
    
    <div class="chart-container">
        <canvas id="profiling-chart"></canvas>
    </div>
    
    <div class="table-container">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
            <div class="table-title">Value Distribution</div>
            ${
              fieldResult.truncated
                ? html`<span style="color: var(--vscode-descriptionForeground); font-size: 0.85em;">Showing top ${
                    fieldResult.truncatedAt
                  } unique values ${createHelpIconHtml(
                    "truncatedDistribution"
                  )}</span>`
                : ""
            }
        </div>
        <div id="profiling-table"></div>
    </div>
    `}
    
    ${inlineScripts(extensionPath, nonce, ["tabulator.min.js", "chart.umd.js", "chartColors.js", "histogramView.js"])}
    
    <script nonce="${nonce}">
        const fieldResult = ${scriptJson(fieldResult)};
    </script>
    
    ${inlineScripts(extensionPath, nonce, ["analysisPanel.js"])}
</body>
</html>`;
}
