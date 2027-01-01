import * as vscode from "vscode";
import { getNonce, getWebviewAsset, inlineScripts } from "../assetLoader.mjs";
import { FAILURE_NOTICE_CSS } from "./errorTemplate.mjs";
import { html, scriptJson } from "./escaping.mjs";
import DataExporter from "../../exporters/index.mjs";
import { helpIconsHtml } from "../qualityMetricHelp.mjs";
import { pageSizesOffered } from "../pageSize.mjs";

/**
 * Most rows a file has for the Data tab to search it as the user types. A larger
 * one is searched at Enter only: its search takes long enough that a pause in
 * typing shouldn't start one, for a word not yet typed whole.
 */
export const SEARCH_AS_YOU_TYPE_ROWS = 1_000_000;

/**
 * Generate HTML for webview with tabbed interface and Tabulator
 * The page is made from the file's header alone. Its Data tab's grid then asks the
 * extension for its rows, a page at a time: see src/webview/client/dataGrid.js.
 * @param {object} header - The file's header, as QvdReader.readHeader() gives it,
 *   with the page's own settings
 * @param {object} header.metadata - The file's metadata and its fields'
 * @param {Array<string>} header.columns - Its field names, in file order
 * @param {number} header.totalRows - Its rows
 * @param {number} [header.fileSize] - Its size, for the chart of its structure; 0 leaves the chart out
 * @param {number} [header.pageSize=100] - Rows a page of the grid shows to begin with
 * @param {string|null} [header.key] - Which version of the file the header is, which
 *   the grid's pages are checked against
 * @param {boolean} [header.canRefresh] - Whether the file is followed on disk, so that the
 *   page can say that it has changed, and show it again
 * @param {string} [header.source] - For a file that isn't on disk: which version of it the page
 *   shows, and when that was read, for the line under the header
 * @param {import('../keptView.mjs').KeptView|null} [header.kept] - What the page before this
 *   one held when it was refreshed
 * @param {object} webview - The webview object
 * @param {object} context - The extension context
 * @returns {string} HTML content for the main webview
 */
export function getHtmlForWebview(header, webview, context) {
  const {
    metadata,
    columns,
    totalRows,
    fileSize,
    pageSize = 100,
    key = null,
    canRefresh = false,
    source = "",
    kept = null,
  } = header;
  const nonce = getNonce();
  const searchAsYouType = totalRows <= SEARCH_AS_YOU_TYPE_ROWS;

  // The tab shown first: a refreshed page starts on the one it was on
  const firstTab = kept?.tab ?? "data";
  const activeOn = (tab) => (tab === firstTab ? " active" : "");

  // Get the logo URI for the webview
  const logoUri = webview.asWebviewUri(
    vscode.Uri.joinPath(
      context.extensionUri,
      "media",
      "ctrl-q-logo-no-text.png"
    )
  );

  // Prepare schema data for schema tab
  const schemaData =
    metadata && metadata.fields
      ? metadata.fields.map((field) => ({
          name: field.name,
          // A QVD field has no type of its own, only the number format Qlik shows it
          // in: its type, such as INTEGER, DATE or UNKNOWN, and its format string
          numberFormat: field.numberFormat?.type || "",
          format: field.numberFormat?.fmt || "",
          noOfSymbols: field.noOfSymbols || 0,
          offset: field.offset || 0,
          length: field.length || 0,
          bitOffset: field.bitOffset || 0,
          bitWidth: field.bitWidth || 0,
          bias: field.bias || 0,
          tags:
            field.tags && field.tags.length > 0 ? field.tags.join(", ") : "",
          comment: field.comment || "",
        }))
      : [];

  // Prepare metadata as key-value pairs for metadata tab
  const metadataKV = metadata
    ? [
        { key: "QV Build No", value: metadata.qvBuildNo || "" },
        { key: "Creator Document", value: metadata.creatorDoc || "" },
        { key: "Created (UTC)", value: metadata.createUtcTime || "" },
        {
          key: "Source Create (UTC)",
          value: metadata.sourceCreateUtcTime || "",
        },
        {
          key: "Source File Time (UTC)",
          value: metadata.sourceFileUtcTime || "",
        },
        { key: "Source File Size", value: metadata.sourceFileSize || "" },
        { key: "Stale Time (UTC)", value: metadata.staleUtcTime || "" },
        { key: "Table Name", value: metadata.tableName || "" },
        { key: "Table Creator", value: metadata.tableCreator || "" },
        { key: "Compression", value: metadata.compression || "" },
        { key: "Record Byte Size", value: metadata.recordByteSize || "" },
        { key: "Total Records", value: totalRows.toString() },
        { key: "Offset", value: metadata.offset.toString() },
        { key: "Length", value: metadata.length.toString() },
        { key: "Comment", value: metadata.comment || "" },
        { key: "Encryption Info", value: metadata.encryptionInfo || "" },
        { key: "Table Tags", value: metadata.tableTags || "" },
        { key: "Profiling Data", value: metadata.profilingData || "" },
      ]
    : [];

  // Prepare lineage data for lineage tab
  const lineageData = [];
  if (metadata && metadata.lineage) {
    const lineageArray = Array.isArray(metadata.lineage)
      ? metadata.lineage
      : metadata.lineage.LineageInfo
      ? Array.isArray(metadata.lineage.LineageInfo)
        ? metadata.lineage.LineageInfo
        : [metadata.lineage.LineageInfo]
      : [];

    lineageArray.forEach((item, index) => {
      lineageData.push({
        index: index + 1,
        discriminator: item.Discriminator || item.discriminator || "",
        statement: item.Statement || item.statement || "",
      });
    });
  }

  // Generate export menu items dynamically
  const exportFormats = DataExporter.getExportFormats();
  const stableFormats = exportFormats
    .filter((f) => !f.beta)
    .sort((a, b) => a.label.localeCompare(b.label));
  const betaFormats = exportFormats
    .filter((f) => f.beta)
    .sort((a, b) => a.label.localeCompare(b.label));

  const exportMenuItems = [
    ...stableFormats.map(
      (format) =>
        html`<div class="export-dropdown-item" data-format="${format.name}">${format.label}</div>`
    ),
    betaFormats.length > 0 ? html`<div class="export-dropdown-separator"></div>` : "",
    ...betaFormats.map(
      (format) =>
        html`<div class="export-dropdown-item" data-format="${format.name}">${format.label} <span class="beta-badge">BETA</span></div>`
    ),
  ];

  // Calculate QVD structure data for visualization
  const qvdStructureData =
    metadata && metadata.fields && metadata.fields.length > 0 && fileSize
      ? (() => {
          // Calculate symbol tables total size
          const symbolTablesSize = metadata.fields.reduce(
            (sum, field) => sum + (field.length || 0),
            0
          );
          // Index table size
          const indexTableSize = metadata.length || 0;

          // Correct calculation: header size = total file size - symbol tables - index table
          // Field offsets are RELATIVE to start of symbol tables section, not absolute
          const headerSize = fileSize - symbolTablesSize - indexTableSize;

          return {
            headerSize: Math.max(0, headerSize),
            symbolTablesSize,
            indexTableSize,
          };
        })()
      : {
          headerSize: 0,
          symbolTablesSize: 0,
          indexTableSize: 0,
        };

  // What the page's script needs of the file and the settings
  const pageData = {
    fields: columns ?? (metadata?.fields ?? []).map((f) => f.name),
    totalRows,
    // The version of the file this page shows, which each page of the grid is checked against
    headerKey: key,
    // Rows a page of the grid shows to begin with, and the sizes it offers
    pageSize,
    pageSizes: pageSizesOffered(pageSize),
    searchAsYouType,
    canRefresh,
    isVersion: source !== "",
    // What the page before this one held when it was refreshed, if there was one
    kept,
    // The rows of the other tabs' tables
    schema: schemaData,
    metadata: metadataKV,
    lineage: lineageData,
    // The parts of the file, in bytes, for the chart of its structure
    structure: qvdStructureData,
    // The metrics' help icons, by metric
    helpIcons: helpIconsHtml(),
  };

  // The page's body is an html`...` literal, so every value in it, such as each
  // field's name in the list to profile, is escaped, and only HTML that html made goes
  // in as it is. Scripts and style elements run by nonce only. Style attributes are
  // allowed, as the page's own markup sets many of them; a style element that isn't
  // the page's own, say one written in a field's name, styles nothing.
  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src-elem 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${
    webview.cspSource
  }; form-action 'none'; base-uri 'none';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Ctrl-Q QVD Viewer</title>
    <style nonce="${nonce}">
        ${getWebviewAsset(context.extensionPath, "tabulator.min.css")}
        ${getWebviewAsset(context.extensionPath, "shared.css")}
        ${getWebviewAsset(context.extensionPath, "editorPage.css")}
        /* Why the file's rows couldn't be read, in the Data tab */
        ${FAILURE_NOTICE_CSS}
    </style>
</head>
<body>
    ${html`
    <div class="container">
        <div class="header-container">
            <h1><img src="${logoUri}" alt="Ctrl-Q Logo" class="logo" />Ctrl-Q QVD File Viewer</h1>
            <div class="header-buttons">
                ${
                  canRefresh
                    ? html`<button class="header-button" id="refresh-btn" title="${
                        source ? "Show this version as it is now" : "Show the file as it is on disk now"
                      }">🔄 Refresh</button>`
                    : ""
                }
                <div class="export-dropdown">
                    <button class="header-button" id="export-btn">📤 Export ▼</button>
                    <div class="export-dropdown-content" id="export-dropdown">
                        ${exportMenuItems}
                    </div>
                </div>
                <button class="header-button" id="help-btn" title="Open the user guide in the browser">❓ Help</button>
                <button class="header-button" id="about-btn">ℹ️ About</button>
                <button class="header-button" id="settings-btn">⚙️ Settings</button>
            </div>
        </div>
        
        ${source ? html`<div class="file-source">${source}</div>` : ""}
        <!-- What has become of the file on disk, over every tab: see fileState.js -->
        <div class="file-notice" id="file-notice" role="status" aria-live="polite" hidden></div>
        
        <div class="tab-container">
            <div class="tabs">
                <button class="tab-button${activeOn("data")}" data-tab="data">📋 Data</button>
                <button class="tab-button${activeOn("schema")}" data-tab="schema">🔍 Schema</button>
                <button class="tab-button${activeOn("metadata")}" data-tab="metadata">ℹ️ File Metadata</button>
                <button class="tab-button${activeOn("lineage")}" data-tab="lineage">🔗 Lineage</button>
                <button class="tab-button${activeOn("profiling")}" data-tab="profiling">📊 Profiling</button>
            </div>
            
            <!-- Data Tab -->
            <div id="data-tab" class="tab-content${activeOn("data")}">
                <!-- What the grid waits for, with a Cancel button, or why a page failed: see dataGrid.js -->
                <div class="data-grid-status" id="data-grid-status" role="status" aria-live="polite" hidden></div>
                <div class="search-container">
                    <input type="text" class="search-input" id="data-search" placeholder="${
                      searchAsYouType ? "🔍 Search all rows..." : "🔍 Search all rows, then press Enter..."
                    }" />
                    <button class="clear-search-btn" id="clear-data-search">✕ Clear</button>
                </div>
                <div class="table-wrapper">
                    <div id="data-table"></div>
                </div>
            </div>
            
            <!-- Schema Tab -->
            <div id="schema-tab" class="tab-content${activeOn("schema")}">
                <div class="search-container">
                    <input type="text" class="search-input" id="schema-search" placeholder="🔍 Search in schema..." />
                    <button class="clear-search-btn" id="clear-schema-search">✕ Clear</button>
                </div>
                <div class="table-wrapper">
                    <div id="schema-table"></div>
                </div>
            </div>
            
            <!-- Metadata Tab -->
            <div id="metadata-tab" class="tab-content${activeOn("metadata")}">
                <div class="search-container">
                    <input type="text" class="search-input" id="metadata-search" placeholder="🔍 Search in metadata..." />
                    <button class="clear-search-btn" id="clear-metadata-search">✕ Clear</button>
                </div>
                <div class="table-wrapper">
                    <div id="metadata-table"></div>
                </div>
            </div>
            
            <!-- Lineage Tab -->
            <div id="lineage-tab" class="tab-content${activeOn("lineage")}">
                ${
                  lineageData.length > 0
                    ? html`
                <div class="search-container">
                    <input type="text" class="search-input" id="lineage-search" placeholder="🔍 Search in lineage..." />
                    <button class="clear-search-btn" id="clear-lineage-search">✕ Clear</button>
                </div>
                <div class="table-wrapper">
                    <div id="lineage-table"></div>
                </div>
                `
                    : html`
                <div class="info-banner">
                    ℹ️ No lineage information available for this QVD file.
                </div>
                `
                }
            </div>
            
            <!-- Profiling Tab -->
            <div id="profiling-tab" class="tab-content${activeOn("profiling")}">
                <div class="profiling-controls">
                    <!-- QVD Structure Visualization -->
                    <div class="qvd-structure-chart">
                        <h3>📦 QVD File Structure</h3>
                        <div class="qvd-structure-content">
                            <div class="qvd-structure-canvas-container">
                                <canvas id="qvd-structure-canvas"></canvas>
                            </div>
                            <div class="qvd-structure-table">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Section</th>
                                            <th class="size-value">Size</th>
                                            <th class="percent-value">%</th>
                                        </tr>
                                    </thead>
                                    <tbody id="qvd-structure-table-body">
                                        <!-- Will be populated by JavaScript -->
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                    
                    <div class="profiling-header">
                        <h2>📊 Field Value Distribution Analysis</h2>
                        <button class="header-button" id="export-qvs-btn" style="display: none;">💾 Export to QVS Script</button>
                    </div>
                    ${
                      totalRows > 10000000
                        ? html`
                    <div class="info-banner warning-banner">
                        ⏱️ <strong>Large file:</strong> This QVD contains ${totalRows.toLocaleString()} rows.
                        Profiling reads every row of the fields you select, two or three times each, which takes a while on a file this size.
                    </div>
                    `
                        : ""
                    }
                    <div class="field-selector-container">
                        <label for="field-checkboxes">Select fields to profile (1-3):</label>
                        <div id="field-checkboxes" class="field-checkboxes">
                            ${
                              metadata && metadata.fields
                                ? metadata.fields.map(
                                    (field) =>
                                      html`<div class="field-checkbox-item">
                                            <input type="checkbox" 
                                                   id="field-${field.name}" 
                                                   name="field-checkbox" 
                                                   value="${field.name}">
                                            <label for="field-${field.name}">
                                                ${field.name}
                                                <span class="field-unique-count">(${field.noOfSymbols} unique values)</span>
                                            </label>
                                        </div>`
                                  )
                                : ""
                            }
                        </div>
                        <div class="profiling-buttons">
                            <button class="header-button" id="run-profiling-btn">▶️ Run Profiling</button>
                            <button class="header-button" id="clear-profiling-btn">✕ Clear Results</button>
                        </div>
                    </div>
                </div>
                <div id="profiling-status" class="profiling-status" style="display: none;"></div>
                <div id="profiling-results" class="profiling-results"></div>
            </div>
        </div>
    </div>
    
    <!-- Context Menu -->
    <div id="context-menu" class="context-menu" style="display: none;">
        <div class="context-menu-item" id="copy-cell-btn">📋 Copy Cell Value</div>
    </div>
    `}
    
    ${inlineScripts(context.extensionPath, nonce, [
      "tabulator.min.js",
      "chart.umd.js",
      "chartColors.js",
      "histogramView.js",
      "html.js",
      "dataGrid.js",
      "fileState.js",
    ])}
    
    <script nonce="${nonce}">
        /* What the extension tells this page's script, written by scriptJson(): what the file says can't end this script */
        const pageData = ${scriptJson(pageData)};
    </script>
    
    ${inlineScripts(context.extensionPath, nonce, ["structureChart.js", "fileTables.js", "shownDate.js", "profilingCards.js", "profilingTab.js", "editorPage.js"])}
</body>
</html>`;
}
