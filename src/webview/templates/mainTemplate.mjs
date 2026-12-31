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

  // The page loads no style sheets or scripts: each is inlined, and allowed by the page's nonce
  const tabulatorCss = getWebviewAsset(context.extensionPath, "tabulator.min.css");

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
        /* Tabulator CSS - inlined */
        ${tabulatorCss}
        
        /* Custom styles */
        :root {
            --tab-active-color: var(--vscode-tab-activeBackground, #1e1e1e);
            --tab-inactive-color: var(--vscode-tab-inactiveBackground, var(--vscode-editor-background));
            --tab-border-color: var(--vscode-tab-border, #454545);
        }
        
        * {
            box-sizing: border-box;
        }
        
        body {
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            background-color: var(--vscode-editor-background);
            padding: 0;
            margin: 0;
            overflow: hidden;
        }
        
        .container {
            display: flex;
            flex-direction: column;
            height: 100vh;
        }
        
        .header-container {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 12px 20px;
            background-color: var(--vscode-editor-background);
            border-bottom: 1px solid var(--vscode-panel-border);
            flex-shrink: 0;
        }
        
        h1 {
            font-size: 1.2em;
            margin: 0;
            color: var(--vscode-foreground);
            display: flex;
            align-items: center;
            gap: 10px;
        }
        
        .logo {
            width: 28px;
            height: 28px;
            object-fit: contain;
        }
        
        .header-buttons {
            display: flex;
            gap: 8px;
        }
        
        .header-button {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 6px 12px;
            border-radius: 2px;
            cursor: pointer;
            font-size: 0.9em;
        }
        
        .header-button:hover {
            background-color: var(--vscode-button-hoverBackground);
        }

        .header-button:disabled {
            opacity: 0.5;
            cursor: default;
        }

        .header-button:disabled:hover {
            background-color: var(--vscode-button-background);
        }
        
        /* Tab styles */
        .tab-container {
            display: flex;
            flex-direction: column;
            flex: 1;
            overflow: hidden;
        }
        
        .tabs {
            display: flex;
            background-color: var(--tab-inactive-color);
            border-bottom: 1px solid var(--tab-border-color);
            padding: 0;
            margin: 0;
            flex-shrink: 0;
        }
        
        .tab-button {
            padding: 10px 20px;
            background-color: var(--tab-inactive-color);
            color: var(--vscode-foreground);
            border: none;
            border-right: 1px solid var(--tab-border-color);
            cursor: pointer;
            font-size: 0.9em;
            transition: background-color 0.15s;
        }
        
        .tab-button:hover {
            background-color: var(--vscode-list-hoverBackground);
        }
        
        .tab-button.active {
            background-color: var(--tab-active-color);
            border-bottom: 2px solid var(--vscode-focusBorder);
        }
        
        .tab-content {
            display: none;
            flex: 1;
            overflow: auto;
            padding: 15px;
        }
        
        .tab-content.active {
            display: flex;
            flex-direction: column;
        }
        
        /* Search box styles */
        .search-container {
            margin-bottom: 12px;
            display: flex;
            align-items: center;
            gap: 10px;
            flex-shrink: 0;
        }
        
        .search-input {
            flex: 1;
            padding: 6px 10px;
            background-color: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            border-radius: 2px;
            font-size: 0.9em;
        }
        
        .search-input:focus {
            outline: 1px solid var(--vscode-focusBorder);
        }
        
        .clear-search-btn {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
            border: none;
            padding: 6px 12px;
            border-radius: 2px;
            cursor: pointer;
            font-size: 0.85em;
            white-space: nowrap;
        }
        
        .clear-search-btn:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
        }
        
        .clear-search-btn:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }
        
        /* Table container */
        .table-wrapper {
            flex: 1;
            overflow: auto;
            background-color: var(--vscode-editor-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 2px;
        }
        
        /* Info banner */
        .info-banner {
            background-color: var(--vscode-textBlockQuote-background);
            border-left: 4px solid var(--vscode-textBlockQuote-border);
            padding: 10px 15px;
            margin-bottom: 12px;
            color: var(--vscode-foreground);
            display: flex;
            justify-content: space-between;
            align-items: center;
            flex-shrink: 0;
        }
        
        /* Which version of the file this is, when it isn't the one on disk */
        .file-source {
            padding: 6px 20px;
            color: var(--vscode-descriptionForeground);
            border-bottom: 1px solid var(--vscode-panel-border);
            overflow-wrap: anywhere;
            flex-shrink: 0;
        }
        
        /* What has become of the file on disk, over every tab */
        .file-notice {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            background-color: var(--vscode-inputValidation-infoBackground, var(--vscode-textBlockQuote-background));
            border-bottom: 1px solid var(--vscode-inputValidation-infoBorder, var(--vscode-textBlockQuote-border));
            padding: 8px 20px;
            flex-shrink: 0;
        }
        
        .file-notice[hidden] {
            display: none;
        }
        
        .file-notice-button {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 4px 12px;
            border-radius: 2px;
            cursor: pointer;
            flex-shrink: 0;
        }
        
        .file-notice-button:hover {
            background-color: var(--vscode-button-hoverBackground);
        }
        
        .file-notice-button:disabled {
            opacity: 0.5;
            cursor: default;
        }
        
        /* What the Data tab's grid waits for, with a Cancel button, or why a page failed */
        .data-grid-status {
            display: flex;
            align-items: center;
            gap: 10px;
            margin-bottom: 12px;
            flex-shrink: 0;
        }
        
        .data-grid-status[hidden] {
            display: none;
        }
        
        .data-grid-status.waiting,
        .data-grid-status.cancelled,
        .data-grid-status.stale {
            background-color: var(--vscode-textBlockQuote-background);
            border-left: 4px solid var(--vscode-textBlockQuote-border);
            padding: 8px 15px;
        }
        
        .data-grid-status.failed {
            display: block;
        }
        
        .data-grid-progress {
            flex: 1;
            max-width: 20em;
        }
        
        .data-grid-cancel,
        .data-grid-retry {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
            border: none;
            padding: 4px 10px;
            border-radius: 2px;
            cursor: pointer;
        }
        
        .data-grid-cancel:hover,
        .data-grid-retry:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
        }
        
        /* Tabulator overrides for VSCode theme */
        .tabulator {
            background-color: var(--vscode-editor-background);
            border: none;
            font-size: var(--vscode-font-size, 13px);
        }
        
        .tabulator .tabulator-header {
            background-color: var(--vscode-list-activeSelectionBackground);
            border-bottom: 2px solid var(--vscode-contrastBorder, var(--vscode-panel-border));
        }
        
        .tabulator .tabulator-header .tabulator-col {
            background-color: var(--vscode-list-activeSelectionBackground);
            border-right: 1px solid var(--vscode-contrastBorder, var(--vscode-panel-border));
        }
        
        .tabulator .tabulator-header .tabulator-col .tabulator-col-content {
            padding: 8px;
            color: var(--vscode-list-activeSelectionForeground, var(--vscode-foreground));
            font-weight: 600;
        }
        
        .tabulator .tabulator-tableholder .tabulator-table {
            background-color: var(--vscode-editor-background);
            color: var(--vscode-foreground);
        }
        
        .tabulator-row {
            background-color: var(--vscode-list-inactiveSelectionBackground, rgba(128, 128, 128, 0.15));
            border-bottom: 1px solid var(--vscode-contrastBorder, var(--vscode-panel-border));
            color: var(--vscode-foreground);
        }
        
        .tabulator-row.tabulator-row-even {
            background-color: var(--vscode-list-inactiveSelectionBackground, rgba(128, 128, 128, 0.25));
        }
        
        .tabulator-row:hover {
            background-color: var(--vscode-list-hoverBackground) !important;
            color: var(--vscode-list-hoverForeground, var(--vscode-foreground)) !important;
        }
        
        .tabulator-cell {
            border-right: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
            padding: 6px 8px;
            color: var(--vscode-foreground);
        }
        
        .tabulator-footer {
            background-color: var(--vscode-sideBar-background, var(--vscode-editor-background)) !important;
            border-top: 2px solid var(--vscode-contrastBorder, var(--vscode-panel-border)) !important;
            color: var(--vscode-foreground) !important;
            padding: 10px 8px !important;
            font-weight: 600 !important;
        }
        
        .tabulator-footer .tabulator-page {
            background-color: var(--vscode-button-background) !important;
            color: var(--vscode-button-foreground) !important;
            border: 1px solid var(--vscode-contrastBorder, var(--vscode-button-border)) !important;
            margin: 0 3px;
            border-radius: 3px;
            padding: 6px 10px;
            font-weight: 600 !important;
            min-width: 32px;
            text-align: center;
        }
        
        .tabulator-footer .tabulator-page:not(:disabled) {
            cursor: pointer;
        }

        .tabulator-footer .tabulator-page:not(:disabled):hover {
            background-color: var(--vscode-button-hoverBackground) !important;
            border-color: var(--vscode-focusBorder, var(--vscode-button-border)) !important;
        }

        .tabulator-footer .tabulator-page.active {
            background-color: var(--vscode-button-hoverBackground) !important;
            border-color: var(--vscode-focusBorder) !important;
            font-weight: 700 !important;
        }

        /* Tabulator disables a page button with the disabled attribute. Its own hover rule
           gives disabled buttons a pointer too, and outranks this one without !important */
        .tabulator-footer .tabulator-page:disabled {
            opacity: 0.4 !important;
            cursor: not-allowed !important;
        }
        
        /* Override Tabulator's hardcoded #555 color for paginator */
        .tabulator .tabulator-footer .tabulator-paginator {
            color: var(--vscode-foreground) !important;
        }
        
        /* Improve pagination text visibility */
        .tabulator .tabulator-footer .tabulator-page-counter {
            color: var(--vscode-foreground) !important;
            font-weight: 600 !important;
            opacity: 1 !important;
        }
        
        .tabulator .tabulator-footer .tabulator-page-size {
            color: var(--vscode-foreground) !important;
            font-weight: 600 !important;
        }
        
        /* The page size <select> itself has class tabulator-page-size, and its label is a sibling */
        .tabulator .tabulator-footer .tabulator-paginator label {
            color: var(--vscode-foreground) !important;
            font-weight: 600 !important;
            margin-right: 6px;
        }

        .tabulator .tabulator-footer select.tabulator-page-size {
            background-color: var(--vscode-dropdown-background) !important;
            color: var(--vscode-dropdown-foreground) !important;
            border: 1px solid var(--vscode-dropdown-border, var(--vscode-contrastBorder)) !important;
            padding: 4px 8px;
            border-radius: 3px;
            font-weight: 600;
        }
        
        .tabulator-footer .tabulator-pages {
            margin: 0 10px;
        }
        
        /* Force all footer text elements to be visible */
        .tabulator-footer * {
            color: var(--vscode-foreground) !important;
        }
        
        /* Context menu */
        .context-menu {
            position: fixed;
            background-color: var(--vscode-menu-background);
            border: 1px solid var(--vscode-menu-border);
            border-radius: 2px;
            padding: 4px 0;
            z-index: 10000;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
        }
        
        .context-menu-item {
            padding: 6px 16px;
            cursor: pointer;
            color: var(--vscode-menu-foreground);
            font-size: 0.9em;
        }
        
        .context-menu-item:hover {
            background-color: var(--vscode-menu-selectionBackground);
            color: var(--vscode-menu-selectionForeground);
        }
        
        /* Export dropdown menu */
        .export-dropdown {
            position: relative;
            display: inline-block;
        }
        
        .export-dropdown-content {
            display: none;
            position: absolute;
            right: 0;
            background-color: var(--vscode-menu-background);
            border: 1px solid var(--vscode-menu-border);
            border-radius: 2px;
            padding: 4px 0;
            z-index: 10000;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
            min-width: 240px;
            white-space: nowrap;
        }
        
        .export-dropdown-content.show {
            display: block;
        }
        
        .export-dropdown-item {
            padding: 6px 16px;
            cursor: pointer;
            color: var(--vscode-menu-foreground);
            font-size: 0.9em;
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        
        .export-dropdown-item:hover {
            background-color: var(--vscode-menu-selectionBackground);
            color: var(--vscode-menu-selectionForeground);
        }

        .export-dropdown-separator {
            height: 1px;
            background-color: var(--vscode-menu-border);
            margin: 4px 0;
        }

        .beta-badge {
            font-size: 0.7em;
            font-weight: bold;
            padding: 2px 6px;
            border-radius: 3px;
            margin-left: 8px;
            background-color: var(--vscode-statusBarItem-warningBackground, #f59e0b);
            color: var(--vscode-statusBarItem-warningForeground, #000);
        }
        
        /* Profiling Tab Styles */
        .profiling-controls {
            margin-bottom: 20px;
            flex-shrink: 0;
        }
        
        .profiling-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 15px;
        }
        
        .profiling-header h2 {
            font-size: 1.1em;
            margin: 0;
            color: var(--vscode-foreground);
        }
        
        .qvd-structure-chart {
            background-color: var(--vscode-editor-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            padding: 15px;
            margin-bottom: 20px;
        }
        
        .qvd-structure-chart h3 {
            margin: 0 0 12px 0;
            font-size: 1.1em;
            color: var(--vscode-foreground);
        }
        
        .qvd-structure-content {
            display: flex;
            gap: 20px;
            align-items: center;
        }
        
        .qvd-structure-canvas-container {
            position: relative;
            height: 120px;
            flex: 1;
            min-width: 0;
        }
        
        .qvd-structure-table {
            flex-shrink: 0;
            min-width: 280px;
        }
        
        .qvd-structure-table table {
            width: 100%;
            border-collapse: collapse;
            font-size: 0.9em;
        }
        
        .qvd-structure-table th {
            text-align: left;
            padding: 8px;
            background-color: var(--vscode-list-activeSelectionBackground);
            color: var(--vscode-list-activeSelectionForeground);
            font-weight: 600;
            border-bottom: 1px solid var(--vscode-panel-border);
        }
        
        .qvd-structure-table td {
            padding: 6px 8px;
            border-bottom: 1px solid var(--vscode-panel-border);
        }
        
        .qvd-structure-table tr:last-child td {
            border-bottom: none;
        }
        
        .qvd-structure-table .section-name {
            display: flex;
            align-items: center;
            gap: 8px;
        }
        
        .qvd-structure-table .color-indicator {
            width: 12px;
            height: 12px;
            border-radius: 2px;
            display: inline-block;
        }
        
        .qvd-structure-table .size-value {
            text-align: right;
            font-family: monospace;
        }
        
        .qvd-structure-table .percent-value {
            text-align: right;
            color: var(--vscode-descriptionForeground);
        }
        
        .warning-banner {
            border-left-color: var(--vscode-inputValidation-warningBorder) !important;
            background-color: var(--vscode-inputValidation-warningBackground);
        }
        
        .field-selector-container {
            background-color: var(--vscode-editor-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            padding: 15px;
            margin-bottom: 15px;
        }
        
        .field-selector-container label {
            display: block;
            margin-bottom: 8px;
            font-weight: 600;
            color: var(--vscode-foreground);
        }
        
        .field-checkboxes {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
            gap: 8px;
            margin-bottom: 12px;
            max-height: 200px;
            overflow-y: auto;
            padding: 8px;
            background-color: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 2px;
        }
        
        .field-checkbox-item {
            display: flex;
            align-items: center;
            padding: 4px;
            cursor: pointer;
        }
        
        .field-checkbox-item:hover {
            background-color: var(--vscode-list-hoverBackground);
        }
        
        .field-checkbox-item input[type="checkbox"] {
            margin-right: 8px;
            cursor: pointer;
        }
        
        .field-checkbox-item label {
            margin: 0;
            font-weight: normal;
            cursor: pointer;
            flex: 1;
        }
        
        .field-unique-count {
            color: var(--vscode-descriptionForeground);
            font-size: 0.85em;
            margin-left: 4px;
        }
        
        .profiling-buttons {
            display: flex;
            gap: 10px;
        }
        
        .profiling-status {
            background-color: var(--vscode-textBlockQuote-background);
            border-left: 4px solid var(--vscode-textBlockQuote-border);
            padding: 12px 15px;
            margin-bottom: 15px;
            color: var(--vscode-foreground);
        }
        
        .profiling-results {
            flex-shrink: 0;
        }
        
        .field-profiling-card {
            background-color: var(--vscode-editor-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            padding: 20px;
            margin-bottom: 20px;
        }
        
        .field-profiling-card h3 {
            margin: 0 0 15px 0;
            font-size: 1em;
            color: var(--vscode-foreground);
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        
        .open-in-window-dropdown {
            position: relative;
            display: inline-block;
        }
        
        .open-in-window-btn {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
            border: none;
            padding: 4px 10px;
            border-radius: 2px;
            cursor: pointer;
            font-size: 0.85em;
            white-space: nowrap;
        }
        
        .open-in-window-btn:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
        }
        
        .open-window-dropdown-content {
            display: none;
            position: absolute;
            right: 0;
            background-color: var(--vscode-menu-background);
            border: 1px solid var(--vscode-menu-border);
            border-radius: 2px;
            padding: 4px 0;
            z-index: 10000;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
            min-width: 180px;
            white-space: nowrap;
        }
        
        .open-window-dropdown-content.show {
            display: block;
        }
        
        .open-window-dropdown-item {
            padding: 6px 16px;
            cursor: pointer;
            color: var(--vscode-menu-foreground);
            font-size: 0.9em;
        }
        
        .open-window-dropdown-item:hover {
            background-color: var(--vscode-menu-selectionBackground);
            color: var(--vscode-menu-selectionForeground);
        }
        
        .field-stats {
            display: flex;
            gap: 20px;
            margin-bottom: 15px;
            padding: 10px;
            background-color: var(--vscode-textBlockQuote-background);
            border-radius: 2px;
            font-size: 0.9em;
        }
        
        .field-stat-item {
            display: flex;
            flex-direction: column;
        }
        
        .field-stat-label {
            color: var(--vscode-descriptionForeground);
            font-size: 0.85em;
            margin-bottom: 2px;
        }
        
        .field-stat-value {
            font-weight: 600;
            color: var(--vscode-foreground);
        }
        
        .stats-container {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
            gap: 12px;
            margin-bottom: 15px;
        }
        
        .stat-item {
            display: flex;
            flex-direction: column;
            background-color: var(--vscode-input-background);
            padding: 8px 12px;
            border-radius: 3px;
            border: 1px solid var(--vscode-input-border);
        }
        
        .stat-label {
            color: var(--vscode-descriptionForeground);
            font-size: 0.85em;
            margin-bottom: 4px;
            display: flex;
            align-items: center;
            gap: 4px;
        }
        
        .stat-value {
            font-weight: 600;
            font-size: 1.1em;
            color: var(--vscode-foreground);
        }
        
        .statistics-card {
            background-color: var(--vscode-textBlockQuote-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            padding: 15px;
            margin-bottom: 15px;
        }
        
        .statistics-section {
            margin-bottom: 10px;
        }
        
        .statistics-section:last-child {
            margin-bottom: 0;
        }
        
        .quality-card {
            background-color: var(--vscode-textBlockQuote-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            padding: 15px;
            margin-bottom: 15px;
        }
        
        .quality-card.quality-good {
            border-left: 4px solid #10b981;
        }
        
        .quality-card.quality-warning {
            border-left: 4px solid #f59e0b;
        }
        
        .quality-card.quality-error {
            border-left: 4px solid #ef4444;
        }
        
        .quality-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 15px;
        }
        
        .quality-score-container {
            position: relative;
            display: inline-block;
        }
        
        .beta-badge-profiling {
            position: absolute;
            top: -6px;
            right: -8px;
            font-size: 0.55em;
            font-weight: 700;
            padding: 2px 5px;
            border-radius: 3px;
            background-color: var(--vscode-statusBarItem-warningBackground);
            color: var(--vscode-statusBarItem-warningForeground);
            text-transform: uppercase;
            letter-spacing: 0.5px;
            box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
        }
        
        .quality-score {
            font-size: 1.2em;
            font-weight: 700;
            padding: 4px 12px;
            border-radius: 4px;
            background-color: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
        }
        
        .quality-score.good {
            background-color: #10b981;
            color: #fff;
        }
        
        .quality-score.warning {
            background-color: #f59e0b;
            color: #000;
        }
        
        .quality-score.error {
            background-color: #ef4444;
            color: #fff;
        }
        
        .quality-section {
            margin-bottom: 12px;
        }
        
        .quality-section:last-child {
            margin-bottom: 0;
        }
        
        .quality-metric-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
            gap: 12px;
            margin-top: 8px;
        }
        
        .quality-metric-item {
            background-color: var(--vscode-input-background);
            padding: 8px 12px;
            border-radius: 3px;
            border: 1px solid var(--vscode-input-border);
        }
        
        .quality-metric-label {
            color: var(--vscode-descriptionForeground);
            font-size: 0.85em;
            margin-bottom: 4px;
            display: flex;
            align-items: center;
            gap: 4px;
        }
        
        .quality-metric-help {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            border-radius: 50%;
            background-color: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
            font-size: 10px;
            font-weight: bold;
            cursor: help;
            position: relative;
            flex-shrink: 0;
        }
        
        .quality-metric-help:hover {
            background-color: var(--vscode-button-hoverBackground);
        }
        
        .quality-metric-tooltip {
            visibility: hidden;
            opacity: 0;
            position: absolute;
            z-index: 10000;
            background-color: var(--vscode-editorHoverWidget-background);
            border: 1px solid var(--vscode-editorHoverWidget-border);
            color: var(--vscode-editorHoverWidget-foreground);
            padding: 8px 12px;
            border-radius: 4px;
            font-size: 0.85em;
            line-height: 1.4;
            max-width: 300px;
            width: max-content;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
            left: 25px;
            top: 50%;
            transform: translateY(-50%);
            white-space: pre-line;
            transition: opacity 0.15s ease-in-out, visibility 0s linear 0.2s;
        }
        
        /* When tooltip would overflow on the right, position it on the left */
        .quality-metric-help:last-child .quality-metric-tooltip,
        [style*="justify-content: space-between"] .quality-metric-help:last-of-type .quality-metric-tooltip {
            left: auto;
            right: 25px;
        }
        
        /* Invisible bridge to keep tooltip open when moving mouse - extends from icon to tooltip */
        .quality-metric-tooltip::before {
            content: '';
            position: absolute;
            left: -25px;
            top: -10px;
            bottom: -10px;
            width: 30px;
        }
        
        /* Bridge on the right side when tooltip is on the left of the icon */
        .quality-metric-help:last-child .quality-metric-tooltip::before,
        [style*="justify-content: space-between"] .quality-metric-help:last-of-type .quality-metric-tooltip::before {
            left: auto;
            right: -25px;
        }
        
        .quality-metric-help:hover .quality-metric-tooltip,
        .quality-metric-tooltip:hover {
            visibility: visible;
            opacity: 1;
            transition-delay: 0s;
        }
        
        .quality-metric-tooltip a {
            color: var(--vscode-textLink-foreground);
            text-decoration: none;
        }
        
        .quality-metric-tooltip a:hover {
            text-decoration: underline;
        }
        
        .quality-metric-value {
            font-weight: 600;
            color: var(--vscode-foreground);
            font-size: 1em;
        }
        
        .quality-recommendation {
            margin-top: 12px;
            padding: 10px;
            background-color: var(--vscode-input-background);
            border-left: 3px solid var(--vscode-focusBorder);
            border-radius: 2px;
            font-size: 0.9em;
            color: var(--vscode-foreground);
        }
        
        .quality-issues {
            margin-top: 12px;
        }
        
        .quality-issue-item {
            padding: 6px 10px;
            margin-bottom: 6px;
            border-radius: 3px;
            font-size: 0.9em;
        }
        
        .quality-issue-item.error {
            background-color: rgba(239, 68, 68, 0.1);
            border-left: 3px solid #ef4444;
        }
        
        .quality-issue-item.warning {
            background-color: rgba(245, 158, 11, 0.1);
            border-left: 3px solid #f59e0b;
        }
        
        .quality-duplicates-list {
            margin-top: 8px;
            max-height: 200px;
            overflow-y: auto;
        }
        
        .quality-duplicate-item {
            display: flex;
            justify-content: space-between;
            padding: 4px 8px;
            font-size: 0.85em;
            border-bottom: 1px solid var(--vscode-panel-border);
        }
        
        .quality-duplicate-item:last-child {
            border-bottom: none;
        }
        
        .profiling-chart-container {
            margin-bottom: 20px;
            background-color: var(--vscode-editor-background);
            padding: 15px;
            border: 1px solid var(--vscode-panel-border);
            border-radius: 2px;
        }
        
        .profiling-chart-container canvas {
            max-height: 400px;
        }
        
        .profiling-table-container {
            margin-top: 15px;
        }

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
    
    ${inlineScripts(context.extensionPath, nonce, ["structureChart.js", "fileTables.js", "profilingTab.js", "editorPage.js"])}
</body>
</html>`;
}
