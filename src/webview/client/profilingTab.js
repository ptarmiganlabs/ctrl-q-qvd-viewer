/**
 * The QVD editor's Profiling tab: choosing the fields and running the profiling, and a
 * card for each field's results, with its chart and table. The profiling itself runs in
 * the extension, see src/qvdProfiler.mjs, which this asks by message. The page inlines
 * this file before editorPage.js, which calls its setup functions.
 *
 * The HTML it writes is made with the html tag, which escapes each value.
 */

/* exported setupProfilingTab, setupProfilingMessages */
/* global pageData, vscode, logger, html, trustedHtml, shownDate, createProfilingCards, createFieldView, fileNotice, showJobState */

// Each profiled field's chart and table: see createFieldView() in histogramView.js
let profilingViews = [];
let currentProfilingResults = null;

// What writes the fields' figures, with this page's look: see profilingCards.js
const profilingCards = createProfilingCards({
    html,
    helpIcon: createHelpIcon,
    shownDate,
    look: {
        title: {
            tag: 'h4',
            statistics: 'margin: 0 0 15px 0; color: var(--vscode-foreground);',
            temporal: 'margin: 0 0 15px 0; color: var(--vscode-foreground); font-size: 1.1em;',
            string: 'margin: 0 0 15px 0; color: var(--vscode-foreground); font-size: 1.1em;',
            quality: 'margin: 0; color: var(--vscode-foreground);'
        },
        section: {
            tag: 'h5',
            first: 'margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;',
            next: 'margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;',
            quality: 'margin: 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;'
        },
        around: { class: 'statistics-section', first: '', next: 'margin-top: 15px;' },
        figures: { row: 'field-stats', style: '', tile: 'field-stat-item', label: 'field-stat-label', value: 'field-stat-value' },
        suffixes: ''
    }
});

function setupProfilingTab() {
    const runProfilingBtn = document.getElementById('run-profiling-btn');
    if (runProfilingBtn) {
        runProfilingBtn.addEventListener('click', runProfiling);
    }

    const clearProfilingBtn = document.getElementById('clear-profiling-btn');
    if (clearProfilingBtn) {
        clearProfilingBtn.addEventListener('click', clearProfiling);
    }

    const exportQvsBtn = document.getElementById('export-qvs-btn');
    if (exportQvsBtn) {
        exportQvsBtn.addEventListener('click', exportProfilingQvs);
    }

    // Add checkbox validation for profiling fields
    const fieldCheckboxes = document.querySelectorAll('input[name="field-checkbox"]');
    fieldCheckboxes.forEach(checkbox => {
        checkbox.addEventListener('change', validateFieldSelection);
    });

    // Close open window dropdowns when clicking outside
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.open-in-window-dropdown')) {
            document.querySelectorAll('.open-window-dropdown-content').forEach(dd => {
                dd.classList.remove('show');
            });
        }
    });
}

// Listen for messages from extension
function setupProfilingMessages() {
    window.addEventListener('message', event => {
        const message = event.data;
        switch (message.command) {
            case 'profilingResults':
                displayProfilingResults(message.results);
                break;
            case 'profilingError':
                showProfilingStatus('❌ ' + message.error, 'warning');
                break;
            case 'profilingStale':
                showProfilingStatus("⚠️ This file has changed since the page was made, so profiling didn't start. Refresh the page, then run it again: the fields you ticked are kept.", 'warning');
                break;
            case 'profilingCancelled':
                showProfilingStatus('Profiling cancelled.', 'info');
                break;
            case 'jobState':
                showJobState(message.busy, message.text);
                break;
        }
    });
}

/**
 * A metric's help icon, for an html`...` literal to put in as it is
 * @param {string} metricKey - The metric
 * @returns {HtmlMarkup} The icon and its tooltip
 */
function createHelpIcon(metricKey) {
    return trustedHtml(pageData.helpIcons[metricKey] ?? '');
}

// Profiling functions
function runProfiling() {
    const checkboxes = document.querySelectorAll('input[name="field-checkbox"]:checked');
    const selectedFields = Array.from(checkboxes).map(cb => cb.value);

    if (selectedFields.length === 0) {
        showProfilingStatus('⚠️ Please select at least one field to profile.', 'warning');
        return;
    }

    if (selectedFields.length > 3) {
        showProfilingStatus('⚠️ Please select a maximum of 3 fields to profile.', 'warning');
        return;
    }

    showProfilingStatus('⏳ Reading the selected fields and computing value distributions...', 'info');
    // Greyed out at once, before the extension says the job runs, so a second
    // click can't send another and have its refusal replace this status
    showJobState('profile', '');

    // Send message to extension to compute profiling
    vscode.postMessage({
        command: 'profileFields',
        fieldNames: selectedFields,
        maxUniqueValues: 1000
    });
}

function clearProfiling() {
    // Clear results
    currentProfilingResults = null;
    clearProfilingViews();
    document.getElementById('profiling-status').style.display = 'none';
    document.getElementById('export-qvs-btn').style.display = 'none';

    // Clear field selection
    const checkboxes = document.querySelectorAll('input[name="field-checkbox"]');
    checkboxes.forEach(cb => cb.checked = false);
    fileNotice?.update();
}

// Take the fields' cards off the page: first their charts and tables, which
// Chart.js and Tabulator keep until each is destroyed
function clearProfilingViews() {
    profilingViews.forEach(view => view.destroy());
    profilingViews = [];
    document.getElementById('profiling-results').innerHTML = '';
}

function validateFieldSelection() {
    const checkedBoxes = document.querySelectorAll('input[name="field-checkbox"]:checked');

    if (checkedBoxes.length > 3) {
        // Show warning and uncheck the last selected checkbox
        showProfilingStatus('⚠️ Maximum of 3 fields can be selected for profiling. Please unselect one field before selecting another.', 'warning');

        // Uncheck this checkbox
        this.checked = false;
    } else if (checkedBoxes.length === 0) {
        // Clear any warning when no fields are selected
        const statusDiv = document.getElementById('profiling-status');
        if (statusDiv && statusDiv.textContent.includes('Maximum of 3 fields')) {
            statusDiv.style.display = 'none';
        }
    }
}

function exportProfilingQvs() {
    if (!currentProfilingResults || !currentProfilingResults.fields) {
        showProfilingStatus('⚠️ No profiling results to export.', 'warning');
        return;
    }

    vscode.postMessage({
        command: 'exportProfilingQvs',
        profilingResults: currentProfilingResults.fields
    });
}

function showProfilingStatus(message, type = 'info') {
    const statusDiv = document.getElementById('profiling-status');
    statusDiv.textContent = message;
    statusDiv.style.display = 'block';

    // Add type-specific styling
    statusDiv.style.borderLeftColor = type === 'warning'
        ? 'var(--vscode-inputValidation-warningBorder)'
        : 'var(--vscode-textBlockQuote-border)';
}

function displayProfilingResults(results) {
    try {
        if (results.error) {
            showProfilingStatus('❌ ' + results.error, 'warning');
            return;
        }

        currentProfilingResults = results;
        fileNotice?.update();
        clearProfilingViews();
        const resultsDiv = document.getElementById('profiling-results');

        // Display results for each field
        results.fields.forEach((fieldResult, index) => {
        logger.log(`Processing field ${index}: ${fieldResult.fieldName}, isNumeric: ${fieldResult.isNumeric}, hasStats: ${!!fieldResult.statistics}`);

        const card = document.createElement('div');
        card.className = 'field-profiling-card';

        // Header
        const headerContainer = document.createElement('div');
        headerContainer.style.display = 'flex';
        headerContainer.style.justifyContent = 'space-between';
        headerContainer.style.alignItems = 'center';
        headerContainer.style.marginBottom = '15px';

        const header = document.createElement('h3');
        header.style.margin = '0';
        header.textContent = `📊 ${fieldResult.fieldName}`;

        const openButton = document.createElement('div');
        openButton.className = 'open-in-window-dropdown';
        openButton.innerHTML = html`
            <button class="open-in-window-btn" id="open-window-btn-${index}">
                🔗 Open in new Window ▼
            </button>
            <div class="open-window-dropdown-content" id="open-window-dropdown-${index}">
                <div class="open-window-dropdown-item" data-type="markdown" data-field-index="${index}">
                    📝 Markdown
                </div>
                <div class="open-window-dropdown-item" data-type="visual" data-field-index="${index}">
                    📊 Visual Analysis
                </div>
            </div>
        `;

        // Add dropdown toggle functionality
        const btnElement = openButton.querySelector(`#open-window-btn-${index}`);
        const dropdownElement = openButton.querySelector(`#open-window-dropdown-${index}`);

        btnElement.addEventListener('click', (e) => {
            e.stopPropagation();
            // Close all other dropdowns
            document.querySelectorAll('.open-window-dropdown-content').forEach(dd => {
                if (dd !== dropdownElement) {
                    dd.classList.remove('show');
                }
            });
            dropdownElement.classList.toggle('show');
        });

        // Handle menu item clicks
        openButton.querySelectorAll('.open-window-dropdown-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.stopPropagation();
                const displayType = item.getAttribute('data-type');
                dropdownElement.classList.remove('show');
                openProfilingInWindow(fieldResult, displayType);
            });
        });

        headerContainer.appendChild(header);
        headerContainer.appendChild(openButton);
        card.appendChild(headerContainer);

        // Stats
        const statsDiv = document.createElement('div');
        statsDiv.className = 'field-stats';
        statsDiv.innerHTML = profilingCards.overview(fieldResult);
        card.appendChild(statsDiv);

        // A card for its statistics, dates or text, and one for its data quality
        profilingCards.cardsOf(fieldResult).forEach(({ className, inside }) => {
            const cardDiv = document.createElement('div');
            cardDiv.className = className;
            cardDiv.innerHTML = inside;
            card.appendChild(cardDiv);
        });

        // Add chart toggle buttons for numeric fields
        if (fieldResult.isNumeric && fieldResult.statistics && fieldResult.statistics.isNumeric) {
            const toggleContainer = document.createElement('div');
            toggleContainer.style.margin = '15px 0';
            toggleContainer.style.display = 'flex';
            toggleContainer.style.gap = '10px';
            toggleContainer.style.justifyContent = 'center';

            const histogramBtn = document.createElement('button');
            histogramBtn.id = `btn-histogram-${index}`;
            histogramBtn.className = 'chart-toggle-btn active';
            histogramBtn.textContent = 'Histogram';
            histogramBtn.style.padding = '8px 16px';
            histogramBtn.style.border = '1px solid var(--vscode-button-border)';
            histogramBtn.style.background = 'var(--vscode-button-background)';
            histogramBtn.style.color = 'var(--vscode-button-foreground)';
            histogramBtn.style.cursor = 'pointer';
            histogramBtn.style.borderRadius = '3px';

            const frequencyBtn = document.createElement('button');
            frequencyBtn.id = `btn-frequency-${index}`;
            frequencyBtn.className = 'chart-toggle-btn';
            frequencyBtn.textContent = 'Frequency Chart';
            frequencyBtn.style.padding = '8px 16px';
            frequencyBtn.style.border = '1px solid var(--vscode-button-border)';
            frequencyBtn.style.background = 'var(--vscode-button-secondaryBackground)';
            frequencyBtn.style.color = 'var(--vscode-button-secondaryForeground)';
            frequencyBtn.style.cursor = 'pointer';
            frequencyBtn.style.borderRadius = '3px';

            toggleContainer.appendChild(histogramBtn);
            toggleContainer.appendChild(frequencyBtn);
            card.appendChild(toggleContainer);
        }

        // Chart
        const chartContainer = document.createElement('div');
        chartContainer.className = 'profiling-chart-container';
        const canvas = document.createElement('canvas');
        canvas.id = `profiling-chart-${index}`;
        chartContainer.appendChild(canvas);
        card.appendChild(chartContainer);

        // Table
        const tableContainer = document.createElement('div');
        tableContainer.className = 'profiling-table-container';

        // Add table header with title and optional truncation notice
        const tableHeader = document.createElement('div');
        tableHeader.style.cssText = 'display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;';
        const tableTitle = document.createElement('h4');
        tableTitle.style.cssText = 'margin: 0; color: var(--vscode-foreground);';
        tableTitle.textContent = 'Value Distribution';
        tableHeader.appendChild(tableTitle);

        if (fieldResult.truncated) {
            const truncationNotice = document.createElement('span');
            truncationNotice.style.cssText = 'color: var(--vscode-descriptionForeground); font-size: 0.85em;';
            truncationNotice.innerHTML = html`Showing top ${fieldResult.truncatedAt} unique values ${createHelpIcon('truncatedDistribution')}`;
            tableHeader.appendChild(truncationNotice);
        }

        tableContainer.appendChild(tableHeader);

        const tableDiv = document.createElement('div');
        tableDiv.id = `profiling-table-${index}`;
        tableContainer.appendChild(tableDiv);
        card.appendChild(tableContainer);

        resultsDiv.appendChild(card);

        // The chart and its table - histogram for numeric fields, bar chart for categorical
        const view = createFieldView(canvas, `#profiling-table-${index}`);
        profilingViews.push(view);

        const showHistogram = () => {
            // Bins over every numeric value, from the profiler
            if (!view.showHistogram(fieldResult.statistics.histogram)) {
                logger.error('No numeric values found for histogram');
            }
        };

        const showFrequency = () => view.showFrequency(fieldResult.distributions);

        if (fieldResult.isNumeric && fieldResult.statistics && fieldResult.statistics.isNumeric) {
            // Create histogram by default
            try {
                showHistogram();
            } catch (err) {
                logger.error(`Error creating histogram for field ${index} (${fieldResult.fieldName}):`, err);
            }

            // Add event listeners for toggle buttons
            const histogramBtn = document.getElementById(`btn-histogram-${index}`);
            const frequencyBtn = document.getElementById(`btn-frequency-${index}`);

            if (histogramBtn && frequencyBtn) {
                histogramBtn.addEventListener('click', function() {
                    showHistogram();
                    this.classList.add('active');
                    this.style.background = 'var(--vscode-button-background)';
                    this.style.color = 'var(--vscode-button-foreground)';
                    frequencyBtn.classList.remove('active');
                    frequencyBtn.style.background = 'var(--vscode-button-secondaryBackground)';
                    frequencyBtn.style.color = 'var(--vscode-button-secondaryForeground)';
                });

                frequencyBtn.addEventListener('click', function() {
                    showFrequency();
                    this.classList.add('active');
                    this.style.background = 'var(--vscode-button-background)';
                    this.style.color = 'var(--vscode-button-foreground)';
                    histogramBtn.classList.remove('active');
                    histogramBtn.style.background = 'var(--vscode-button-secondaryBackground)';
                    histogramBtn.style.color = 'var(--vscode-button-secondaryForeground)';
                });
            } else {
                logger.error(`Toggle buttons not found for field ${index}`);
            }
        } else {
            // Create frequency chart for categorical fields
            try {
                showFrequency();
            } catch (err) {
                logger.error(`Error creating frequency chart for field ${index} (${fieldResult.fieldName}):`, err);
            }
        }
    });

    // Adjust tooltip positioning to prevent overflow
    setTimeout(() => {
        document.querySelectorAll('.quality-metric-help').forEach(helpIcon => {
            const tooltip = helpIcon.querySelector('.quality-metric-tooltip');
            if (!tooltip) return;

            helpIcon.addEventListener('mouseenter', () => {
                const iconRect = helpIcon.getBoundingClientRect();
                const tooltipRect = tooltip.getBoundingClientRect();
                const windowWidth = window.innerWidth;

                // Check if tooltip would overflow on the right
                if (iconRect.right + tooltipRect.width + 40 > windowWidth) {
                    // Position on the left instead
                    tooltip.style.left = 'auto';
                    tooltip.style.right = '20px';
                } else {
                    // Position on the right (default)
                    tooltip.style.left = '20px';
                    tooltip.style.right = 'auto';
                }
            });
        });
    }, 100);

    showProfilingStatus(`✅ Profiling complete for ${results.fields.length} field(s)`, 'info');
    document.getElementById('export-qvs-btn').style.display = 'inline-block';
    } catch (error) {
        logger.error('Error displaying profiling results:', error);
        showProfilingStatus(`❌ Error displaying results: ${error.message}`, 'warning');
    }
}

function openProfilingInWindow(fieldResult, displayType) {
    // Send message to extension to open profiling in new window
    vscode.postMessage({
        command: 'openProfilingInWindow',
        fieldResult: fieldResult,
        displayType: displayType || 'markdown'
    });
}
