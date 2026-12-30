/**
 * The file an editor shows: what its rows are read from, and apart from that what the
 * user is told it is
 *
 * For a file on disk the two are the same path. A file that isn't on disk, such as a
 * QVD's older Git revision, is read from a temporary copy, whose path is never shown:
 * see src/shownVersion.mjs, which makes this object for it. What an editor starts, such as
 * an export, takes the path once, with hold(), and lets go of it when it is done: the
 * editor may be closed, or show a newer copy, meanwhile.
 *
 * @typedef {object} ShownFile
 * @property {boolean} onDisk - Whether it is a file on disk, at the path the editor was given
 * @property {string} name - What messages and pages call it, such as "sales.qvd", or
 *   "sales.qvd (HEAD~1)" for a version
 * @property {string} stem - What a file made from it is called, without its extension
 * @property {string} where - Its path as the user knows it, for messages and the log
 * @property {function(): string|null} folder - The folder it is in; null for none on disk
 * @property {function(): {path: string, release: function(): void, isShown: function(): boolean}|null} hold -
 *   The path to read it from now, which stays until it is released, and whether that is still
 *   the one the page shows; null when there is nothing to read
 * @property {function(string): string} clean - A message without the path it is read from
 */
import { basename, dirname, extname } from "path";

/**
 * The file an editor shows
 * @param {string|ShownFile} file - The path of a file on disk, or the file as it is
 * @returns {ShownFile} The file
 */
export function shownFile(file) {
  if (typeof file !== "string") {
    return file;
  }
  return {
    onDisk: true,
    name: basename(file),
    stem: basename(file, extname(file)),
    where: file,
    folder: () => dirname(file),
    hold: () => ({ path: file, release: () => {}, isShown: () => true }),
    clean: (text) => text,
  };
}
