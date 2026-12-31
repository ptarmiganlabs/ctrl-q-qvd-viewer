/**
 * The QVD editor's page: what it does once it is loaded, its tabs, search boxes, buttons
 * and menus, and what it does with the messages the extension sends. The page inlines
 * this file as its last script: see getHtmlForWebview() in
 * src/webview/templates/mainTemplate.mjs, which also writes pageData, what the extension
 * tells the page of the file and the settings.
 */

/* global acquireVsCodeApi, pageData, chartTheme */
/* global initQvdStructureChart, colorStructureTable */
/* global initializeFileTables, schemaTable, metadataTable, lineageTable */
/* global filterSchemaTable, filterMetadataTable, filterLineageTable */
/* global setupProfilingTab, setupProfilingMessages, currentProfilingResults */
/* global createDataGrid, cellText, createFileNotice, whatToKeep, putBack */

const vscode = acquireVsCodeApi();

// Logging helper - sends logs to extension. A message can hold a field's name, so the
// console gets it as a value: it would act on a % in its first argument
const logger = {
    log: (message, data) => {
        vscode.postMessage({ command: 'log', level: 'log', message, data });
        console.log('%s', message, data || '');
    },
    error: (message, data) => {
        vscode.postMessage({ command: 'log', level: 'error', message, data });
        console.error('%s', message, data || '');
    },
    warn: (message, data) => {
        vscode.postMessage({ command: 'log', level: 'warn', message, data });
        console.warn('%s', message, data || '');
    }
};

let currentContextCell = null;
let dataGrid;
// The notice about the file, and the Refresh button: none for a file that isn't followed
let fileNotice = null;

// Initialize tables on load
window.addEventListener('DOMContentLoaded', function() {
    initializeTables();
    setupEventListeners();
    setupFileNotice();
    setupMessageListener();
    initQvdStructureChart();
    chartTheme.follow(colorStructureTable);
    // What was told before this page loaded: the file's state, and the page size
    vscode.postMessage({ command: 'fileState' });
});

function setupEventListeners() {
    // Tab switching
    document.querySelectorAll('.tab-button').forEach(button => {
        button.addEventListener('click', function(e) {
            const tabName = this.getAttribute('data-tab');
            switchTab(e, tabName);
        });
    });

    // Search inputs
    const dataSearch = document.getElementById('data-search');
    if (dataSearch) {
        // Every row of the file is searched: once typing pauses, or at Enter, not at
        // every key. A large file's only at Enter.
        let searchTimer = null;
        dataSearch.addEventListener('input', function() {
            const text = this.value;
            clearTimeout(searchTimer);
            if (pageData.searchAsYouType) {
                searchTimer = setTimeout(() => filterDataTable(text), 400);
            }
        });
        dataSearch.addEventListener('keydown', function(event) {
            if (event.key === 'Enter') {
                clearTimeout(searchTimer);
                filterDataTable(this.value);
            }
        });
    }

    const schemaSearch = document.getElementById('schema-search');
    if (schemaSearch) {
        schemaSearch.addEventListener('keyup', function() {
            filterSchemaTable(this.value);
        });
    }

    const metadataSearch = document.getElementById('metadata-search');
    if (metadataSearch) {
        metadataSearch.addEventListener('keyup', function() {
            filterMetadataTable(this.value);
        });
    }

    const lineageSearch = document.getElementById('lineage-search');
    if (lineageSearch) {
        lineageSearch.addEventListener('keyup', function() {
            filterLineageTable(this.value);
        });
    }

    // Clear search buttons
    const clearDataSearch = document.getElementById('clear-data-search');
    if (clearDataSearch) {
        clearDataSearch.addEventListener('click', function() {
            const searchInput = document.getElementById('data-search');
            if (searchInput) {
                searchInput.value = '';
                filterDataTable('');
            }
        });
    }

    const clearSchemaSearch = document.getElementById('clear-schema-search');
    if (clearSchemaSearch) {
        clearSchemaSearch.addEventListener('click', function() {
            const searchInput = document.getElementById('schema-search');
            if (searchInput) {
                searchInput.value = '';
                filterSchemaTable('');
            }
        });
    }

    const clearMetadataSearch = document.getElementById('clear-metadata-search');
    if (clearMetadataSearch) {
        clearMetadataSearch.addEventListener('click', function() {
            const searchInput = document.getElementById('metadata-search');
            if (searchInput) {
                searchInput.value = '';
                filterMetadataTable('');
            }
        });
    }

    const clearLineageSearch = document.getElementById('clear-lineage-search');
    if (clearLineageSearch) {
        clearLineageSearch.addEventListener('click', function() {
            const searchInput = document.getElementById('lineage-search');
            if (searchInput) {
                searchInput.value = '';
                filterLineageTable('');
            }
        });
    }

    // Header buttons
    const helpBtn = document.getElementById('help-btn');
    if (helpBtn) {
        helpBtn.addEventListener('click', function () {
            vscode.postMessage({ command: 'openDocumentation' });
        });
    }

    const aboutBtn = document.getElementById('about-btn');
    if (aboutBtn) {
        aboutBtn.addEventListener('click', openAbout);
    }

    const settingsBtn = document.getElementById('settings-btn');
    if (settingsBtn) {
        settingsBtn.addEventListener('click', openSettings);
    }

    // Export button and dropdown
    const exportBtn = document.getElementById('export-btn');
    const exportDropdown = document.getElementById('export-dropdown');
    if (exportBtn && exportDropdown) {
        exportBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            exportDropdown.classList.toggle('show');
        });

        // Close dropdown when clicking outside
        document.addEventListener('click', function(e) {
            if (!e.target.closest('.export-dropdown')) {
                exportDropdown.classList.remove('show');
            }
        });

        // Handle export format selection
        const exportItems = document.querySelectorAll('.export-dropdown-item');
        exportItems.forEach(item => {
            item.addEventListener('click', function() {
                const format = this.getAttribute('data-format');
                exportDropdown.classList.remove('show');
                exportData(format);
            });
        });
    }

    // Context menu
    const copyCellBtn = document.getElementById('copy-cell-btn');
    if (copyCellBtn) {
        copyCellBtn.addEventListener('click', copyCell);
    }

    // Hide context menu on click outside
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.context-menu')) {
            hideContextMenu();
        }
    });

    // Hide context menu on scroll
    document.addEventListener('scroll', hideContextMenu, true);

    setupProfilingTab();
}

function setupMessageListener() {
    // Listen for messages from the extension: the grid's pages and the file's state,
    // the rest elsewhere
    window.addEventListener('message', event => {
        if (dataGrid && dataGrid.handleMessage(event.data)) {
            return;
        }
        fileNotice?.handleMessage(event.data);
    });
}

// The notice that the file has changed on disk, and what a refresh puts back
function setupFileNotice() {
    const refreshBtn = pageData.canRefresh ? document.getElementById('refresh-btn') : null;
    if (refreshBtn) {
        fileNotice = createFileNotice({
            element: document.getElementById('file-notice'),
            button: refreshBtn,
            vscode,
            isVersion: pageData.isVersion,
            keep: () => whatToKeep(dataGrid),
            hasResults: () => currentProfilingResults !== null,
            onShown: () => dataGrid?.fileIsShown()
        });
    }
    putBack(pageData.kept, {
        schema: { table: schemaTable, filter: filterSchemaTable },
        metadata: { table: metadataTable, filter: filterMetadataTable },
        lineage: { table: lineageTable, filter: filterLineageTable }
    });
}

function initializeTables() {
    logger.log('Initializing tables...');
    logger.log('Tabulator available:', typeof Tabulator !== 'undefined');

    try {
        // The Data tab's grid, which asks for its rows a page at a time
        dataGrid = createDataGrid({
            element: document.getElementById('data-table'),
            status: document.getElementById('data-grid-status'),
            searchInput: document.getElementById('data-search'),
            fields: pageData.fields,
            totalRows: pageData.totalRows,
            pageSize: pageData.pageSize,
            pageSizes: pageData.pageSizes,
            view: pageData.kept,
            headerKey: pageData.headerKey,
            vscode,
            searchAsYouType: pageData.searchAsYouType,
            onCellContext: showContextMenu
        });
    } catch (error) {
        logger.error('Error initializing data table:', error);
    }

    initializeFileTables();
}

// Tab switching
function switchTab(event, tabName) {
    // Update tab buttons
    document.querySelectorAll('.tab-button').forEach(btn => btn.classList.remove('active'));
    event.target.classList.add('active');

    // Update tab content
    document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));
    document.getElementById(tabName + '-tab').classList.add('active');

    // Redraw the table to fix any layout issues
    setTimeout(() => {
        if (tabName === 'data' && dataGrid) {
            dataGrid.table.redraw();
            dataGrid.tabShown();
        }
        if (tabName === 'schema' && schemaTable) schemaTable.redraw();
        if (tabName === 'metadata' && metadataTable) metadataTable.redraw();
        if (tabName === 'lineage' && lineageTable) lineageTable.redraw();
    }, 10);
}

function filterDataTable(searchText) {
    if (dataGrid) {
        dataGrid.search(searchText);
    }
}

// Message handlers
function openAbout() {
    vscode.postMessage({ command: 'openAbout' });
}

function openSettings() {
    vscode.postMessage({ command: 'openSettings' });
}

function exportData(format) {
    // Greyed out at once, before the extension says the job runs, so a second
    // click can't send another
    showJobState('export', '');
    vscode.postMessage({
        command: 'exportData',
        format: format
    });
}

// Context menu handlers
function showContextMenu(e, cell) {
    e.preventDefault();
    currentContextCell = cell;
    const menu = document.getElementById('context-menu');
    menu.style.display = 'block';
    menu.style.left = e.pageX + 'px';
    menu.style.top = e.pageY + 'px';
}

function hideContextMenu() {
    document.getElementById('context-menu').style.display = 'none';
    currentContextCell = null;
}

function copyCell() {
    if (currentContextCell) {
        // A null copies as nothing, as it shows
        vscode.postMessage({
            command: 'copyToClipboard',
            text: cellText(currentContextCell.getValue())
        });
    }
    hideContextMenu();
}

// An export or profiling run that is still going: its buttons wait for it to end,
// and say why with the extension's text
function showJobState(busy, text) {
    ['export-btn', 'run-profiling-btn'].forEach(id => {
        const button = document.getElementById(id);
        if (button) {
            button.disabled = Boolean(busy);
            button.title = busy ? (text || '') : '';
        }
    });
    if (busy) {
        document.getElementById('export-dropdown')?.classList.remove('show');
    }
    // A new page would lose the results of profiling that runs; an export goes on by itself
    fileNotice?.setProfiling(busy === 'profile');
}

// Last, when all that a message needs is there
setupProfilingMessages();
vscode.postMessage({ command: 'jobState' });
