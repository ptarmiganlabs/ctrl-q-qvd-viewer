/**
 * The visual-analysis panel's page: a profiled field's chart, with its table, and the
 * buttons that choose what the chart shows. The page inlines this file as its last
 * script: see getVisualAnalysisHtml() in src/webview/templates/visualAnalysisTemplate.mjs,
 * which also writes fieldResult, the field's result from the profiler.
 */

/* global fieldResult, chartTheme, createFieldView */

// The field's chart and table: see histogramView.js
const view = createFieldView(document.getElementById('profiling-chart'), '#profiling-table');
chartTheme.follow();

// Bins over every numeric value, from the profiler
const showHistogram = () => view.showHistogram(fieldResult.statistics.histogram);
const showFrequency = () => view.showFrequency(fieldResult.distributions);

// Create initial chart based on field type
if (fieldResult.isNumeric && fieldResult.statistics && fieldResult.statistics.isNumeric) {
    showHistogram();

    // Add event listeners for chart toggle buttons
    document.getElementById('btn-histogram').addEventListener('click', function() {
        showHistogram();
        document.querySelectorAll('.chart-toggle-btn').forEach(btn => btn.classList.remove('active'));
        this.classList.add('active');
        this.style.background = 'var(--vscode-button-background)';
        this.style.color = 'var(--vscode-button-foreground)';
        document.getElementById('btn-frequency').style.background = 'var(--vscode-button-secondaryBackground)';
        document.getElementById('btn-frequency').style.color = 'var(--vscode-button-secondaryForeground)';
    });

    document.getElementById('btn-frequency').addEventListener('click', function() {
        showFrequency();
        document.querySelectorAll('.chart-toggle-btn').forEach(btn => btn.classList.remove('active'));
        this.classList.add('active');
        this.style.background = 'var(--vscode-button-background)';
        this.style.color = 'var(--vscode-button-foreground)';
        document.getElementById('btn-histogram').style.background = 'var(--vscode-button-secondaryBackground)';
        document.getElementById('btn-histogram').style.color = 'var(--vscode-button-secondaryForeground)';
    });
} else {
    showFrequency();
}
