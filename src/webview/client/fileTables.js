/**
 * The tables of the QVD editor's Schema, File Metadata and Lineage tabs, and their
 * searches. Their rows are in the page: see pageData in
 * src/webview/templates/mainTemplate.mjs. The page inlines this file before
 * editorPage.js, which calls it once the page is loaded.
 */

/* exported initializeFileTables, filterSchemaTable, filterMetadataTable, filterLineageTable */
/* global pageData, showContextMenu */

// Each tab's table: none for a tab with no rows
let schemaTable, metadataTable, lineageTable;

function initializeFileTables() {
    // Initialize Schema Table
    if (pageData.schema.length > 0) {
        const schemaColumns = [
            { title: "Name", field: "name", headerSort: true },
            { title: "Number Format", field: "numberFormat", headerSort: true },
            { title: "Format", field: "format", headerSort: true },
            { title: "No. of Symbols", field: "noOfSymbols", headerSort: true },
            { title: "Offset", field: "offset", headerSort: true },
            { title: "Length", field: "length", headerSort: true },
            { title: "Bit Offset", field: "bitOffset", headerSort: true },
            { title: "Bit Width", field: "bitWidth", headerSort: true },
            { title: "Bias", field: "bias", headerSort: true },
            { title: "Tags", field: "tags", headerSort: true },
            { title: "Comment", field: "comment", headerSort: true }
        ];

        schemaTable = new Tabulator("#schema-table", {
            data: pageData.schema,
            columns: schemaColumns,
            layout: "fitDataStretch",
            pagination: true,
            paginationSize: 50,
            paginationSizeSelector: [25, 50, 100],
            paginationCounter: "rows"
        });

        schemaTable.on("cellContext", function(e, cell){
            e.preventDefault();
            showContextMenu(e, cell);
        });
    }

    // Initialize Metadata Table
    if (pageData.metadata.length > 0) {
        const metadataColumns = [
            { title: "Property", field: "key", headerSort: true, width: 250 },
            { title: "Value", field: "value", headerSort: false }
        ];

        metadataTable = new Tabulator("#metadata-table", {
            data: pageData.metadata,
            columns: metadataColumns,
            layout: "fitDataStretch",
            pagination: true,
            paginationSize: 50,
            paginationSizeSelector: [25, 50, 100],
            paginationCounter: "rows"
        });

        metadataTable.on("cellContext", function(e, cell){
            e.preventDefault();
            showContextMenu(e, cell);
        });
    }

    // Initialize Lineage Table
    if (pageData.lineage.length > 0) {
        const lineageColumns = [
            { title: "#", field: "index", headerSort: false, width: 60 },
            { title: "Discriminator", field: "discriminator", headerSort: false, widthGrow: 3 },
            { title: "Statement", field: "statement", headerSort: false, widthGrow: 2 }
        ];

        lineageTable = new Tabulator("#lineage-table", {
            data: pageData.lineage,
            columns: lineageColumns,
            layout: "fitDataStretch",
            pagination: true,
            paginationSize: 25,
            paginationSizeSelector: [10, 25, 50],
            paginationCounter: "rows"
        });

        lineageTable.on("cellContext", function(e, cell){
            e.preventDefault();
            showContextMenu(e, cell);
        });
    }
}

// Filter functions
function filterSchemaTable(searchText) {
    if (schemaTable) {
        if (searchText) {
            const search = searchText.toLowerCase();
            schemaTable.setFilter(function(data) {
                return (
                    String(data.name || '').toLowerCase().includes(search) ||
                    String(data.numberFormat || '').toLowerCase().includes(search) ||
                    String(data.format || '').toLowerCase().includes(search) ||
                    String(data.tags || '').toLowerCase().includes(search) ||
                    String(data.comment || '').toLowerCase().includes(search)
                );
            });
        } else {
            schemaTable.clearFilter();
        }
    }
}

function filterMetadataTable(searchText) {
    if (metadataTable) {
        if (searchText) {
            const search = searchText.toLowerCase();
            metadataTable.setFilter(function(data) {
                return (
                    String(data.key || '').toLowerCase().includes(search) ||
                    String(data.value || '').toLowerCase().includes(search)
                );
            });
        } else {
            metadataTable.clearFilter();
        }
    }
}

function filterLineageTable(searchText) {
    if (lineageTable) {
        if (searchText) {
            const search = searchText.toLowerCase();
            lineageTable.setFilter(function(data) {
                return (
                    String(data.discriminator || '').toLowerCase().includes(search) ||
                    String(data.statement || '').toLowerCase().includes(search)
                );
            });
        } else {
            lineageTable.clearFilter();
        }
    }
}
