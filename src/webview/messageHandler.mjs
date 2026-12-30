import * as vscode from "vscode";
import { basename, dirname, join } from "path";
import { homedir } from "os";
import { writeFileSync } from "fs";
import DataExporter from "../exporters/index.mjs";
import { describeTimeShifts } from "../exporters/zonedTimestamps.mjs";
import { profileFile, generateQvsScript } from "../qvdProfiler.mjs";
import { shownDate } from "../qvdTemporalAnalysis.mjs";
import { failedRead, isReadError, readLanes } from "../qvdReader.mjs";
import { pageSizeMessage } from "./pageSize.mjs";
import { getVisualAnalysisHtml } from "./templates/visualAnalysisTemplate.mjs";
import { markdownText } from "./templates/escaping.mjs";
import { describeReadRefusal } from "../memoryGuard.mjs";
import { runExport } from "../exportRun.mjs";
import { shownFile } from "../shownFile.mjs";
import { readFailureOf } from "../exportSource.mjs";
import {
  createJobSlot,
  describeExportProgress,
  describeProfileProgress,
  describeRunningJob,
  withJobProgress,
} from "../editorJobs.mjs";
import logger from "../logger.mjs";
import { tell, tellError, tellWarning, withProgress } from "../notices.mjs";

/**
 * Say why reading a file for profiling failed
 * Profiling reads every row of its fields, so no row count is offered.
 * @param {object} result - The failed read, as failedRead() gives it
 * @returns {string} The message
 */
export function profileReadFailure(result) {
  const why = result.refusal ? describeReadRefusal(result.refusal, { offerRows: false }) : result.error;
  return `Failed to read QVD: ${why}`;
}

/**
 * Say why profiling failed
 * @param {Error} error - What profileFile() threw
 * @returns {string} The message
 */
export function profilingFailure(error) {
  if (error?.profileMessage) {
    // Too little memory left for the largest field's distinct values, or the file
    // changed while it was read
    return error.profileMessage;
  }
  if (isReadError(error)) {
    return profileReadFailure(failedRead(error));
  }
  return `Profiling failed: ${error?.message ?? error}`;
}

/**
 * Where a file made from a QVD is suggested to go, when not to the QVD's own folder
 * @returns {string} The first folder open in VS Code that is on disk, or the user's own: a
 *   folder on a server has a path too, but on this computer that is another place, if any
 */
function folderForFiles() {
  const onDisk = vscode.workspace.workspaceFolders?.find(({ uri }) => uri.scheme === "file");
  return onDisk?.uri.fsPath ?? homedir();
}

/**
 * Tell the user where a file was saved, with a button that opens the folder it is in
 *
 * Not to be waited for: VS Code answers a message with a button once the button is clicked
 * or the message closed, which may be hours later, or never. What saved the file is over.
 * @param {string} text - What to tell
 * @param {string} savedPath - The file
 * @returns {Promise<void>} Resolves once the message is answered
 */
async function tellSaved(text, savedPath) {
  const action = await tell(text, "Open Folder");
  if (action === "Open Folder") {
    vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(dirname(savedPath)));
  }
}

/**
 * Create and configure the message handler for webview messages
 * @param {object} webviewPanel - The webview panel
 * @param {string|import('../shownFile.mjs').ShownFile} filePath - The QVD file: the path of one
 *   on disk, or the file as the editor shows it
 * @param {object} qvdReader - The QVD reader instance
 * @param {object} context - The extension context
 * @param {Function} updateWebviewFn - Function to update the webview
 * @param {{servePage: Function, cancel: Function}|null} pages - Answers the Data tab's
 *   requests for pages, as createPageServer() makes it; null where nothing asks for them
 * @param {AbortSignal} [signal] - Aborted once the editor is closed, giving its reads up
 * @param {import('./fileFollower.mjs').FileFollower|null} [follower] - Follows the file on
 *   disk; null for an editor on anything else
 */
export function setupMessageHandler(
  webviewPanel,
  filePath,
  qvdReader,
  context,
  updateWebviewFn,
  pages,
  signal,
  follower
) {
  const file = shownFile(filePath);
  // One export or profiling run at a time in this editor, which the page shows as busy
  const jobs = createJobSlot();
  // A closed editor's panel throws whatever it is asked, and there is no page left to tell
  const post = (message) => {
    if (!signal?.aborted) {
      webviewPanel.webview.postMessage(message);
    }
  };
  const postJobState = () => {
    if (signal?.aborted) {
      return;
    }
    try {
      const busy = jobs.busy();
      Promise.resolve(
        webviewPanel.webview.postMessage?.({ command: "jobState", busy, text: describeRunningJob(busy) })
      ).catch(() => {});
    } catch {
      // The editor's page is gone: there is nothing to tell
    }
  };
  const takeJob = (kind) => {
    const release = jobs.take(kind);
    if (!release) {
      return null;
    }
    postJobState();
    return () => {
      release();
      postJobState();
    };
  };
  const stillRunning = () =>
    `${describeRunningJob(jobs.busy())}. Wait for it to finish, or cancel it, before you start another.`;
  // Whether the file is another one than the page shows. A file that is gone, or that
  // another program holds, fails to read, and says so itself. One that isn't on disk is
  // read from the copy the page was made from, whatever has become of it since.
  const fileHasChanged = async () => file.onDisk && (await follower?.compare()) === "changed";
  const progressOf = (title) => ({
    window: { withProgress },
    location: vscode.ProgressLocation.Notification,
    title,
    signal,
  });

  webviewPanel.webview.onDidReceiveMessage(async (message) => {
    switch (message.command) {
      case "jobState":
        // The page asks once it loads, as it may load again while a job runs
        postJobState();
        break;
      case "log": {
        // Handle logging from webview
        const level = message.level || "log";
        const logMessage = `[Webview] ${message.message}`;

        switch (level) {
          case "error":
            logger.error(logMessage, message.data);
            break;
          case "warn":
            logger.warn(logMessage, message.data);
            break;
          default:
            logger.log(logMessage, message.data);
        }
        break;
      }
      case "openAbout":
        vscode.commands.executeCommand("ctrl-q-qvd-viewer.about");
        break;
      case "openDocumentation":
        vscode.commands.executeCommand("ctrl-q-qvd-viewer.openDocumentation");
        break;
      case "reportIssue":
        vscode.commands.executeCommand("ctrl-q-qvd-viewer.reportIssue");
        break;
      case "openSettings":
        // The one setting a page names, such as the rows a failed read was asked for,
        // as long as it is the extension's own; otherwise all of the extension's
        vscode.commands.executeCommand(
          "workbench.action.openSettings",
          typeof message.setting === "string" && message.setting.startsWith("ctrl-q-qvd-viewer.")
            ? message.setting
            : "ctrl-q-qvd-viewer"
        );
        break;
      case "showLogs":
        logger.show();
        break;
      case "retry":
      case "fetchAgain":
        // Show the file again, as opening it would. A retry that fails too
        // replaces the page with why.
        await updateWebviewFn(filePath, webviewPanel.webview, { signal });
        break;
      case "fileState":
        // The page asks once it loads: it may load again long after it was made, such as
        // when its editor is moved to another window
        post(pageSizeMessage(vscode));
        await follower?.take(message);
        break;
      case "refresh":
      case "showFile":
        // The file as it is now: see fileFollower.mjs
        await follower?.take(message);
        break;
      case "page":
        // A page of the Data tab's grid; pageRows, pageFailed, pageCancelled or pageStale answers it
        await pages?.servePage(message);
        break;
      case "cancelPage":
        pages?.cancel(message.requestId);
        break;
      case "copyToClipboard":
        // Copy text to clipboard using VS Code API
        await vscode.env.clipboard.writeText(message.text);
        break;
      case "exportData": {
        // Export data to selected format
        const format = message.format;
        // Qlik inline script and PostgreSQL export as many rows as the user chooses
        const rowsChosen = format === "qlik" || format === "postgres";
        const releaseJob = takeJob("export");
        if (!releaseJob) {
          tellWarning(stillRunning());
          break;
        }
        // It exports the file as it is now, which the page is told of if it is another one.
        // For one that isn't on disk that is the copy the page shows, whatever is shown later.
        follower?.wake();
        const held = file.hold();
        try {
          if (!held) {
            logger.log(`Nothing to export: ${file.where} isn't shown any more`);
            break;
          }
          let maxRows = 0; // Default: export all rows

          // Asked before the read, from the header, so that only the rows to
          // export are read and priced
          if (rowsChosen) {
            let totalRows;
            try {
              totalRows = await qvdReader.rowCount(held.path, { signal });
            } catch (error) {
              if (error?.name !== "AbortError") {
                tellError(file.clean(`Failed to read QVD for export: ${error.message}`));
              }
              break;
            }
            const formatLabel = DataExporter.formatLabel(format);
            const rowCountInput = await vscode.window.showQuickPick(
              [
                { label: "100 rows", value: "100" },
                { label: "500 rows", value: "500" },
                { label: "1,000 rows", value: "1000" },
                { label: "5,000 rows", value: "5000" },
                { label: "10,000 rows", value: "10000" },
                {
                  label: `All rows (${totalRows.toLocaleString()})`,
                  value: "0",
                },
                { label: "Custom...", value: "custom" },
              ],
              {
                placeHolder: "Select number of rows to export",
                title: `${formatLabel} Export`,
              }
            );

            if (!rowCountInput) {
              // User cancelled
              break;
            }

            if (rowCountInput.value === "custom") {
              // Ask for custom value
              const customInput = await vscode.window.showInputBox({
                prompt: "Enter number of rows to export",
                placeHolder: "e.g., 500",
                validateInput: (value) => {
                  const num = parseInt(value, 10);
                  if (isNaN(num) || num < 1) {
                    return "Please enter a positive integer";
                  }
                  if (num > totalRows) {
                    return `Value cannot exceed total rows (${totalRows})`;
                  }
                  return null;
                },
              });

              if (!customInput) {
                // User cancelled
                break;
              }

              maxRows = parseInt(customInput, 10);
            } else {
              maxRows = parseInt(rowCountInput.value, 10);
            }
          }

          // The rows are read a chunk at a time as they are written, in the lane of
          // large reads; what the export holds is booked once its questions are answered
          let timeShifts = null;
          const job = await withJobProgress(
            progressOf(`Exporting ${file.name} to ${DataExporter.formatLabel(format)}`),
            ({ signal: jobSignal, report }) =>
              runExport({
                filePath: held.path,
                suggestedName: file.stem,
                format,
                maxRows,
                vscode,
                workspaceFolder: folderForFiles(),
                signal: jobSignal,
                lane: readLanes.large,
                report: (shifts) => {
                  timeShifts = shifts;
                },
                warn: (message) => logger.warn(message),
                // A pass's start shows at once, so the notification says which pass it is in
                // Its text is made only when it shows: most chunks' are dropped by the throttle
                onProgress: (progress) => report(() => describeExportProgress(progress), progress.rows === 0),
              })
          );
          if (job.cancelled) {
            // Its file was removed, and any file it was to replace left as it was
            logger.log(`Export cancelled: ${file.where}`);
            tell("Export cancelled. No file was written or changed.");
            break;
          }
          const savedPath = job.value;

          if (savedPath) {
            // Timestamps DST moved or left ambiguous are told, and the first few logged
            const note = timeShifts ? describeTimeShifts(timeShifts) : "";
            if (timeShifts) {
              logger.log(
                `Exported the timestamps as instants, read in ${timeShifts.timeZone}`,
                note ? timeShifts : null
              );
            }
            // Not awaited, so that the export ends
            tellSaved(
              note ? `Data exported to ${savedPath}. ${note}` : `Data exported to ${savedPath}`,
              savedPath
            );
          }
        } catch (error) {
          if (signal?.aborted) {
            // The editor was closed: the export stops at its next chunk, and its file is
            // removed, however its exporter reports that
            logger.log(`Export given up, because its editor was closed: ${file.where}`);
          } else if (error?.setting) {
            // A setting the export can't use: not awaited, so that the export ends
            tellError(file.clean(`Export failed: ${error.message}`), "Open Settings").then((action) => {
              if (action === "Open Settings") {
                vscode.commands.executeCommand("workbench.action.openSettings", error.setting);
              }
            });
          } else {
            // A QVD that can't be read says so, rather than which format failed
            const readError = readFailureOf(error);
            tellError(
              file.clean(readError ? readError.message : `Export failed: ${error.message}`)
            );
          }
        } finally {
          held?.release();
          releaseJob();
        }
        break;
      }
      case "profileFields": {
        // Profile selected fields and return distribution data. Only those fields
        // are read, a chunk of rows at a time, one field after another.
        const fieldNames = Array.isArray(message.fieldNames) ? message.fieldNames : [];
        const releaseJob = takeJob("profile");
        if (!releaseJob) {
          post({ command: "profilingError", error: stillRunning() });
          break;
        }
        const held = file.hold();
        try {
          if (!held) {
            logger.log(`Nothing to profile: ${file.where} isn't shown any more`);
            post({ command: "profilingCancelled" });
            break;
          }
          // The results would describe another file than the rest of the page, and showing
          // that file would clear them. It may change while profiling waits for its turn, too.
          let hasChanged = await fileHasChanged();
          const job = hasChanged
            ? null
            : await withJobProgress(progressOf(`Profiling ${file.name}`), ({ signal: jobSignal, report }) => {
                // Shown at once, and Cancel with it, as profiling asks nothing first and may
                // wait for another large read to finish
                report("Starting…");
                return readLanes.large.run(
                  async () => {
                    hasChanged = await fileHasChanged();
                    return hasChanged
                      ? null
                      : profileFile(held.path, fieldNames, {
                          maxUniqueValues: message.maxUniqueValues || 1000,
                          signal: jobSignal,
                          onProgress: (progress) => report(() => describeProfileProgress(progress), progress.rows === 0),
                        });
                  },
                  { signal: jobSignal }
                );
              });
          if (hasChanged) {
            logger.log(`Profiling didn't start, because the file has changed: ${file.where}`);
            post({ command: "profilingStale" });
            break;
          }
          if (job.cancelled) {
            logger.log(`Profiling cancelled: ${file.where}`);
            post({ command: "profilingCancelled" });
            break;
          }
          if (!held.isShown()) {
            // The page was made again from a newer copy, which these results don't describe
            logger.log(`The page has changed since profiling started, so its results aren't shown: ${file.where}`);
            break;
          }
          post({
            command: "profilingResults",
            results: job.value,
          });
        } catch (error) {
          if (error?.name === "AbortError" && signal?.aborted) {
            // The editor was closed: there is no page to tell
            logger.log(`Profiling given up, because its editor was closed: ${file.where}`);
          } else {
            post({
              command: "profilingError",
              error: file.clean(profilingFailure(error)),
            });
          }
        } finally {
          held?.release();
          releaseJob();
        }
        break;
      }
      case "exportProfilingQvs":
        // Export profiling data as QVS script
        try {
          const defaultName = `${file.stem}_profiling.qvs`;

          // Ask for delimiter
          const delimiterChoice = await vscode.window.showQuickPick(
            [
              {
                label: "Tab (\\t)",
                value: "tab",
                description: "Good general purpose delimiter",
              },
              {
                label: "Pipe (|)",
                value: "pipe",
                description: "Recommended when data contains commas",
              },
              {
                label: "Comma (,)",
                value: "comma",
                description: "Standard CSV-style",
              },
              {
                label: "Semicolon (;)",
                value: "semicolon",
                description: "Alternative to comma",
              },
            ],
            {
              placeHolder: "Select delimiter for QVS script",
              title: "QVS Export - Delimiter",
            }
          );

          if (!delimiterChoice) {
            // User cancelled
            break;
          }

          // Ask for max rows per field
          const maxRowsChoice = await vscode.window.showQuickPick(
            [
              { label: "Top 20 values", value: "20" },
              { label: "Top 100 values", value: "100" },
              { label: "Top 1,000 values", value: "1000" },
              { label: "Top 10,000 values", value: "10000" },
              { label: "All values (complete)", value: "0" },
            ],
            {
              placeHolder: "Select how many values to export per field",
              title: "QVS Export - Rows per Field",
            }
          );

          if (!maxRowsChoice) {
            // User cancelled
            break;
          }

          const saveUri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(join(file.folder() ?? folderForFiles(), defaultName)),
            filters: {
              "Qlik Script Files": ["qvs"],
              "All Files": ["*"],
            },
          });

          if (saveUri) {
            const qvsContent = generateQvsScript(
              message.profilingResults,
              file.name,
              {
                delimiter: delimiterChoice.value,
                maxRows: parseInt(maxRowsChoice.value, 10),
              }
            );
            writeFileSync(saveUri.fsPath, qvsContent, "utf8");

            tellSaved(`Profiling script exported to ${basename(saveUri.fsPath)}`, saveUri.fsPath);
          }
        } catch (error) {
          tellError(
            `Failed to export profiling script: ${error.message}`
          );
        }
        break;
      case "openProfilingInWindow":
        // Open profiling results in a new editor window
        try {
          const fieldResult = message.fieldResult;
          const displayType = message.displayType || "markdown";

          if (displayType === "markdown") {
            // Create markdown content with profiling results. What the file says, its
            // field's name and values, is written by markdownText(): see escaping.mjs
            let markdownContent = `# Profiling: ${markdownText(fieldResult.fieldName)}\n\n`;
            markdownContent += `**Source:** ${markdownText(file.name)}\n\n`;
            markdownContent += `## Statistics\n\n`;
            markdownContent += `- **Total Rows:** ${fieldResult.totalRows.toLocaleString()}\n`;
            markdownContent += `- **Unique Values:** ${fieldResult.uniqueValues.toLocaleString()}\n`;
            markdownContent += `- **NULL/Empty:** ${fieldResult.nullCount.toLocaleString()}\n`;
            if (fieldResult.typeNote) {
              markdownContent += `\n> ${markdownText(fieldResult.typeNote)}\n`;
            }

            // Add temporal analysis for date fields
            if (
              fieldResult.isDate &&
              fieldResult.temporalAnalysis &&
              fieldResult.temporalAnalysis.isDate
            ) {
              const temporal = fieldResult.temporalAnalysis;

              markdownContent += `\n## Temporal Analysis\n\n`;

              markdownContent += `### Date Range\n\n`;
              markdownContent += `| Metric | Value |\n`;
              markdownContent += `|--------|-------|\n`;
              markdownContent += `| Earliest | ${shownDate(temporal.range.earliest, temporal.range.timestamps)} |\n`;
              markdownContent += `| Latest | ${shownDate(temporal.range.latest, temporal.range.timestamps)} |\n`;
              markdownContent += `| Time Span | ${temporal.range.spanDescription} |\n`;
              markdownContent += `| Cadence | ${temporal.cadence.description} |\n`;
              if (temporal.outliers) {
                markdownContent += `| Left Out | ${temporal.outliers.description} |\n`;
              }
              // A Qlik date's format shows one of the file's values
              markdownContent += `| Format | ${markdownText(temporal.range.format.formatDescription)} |\n`;

              // Yearly distribution
              if (
                temporal.distribution &&
                temporal.distribution.byYear &&
                temporal.distribution.byYear.length > 0
              ) {
                markdownContent += `\n### Yearly Distribution\n\n`;
                markdownContent += `| Year | Count |\n`;
                markdownContent += `|------|-------|\n`;
                temporal.distribution.byYear.slice(0, 10).forEach((item) => {
                  markdownContent += `| ${
                    item.period
                  } | ${item.count.toLocaleString()} |\n`;
                });
              }

              // Monthly distribution
              if (
                temporal.distribution &&
                temporal.distribution.byMonth &&
                temporal.distribution.byMonth.length > 0
              ) {
                markdownContent += `\n### Monthly Distribution\n\n`;
                markdownContent += `| Month | Count |\n`;
                markdownContent += `|-------|-------|\n`;
                temporal.distribution.byMonth.forEach((item) => {
                  markdownContent += `| ${
                    item.period
                  } | ${item.count.toLocaleString()} |\n`;
                });
              }

              // Day of week distribution
              if (
                temporal.distribution &&
                temporal.distribution.byDayOfWeek &&
                temporal.distribution.byDayOfWeek.length > 0
              ) {
                markdownContent += `\n### Day of Week Distribution\n\n`;
                markdownContent += `| Day | Count |\n`;
                markdownContent += `|-----|-------|\n`;
                temporal.distribution.byDayOfWeek.forEach((item) => {
                  markdownContent += `| ${
                    item.period
                  } | ${item.count.toLocaleString()} |\n`;
                });
              }

              // Gap analysis, in the cadence: none without one (#169)
              markdownContent += `\n### Gap Analysis\n\n`;
              markdownContent += `| Metric | Value |\n`;
              markdownContent += `|--------|-------|\n`;
              if (temporal.gaps) {
                const gaps = temporal.gaps;
                markdownContent += `| Has Gaps | ${gaps.hasGaps ? "Yes" : "No"} |\n`;
                markdownContent += `| Gap Count | ${gaps.gapCount.toLocaleString("en-US")} |\n`;
                markdownContent += `| Coverage | ${gaps.coverage.toFixed(1)}% (${gaps.presentPeriods.toLocaleString("en-US")} of ${gaps.expectedPeriods.toLocaleString("en-US")} ${gaps.periodName}) |\n`;
                if (gaps.largestGap) {
                  markdownContent += `| Largest Gap | ${gaps.largestGap.description} |\n`;
                }
              } else {
                markdownContent += `| Has Gaps | Not counted: no cadence |\n`;
              }

              // Trend analysis
              if (temporal.trends) {
                markdownContent += `\n### Trend Analysis\n\n`;
                markdownContent += `| Metric | Value |\n`;
                markdownContent += `|--------|-------|\n`;
                markdownContent += `| Trend Type | ${temporal.trends.trendType.replace(
                  /_/g,
                  " "
                )} |\n`;
                markdownContent += `| Description | ${temporal.trends.description} |\n`;
              }

              // Data quality
              if (temporal.quality) {
                markdownContent += `\n### Data Quality\n\n`;
                markdownContent += `| Metric | Value |\n`;
                markdownContent += `|--------|-------|\n`;
                markdownContent += `| Valid Dates | ${temporal.quality.validDateCount.toLocaleString()} |\n`;
                markdownContent += `| Invalid Dates | ${temporal.quality.invalidDateCount.toLocaleString()} |\n`;
                markdownContent += `| Null Count | ${temporal.quality.nullCount.toLocaleString()} |\n`;
                markdownContent += `| Valid % | ${temporal.quality.validPercentage.toFixed(
                  1
                )}% |\n`;
              }
            }

            // Add statistical analysis for numeric fields
            if (
              fieldResult.isNumeric &&
              fieldResult.statistics &&
              fieldResult.statistics.isNumeric
            ) {
              const stats = fieldResult.statistics;

              markdownContent += `\n## Statistical Analysis\n\n`;

              markdownContent += `### Descriptive Statistics\n\n`;
              markdownContent += `| Metric | Value |\n`;
              markdownContent += `|--------|-------|\n`;
              markdownContent += `| Min | ${stats.descriptive.min.toLocaleString()} |\n`;
              markdownContent += `| Max | ${stats.descriptive.max.toLocaleString()} |\n`;
              markdownContent += `| Mean | ${stats.descriptive.mean.toFixed(
                2
              )} |\n`;
              markdownContent += `| Median | ${stats.descriptive.median.toFixed(
                2
              )} |\n`;
              if (stats.descriptive.mode && stats.descriptive.mode.length > 0) {
                // Only the smallest modes are listed when there are many
                const unlisted = (stats.descriptive.modeCount ?? 0) - stats.descriptive.mode.length;
                markdownContent += `| Mode | ${stats.descriptive.mode
                  .map((m) => m.toFixed(2))
                  .join(", ")}${unlisted > 0 ? `, and ${unlisted.toLocaleString()} more` : ""} |\n`;
              }
              markdownContent += `| Sum | ${stats.descriptive.sum.toLocaleString()} |\n`;
              markdownContent += `| Count | ${stats.descriptive.count.toLocaleString()} |\n`;

              markdownContent += `\n### Spread Measures\n\n`;
              markdownContent += `| Metric | Value |\n`;
              markdownContent += `|--------|-------|\n`;
              markdownContent += `| Range | ${stats.spread.range.toFixed(
                2
              )} |\n`;
              markdownContent += `| Standard Deviation | ${stats.spread.stdDev.toFixed(
                2
              )} |\n`;
              markdownContent += `| Variance | ${stats.spread.variance.toFixed(
                2
              )} |\n`;

              markdownContent += `\n### Distribution Metrics\n\n`;
              markdownContent += `| Metric | Value |\n`;
              markdownContent += `|--------|-------|\n`;
              markdownContent += `| 10th percentile | ${stats.distribution.percentiles.p10.toFixed(
                2
              )} |\n`;
              markdownContent += `| 50th percentile (Median) | ${stats.distribution.percentiles.p50.toFixed(
                2
              )} |\n`;
              markdownContent += `| 90th percentile | ${stats.distribution.percentiles.p90.toFixed(
                2
              )} |\n`;
              if (stats.distribution.skewness !== null) {
                markdownContent += `| Skewness | ${stats.distribution.skewness.toFixed(
                  3
                )} |\n`;
              }
              if (stats.distribution.kurtosis !== null) {
                markdownContent += `| Kurtosis | ${stats.distribution.kurtosis.toFixed(
                  3
                )} |\n`;
              }
            }

            if (fieldResult.truncated) {
              markdownContent += `\n> **Note:** Distribution truncated to top ${fieldResult.truncatedAt} unique values\n`;
            }

            markdownContent += `\n## Value Distribution\n\n`;
            markdownContent += `| Value | Count | Percentage |\n`;
            markdownContent += `|-------|-------|------------|\n`;

            // The rows with no value are in italics, apart from a value that reads the
            // same (#250)
            fieldResult.distributions.forEach((dist) => {
              const value = markdownText(dist.value);
              markdownContent += `| ${dist.nullOrEmpty ? `*${value}*` : value} | ${dist.count.toLocaleString()} | ${dist.percentage}% |\n`;
            });

            // Create a new untitled document with markdown content
            const doc = await vscode.workspace.openTextDocument({
              content: markdownContent,
              language: "markdown",
            });

            // Show the document in a new editor column (to the side)
            await vscode.window.showTextDocument(
              doc,
              vscode.ViewColumn.Beside,
              false
            );
          } else if (displayType === "visual") {
            // Open visual analysis in a webview panel
            const panel = vscode.window.createWebviewPanel(
              "qvdProfilingVisual",
              `Profiling: ${fieldResult.fieldName}`,
              vscode.ViewColumn.Beside,
              {
                enableScripts: true,
                localResourceRoots: [
                  vscode.Uri.joinPath(context.extensionUri, "media"),
                ],
              }
            );

            // Generate HTML for the visual analysis
            panel.webview.html = getVisualAnalysisHtml(
              context.extensionPath,
              fieldResult,
              file.stem
            );
          }
        } catch (error) {
          tellError(
            `Failed to open profiling in window: ${error.message}`
          );
        }
        break;
    }
  });
}
