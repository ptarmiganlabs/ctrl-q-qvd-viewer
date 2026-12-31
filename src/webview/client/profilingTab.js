/**
 * The QVD editor's Profiling tab: choosing the fields and running the profiling, and a
 * card for each field's results, with its chart and table. The profiling itself runs in
 * the extension, see src/qvdProfiler.mjs, which this asks by message. The page inlines
 * this file before editorPage.js, which calls its setup functions.
 *
 * The HTML it writes is made with the html tag, which escapes each value.
 */

/* exported setupProfilingTab, setupProfilingMessages */
/* global pageData, vscode, logger, html, trustedHtml, createFieldView, fileNotice, showJobState */

// Each profiled field's chart and table: see createFieldView() in histogramView.js
let profilingViews = [];
let currentProfilingResults = null;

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

/**
 * A date of the temporal analysis, as its wall clock: a date is held in its UTC
 * fields, whatever the time zone (#158)
 * @param {string|number|Date|null} date - The date
 * @param {boolean} timestamps - Whether to show its time of day too
 * @returns {string} YYYY-MM-DD, or YYYY-MM-DD hh:mm:ss; N/A for none
 */
function shownDate(date, timestamps) {
    if (date === null || date === undefined) {
        return 'N/A';
    }
    const iso = new Date(date).toISOString();
    return timestamps ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10);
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
        statsDiv.innerHTML = html`
            <div class="field-stat-item">
                <span class="field-stat-label">
                    Total Rows
                    ${createHelpIcon('totalRowsProfiling')}
                </span>
                <span class="field-stat-value">${fieldResult.totalRows.toLocaleString()}</span>
            </div>
            <div class="field-stat-item">
                <span class="field-stat-label">Unique Values</span>
                <span class="field-stat-value">${fieldResult.uniqueValues.toLocaleString()}</span>
            </div>
            <div class="field-stat-item">
                <span class="field-stat-label">NULL/Empty</span>
                <span class="field-stat-value">${fieldResult.nullCount.toLocaleString()}</span>
            </div>
        `;
        card.appendChild(statsDiv);

        // Add statistics card for numeric fields
        if (fieldResult.isNumeric && fieldResult.statistics && fieldResult.statistics.isNumeric) {
            const stats = fieldResult.statistics;
            const statisticsCard = document.createElement('div');
            statisticsCard.className = 'statistics-card';
            statisticsCard.innerHTML = html`
                <h4 style="margin: 0 0 15px 0; color: var(--vscode-foreground);">📈 Statistical Analysis</h4>

                <div class="statistics-section">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Descriptive Statistics</h5>
                    <div class="field-stats">
                        <div class="field-stat-item">
                            <span class="field-stat-label">Min</span>
                            <span class="field-stat-value">${stats.descriptive.min.toLocaleString()}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Max</span>
                            <span class="field-stat-value">${stats.descriptive.max.toLocaleString()}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Mean</span>
                            <span class="field-stat-value">${stats.descriptive.mean.toFixed(2)}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Median</span>
                            <span class="field-stat-value">${stats.descriptive.median.toFixed(2)}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Sum</span>
                            <span class="field-stat-value">${stats.descriptive.sum.toLocaleString()}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Count</span>
                            <span class="field-stat-value">${stats.descriptive.count.toLocaleString()}</span>
                        </div>
                    </div>
                </div>

                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Spread Measures</h5>
                    <div class="field-stats">
                        <div class="field-stat-item">
                            <span class="field-stat-label">Range</span>
                            <span class="field-stat-value">${stats.spread.range.toFixed(2)}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Std Dev</span>
                            <span class="field-stat-value">${stats.spread.stdDev.toFixed(2)}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Variance</span>
                            <span class="field-stat-value">${stats.spread.variance.toFixed(2)}</span>
                        </div>
                    </div>
                </div>

                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Distribution Metrics</h5>
                    <div class="field-stats">
                        <div class="field-stat-item">
                            <span class="field-stat-label">10th %ile</span>
                            <span class="field-stat-value">${stats.distribution.percentiles.p10.toFixed(2)}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">50th %ile (Median)</span>
                            <span class="field-stat-value">${stats.distribution.percentiles.p50.toFixed(2)}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">90th %ile</span>
                            <span class="field-stat-value">${stats.distribution.percentiles.p90.toFixed(2)}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Skewness</span>
                            <span class="field-stat-value">${stats.distribution.skewness !== null ? stats.distribution.skewness.toFixed(3) : 'N/A'}</span>
                        </div>
                        <div class="field-stat-item">
                            <span class="field-stat-label">Kurtosis</span>
                            <span class="field-stat-value">${stats.distribution.kurtosis !== null ? stats.distribution.kurtosis.toFixed(3) : 'N/A'}</span>
                        </div>
                    </div>
                </div>
            `;
            card.appendChild(statisticsCard);
        }

        // Add temporal analysis card for date fields
        if (fieldResult.isDate && fieldResult.temporalAnalysis && fieldResult.temporalAnalysis.isDate) {
            const temporal = fieldResult.temporalAnalysis;
            const temporalCard = document.createElement('div');
            temporalCard.className = 'statistics-card';
            temporalCard.innerHTML = html`
                <h4 style="margin: 0 0 15px 0; color: var(--vscode-foreground); font-size: 1.1em;">📅 Temporal Analysis</h4>

                <div class="statistics-section">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Date Range</h5>
                    <div class="stats-container" style="margin-bottom: 15px;">
                        <div class="stat-item">
                            <span class="stat-label">
                                Earliest
                                ${createHelpIcon('temporalEarliest')}
                            </span>
                            <span class="stat-value">${shownDate(temporal.range.earliest, temporal.range.timestamps)}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Latest
                                ${createHelpIcon('temporalLatest')}
                            </span>
                            <span class="stat-value">${shownDate(temporal.range.latest, temporal.range.timestamps)}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Time Span
                                ${createHelpIcon('temporalTimeSpan')}
                            </span>
                            <span class="stat-value">${temporal.range.spanDescription}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Cadence
                                ${createHelpIcon('temporalCadence')}
                            </span>
                            <span class="stat-value">${temporal.cadence.description}</span>
                        </div>
                        ${temporal.outliers ? html`
                        <div class="stat-item" style="grid-column: span 2;">
                            <span class="stat-label">
                                Left Out
                                ${createHelpIcon('temporalOutliers')}
                            </span>
                            <span class="stat-value">${temporal.outliers.description}</span>
                        </div>
                        ` : ''}
                        <div class="stat-item">
                            <span class="stat-label">
                                Format
                                ${createHelpIcon('temporalFormat')}
                            </span>
                            <span class="stat-value">${temporal.range.format.formatDescription}</span>
                        </div>
                    </div>
                </div>

                ${temporal.distribution && temporal.distribution.byYear && temporal.distribution.byYear.length > 0 ? html`
                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">
                        Yearly Distribution
                        ${createHelpIcon('temporalYearlyDistribution')}
                    </h5>
                    <div class="stats-container" style="margin-bottom: 15px; max-height: 200px; overflow-y: auto; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));">
                        ${temporal.distribution.byYear.slice(0, 10).map(item => html`
                        <div class="stat-item">
                            <span class="stat-label">${item.period}</span>
                            <span class="stat-value">${item.count.toLocaleString()}</span>
                        </div>
                        `)}
                    </div>
                </div>
                ` : ''}

                ${temporal.distribution && temporal.distribution.byMonth && temporal.distribution.byMonth.length > 0 ? html`
                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">
                        Monthly Distribution
                        ${createHelpIcon('temporalMonthlyDistribution')}
                    </h5>
                    <div class="stats-container" style="margin-bottom: 15px; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));">
                        ${temporal.distribution.byMonth.map(item => html`
                        <div class="stat-item">
                            <span class="stat-label">${item.period}</span>
                            <span class="stat-value">${item.count.toLocaleString()}</span>
                        </div>
                        `)}
                    </div>
                </div>
                ` : ''}

                ${temporal.distribution && temporal.distribution.byDayOfWeek && temporal.distribution.byDayOfWeek.length > 0 ? html`
                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">
                        Day of Week Distribution
                        ${createHelpIcon('temporalDayOfWeekDistribution')}
                    </h5>
                    <div class="stats-container" style="margin-bottom: 15px; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));">
                        ${temporal.distribution.byDayOfWeek.map(item => html`
                        <div class="stat-item">
                            <span class="stat-label">${item.period}</span>
                            <span class="stat-value">${item.count.toLocaleString()}</span>
                        </div>
                        `)}
                    </div>
                </div>
                ` : ''}

                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Gap Analysis</h5>
                    ${temporal.gaps ? html`
                    <div class="stats-container" style="margin-bottom: 15px;">
                        <div class="stat-item">
                            <span class="stat-label">
                                Has Gaps
                                ${createHelpIcon('temporalHasGaps')}
                            </span>
                            <span class="stat-value">${temporal.gaps.hasGaps ? 'Yes' : 'No'}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Gap Count
                                ${createHelpIcon('temporalGapCount')}
                            </span>
                            <span class="stat-value">${temporal.gaps.gapCount.toLocaleString('en-US')}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Coverage
                                ${createHelpIcon('temporalCoverage')}
                            </span>
                            <span class="stat-value">${temporal.gaps.coverage.toFixed(1)}% (${temporal.gaps.presentPeriods.toLocaleString('en-US')} of ${temporal.gaps.expectedPeriods.toLocaleString('en-US')} ${temporal.gaps.periodName})</span>
                        </div>
                        ${temporal.gaps.largestGap ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                Largest Gap
                                ${createHelpIcon('temporalLargestGap')}
                            </span>
                            <span class="stat-value">${temporal.gaps.largestGap.description}</span>
                        </div>
                        ` : ''}
                    </div>
                    ` : html`
                    <div class="stats-container" style="margin-bottom: 15px;">
                        <div class="stat-item">
                            <span class="stat-label">
                                Has Gaps
                                ${createHelpIcon('temporalHasGaps')}
                            </span>
                            <span class="stat-value">Not counted: no cadence</span>
                        </div>
                    </div>
                    `}
                </div>

                ${temporal.trends ? html`
                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Trend Analysis</h5>
                    <div class="stats-container" style="margin-bottom: 15px;">
                        <div class="stat-item">
                            <span class="stat-label">
                                Trend Type
                                ${createHelpIcon('temporalTrendType')}
                            </span>
                            <span class="stat-value">${temporal.trends.trendType.replace(/_/g, ' ')}</span>
                        </div>
                        <div class="stat-item" style="grid-column: span 2;">
                            <span class="stat-label">
                                Description
                                ${createHelpIcon('temporalTrendDescription')}
                            </span>
                            <span class="stat-value">${temporal.trends.description}</span>
                        </div>
                    </div>
                </div>
                ` : ''}

                ${temporal.quality ? html`
                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Data Quality</h5>
                    <div class="stats-container">
                        <div class="stat-item">
                            <span class="stat-label">
                                Valid Dates
                                ${createHelpIcon('temporalValidDates')}
                            </span>
                            <span class="stat-value">${temporal.quality.validDateCount.toLocaleString()}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Invalid Dates
                                ${createHelpIcon('temporalInvalidDates')}
                            </span>
                            <span class="stat-value">${temporal.quality.invalidDateCount.toLocaleString()}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">Null Count</span>
                            <span class="stat-value">${temporal.quality.nullCount.toLocaleString()}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Valid %
                                ${createHelpIcon('temporalValidPercentage')}
                            </span>
                            <span class="stat-value">${temporal.quality.validPercentage.toFixed(1)}%</span>
                        </div>
                    </div>
                </div>
                ` : ''}
            `;
            card.appendChild(temporalCard);
        }

        // Add string analysis card for string fields
        if (fieldResult.isString && fieldResult.stringAnalysis && fieldResult.stringAnalysis.isString) {
            const strAnalysis = fieldResult.stringAnalysis;
            const stringCard = document.createElement('div');
            stringCard.className = 'statistics-card';
            stringCard.innerHTML = html`
                <h4 style="margin: 0 0 15px 0; color: var(--vscode-foreground); font-size: 1.1em;">📝 String Analysis</h4>
                ${fieldResult.typeNote ? html`<p class="type-note" style="margin: 0 0 15px 0; color: var(--vscode-descriptionForeground);">ℹ️ ${fieldResult.typeNote}</p>` : ''}

                <div class="statistics-section">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Length Statistics</h5>
                    <div class="stats-container" style="margin-bottom: 15px;">
                        <div class="stat-item">
                            <span class="stat-label">
                                Min Length
                                ${createHelpIcon('stringMinLength')}
                            </span>
                            <span class="stat-value">${strAnalysis.lengthStats.min.toLocaleString()}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Max Length
                                ${createHelpIcon('stringMaxLength')}
                            </span>
                            <span class="stat-value">${strAnalysis.lengthStats.max.toLocaleString()}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Avg Length
                                ${createHelpIcon('stringAvgLength')}
                            </span>
                            <span class="stat-value">${strAnalysis.lengthStats.average.toLocaleString()}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Most Common Length
                                ${createHelpIcon('stringMostCommonLength')}
                            </span>
                            <span class="stat-value">${strAnalysis.lengthStats.mostCommon} (${strAnalysis.lengthStats.mostCommonCount}x)</span>
                        </div>
                    </div>
                </div>

                ${strAnalysis.patterns && (strAnalysis.patterns.prefixes.length > 0 || strAnalysis.patterns.suffixes.length > 0) ? html`
                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Pattern Detection</h5>
                    ${strAnalysis.patterns.prefixes.length > 0 ? html`
                    <div style="margin-bottom: 10px;">
                        <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px; display: flex; align-items: center; gap: 4px;">
                            Common Prefixes:
                            ${createHelpIcon('stringCommonPrefixes')}
                        </div>
                        <div style="display: flex; flex-wrap: wrap; gap: 8px;">
                            ${strAnalysis.patterns.prefixes.slice(0, 5).map(p => html`
                                <span style="background-color: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: 4px 8px; border-radius: 3px; font-size: 0.85em;">
                                    "${p.prefix}" (${p.count}x, ${p.percentage}%)
                                </span>
                            `)}
                        </div>
                    </div>
                    ` : ''}
                    ${strAnalysis.patterns.suffixes.length > 0 ? html`
                    <div>
                        <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px; display: flex; align-items: center; gap: 4px;">
                            Common Suffixes:
                            ${createHelpIcon('stringCommonSuffixes')}
                        </div>
                        <div style="display: flex; flex-wrap: wrap; gap: 8px;">
                            ${strAnalysis.patterns.suffixes.slice(0, 5).map(s => html`
                                <span style="background-color: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: 4px 8px; border-radius: 3px; font-size: 0.85em;">
                                    "${s.suffix}" (${s.count}x, ${s.percentage}%)
                                </span>
                            `)}
                        </div>
                    </div>
                    ` : ''}
                </div>
                ` : ''}

                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Character Composition</h5>
                    <div class="stats-container" style="margin-bottom: 15px;">
                        <div class="stat-item">
                            <span class="stat-label">
                                Alphanumeric
                                ${createHelpIcon('stringAlphanumeric')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.alphanumericPercentage}%</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Alphabetic
                                ${createHelpIcon('stringAlphabetic')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.alphabeticPercentage}%</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Numeric
                                ${createHelpIcon('stringNumeric')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.numericPercentage}%</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Special Chars
                                ${createHelpIcon('stringSpecialChars')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.specialCharPercentage}%</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Whitespace
                                ${createHelpIcon('stringWhitespace')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.whitespacePercentage}%</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Non-ASCII
                                ${createHelpIcon('stringNonAscii')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.nonAsciiPercentage}%</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Leading Whitespace
                                ${createHelpIcon('stringLeadingWhitespace')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.leadingWhitespaceCount}</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Trailing Whitespace
                                ${createHelpIcon('stringTrailingWhitespace')}
                            </span>
                            <span class="stat-value">${strAnalysis.characterComposition.trailingWhitespaceCount}</span>
                        </div>
                    </div>
                </div>

                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Case Analysis</h5>
                    <div class="stats-container" style="margin-bottom: 15px;">
                        <div class="stat-item">
                            <span class="stat-label">
                                Uppercase
                                ${createHelpIcon('stringUppercase')}
                            </span>
                            <span class="stat-value">${strAnalysis.caseAnalysis.uppercaseCount} (${strAnalysis.caseAnalysis.uppercasePercentage}%)</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Lowercase
                                ${createHelpIcon('stringLowercase')}
                            </span>
                            <span class="stat-value">${strAnalysis.caseAnalysis.lowercaseCount} (${strAnalysis.caseAnalysis.lowercasePercentage}%)</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Mixed Case
                                ${createHelpIcon('stringMixedCase')}
                            </span>
                            <span class="stat-value">${strAnalysis.caseAnalysis.mixedCaseCount} (${strAnalysis.caseAnalysis.mixedCasePercentage}%)</span>
                        </div>
                        <div class="stat-item">
                            <span class="stat-label">
                                Title Case
                                ${createHelpIcon('stringTitleCase')}
                            </span>
                            <span class="stat-value">${strAnalysis.caseAnalysis.titleCaseCount} (${strAnalysis.caseAnalysis.titleCasePercentage}%)</span>
                        </div>
                    </div>
                </div>

                ${strAnalysis.formatDetection && (
                    strAnalysis.formatDetection.email.count > 0 ||
                    strAnalysis.formatDetection.phone.count > 0 ||
                    strAnalysis.formatDetection.ssn.count > 0 ||
                    strAnalysis.formatDetection.ssn.unconfirmed ||
                    strAnalysis.formatDetection.url.count > 0 ||
                    strAnalysis.formatDetection.dateString.count > 0
                ) ? html`
                <div class="statistics-section" style="margin-top: 15px;">
                    <h5 style="margin: 0 0 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">Format Detection</h5>
                    <div class="stats-container" style="margin-bottom: 15px;">
                        ${strAnalysis.formatDetection.email.count > 0 ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                Email Addresses
                                ${createHelpIcon('stringEmailFormat')}
                            </span>
                            <span class="stat-value">${strAnalysis.formatDetection.email.count} (${strAnalysis.formatDetection.email.percentage}%)</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.phone.count > 0 ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                Phone Numbers
                                ${createHelpIcon('stringPhoneFormat')}
                            </span>
                            <span class="stat-value">${strAnalysis.formatDetection.phone.count} (${strAnalysis.formatDetection.phone.percentage}%)</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.phone.count > 0 ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                Phone Countries
                                ${createHelpIcon('stringPhoneCountries')}
                            </span>
                            <span class="stat-value">${Object.entries(strAnalysis.formatDetection.phone.countryBreakdown).map(([country, rows]) => country + ':\u00A0' + rows).join(', ')}</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.ssn.count > 0 ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                SSN/ID Numbers
                                ${createHelpIcon('stringSsnFormat')}
                            </span>
                            <span class="stat-value">${strAnalysis.formatDetection.ssn.count} (${strAnalysis.formatDetection.ssn.percentage}%)</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.ssn.count > 0 ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                ID Countries
                                ${createHelpIcon('stringIdCountries')}
                            </span>
                            <span class="stat-value">${Object.entries(strAnalysis.formatDetection.ssn.countryBreakdown).map(([country, rows]) => country + ':\u00A0' + rows).join(', ')}</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.ssn.checkDigits ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                ID Check Digits
                                ${createHelpIcon('stringIdCheckDigits')}
                            </span>
                            <span class="stat-value">${strAnalysis.formatDetection.ssn.checkDigits.passing} valid, ${strAnalysis.formatDetection.ssn.checkDigits.failing} not</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.ssn.unconfirmed ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                Unconfirmed IDs
                                ${createHelpIcon('stringUnconfirmedIds')}
                            </span>
                            <span class="stat-value">${strAnalysis.formatDetection.ssn.unconfirmed.count} (${strAnalysis.formatDetection.ssn.unconfirmed.percentage}%)</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.url.count > 0 ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                URLs
                                ${createHelpIcon('stringUrlFormat')}
                            </span>
                            <span class="stat-value">${strAnalysis.formatDetection.url.count} (${strAnalysis.formatDetection.url.percentage}%)</span>
                        </div>
                        ` : ''}
                        ${strAnalysis.formatDetection.dateString.count > 0 ? html`
                        <div class="stat-item">
                            <span class="stat-label">
                                Date Strings
                                ${createHelpIcon('stringDateFormat')}
                            </span>
                            <span class="stat-value">${strAnalysis.formatDetection.dateString.count} (${strAnalysis.formatDetection.dateString.percentage}%)</span>
                        </div>
                        ` : ''}
                    </div>
                    ${strAnalysis.formatDetection.email.samples.length > 0 ? html`
                    <div style="margin-top: 10px;">
                        <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px;">Sample Email Addresses:</div>
                        <div style="font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-foreground);">
                            ${strAnalysis.formatDetection.email.samples.slice(0, 3).map(s => html`<div style="padding: 2px 0;">${s}</div>`)}
                        </div>
                    </div>
                    ` : ''}
                    ${strAnalysis.formatDetection.phone.samples.length > 0 ? html`
                    <div style="margin-top: 10px;">
                        <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px;">Sample Phone Numbers:</div>
                        <div style="font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-foreground);">
                            ${strAnalysis.formatDetection.phone.samples.slice(0, 3).map(s => html`<div style="padding: 2px 0;">${s}</div>`)}
                        </div>
                    </div>
                    ` : ''}
                    ${strAnalysis.formatDetection.url.samples.length > 0 ? html`
                    <div style="margin-top: 10px;">
                        <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px;">Sample URLs:</div>
                        <div style="font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-foreground);">
                            ${strAnalysis.formatDetection.url.samples.slice(0, 3).map(s => html`<div style="padding: 2px 0;">${s}</div>`)}
                        </div>
                    </div>
                    ` : ''}
                </div>
                ` : ''}
            `;
            card.appendChild(stringCard);
        }

        // Add data quality metrics card
        if (fieldResult.qualityMetrics && !fieldResult.qualityMetrics.error) {
            const quality = fieldResult.qualityMetrics;
            const assessment = quality.assessment;

            const qualityCard = document.createElement('div');
            qualityCard.className = `quality-card quality-${assessment.color === 'green' ? 'good' : assessment.color === 'yellow' ? 'warning' : 'error'}`;

            qualityCard.innerHTML = html`
                <div class="quality-header">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <h4 style="margin: 0; color: var(--vscode-foreground);">🎯 Data Quality Assessment</h4>
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <div class="quality-score-container">
                            <span class="quality-score ${assessment.color === 'green' ? 'good' : assessment.color === 'yellow' ? 'warning' : 'error'}">
                                ${assessment.qualityScore}/100 - ${assessment.qualityLevel}
                            </span>
                            <span class="beta-badge-profiling">Beta</span>
                        </div>
                        ${createHelpIcon('dataQualityAssessment')}
                    </div>
                </div>
                ${assessment.issues.length > 0 ? html`
                <div class="quality-issues">
                    ${assessment.issues.map(issue => html`<div class="quality-issue-item error">❌ ${issue}</div>`)}
                </div>
                ` : ''}
                ${assessment.warnings.length > 0 ? html`
                <div class="quality-issues">
                    ${assessment.warnings.map(warning => html`<div class="quality-issue-item warning">⚠️ ${warning}</div>`)}
                </div>
                ` : ''}

                <div class="quality-section">
                    <h5 style="margin: 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">📋 Completeness</h5>
                    <div class="quality-metric-grid">
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Non-Null %</span>
                                ${createHelpIcon('nonNullPercentage')}
                            </div>
                            <div class="quality-metric-value">${quality.completeness.nonNullPercentage.toFixed(1)}%</div>
                        </div>
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Fill Rate</span>
                                ${createHelpIcon('fillRate')}
                            </div>
                            <div class="quality-metric-value">${quality.completeness.fillRate.toFixed(1)}%</div>
                        </div>
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Missing Values</span>
                                ${createHelpIcon('missingValues')}
                            </div>
                            <div class="quality-metric-value">${quality.completeness.missingCount.toLocaleString()} (${quality.completeness.missingPercentage.toFixed(1)}%)</div>
                        </div>
                        ${quality.completeness.emptyStringCount > 0 ? html`
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Empty Strings</span>
                                ${createHelpIcon('emptyStrings')}
                            </div>
                            <div class="quality-metric-value">${quality.completeness.emptyStringCount.toLocaleString()} (${quality.completeness.emptyStringPercentage.toFixed(1)}%)</div>
                        </div>
                        ` : ''}
                    </div>
                </div>

                <div class="quality-section">
                    <h5 style="margin: 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">🔢 Cardinality</h5>
                    <div class="quality-metric-grid">
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Cardinality Ratio</span>
                                ${createHelpIcon('cardinalityRatio')}
                            </div>
                            <div class="quality-metric-value">${(quality.cardinality.ratio * 100).toFixed(2)}%</div>
                        </div>
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Classification</span>
                                ${createHelpIcon('classification')}
                            </div>
                            <div class="quality-metric-value">${quality.cardinality.level}</div>
                        </div>
                    </div>
                    <div class="quality-recommendation">
                        💡 <strong>Recommendation:</strong> ${quality.cardinality.recommendation}
                    </div>
                </div>

                <div class="quality-section">
                    <h5 style="margin: 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">🔍 Uniqueness</h5>
                    <div class="quality-metric-grid">
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Unique Values</span>
                                ${createHelpIcon('uniqueValues')}
                            </div>
                            <div class="quality-metric-value">${quality.uniqueness.uniquePercentage.toFixed(1)}%</div>
                        </div>
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Duplicate Count</span>
                                ${createHelpIcon('duplicateCount')}
                            </div>
                            <div class="quality-metric-value">${quality.uniqueness.duplicateCount.toLocaleString()} (${quality.uniqueness.duplicatePercentage.toFixed(1)}%)</div>
                        </div>
                        ${quality.uniqueness.duplicatedDistinctValues > 0 ? html`
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Duplicated Distinct Values</span>
                                ${createHelpIcon('duplicatedDistinctValues')}
                            </div>
                            <div class="quality-metric-value">${quality.uniqueness.duplicatedDistinctValues.toLocaleString()}</div>
                        </div>
                        ` : ''}
                    </div>
                    ${quality.uniqueness.topDuplicates && quality.uniqueness.topDuplicates.length > 0 ? html`
                    <div style="margin-top: 10px;">
                        <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 6px;">Top Duplicated Values:</div>
                        <div class="quality-duplicates-list">
                            ${quality.uniqueness.topDuplicates.map(dup => html`
                            <div class="quality-duplicate-item">
                                <span>${dup.value}</span>
                                <span>${dup.count.toLocaleString()} (${dup.percentage}%)</span>
                            </div>
                            `)}
                        </div>
                    </div>
                    ` : ''}
                </div>

                <div class="quality-section">
                    <h5 style="margin: 10px 0; color: var(--vscode-descriptionForeground); font-size: 0.9em;">📊 Distribution Quality</h5>
                    <div class="quality-metric-grid">
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Evenness Score</span>
                                ${createHelpIcon('evennessScore')}
                            </div>
                            <div class="quality-metric-value">${(quality.distribution.evennessScore * 100).toFixed(1)}%</div>
                        </div>
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Distribution Type</span>
                                ${createHelpIcon('distributionType')}
                            </div>
                            <div class="quality-metric-value">${quality.distribution.skewness}</div>
                        </div>
                        <div class="quality-metric-item">
                            <div class="quality-metric-label">
                                <span>Shannon Entropy</span>
                                ${createHelpIcon('shannonEntropy')}
                            </div>
                            <div class="quality-metric-value">${quality.distribution.shannonEntropy.toFixed(3)}</div>
                        </div>
                    </div>
                </div>
            `;
            card.appendChild(qualityCard);
        }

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
