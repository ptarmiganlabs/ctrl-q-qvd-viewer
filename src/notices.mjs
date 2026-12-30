/**
 * What the user is told in VS Code's notifications
 *
 * VS Code writes a notification's text as a small part of Markdown: [text](address) becomes
 * a link, to a web page, a file or a command. What the viewer's notifications quote is
 * names and messages, to be read as they are: a QVD's field names, the name of a file or a
 * folder, a setting, an error. So all of them are shown from here, as plain text, and what
 * the user can do is in their buttons.
 *
 * The finished text is what goes through noticeText(), not the parts put into it, as a link
 * may come of two parts together.
 *
 * The same goes for the prompt and the validation message of an input box, and from VS Code
 * 1.151 for a quick pick's prompt. The extension's own hold no such names today: one that
 * comes to quote any needs noticeText() too.
 */
import * as vscode from "vscode";

// Shows as nothing, and keeps the line together
const WORD_JOINER = "\u2060";

/**
 * A text that a notification shows as it is
 * @param {string} text - The text
 * @returns {string} It, with nothing VS Code makes a link of
 */
export function noticeText(text) {
  return String(text).replaceAll("](", `]${WORD_JOINER}(`);
}

/**
 * Tell the user something
 * @param {string} text - What
 * @param {string} [button] - What the user can do about it
 * @returns {Thenable<string|undefined>} The button, if it was clicked
 */
export function tell(text, button) {
  return button
    ? vscode.window.showInformationMessage(noticeText(text), button)
    : vscode.window.showInformationMessage(noticeText(text));
}

/**
 * Warn the user
 * @param {string} text - Of what
 * @param {string} [button] - What the user can do about it
 * @returns {Thenable<string|undefined>} The button, if it was clicked
 */
export function tellWarning(text, button) {
  return button
    ? vscode.window.showWarningMessage(noticeText(text), button)
    : vscode.window.showWarningMessage(noticeText(text));
}

/**
 * Tell the user that something failed
 * @param {string} text - What, and why
 * @param {string} [button] - What the user can do about it
 * @returns {Thenable<string|undefined>} The button, if it was clicked
 */
export function tellError(text, button) {
  return button
    ? vscode.window.showErrorMessage(noticeText(text), button)
    : vscode.window.showErrorMessage(noticeText(text));
}

/**
 * Show a notification of something's progress, as vscode.window.withProgress() does
 * @template T
 * @param {import('vscode').ProgressOptions} options - Its title, and where it shows
 * @param {function(import('vscode').Progress<{message?: string}>, import('vscode').CancellationToken): Promise<T>} task -
 *   What it shows the progress of
 * @returns {Thenable<T>} What the task gives
 */
export function withProgress(options, task) {
  return vscode.window.withProgress({ ...options, title: noticeText(options.title) }, (progress, token) =>
    task({ report: ({ message }) => progress.report({ message: noticeText(message) }) }, token)
  );
}
