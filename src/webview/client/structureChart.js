/**
 * The Profiling tab's chart and table of how the file is made up: its header, its symbol
 * tables and its index table. The QVD editor's page inlines this file before
 * editorPage.js, which calls it once the page is loaded.
 */

/* exported initQvdStructureChart, colorStructureTable */
/* global pageData, logger, html, chartTheme */

// Initialize QVD Structure Chart
function initQvdStructureChart() {
    const qvdStructureData = pageData.structure;
    if (!qvdStructureData) {
        logger.log('No QVD structure data available');
        return;
    }

    // Calculate sizes
    const headerSize = qvdStructureData.headerSize;
    const symbolTablesSize = qvdStructureData.symbolTablesSize;
    const indexTableSize = qvdStructureData.indexTableSize;

    // Total file size
    const totalSize = headerSize + symbolTablesSize + indexTableSize;

    // Calculate percentages
    const headerPercent = totalSize > 0 ? (headerSize / totalSize * 100).toFixed(1) : 0;
    const symbolPercent = totalSize > 0 ? (symbolTablesSize / totalSize * 100).toFixed(1) : 0;
    const indexPercent = totalSize > 0 ? (indexTableSize / totalSize * 100).toFixed(1) : 0;

    // Format sizes for display
    function formatBytes(bytes) {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }

    const ctx = document.getElementById('qvd-structure-canvas');
    if (!ctx) {
        logger.error('QVD structure canvas not found');
        return;
    }

    try {
        // Populate the table with structure data
        const tableBody = document.getElementById('qvd-structure-table-body');
        if (tableBody) {
            // A row of the table: a section, its colour in the chart, by name, its size and its share
            const row = (section, color, size, percent) =>
                html`<tr><td class="section-name"><span class="color-indicator" data-color="${color}"></span>${section}</td><td class="size-value">${formatBytes(size)}</td><td class="percent-value">${percent}%</td></tr>`;
            tableBody.innerHTML = html`${[
                row('Header', 'header', headerSize, headerPercent),
                row('Symbol Tables', 'symbolTables', symbolTablesSize, symbolPercent),
                row('Index Table', 'indexTable', indexTableSize, indexPercent),
            ]}`;
        }

        new Chart(ctx, {
            type: 'bar',
            data: {
                labels: ['QVD File Structure'],
                datasets: [
                    {
                        label: 'Header',
                        data: [headerSize],
                        backgroundColor: chartTheme.color('header'),
                        borderColor: chartTheme.color('header'),
                        borderWidth: 1
                    },
                    {
                        label: 'Symbol Tables',
                        data: [symbolTablesSize],
                        backgroundColor: chartTheme.color('symbolTables'),
                        borderColor: chartTheme.color('symbolTables'),
                        borderWidth: 1
                    },
                    {
                        label: 'Index Table',
                        data: [indexTableSize],
                        backgroundColor: chartTheme.color('indexTable'),
                        borderColor: chartTheme.color('indexTable'),
                        borderWidth: 1
                    }
                ]
            },
            options: {
                indexAxis: 'y',
                maintainAspectRatio: false,
                responsive: true,
                scales: {
                    x: chartTheme.axis({
                        stacked: true,
                        ticks: {
                            callback: function(value) {
                                return formatBytes(value);
                            }
                        }
                    }),
                    y: chartTheme.axis({
                        stacked: true,
                        grid: {
                            display: false
                        }
                    })
                },
                plugins: {
                    legend: {
                        display: true,
                        position: 'bottom',
                        labels: {
                            color: chartTheme.color('text'),
                            padding: 15,
                            font: {
                                size: 12
                            }
                        }
                    },
                    tooltip: chartTheme.tooltip({
                        callbacks: {
                            label: function(context) {
                                const label = context.dataset.label || '';
                                const value = context.parsed.x;
                                const percent = context.datasetIndex === 0 ? headerPercent :
                                               context.datasetIndex === 1 ? symbolPercent :
                                               indexPercent;
                                return label + ': ' + formatBytes(value) + ' (' + percent + '%)';
                            }
                        }
                    })
                }
            }
        });

        logger.log('QVD structure chart initialized successfully');
    } catch (error) {
        logger.error('Error initializing QVD structure chart:', error);
    }
}

// The squares in the structure table: each in the colour of its part of the chart
function colorStructureTable(colors) {
    document.querySelectorAll('.color-indicator').forEach(square => {
        square.style.backgroundColor = colors[square.dataset.color];
    });
}
