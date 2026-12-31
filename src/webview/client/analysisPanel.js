/**
 * The visual-analysis panel's page: a profiled field's chart, with its table, and the
 * buttons that choose what the chart shows. The page inlines this file as its last
 * script: see getVisualAnalysisHtml() in src/webview/templates/visualAnalysisTemplate.mjs,
 * which also writes fieldResult, the field's result from the profiler.
 */

/* global fieldResult, chartTheme, createFieldView, followChartButtons */

// The field's chart and table: see histogramView.js
const view = createFieldView(document.getElementById('profiling-chart'), '#profiling-table');
chartTheme.follow();

// Bins over every numeric value, from the profiler
const showHistogram = () => view.showHistogram(fieldResult.statistics.histogram);
const showFrequency = () => view.showFrequency(fieldResult.distributions);

// Create initial chart based on field type
if (fieldResult.isNumeric && fieldResult.statistics && fieldResult.statistics.isNumeric) {
    showHistogram();

    followChartButtons(
        document.getElementById('btn-histogram'), showHistogram,
        document.getElementById('btn-frequency'), showFrequency
    );
} else {
    showFrequency();
}
