/**
 * The figures of a profiled field as cards of HTML: its statistics, its dates, its text
 * and its data quality. The QVD editor's Profiling tab and the visual-analysis panel both
 * show them, from this file: the editor's page inlines it, and the extension imports it to
 * write the panel's page, see src/webview/templates/visualAnalysisTemplate.mjs.
 *
 * So it takes nothing from the page around it. What it needs is given to
 * createProfilingCards(), and with it the look: the elements, styles and classes that
 * differ between the two pages. The rest of the cards' look is in shared.css.
 */

/* exported createProfilingCards */

/**
 * @typedef {object} Look - How a page shows the cards, where the pages differ
 * @property {object} title - A card's title: its tag, and its style in each card
 * @property {object} section - A section's heading: its tag, and its style as the first of
 *   its card, as a later one, and in the card of the data quality
 * @property {object|null} around - The element around a section: its class, and its style
 *   as the first of its card and as a later one; null for none
 * @property {object} figures - The tiles of the first figures and of the statistics: the
 *   style of a row of them, and the classes of the row, of a tile, its label and its value
 * @property {string} suffixes - The style of the list of common suffixes
 */

/**
 * @typedef {object} Tile - A figure and what it is
 * @property {string} label - What it is
 * @property {string|number} value - The figure, as it is shown
 * @property {string} [help] - The metric whose help icon it gets
 * @property {boolean} [wide] - Whether it is as wide as two
 */

/**
 * @typedef {object} Card - One card
 * @property {string} className - Its element's class
 * @property {HtmlMarkup} inside - The HTML inside that element
 */

/**
 * What writes a profiled field's cards for one page
 * @param {object} page - What the page gives
 * @param {Function} page.html - The html tag, from html.js
 * @param {function(string): HtmlMarkup} page.helpIcon - A metric's help icon
 * @param {function((string|number|Date|null), boolean): string} page.shownDate - How a date
 *   is written, from shownDate.js
 * @param {Look} page.look - The page's look
 * @returns {{overview: function(object): HtmlMarkup, cardsOf: function(object): Array<Card>}}
 *   For a field's result, the tiles of its first figures, and the cards it has
 */
function createProfilingCards({ html, helpIcon, shownDate, look }) {
  const STATS = { row: "stats-container", tile: "stat-item", label: "stat-label", value: "stat-value" };
  const SPACED = "margin-bottom: 15px;";
  const NARROW = "grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));";
  const NOTE = "font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px;";

  const styled = (style) => (style ? html` style="${style}"` : "");
  const withHelp = (text, help) => (help ? html`${text} ${helpIcon(help)}` : text);
  const counted = ({ count, percentage }) => `${count} (${percentage}%)`;

  /**
   * Tiles side by side
   * @param {Array<Tile|false|null|undefined>} list - The tiles, less those the field hasn't got
   * @param {object} [classes] - Their classes
   * @returns {Array<HtmlMarkup>} Their HTML
   */
  function tiles(list, classes = STATS) {
    return list.filter(Boolean).map(
      ({ label, value, help, wide }) => html`
        <div class="${classes.tile}"${styled(wide && "grid-column: span 2;")}>
          <span class="${classes.label}">${withHelp(label, help)}</span>
          <span class="${classes.value}">${value}</span>
        </div>`
    );
  }

  // A row of tiles
  const row = (list, style = SPACED) => html`<div class="${STATS.row}"${styled(style)}>${tiles(list)}</div>`;
  const figures = (list) =>
    html`<div class="${look.figures.row}"${styled(look.figures.style)}>${tiles(list, look.figures)}</div>`;

  const title = (text, style) => html`<${look.title.tag} style="${style}">${text}</${look.title.tag}>`;
  const heading = (text, style) => html`<${look.section.tag} style="${style}">${text}</${look.section.tag}>`;

  /**
   * A section of a card
   * @param {string|HtmlMarkup} text - Its heading
   * @param {*} body - What is under it
   * @param {"first"|"next"} [place] - Whether it is the first of its card
   * @returns {HtmlMarkup} Its HTML
   */
  function section(text, body, place = "next") {
    const inside = html`
      ${heading(text, look.section[place])}
      ${body}`;
    return look.around ? html`<div class="${look.around.class}"${styled(look.around[place])}>${inside}</div>` : inside;
  }

  function statistics({ descriptive, spread, distribution }) {
    const { percentiles, skewness, kurtosis } = distribution;
    return html`
      ${title("📈 Statistical Analysis", look.title.statistics)}
      ${section(
        "Descriptive Statistics",
        figures([
          { label: "Min", value: descriptive.min.toLocaleString() },
          { label: "Max", value: descriptive.max.toLocaleString() },
          { label: "Mean", value: descriptive.mean.toFixed(2) },
          { label: "Median", value: descriptive.median.toFixed(2) },
          { label: "Sum", value: descriptive.sum.toLocaleString() },
          { label: "Count", value: descriptive.count.toLocaleString() },
        ]),
        "first"
      )}
      ${section(
        "Spread Measures",
        figures([
          { label: "Range", value: spread.range.toFixed(2) },
          { label: "Std Dev", value: spread.stdDev.toFixed(2) },
          { label: "Variance", value: spread.variance.toFixed(2) },
        ])
      )}
      ${section(
        "Distribution Metrics",
        figures([
          { label: "10th %ile", value: percentiles.p10.toFixed(2) },
          { label: "50th %ile (Median)", value: percentiles.p50.toFixed(2) },
          { label: "90th %ile", value: percentiles.p90.toFixed(2) },
          { label: "Skewness", value: skewness !== null ? skewness.toFixed(3) : "N/A" },
          { label: "Kurtosis", value: kurtosis !== null ? kurtosis.toFixed(3) : "N/A" },
        ])
      )}`;
  }

  // How many dates each year, month or day of the week has; nothing where none is counted
  function periods(text, help, counts, style) {
    if (!(counts?.length > 0)) {
      return "";
    }
    const list = counts.map(({ period, count }) => ({ label: period, value: count.toLocaleString() }));
    return section(withHelp(text, help), row(list, style));
  }

  function gapTiles(gaps) {
    if (!gaps) {
      return [{ label: "Has Gaps", value: "Not counted: no cadence", help: "temporalHasGaps" }];
    }
    const present = `${gaps.presentPeriods.toLocaleString("en-US")} of ${gaps.expectedPeriods.toLocaleString("en-US")}`;
    return [
      { label: "Has Gaps", value: gaps.hasGaps ? "Yes" : "No", help: "temporalHasGaps" },
      { label: "Gap Count", value: gaps.gapCount.toLocaleString("en-US"), help: "temporalGapCount" },
      { label: "Coverage", value: `${gaps.coverage.toFixed(1)}% (${present} ${gaps.periodName})`, help: "temporalCoverage" },
      gaps.largestGap && { label: "Largest Gap", value: gaps.largestGap.description, help: "temporalLargestGap" },
    ];
  }

  function temporal({ range, cadence, outliers, distribution, gaps, trends, quality }) {
    return html`
      ${title("📅 Temporal Analysis", look.title.temporal)}
      ${section(
        "Date Range",
        row([
          { label: "Earliest", value: shownDate(range.earliest, range.timestamps), help: "temporalEarliest" },
          { label: "Latest", value: shownDate(range.latest, range.timestamps), help: "temporalLatest" },
          { label: "Time Span", value: range.spanDescription, help: "temporalTimeSpan" },
          { label: "Cadence", value: cadence.description, help: "temporalCadence" },
          outliers && { label: "Left Out", value: outliers.description, help: "temporalOutliers", wide: true },
          { label: "Format", value: range.format.formatDescription, help: "temporalFormat" },
        ]),
        "first"
      )}
      ${periods(
        "Yearly Distribution",
        "temporalYearlyDistribution",
        distribution?.byYear?.slice(0, 10),
        `${SPACED} max-height: 200px; overflow-y: auto; ${NARROW}`
      )}
      ${periods("Monthly Distribution", "temporalMonthlyDistribution", distribution?.byMonth, `${SPACED} ${NARROW}`)}
      ${periods("Day of Week Distribution", "temporalDayOfWeekDistribution", distribution?.byDayOfWeek, `${SPACED} ${NARROW}`)}
      ${section("Gap Analysis", row(gapTiles(gaps)))}
      ${
        trends
          ? section(
              "Trend Analysis",
              row([
                { label: "Trend Type", value: trends.trendType.replace(/_/g, " "), help: "temporalTrendType" },
                { label: "Description", value: trends.description, help: "temporalTrendDescription", wide: true },
              ])
            )
          : ""
      }
      ${
        quality
          ? section(
              "Data Quality",
              row(
                [
                  { label: "Valid Dates", value: quality.validDateCount.toLocaleString(), help: "temporalValidDates" },
                  { label: "Invalid Dates", value: quality.invalidDateCount.toLocaleString(), help: "temporalInvalidDates" },
                  { label: "Null Count", value: quality.nullCount.toLocaleString() },
                  { label: "Valid %", value: `${quality.validPercentage.toFixed(1)}%`, help: "temporalValidPercentage" },
                ],
                null
              )
            )
          : ""
      }`;
  }

  // The commonest starts or ends of a field's values; nothing where there are none
  function affixes(text, help, list, style) {
    if (list.length === 0) {
      return "";
    }
    const badge =
      "background-color: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: 4px 8px; border-radius: 3px; font-size: 0.85em;";
    return html`
      <div${styled(style)}>
        <div style="${NOTE} display: flex; align-items: center; gap: 4px;">${withHelp(text, help)}</div>
        <div style="display: flex; flex-wrap: wrap; gap: 8px;">
          ${list
            .slice(0, 5)
            .map(({ affix, count, percentage }) => html`<span style="${badge}">"${affix}" (${count}x, ${percentage}%)</span>`)}
        </div>
      </div>`;
  }

  function samples(text, list) {
    if (list.length === 0) {
      return "";
    }
    return html`
      <div style="margin-top: 10px;">
        <div style="${NOTE}">${text}</div>
        <div style="font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-foreground);">
          ${list.slice(0, 3).map((sample) => html`<div style="padding: 2px 0;">${sample}</div>`)}
        </div>
      </div>`;
  }

  function patternSection({ prefixes, suffixes }) {
    return section("Pattern Detection", [
      affixes(
        "Common Prefixes:",
        "stringCommonPrefixes",
        prefixes.map(({ prefix, ...rest }) => ({ affix: prefix, ...rest })),
        "margin-bottom: 10px;"
      ),
      affixes(
        "Common Suffixes:",
        "stringCommonSuffixes",
        suffixes.map(({ suffix, ...rest }) => ({ affix: suffix, ...rest })),
        look.suffixes
      ),
    ]);
  }

  function formatSection({ email, phone, ssn, url, dateString }) {
    const countries = (rows) =>
      Object.entries(rows)
        .map(([country, count]) => `${country}:\u00A0${count}`)
        .join(", ");
    const { checkDigits, unconfirmed } = ssn;
    return section("Format Detection", [
      row([
        email.count > 0 && { label: "Email Addresses", value: counted(email), help: "stringEmailFormat" },
        phone.count > 0 && { label: "Phone Numbers", value: counted(phone), help: "stringPhoneFormat" },
        phone.count > 0 && { label: "Phone Countries", value: countries(phone.countryBreakdown), help: "stringPhoneCountries" },
        ssn.count > 0 && { label: "SSN/ID Numbers", value: counted(ssn), help: "stringSsnFormat" },
        ssn.count > 0 && { label: "ID Countries", value: countries(ssn.countryBreakdown), help: "stringIdCountries" },
        checkDigits && {
          label: "ID Check Digits",
          value: `${checkDigits.passing} valid, ${checkDigits.failing} not`,
          help: "stringIdCheckDigits",
        },
        unconfirmed && { label: "Unconfirmed IDs", value: counted(unconfirmed), help: "stringUnconfirmedIds" },
        url.count > 0 && { label: "URLs", value: counted(url), help: "stringUrlFormat" },
        dateString.count > 0 && { label: "Date Strings", value: counted(dateString), help: "stringDateFormat" },
      ]),
      samples("Sample Email Addresses:", email.samples),
      samples("Sample Phone Numbers:", phone.samples),
      samples("Sample URLs:", url.samples),
    ]);
  }

  function text({ lengthStats, patterns, characterComposition, caseAnalysis, formatDetection }, typeNote) {
    const { email, phone, ssn, url, dateString } = formatDetection ?? {};
    const inCase = (name) => `${caseAnalysis[`${name}Count`]} (${caseAnalysis[`${name}Percentage`]}%)`;
    return html`
      ${title("📝 String Analysis", look.title.string)}
      ${
        typeNote
          ? html`<p class="type-note" style="margin: 0 0 15px 0; color: var(--vscode-descriptionForeground);">ℹ️ ${typeNote}</p>`
          : ""
      }
      ${section(
        "Length Statistics",
        row([
          { label: "Min Length", value: lengthStats.min.toLocaleString(), help: "stringMinLength" },
          { label: "Max Length", value: lengthStats.max.toLocaleString(), help: "stringMaxLength" },
          { label: "Avg Length", value: lengthStats.average.toLocaleString(), help: "stringAvgLength" },
          {
            label: "Most Common Length",
            value: `${lengthStats.mostCommon} (${lengthStats.mostCommonCount}x)`,
            help: "stringMostCommonLength",
          },
        ]),
        "first"
      )}
      ${patterns && (patterns.prefixes.length > 0 || patterns.suffixes.length > 0) ? patternSection(patterns) : ""}
      ${section(
        "Character Composition",
        row([
          { label: "Alphanumeric", value: `${characterComposition.alphanumericPercentage}%`, help: "stringAlphanumeric" },
          { label: "Alphabetic", value: `${characterComposition.alphabeticPercentage}%`, help: "stringAlphabetic" },
          { label: "Numeric", value: `${characterComposition.numericPercentage}%`, help: "stringNumeric" },
          { label: "Special Chars", value: `${characterComposition.specialCharPercentage}%`, help: "stringSpecialChars" },
          { label: "Whitespace", value: `${characterComposition.whitespacePercentage}%`, help: "stringWhitespace" },
          { label: "Non-ASCII", value: `${characterComposition.nonAsciiPercentage}%`, help: "stringNonAscii" },
          { label: "Leading Whitespace", value: characterComposition.leadingWhitespaceCount, help: "stringLeadingWhitespace" },
          { label: "Trailing Whitespace", value: characterComposition.trailingWhitespaceCount, help: "stringTrailingWhitespace" },
        ])
      )}
      ${section(
        "Case Analysis",
        row([
          { label: "Uppercase", value: inCase("uppercase"), help: "stringUppercase" },
          { label: "Lowercase", value: inCase("lowercase"), help: "stringLowercase" },
          { label: "Mixed Case", value: inCase("mixedCase"), help: "stringMixedCase" },
          { label: "Title Case", value: inCase("titleCase"), help: "stringTitleCase" },
        ])
      )}
      ${
        formatDetection &&
        (email.count > 0 || phone.count > 0 || ssn.count > 0 || ssn.unconfirmed || url.count > 0 || dateString.count > 0)
          ? formatSection(formatDetection)
          : ""
      }`;
  }

  // How good the data is, as the classes of shared.css name it
  const levelOf = ({ color }) => (color === "green" ? "good" : color === "yellow" ? "warning" : "error");

  function qualitySection(text, metrics, below = "") {
    return html`
      <div class="quality-section">
        ${heading(text, look.section.quality)}
        <div class="quality-metric-grid">
          ${metrics.filter(Boolean).map(
            ({ label, value, help }) => html`
              <div class="quality-metric-item">
                <div class="quality-metric-label"><span>${label}</span> ${helpIcon(help)}</div>
                <div class="quality-metric-value">${value}</div>
              </div>`
          )}
        </div>
        ${below}
      </div>`;
  }

  function quality({ assessment, completeness, cardinality, uniqueness, distribution }) {
    const share = (count, percentage) => `${count.toLocaleString()} (${percentage.toFixed(1)}%)`;
    const found = (list, level, mark) =>
      list.length > 0
        ? html`<div class="quality-issues">${list.map((item) => html`<div class="quality-issue-item ${level}">${mark} ${item}</div>`)}</div>`
        : "";
    const duplicates = uniqueness.topDuplicates ?? [];
    return html`
      <div class="quality-header">
        <div style="display: flex; align-items: center; gap: 8px;">
          ${title("🎯 Data Quality Assessment", look.title.quality)}
        </div>
        <div style="display: flex; align-items: center; gap: 8px;">
          <div class="quality-score-container">
            <span class="quality-score ${levelOf(assessment)}">
              ${assessment.qualityScore}/100 - ${assessment.qualityLevel}
            </span>
            <span class="beta-badge-profiling">Beta</span>
          </div>
          ${helpIcon("dataQualityAssessment")}
        </div>
      </div>
      ${found(assessment.issues, "error", "❌")}
      ${found(assessment.warnings, "warning", "⚠️")}
      ${qualitySection("📋 Completeness", [
        { label: "Non-Null %", value: `${completeness.nonNullPercentage.toFixed(1)}%`, help: "nonNullPercentage" },
        { label: "Fill Rate", value: `${completeness.fillRate.toFixed(1)}%`, help: "fillRate" },
        { label: "Missing Values", value: share(completeness.missingCount, completeness.missingPercentage), help: "missingValues" },
        completeness.emptyStringCount > 0 && {
          label: "Empty Strings",
          value: share(completeness.emptyStringCount, completeness.emptyStringPercentage),
          help: "emptyStrings",
        },
      ])}
      ${qualitySection(
        "🔢 Cardinality",
        [
          { label: "Cardinality Ratio", value: `${(cardinality.ratio * 100).toFixed(2)}%`, help: "cardinalityRatio" },
          { label: "Classification", value: cardinality.level, help: "classification" },
        ],
        html`<div class="quality-recommendation">💡 <strong>Recommendation:</strong> ${cardinality.recommendation}</div>`
      )}
      ${qualitySection(
        "🔍 Uniqueness",
        [
          { label: "Unique Values", value: `${uniqueness.uniquePercentage.toFixed(1)}%`, help: "uniqueValues" },
          { label: "Duplicate Count", value: share(uniqueness.duplicateCount, uniqueness.duplicatePercentage), help: "duplicateCount" },
          uniqueness.duplicatedDistinctValues > 0 && {
            label: "Duplicated Distinct Values",
            value: uniqueness.duplicatedDistinctValues.toLocaleString(),
            help: "duplicatedDistinctValues",
          },
        ],
        duplicates.length > 0
          ? html`
            <div style="margin-top: 10px;">
              <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 6px;">Top Duplicated Values:</div>
              <div class="quality-duplicates-list">
                ${duplicates.map(
                  ({ value, count, percentage }) => html`
                    <div class="quality-duplicate-item">
                      <span>${value}</span>
                      <span>${count.toLocaleString()} (${percentage}%)</span>
                    </div>`
                )}
              </div>
            </div>`
          : ""
      )}
      ${qualitySection("📊 Distribution Quality", [
        { label: "Evenness Score", value: `${(distribution.evennessScore * 100).toFixed(1)}%`, help: "evennessScore" },
        { label: "Distribution Type", value: distribution.skewness, help: "distributionType" },
        { label: "Shannon Entropy", value: distribution.shannonEntropy.toFixed(3), help: "shannonEntropy" },
      ])}`;
  }

  return {
    overview: ({ totalRows, uniqueValues, nullCount }) =>
      html`${tiles(
        [
          { label: "Total Rows", value: totalRows.toLocaleString(), help: "totalRowsProfiling" },
          { label: "Unique Values", value: uniqueValues.toLocaleString() },
          { label: "NULL/Empty", value: nullCount.toLocaleString() },
        ],
        look.figures
      )}`,

    cardsOf(field) {
      const cards = [];
      if (field.isNumeric && field.statistics?.isNumeric) {
        cards.push({ className: "statistics-card", inside: statistics(field.statistics) });
      }
      if (field.isDate && field.temporalAnalysis?.isDate) {
        cards.push({ className: "statistics-card", inside: temporal(field.temporalAnalysis) });
      }
      if (field.isString && field.stringAnalysis?.isString) {
        cards.push({ className: "statistics-card", inside: text(field.stringAnalysis, field.typeNote) });
      }
      if (field.qualityMetrics && !field.qualityMetrics.error) {
        const level = levelOf(field.qualityMetrics.assessment);
        cards.push({ className: `quality-card quality-${level}`, inside: quality(field.qualityMetrics) });
      }
      return cards;
    },
  };
}

if (typeof module !== "undefined") {
  module.exports = { createProfilingCards };
}
