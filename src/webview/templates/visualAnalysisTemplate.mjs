import { getNonce, getWebviewAsset, inlineScripts } from "../assetLoader.mjs";
import { escapeHtml, html, scriptJson } from "./escaping.mjs";
import { createHelpIconHtml } from "../qualityMetricHelp.mjs";
import { shownDate } from "../../qvdTemporalAnalysis.mjs";

/**
 * Generate HTML for visual analysis webview. The page loads nothing of the
 * webview's: its libraries are inlined, so it needs no webview resource URIs.
 * @param {string} extensionPath - The extension path
 * @param {object} fieldResult - The field profiling result
 * @param {string} qvdFileName - The QVD file name
 * @returns {string} HTML content for visual analysis
 */
export function getVisualAnalysisHtml(extensionPath, fieldResult, qvdFileName) {
  const nonce = getNonce();

  // The page's body is an html`...` literal, so every value in it is escaped, and
  // only HTML that html made, such as each help icon, goes in as it is. The field's
  // result comes back from the editor's page, and its text is the file's;
  // scriptJson() writes it into the script. Scripts and style elements run by nonce
  // only; style attributes are allowed, as the page's own markup sets many of them.
  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src-elem 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none';">
    <title>Profiling: ${escapeHtml(fieldResult.fieldName)}</title>
    <style nonce="${nonce}">
        ${getWebviewAsset(extensionPath, "tabulator.min.css")}
        ${getWebviewAsset(extensionPath, "shared.css")}
        ${getWebviewAsset(extensionPath, "analysisPanel.css")}
    </style>
</head>
<body>
    ${html`
    <h1>📊 ${fieldResult.fieldName}</h1>
    <div class="source">Source: ${qvdFileName}</div>
    
    <div class="stats-container">
        <div class="stat-item">
            <span class="stat-label">
                Total Rows
                ${createHelpIconHtml("totalRowsProfiling")}
            </span>
            <span class="stat-value">${fieldResult.totalRows.toLocaleString()}</span>
        </div>
        <div class="stat-item">
            <span class="stat-label">Unique Values</span>
            <span class="stat-value">${fieldResult.uniqueValues.toLocaleString()}</span>
        </div>
        <div class="stat-item">
            <span class="stat-label">NULL/Empty</span>
            <span class="stat-value">${fieldResult.nullCount.toLocaleString()}</span>
        </div>
    </div>
    
    ${
      fieldResult.isNumeric &&
      fieldResult.statistics &&
      fieldResult.statistics.isNumeric
        ? html`
    <div style="background-color: var(--vscode-textBlockQuote-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 15px; margin-bottom: 20px;">
        <h2 style="margin: 0 0 15px 0; font-size: 1.2em;">📈 Statistical Analysis</h2>
        
        <h3 style="margin: 0 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Descriptive Statistics</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">Min</span>
                <span class="stat-value">${fieldResult.statistics.descriptive.min.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Max</span>
                <span class="stat-value">${fieldResult.statistics.descriptive.max.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Mean</span>
                <span class="stat-value">${fieldResult.statistics.descriptive.mean.toFixed(
                  2
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Median</span>
                <span class="stat-value">${fieldResult.statistics.descriptive.median.toFixed(
                  2
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Sum</span>
                <span class="stat-value">${fieldResult.statistics.descriptive.sum.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Count</span>
                <span class="stat-value">${fieldResult.statistics.descriptive.count.toLocaleString()}</span>
            </div>
        </div>
        
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Spread Measures</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">Range</span>
                <span class="stat-value">${fieldResult.statistics.spread.range.toFixed(
                  2
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Std Dev</span>
                <span class="stat-value">${fieldResult.statistics.spread.stdDev.toFixed(
                  2
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Variance</span>
                <span class="stat-value">${fieldResult.statistics.spread.variance.toFixed(
                  2
                )}</span>
            </div>
        </div>
        
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Distribution Metrics</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">10th %ile</span>
                <span class="stat-value">${fieldResult.statistics.distribution.percentiles.p10.toFixed(
                  2
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">50th %ile (Median)</span>
                <span class="stat-value">${fieldResult.statistics.distribution.percentiles.p50.toFixed(
                  2
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">90th %ile</span>
                <span class="stat-value">${fieldResult.statistics.distribution.percentiles.p90.toFixed(
                  2
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Skewness</span>
                <span class="stat-value">${
                  fieldResult.statistics.distribution.skewness !== null
                    ? fieldResult.statistics.distribution.skewness.toFixed(3)
                    : "N/A"
                }</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Kurtosis</span>
                <span class="stat-value">${
                  fieldResult.statistics.distribution.kurtosis !== null
                    ? fieldResult.statistics.distribution.kurtosis.toFixed(3)
                    : "N/A"
                }</span>
            </div>
        </div>
    </div>
    `
        : ""
    }
    
    ${
      fieldResult.isDate &&
      fieldResult.temporalAnalysis &&
      fieldResult.temporalAnalysis.isDate
        ? html`
    <div style="background-color: var(--vscode-textBlockQuote-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 15px; margin-bottom: 20px;">
        <h2 style="margin: 0 0 15px 0; font-size: 1.2em;">📅 Temporal Analysis</h2>
        
        <h3 style="margin: 0 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Date Range</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">
                    Earliest
                    ${createHelpIconHtml("temporalEarliest")}
                </span>
                <span class="stat-value">${shownDate(
                  fieldResult.temporalAnalysis.range.earliest,
                  fieldResult.temporalAnalysis.range.timestamps
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Latest
                    ${createHelpIconHtml("temporalLatest")}
                </span>
                <span class="stat-value">${shownDate(
                  fieldResult.temporalAnalysis.range.latest,
                  fieldResult.temporalAnalysis.range.timestamps
                )}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Time Span
                    ${createHelpIconHtml("temporalTimeSpan")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.range.spanDescription}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Cadence
                    ${createHelpIconHtml("temporalCadence")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.cadence.description}</span>
            </div>
            ${
              fieldResult.temporalAnalysis.outliers
                ? html`
            <div class="stat-item" style="grid-column: span 2;">
                <span class="stat-label">
                    Left Out
                    ${createHelpIconHtml("temporalOutliers")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.outliers.description}</span>
            </div>
            `
                : ""
            }
            <div class="stat-item">
                <span class="stat-label">
                    Format
                    ${createHelpIconHtml("temporalFormat")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.range.format.formatDescription}</span>
            </div>
        </div>
        
        ${
          fieldResult.temporalAnalysis.distribution.byYear.length > 0
            ? html`
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">
            Yearly Distribution
            ${createHelpIconHtml("temporalYearlyDistribution")}
        </h3>
        <div class="stats-container" style="margin-bottom: 15px; max-height: 200px; overflow-y: auto; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));">
            ${fieldResult.temporalAnalysis.distribution.byYear
              .slice(0, 10)
              .map(
                (item) => html`
            <div class="stat-item">
                <span class="stat-label">${item.period}</span>
                <span class="stat-value">${item.count.toLocaleString()}</span>
            </div>
            `
              )}
        </div>
        `
            : ""
        }
        
        ${
          fieldResult.temporalAnalysis.distribution.byMonth.length > 0
            ? html`
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">
            Monthly Distribution
            ${createHelpIconHtml("temporalMonthlyDistribution")}
        </h3>
        <div class="stats-container" style="margin-bottom: 15px; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));">
            ${fieldResult.temporalAnalysis.distribution.byMonth
              .map(
                (item) => html`
            <div class="stat-item">
                <span class="stat-label">${item.period}</span>
                <span class="stat-value">${item.count.toLocaleString()}</span>
            </div>
            `
              )}
        </div>
        `
            : ""
        }
        
        ${
          fieldResult.temporalAnalysis.distribution.byDayOfWeek.length > 0
            ? html`
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">
            Day of Week Distribution
            ${createHelpIconHtml("temporalDayOfWeekDistribution")}
        </h3>
        <div class="stats-container" style="margin-bottom: 15px; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));">
            ${fieldResult.temporalAnalysis.distribution.byDayOfWeek
              .map(
                (item) => html`
            <div class="stat-item">
                <span class="stat-label">${item.period}</span>
                <span class="stat-value">${item.count.toLocaleString()}</span>
            </div>
            `
              )}
        </div>
        `
            : ""
        }
        
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Gap Analysis</h3>
        ${
          fieldResult.temporalAnalysis.gaps
            ? html`
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">
                    Has Gaps
                    ${createHelpIconHtml("temporalHasGaps")}
                </span>
                <span class="stat-value">${
                  fieldResult.temporalAnalysis.gaps.hasGaps ? "Yes" : "No"
                }</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Gap Count
                    ${createHelpIconHtml("temporalGapCount")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.gaps.gapCount.toLocaleString("en-US")}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Coverage
                    ${createHelpIconHtml("temporalCoverage")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.gaps.coverage.toFixed(1)}% (${fieldResult.temporalAnalysis.gaps.presentPeriods.toLocaleString("en-US")} of ${fieldResult.temporalAnalysis.gaps.expectedPeriods.toLocaleString("en-US")} ${fieldResult.temporalAnalysis.gaps.periodName})</span>
            </div>
            ${
              fieldResult.temporalAnalysis.gaps.largestGap
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    Largest Gap
                    ${createHelpIconHtml("temporalLargestGap")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.gaps.largestGap.description}</span>
            </div>
            `
                : ""
            }
        </div>
        `
            : html`
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">
                    Has Gaps
                    ${createHelpIconHtml("temporalHasGaps")}
                </span>
                <span class="stat-value">Not counted: no cadence</span>
            </div>
        </div>
        `
        }
        
        ${
          fieldResult.temporalAnalysis.trends
            ? html`
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Trend Analysis</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">
                    Trend Type
                    ${createHelpIconHtml("temporalTrendType")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.trends.trendType.replace(/_/g, " ")}</span>
            </div>
            <div class="stat-item" style="grid-column: span 2;">
                <span class="stat-label">
                    Description
                    ${createHelpIconHtml("temporalTrendDescription")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.trends.description}</span>
            </div>
        </div>
        `
            : ""
        }
        
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Data Quality</h3>
        <div class="stats-container">
            <div class="stat-item">
                <span class="stat-label">
                    Valid Dates
                    ${createHelpIconHtml("temporalValidDates")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.quality.validDateCount.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Invalid Dates
                    ${createHelpIconHtml("temporalInvalidDates")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.quality.invalidDateCount.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">Null Count</span>
                <span class="stat-value">${fieldResult.temporalAnalysis.quality.nullCount.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Valid %
                    ${createHelpIconHtml("temporalValidPercentage")}
                </span>
                <span class="stat-value">${fieldResult.temporalAnalysis.quality.validPercentage.toFixed(
                  1
                )}%</span>
            </div>
        </div>
    </div>
    `
        : ""
    }
    
    ${
      fieldResult.isString &&
      fieldResult.stringAnalysis &&
      fieldResult.stringAnalysis.isString
        ? html`
    <div style="background-color: var(--vscode-textBlockQuote-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 15px; margin-bottom: 20px;">
        <h2 style="margin: 0 0 15px 0; font-size: 1.2em;">📝 String Analysis</h2>
        ${fieldResult.typeNote ? html`<p style="margin: 0 0 15px 0; color: var(--vscode-descriptionForeground);">ℹ️ ${fieldResult.typeNote}</p>` : ""}
        
        <h3 style="margin: 0 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Length Statistics</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">
                    Min Length
                    ${createHelpIconHtml("stringMinLength")}
                </span>
                <span class="stat-value">${fieldResult.stringAnalysis.lengthStats.min.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Max Length
                    ${createHelpIconHtml("stringMaxLength")}
                </span>
                <span class="stat-value">${fieldResult.stringAnalysis.lengthStats.max.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Avg Length
                    ${createHelpIconHtml("stringAvgLength")}
                </span>
                <span class="stat-value">${fieldResult.stringAnalysis.lengthStats.average.toLocaleString()}</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Most Common Length
                    ${createHelpIconHtml("stringMostCommonLength")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.lengthStats.mostCommon
                } (${
            fieldResult.stringAnalysis.lengthStats.mostCommonCount
          }x)</span>
            </div>
        </div>
        
        ${
          fieldResult.stringAnalysis.patterns &&
          (fieldResult.stringAnalysis.patterns.prefixes.length > 0 ||
            fieldResult.stringAnalysis.patterns.suffixes.length > 0)
            ? html`
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Pattern Detection</h3>
        ${
          fieldResult.stringAnalysis.patterns.prefixes.length > 0
            ? html`
        <div style="margin-bottom: 10px;">
            <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px; display: flex; align-items: center; gap: 4px;">
                Common Prefixes:
                ${createHelpIconHtml("stringCommonPrefixes")}
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 8px;">
                ${fieldResult.stringAnalysis.patterns.prefixes
                  .slice(0, 5)
                  .map(
                    (p) => html`
                    <span style="background-color: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: 4px 8px; border-radius: 3px; font-size: 0.85em;">
                        "${p.prefix}" (${p.count}x, ${
                      p.percentage
                    }%)
                    </span>
                `
                  )}
            </div>
        </div>
        `
            : ""
        }
        ${
          fieldResult.stringAnalysis.patterns.suffixes.length > 0
            ? html`
        <div style="margin-bottom: 15px;">
            <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px; display: flex; align-items: center; gap: 4px;">
                Common Suffixes:
                ${createHelpIconHtml("stringCommonSuffixes")}
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 8px;">
                ${fieldResult.stringAnalysis.patterns.suffixes
                  .slice(0, 5)
                  .map(
                    (s) => html`
                    <span style="background-color: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: 4px 8px; border-radius: 3px; font-size: 0.85em;">
                        "${s.suffix}" (${s.count}x, ${
                      s.percentage
                    }%)
                    </span>
                `
                  )}
            </div>
        </div>
        `
            : ""
        }
        `
            : ""
        }
        
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Character Composition</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">
                    Alphanumeric
                    ${createHelpIconHtml("stringAlphanumeric")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .alphanumericPercentage
                }%</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Alphabetic
                    ${createHelpIconHtml("stringAlphabetic")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .alphabeticPercentage
                }%</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Numeric
                    ${createHelpIconHtml("stringNumeric")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .numericPercentage
                }%</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Special Chars
                    ${createHelpIconHtml("stringSpecialChars")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .specialCharPercentage
                }%</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Whitespace
                    ${createHelpIconHtml("stringWhitespace")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .whitespacePercentage
                }%</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Non-ASCII
                    ${createHelpIconHtml("stringNonAscii")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .nonAsciiPercentage
                }%</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Leading Whitespace
                    ${createHelpIconHtml("stringLeadingWhitespace")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .leadingWhitespaceCount
                }</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Trailing Whitespace
                    ${createHelpIconHtml("stringTrailingWhitespace")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.characterComposition
                    .trailingWhitespaceCount
                }</span>
            </div>
        </div>
        
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Case Analysis</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            <div class="stat-item">
                <span class="stat-label">
                    Uppercase
                    ${createHelpIconHtml("stringUppercase")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.caseAnalysis.uppercaseCount
                } (${
            fieldResult.stringAnalysis.caseAnalysis.uppercasePercentage
          }%)</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Lowercase
                    ${createHelpIconHtml("stringLowercase")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.caseAnalysis.lowercaseCount
                } (${
            fieldResult.stringAnalysis.caseAnalysis.lowercasePercentage
          }%)</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Mixed Case
                    ${createHelpIconHtml("stringMixedCase")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.caseAnalysis.mixedCaseCount
                } (${
            fieldResult.stringAnalysis.caseAnalysis.mixedCasePercentage
          }%)</span>
            </div>
            <div class="stat-item">
                <span class="stat-label">
                    Title Case
                    ${createHelpIconHtml("stringTitleCase")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.caseAnalysis.titleCaseCount
                } (${
            fieldResult.stringAnalysis.caseAnalysis.titleCasePercentage
          }%)</span>
            </div>
        </div>
        
        ${
          fieldResult.stringAnalysis.formatDetection &&
          (fieldResult.stringAnalysis.formatDetection.email.count > 0 ||
            fieldResult.stringAnalysis.formatDetection.phone.count > 0 ||
            fieldResult.stringAnalysis.formatDetection.ssn.count > 0 ||
            fieldResult.stringAnalysis.formatDetection.ssn.unconfirmed ||
            fieldResult.stringAnalysis.formatDetection.url.count > 0 ||
            fieldResult.stringAnalysis.formatDetection.dateString.count > 0)
            ? html`
        <h3 style="margin: 15px 0 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">Format Detection</h3>
        <div class="stats-container" style="margin-bottom: 15px;">
            ${
              fieldResult.stringAnalysis.formatDetection.email.count > 0
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    Email Addresses
                    ${createHelpIconHtml("stringEmailFormat")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.formatDetection.email.count
                } (${
                    fieldResult.stringAnalysis.formatDetection.email.percentage
                  }%)</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.phone.count > 0
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    Phone Numbers
                    ${createHelpIconHtml("stringPhoneFormat")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.formatDetection.phone.count
                } (${
                    fieldResult.stringAnalysis.formatDetection.phone.percentage
                  }%)</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.phone.count > 0
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    Phone Countries
                    ${createHelpIconHtml("stringPhoneCountries")}
                </span>
                <span class="stat-value">${Object.entries(
                  fieldResult.stringAnalysis.formatDetection.phone.countryBreakdown
                )
                  .map(([country, rows]) => `${country}:\u00A0${rows}`)
                  .join(", ")}</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.ssn.count > 0
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    SSN/ID Numbers
                    ${createHelpIconHtml("stringSsnFormat")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.formatDetection.ssn.count
                } (${
                    fieldResult.stringAnalysis.formatDetection.ssn.percentage
                  }%)</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.ssn.count > 0
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    ID Countries
                    ${createHelpIconHtml("stringIdCountries")}
                </span>
                <span class="stat-value">${Object.entries(
                  fieldResult.stringAnalysis.formatDetection.ssn.countryBreakdown
                )
                  .map(([country, rows]) => `${country}:\u00A0${rows}`)
                  .join(", ")}</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.ssn.checkDigits
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    ID Check Digits
                    ${createHelpIconHtml("stringIdCheckDigits")}
                </span>
                <span class="stat-value">${fieldResult.stringAnalysis.formatDetection.ssn.checkDigits.passing} valid, ${
                  fieldResult.stringAnalysis.formatDetection.ssn.checkDigits.failing
                } not</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.ssn.unconfirmed
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    Unconfirmed IDs
                    ${createHelpIconHtml("stringUnconfirmedIds")}
                </span>
                <span class="stat-value">${fieldResult.stringAnalysis.formatDetection.ssn.unconfirmed.count} (${
                  fieldResult.stringAnalysis.formatDetection.ssn.unconfirmed.percentage
                }%)</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.url.count > 0
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    URLs
                    ${createHelpIconHtml("stringUrlFormat")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.formatDetection.url.count
                } (${
                    fieldResult.stringAnalysis.formatDetection.url.percentage
                  }%)</span>
            </div>
            `
                : ""
            }
            ${
              fieldResult.stringAnalysis.formatDetection.dateString.count > 0
                ? html`
            <div class="stat-item">
                <span class="stat-label">
                    Date Strings
                    ${createHelpIconHtml("stringDateFormat")}
                </span>
                <span class="stat-value">${
                  fieldResult.stringAnalysis.formatDetection.dateString.count
                } (${
                    fieldResult.stringAnalysis.formatDetection.dateString
                      .percentage
                  }%)</span>
            </div>
            `
                : ""
            }
        </div>
        ${
          fieldResult.stringAnalysis.formatDetection.email.samples.length > 0
            ? html`
        <div style="margin-top: 10px;">
            <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px;">Sample Email Addresses:</div>
            <div style="font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-foreground);">
                ${fieldResult.stringAnalysis.formatDetection.email.samples
                  .slice(0, 3)
                  .map(
                    (s) => html`<div style="padding: 2px 0;">${s}</div>`
                  )}
            </div>
        </div>
        `
            : ""
        }
        ${
          fieldResult.stringAnalysis.formatDetection.phone.samples.length > 0
            ? html`
        <div style="margin-top: 10px;">
            <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px;">Sample Phone Numbers:</div>
            <div style="font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-foreground);">
                ${fieldResult.stringAnalysis.formatDetection.phone.samples
                  .slice(0, 3)
                  .map(
                    (s) => html`<div style="padding: 2px 0;">${s}</div>`
                  )}
            </div>
        </div>
        `
            : ""
        }
        ${
          fieldResult.stringAnalysis.formatDetection.url.samples.length > 0
            ? html`
        <div style="margin-top: 10px;">
            <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 5px;">Sample URLs:</div>
            <div style="font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-foreground);">
                ${fieldResult.stringAnalysis.formatDetection.url.samples
                  .slice(0, 3)
                  .map(
                    (s) => html`<div style="padding: 2px 0;">${s}</div>`
                  )}
            </div>
        </div>
        `
            : ""
        }
        `
            : ""
        }
    </div>
    `
        : ""
    }
    
    ${
      fieldResult.qualityMetrics && !fieldResult.qualityMetrics.error
        ? html`
    <div class="quality-card quality-${
      fieldResult.qualityMetrics.assessment.color === "green"
        ? "good"
        : fieldResult.qualityMetrics.assessment.color === "yellow"
        ? "warning"
        : "error"
    }">
        <div class="quality-header">
            <div style="display: flex; align-items: center; gap: 8px;">
                <h2 style="margin: 0; font-size: 1.2em;">🎯 Data Quality Assessment</h2>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
                <div class="quality-score-container">
                    <span class="quality-score ${
                      fieldResult.qualityMetrics.assessment.color === "green"
                        ? "good"
                        : fieldResult.qualityMetrics.assessment.color ===
                          "yellow"
                        ? "warning"
                        : "error"
                    }">
                        ${
                          fieldResult.qualityMetrics.assessment.qualityScore
                        }/100 - ${fieldResult.qualityMetrics.assessment.qualityLevel}
                    </span>
                    <span class="beta-badge-profiling">Beta</span>
                </div>
                ${createHelpIconHtml("dataQualityAssessment")}
            </div>
        </div>
        
        ${
          fieldResult.qualityMetrics.assessment.issues.length > 0
            ? html`
        <div class="quality-issues">
            ${fieldResult.qualityMetrics.assessment.issues
              .map(
                (issue) =>
                  html`<div class="quality-issue-item error">❌ ${issue}</div>`
              )}
        </div>
        `
            : ""
        }
        
        ${
          fieldResult.qualityMetrics.assessment.warnings.length > 0
            ? html`
        <div class="quality-issues">
            ${fieldResult.qualityMetrics.assessment.warnings
              .map(
                (warning) =>
                  html`<div class="quality-issue-item warning">⚠️ ${warning}</div>`
              )}
        </div>
        `
            : ""
        }
        
        <div class="quality-section">
            <h3 style="margin: 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">📋 Completeness</h3>
            <div class="quality-metric-grid">
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Non-Null %</span>
                        ${createHelpIconHtml("nonNullPercentage")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.completeness.nonNullPercentage.toFixed(
                      1
                    )}%</div>
                </div>
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Fill Rate</span>
                        ${createHelpIconHtml("fillRate")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.completeness.fillRate.toFixed(
                      1
                    )}%</div>
                </div>
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Missing Values</span>
                        ${createHelpIconHtml("missingValues")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.completeness.missingCount.toLocaleString()} (${fieldResult.qualityMetrics.completeness.missingPercentage.toFixed(
            1
          )}%)</div>
                </div>
                ${
                  fieldResult.qualityMetrics.completeness.emptyStringCount > 0
                    ? html`
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Empty Strings</span>
                        ${createHelpIconHtml("emptyStrings")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.completeness.emptyStringCount.toLocaleString()} (${fieldResult.qualityMetrics.completeness.emptyStringPercentage.toFixed(
                        1
                      )}%)</div>
                </div>
                `
                    : ""
                }
            </div>
        </div>
        
        <div class="quality-section">
            <h3 style="margin: 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">🔢 Cardinality</h3>
            <div class="quality-metric-grid">
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Cardinality Ratio</span>
                        ${createHelpIconHtml("cardinalityRatio")}
                    </div>
                    <div class="quality-metric-value">${(
                      fieldResult.qualityMetrics.cardinality.ratio * 100
                    ).toFixed(2)}%</div>
                </div>
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Classification</span>
                        ${createHelpIconHtml("classification")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.cardinality.level}</div>
                </div>
            </div>
            <div class="quality-recommendation">
                💡 <strong>Recommendation:</strong> ${fieldResult.qualityMetrics.cardinality.recommendation}
            </div>
        </div>
        
        <div class="quality-section">
            <h3 style="margin: 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">🔍 Uniqueness</h3>
            <div class="quality-metric-grid">
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Unique Values</span>
                        ${createHelpIconHtml("uniqueValues")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.uniqueness.uniquePercentage.toFixed(
                      1
                    )}%</div>
                </div>
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Duplicate Count</span>
                        ${createHelpIconHtml("duplicateCount")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.uniqueness.duplicateCount.toLocaleString()} (${fieldResult.qualityMetrics.uniqueness.duplicatePercentage.toFixed(
            1
          )}%)</div>
                </div>
                ${
                  fieldResult.qualityMetrics.uniqueness
                    .duplicatedDistinctValues > 0
                    ? html`
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Duplicated Distinct Values</span>
                        ${createHelpIconHtml("duplicatedDistinctValues")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.uniqueness.duplicatedDistinctValues.toLocaleString()}</div>
                </div>
                `
                    : ""
                }
            </div>
            ${
              fieldResult.qualityMetrics.uniqueness.topDuplicates &&
              fieldResult.qualityMetrics.uniqueness.topDuplicates.length > 0
                ? html`
            <div style="margin-top: 10px;">
                <div style="font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 6px;">Top Duplicated Values:</div>
                <div style="max-height: 200px; overflow-y: auto;">
                    ${fieldResult.qualityMetrics.uniqueness.topDuplicates
                      .map(
                        (dup) => html`
                    <div style="display: flex; justify-content: space-between; padding: 4px 8px; font-size: 0.85em; border-bottom: 1px solid var(--vscode-panel-border);">
                        <span>${dup.value}</span>
                        <span>${dup.count.toLocaleString()} (${
                          dup.percentage
                        }%)</span>
                    </div>
                    `
                      )}
                </div>
            </div>
            `
                : ""
            }
        </div>
        
        <div class="quality-section">
            <h3 style="margin: 10px 0; font-size: 1em; color: var(--vscode-descriptionForeground);">📊 Distribution Quality</h3>
            <div class="quality-metric-grid">
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Evenness Score</span>
                        ${createHelpIconHtml("evennessScore")}
                    </div>
                    <div class="quality-metric-value">${(
                      fieldResult.qualityMetrics.distribution.evennessScore *
                      100
                    ).toFixed(1)}%</div>
                </div>
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Distribution Type</span>
                        ${createHelpIconHtml("distributionType")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.distribution.skewness}</div>
                </div>
                <div class="quality-metric-item">
                    <div class="quality-metric-label">
                        <span>Shannon Entropy</span>
                        ${createHelpIconHtml("shannonEntropy")}
                    </div>
                    <div class="quality-metric-value">${fieldResult.qualityMetrics.distribution.shannonEntropy.toFixed(
                      3
                    )}</div>
                </div>
            </div>
        </div>
    </div>
    `
        : ""
    }
    
    ${
      fieldResult.isNumeric &&
      fieldResult.statistics &&
      fieldResult.statistics.isNumeric
        ? html`
    <div style="margin: 15px 0; display: flex; gap: 10px; justify-content: center;">
        <button id="btn-histogram" class="chart-toggle-btn active" style="padding: 8px 16px; border: 1px solid var(--vscode-button-border); background: var(--vscode-button-background); color: var(--vscode-button-foreground); cursor: pointer; border-radius: 3px;">Histogram</button>
        <button id="btn-frequency" class="chart-toggle-btn" style="padding: 8px 16px; border: 1px solid var(--vscode-button-border); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); cursor: pointer; border-radius: 3px;">Frequency Chart</button>
    </div>
    `
        : ""
    }
    
    <div class="chart-container">
        <canvas id="profiling-chart"></canvas>
    </div>
    
    <div class="table-container">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
            <div class="table-title">Value Distribution</div>
            ${
              fieldResult.truncated
                ? html`<span style="color: var(--vscode-descriptionForeground); font-size: 0.85em;">Showing top ${
                    fieldResult.truncatedAt
                  } unique values ${createHelpIconHtml(
                    "truncatedDistribution"
                  )}</span>`
                : ""
            }
        </div>
        <div id="profiling-table"></div>
    </div>
    `}
    
    ${inlineScripts(extensionPath, nonce, ["tabulator.min.js", "chart.umd.js", "chartColors.js", "histogramView.js"])}
    
    <script nonce="${nonce}">
        const fieldResult = ${scriptJson(fieldResult)};
    </script>
    
    ${inlineScripts(extensionPath, nonce, ["analysisPanel.js"])}
</body>
</html>`;
}
