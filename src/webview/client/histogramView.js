/**
 * What a profiled field's values look like, as a chart with a table under it: a
 * histogram's bins, or the most frequent values. The QVD editor's Profiling tab shows
 * one for each field, and the visual-analysis panel shows one. Both webviews inline
 * this file, after Chart.js, Tabulator and chartColors.js: it is copied into
 * dist/webview when the extension is built, see copyWebviewLibsPlugin in esbuild.js.
 * The bins come from the profiler: see calculateHistogram in src/qvdStatistics.mjs.
 */

/* exported createFieldView, followChartButtons */
/* global chartTheme */

/**
 * Draw a histogram as a bar chart
 * @param {CanvasRenderingContext2D} ctx - Canvas to draw on
 * @param {{labels: string[], counts: number[]}} histogram - Bins from the profiler
 * @returns {Chart} The chart
 */
function renderHistogramChart(ctx, histogram) {
  return new Chart(ctx, {
    type: "bar",
    data: {
      labels: histogram.labels,
      datasets: [
        {
          label: "Frequency",
          data: histogram.counts,
          backgroundColor: chartTheme.color("histogram"),
          borderColor: chartTheme.color("histogram"),
          borderWidth: 1,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: {
          display: false,
        },
        title: {
          display: true,
          text: "Histogram: Value Distribution",
          color: chartTheme.color("text"),
        },
        tooltip: chartTheme.tooltip(),
      },
      scales: {
        y: chartTheme.axis({
          beginAtZero: true,
          title: { display: true, text: "Frequency" },
        }),
        x: chartTheme.axis({
          ticks: { maxRotation: 45, minRotation: 45 },
          title: { display: true, text: "Value Range" },
        }),
      },
    },
  });
}

/**
 * Show a histogram's bins in a table
 * @param {string} selector - Element to build the table in
 * @param {{rows: Array<{from: string, to: string, count: number, percentage: string}>}} histogram - Bins from the profiler
 * @returns {Tabulator} The table
 */
function renderHistogramTable(selector, histogram) {
  return new Tabulator(selector, {
    data: histogram.rows,
    columns: [
      { title: "From", field: "from", headerSort: true, widthGrow: 1 },
      { title: "To", field: "to", headerSort: true, widthGrow: 1 },
      { title: "Count", field: "count", headerSort: true, widthGrow: 1 },
      {
        title: "Percentage",
        field: "percentage",
        headerSort: true,
        widthGrow: 1,
        formatter: (cell) => cell.getValue() + "%",
      },
    ],
    layout: "fitDataStretch",
    pagination: true,
    paginationSize: 50,
    paginationSizeSelector: [25, 50, 100],
    paginationCounter: "rows",
  });
}

/**
 * Draw the most frequent values as a bar chart
 * @param {CanvasRenderingContext2D} ctx - Canvas to draw on
 * @param {Array<{value: *, count: number, nullOrEmpty?: boolean}>} distributions - The
 *   field's values from the profiler, the most frequent first
 * @returns {Chart} The chart
 */
function renderFrequencyChart(ctx, distributions) {
  const shown = distributions.slice(0, 20);
  // The rows with no value are grey, apart from a value that reads the same (#250)
  const barColor = shown.map((d) => chartTheme.color(d.nullOrEmpty ? "noValue" : "frequency"));

  return new Chart(ctx, {
    type: "bar",
    data: {
      labels: shown.map((d) => d.value),
      datasets: [
        {
          label: "Count",
          data: shown.map((d) => d.count),
          backgroundColor: (bar) => barColor[bar.dataIndex]?.(),
          borderColor: (bar) => barColor[bar.dataIndex]?.(),
          borderWidth: 1,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: {
          display: false,
        },
        title: {
          display: true,
          text: `Top ${shown.length} Values by Frequency`,
          color: chartTheme.color("text"),
        },
        tooltip: chartTheme.tooltip(),
      },
      scales: {
        y: chartTheme.axis({ beginAtZero: true }),
        x: chartTheme.axis({ ticks: { maxRotation: 45, minRotation: 45 } }),
      },
    },
  });
}

/**
 * A distribution's value in a table cell, as text, in italics for the rows with no
 * value, apart from a value that reads the same (#250)
 * @param {object} cell - Tabulator's cell
 * @returns {Node} The cell's content
 */
function distributionValue(cell) {
  const text = document.createTextNode(String(cell.getValue() ?? ""));
  if (!cell.getData().nullOrEmpty) {
    return text;
  }
  const em = document.createElement("em");
  em.appendChild(text);
  return em;
}

/**
 * Show a field's values, and how often each is there, in a table
 * @param {string} selector - Element to build the table in
 * @param {Array<{value: *, count: number, percentage: string, nullOrEmpty?: boolean}>} distributions -
 *   The field's values from the profiler
 * @returns {Tabulator} The table
 */
function renderFrequencyTable(selector, distributions) {
  return new Tabulator(selector, {
    data: distributions,
    columns: [
      { title: "Value", field: "value", headerSort: true, widthGrow: 2, formatter: distributionValue },
      { title: "Count", field: "count", headerSort: true, widthGrow: 1 },
      {
        title: "Percentage",
        field: "percentage",
        headerSort: true,
        widthGrow: 1,
        formatter: (cell) => cell.getValue() + "%",
      },
    ],
    layout: "fitDataStretch",
    pagination: true,
    paginationSize: 50,
    paginationSizeSelector: [25, 50, 100],
    paginationCounter: "rows",
  });
}

/**
 * Create a field's view: one chart and one table, either of the histogram or of the
 * frequencies. Chart.js and Tabulator keep each chart and table they make until it is
 * destroyed, whatever becomes of its element, so the view destroys the ones it
 * replaces, and whoever takes the view off the page calls its destroy().
 * @param {HTMLCanvasElement} canvas - Where the chart goes
 * @param {string} tableSelector - Element to build the table in
 * @returns {{showHistogram: function(object|null): boolean, showFrequency: function(Array<object>): void, destroy: function(): void}}
 *   showHistogram shows the bins, and says whether there were any to show;
 *   showFrequency shows the distribution; destroy leaves neither chart nor table
 */
function createFieldView(canvas, tableSelector) {
  const ctx = canvas.getContext("2d");
  let chart = null;
  let table = null;

  function destroy() {
    chart?.destroy();
    chart = null;
    table?.destroy();
    table = null;
  }

  return {
    showHistogram(histogram) {
      destroy();
      if (!histogram) {
        return false;
      }
      chart = renderHistogramChart(ctx, histogram);
      table = renderHistogramTable(tableSelector, histogram);
      return true;
    },
    showFrequency(distributions) {
      destroy();
      chart = renderFrequencyChart(ctx, distributions);
      table = renderFrequencyTable(tableSelector, distributions);
    },
    destroy,
  };
}

/**
 * The buttons that choose what a numeric field's chart shows: a click on one draws its
 * chart, and marks it as the chosen one
 * @param {HTMLButtonElement} histogramButton - The button for the histogram
 * @param {function(): void} showHistogram - What draws it
 * @param {HTMLButtonElement} frequencyButton - The button for the frequency chart
 * @param {function(): void} showFrequency - What draws that
 */
function followChartButtons(histogramButton, showHistogram, frequencyButton, showFrequency) {
  function follow(button, show, other) {
    button.addEventListener("click", () => {
      show();
      button.classList.add("active");
      button.style.background = "var(--vscode-button-background)";
      button.style.color = "var(--vscode-button-foreground)";
      other.classList.remove("active");
      other.style.background = "var(--vscode-button-secondaryBackground)";
      other.style.color = "var(--vscode-button-secondaryForeground)";
    });
  }
  follow(histogramButton, showHistogram, frequencyButton);
  follow(frequencyButton, showFrequency, histogramButton);
}
