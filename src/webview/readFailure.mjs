import { basename } from "path";
import { failedRead, isReadError } from "../qvdReader.mjs";
import { VersionError, shownSize } from "../shownVersion.mjs";
import { PAGE_SIZE_SETTING } from "./pageSize.mjs";

/**
 * Says why a QVD couldn't be read, in terms a VS Code user can act on: one kind
 * of failure for each cause, with its own title and advice. Only damage is
 * called corruption: a missing file, a folder, a permission problem, a lock, a
 * memory refusal, a refused path and a bad option each say what they are, and
 * so does a failure of the viewer's own.
 */


const RETRY = { command: "retry", label: "Retry" };
// For a version whose copy is gone: "retry" in the grid only asks the same copy for its page
const FETCH_AGAIN = { command: "fetchAgain", label: "Retry" };
const SHOW_LOGS = { command: "showLogs", label: "Show Logs" };
// A failure that is the viewer's own fault, or that nothing explains, is reported
const REPORT_ISSUE = { command: "reportIssue", label: "Report Issue" };
const PAGE_SIZE_SETTINGS = {
  command: "openSettings",
  label: "Open Settings",
  setting: PAGE_SIZE_SETTING,
};

/**
 * A button on the page that says why a read failed
 * @typedef {object} FailureAction
 * @property {string} command - The message the page posts: retry, showLogs, reportIssue or
 *   openSettings
 * @property {string} label - The button's text
 * @property {string} [setting] - For openSettings: the setting to open
 */

/**
 * Why a read failed, as the page says it. Plain text: the page escapes it.
 * @typedef {object} ReadFailure
 * @property {string} kind - missing, directory, permission, locked, memory, path,
 *   option, damaged or unknown for a read; view for a search or sort the viewer
 *   won't do; viewer for the viewer's own failure; version for a file that isn't on
 *   disk, and couldn't be fetched
 * @property {string} title - What happened, as a heading
 * @property {string} summary - What happened, in a sentence or two
 * @property {Array<string>} advice - What to do about it, in order
 * @property {string|null} detail - The technical message, as the reader or the
 *   system gave it; null when the summary already is that message
 * @property {boolean} dataOnly - Whether the file's header may still read: its rows
 *   are what failed, so its fields and metadata can still be shown
 * @property {Array<FailureAction>} actions - The page's buttons
 */

/**
 * Say why an editor's file couldn't be shown, whatever failed
 * @param {Error} error - What was thrown
 * @param {import('../shownFile.mjs').ShownFile} file - The file
 * @param {{headerRead?: boolean}} [options] - As describeReadFailure() takes it
 * @returns {ReadFailure} Why, without the path of a temporary copy anywhere in it
 */
export function describeFailure(error, file, { headerRead = false } = {}) {
  const describe = () => {
    if (error instanceof VersionError) {
      return versionFailure(error, file);
    }
    if (!isReadError(error)) {
      return describeViewerFailure(error, { filePath: file.where, name: file.name });
    }
    const result = failedRead(error);
    // The system's word, and that the file has changed, are about the copy: nothing the
    // user knows of
    if (!file.onDisk && (result.errorCode || result.errorName === "QvdFileChangedError")) {
      return versionFailure(new VersionError("copyGone", { cause: error }), file);
    }
    return describeReadFailure(result, { filePath: file.where, name: file.name, headerRead, onDisk: file.onDisk });
  };
  const failure = describe();
  return {
    ...failure,
    title: file.clean(failure.title),
    summary: file.clean(failure.summary),
    advice: failure.advice.map((line) => file.clean(line)),
    detail: failure.detail && file.clean(failure.detail),
  };
}

/**
 * Say why a read failed
 * @param {object} result - The failed read, as QvdReader.read() gives it: error,
 *   errorName, errorReason, errorCode, errorOption and refusal
 * @param {{filePath?: string, name?: string, platform?: string, headerRead?: boolean, onDisk?: boolean}} [options] -
 *   filePath: the file read; name: what to call it, if not by its path; platform: as
 *   process.platform gives it, which decides what an EPERM means; headerRead: the file's
 *   header has been read since, so it is a QVD, whatever is wrong with its rows; onDisk:
 *   false for a version that isn't a file on disk
 * @returns {ReadFailure} Why
 */
export function describeReadFailure(
  result,
  {
    filePath = "",
    name = filePath ? basename(filePath) : "the file",
    platform = process.platform,
    headerRead = false,
    onDisk = true,
  } = {}
) {
  const detail = result.error ? String(result.error) : null;
  const code = result.errorCode ?? null;

  // qvdjs's own classes and reasons first: they say more than a system code
  if (result.errorReason === "memory") {
    return memoryFailure(result);
  }
  if (result.errorReason === "view") {
    return failure("view", {
      title: "This search or sort can't be done here",
      summary: String(result.error ?? "The viewer can't search or sort this file this way."),
      advice: ["Clear the search, or sort by another field, to see the file's rows again."],
      detail: null,
      dataOnly: true,
      actions: [SHOW_LOGS],
    });
  }
  if (result.errorReason === "option") {
    return optionFailure(result.errorOption ?? null, detail);
  }
  if (result.errorName === "QvdSecurityError") {
    return pathFailure(result.errorReason, detail);
  }
  if (result.errorName === "QvdCorruptedError" || result.errorName === "QvdParseError") {
    return damagedFailure(name, detail, headerRead, onDisk);
  }

  switch (code) {
    case "ENOENT":
    case "ENOTDIR":
      return failure("missing", {
        title: "The file can't be found",
        summary: `There is no file at ${filePath || "this path"}.`,
        advice: [
          "It may have been moved, renamed or deleted since this tab was opened, or since VS Code " +
            "last restored its tabs. Open it from where it is now.",
          "If it is being copied or stored there right now, wait until that is done, then Retry.",
        ],
        detail,
      });
    case "EISDIR":
      return failure("directory", {
        title: "This is a folder, not a QVD file",
        summary: `${name} is a folder whose name ends in .qvd. The viewer opens QVD files only.`,
        advice: ["Open a QVD file inside it from the Explorer instead."],
        detail,
        actions: [SHOW_LOGS],
      });
    case "EBUSY":
    case "EAGAIN":
      // macOS says EAGAIN for a file on a network share that another program holds, such
      // as one Qlik is storing
      return lockedFailure(name, code, detail);
    case "EPERM":
      // Windows reports a file another program holds as EPERM as well as EBUSY,
      // while elsewhere EPERM is a refusal of access
      return platform === "win32"
        ? lockedFailure(name, code, detail)
        : permissionFailure(name, code, platform, detail);
    case "EACCES":
      return permissionFailure(name, code, platform, detail);
  }

  return failure("unknown", {
    title: "The file couldn't be read",
    summary: `Reading ${name} failed${code ? `, and the system said ${code}` : ""}.`,
    advice: [
      code
        ? "If the file is on a network drive or share, check that it is connected. Then Retry."
        : "Retry.",
      "If it fails again, Report Issue, with the lines Show Logs shows.",
    ],
    detail,
    actions: [RETRY, SHOW_LOGS, REPORT_ISSUE],
  });
}

/**
 * Say why the viewer couldn't show a file: its own failure, such as a page it
 * couldn't build, not the file's. Reads never throw, so whatever is thrown while
 * a file is shown is the viewer's, and its system code, if it has one, is about
 * the viewer's own files, not the QVD.
 * @param {Error} error - What was thrown
 * @param {{filePath?: string, name?: string}} [options] - filePath: the file being shown;
 *   name: what to call it, if not by its path
 * @returns {ReadFailure} Why
 */
export function describeViewerFailure(error, { filePath = "", name = filePath ? basename(filePath) : "the file" } = {}) {
  return failure("viewer", {
    title: "The viewer couldn't show this file",
    summary: `The viewer failed while showing ${name}. The file itself may well be fine.`,
    advice: ["Retry.", "If it fails again, Report Issue, with the lines Show Logs shows."],
    detail: error?.message ?? String(error),
    actions: [RETRY, SHOW_LOGS, REPORT_ISSUE],
  });
}

/**
 * A failure, with the buttons most kinds have
 * @param {string} kind - Its kind
 * @param {object} parts - title, summary, advice, detail, and optionally dataOnly and actions
 * @returns {ReadFailure} The failure
 */
function failure(kind, { title, summary, advice, detail, dataOnly = false, actions = [RETRY, SHOW_LOGS] }) {
  return { kind, title, summary, advice, detail, dataOnly, actions };
}

/**
 * A read refused for memory: the refusal's own message says what didn't fit
 * @param {object} result - The failed read
 * @returns {ReadFailure} The failure
 */
function memoryFailure(result) {
  const refusal = result.refusal ?? null;
  return failure("memory", {
    title: refusal?.othersHold
      ? "Other work is using the memory these rows need"
      : refusal?.forCaller
        ? "Not enough memory for this"
        : "Not enough memory to show these rows",
    summary: String(result.error ?? "The read needs more memory than VS Code gives its extensions."),
    advice: [
      "Other QVD tabs, and exports and profiling running now, use the same memory. Close the tabs " +
        "you don't need, or wait for the export to finish, then Retry.",
      `Or show fewer rows at a time: pick a smaller page size below the grid, or lower the setting ${PAGE_SIZE_SETTING}.`,
    ],
    // The summary is the refusal's message
    detail: null,
    dataOnly: true,
    actions: [RETRY, PAGE_SIZE_SETTINGS, SHOW_LOGS],
  });
}

/**
 * An option the reader refused
 * @param {string|null} option - Its name
 * @param {string|null} detail - The reader's message
 * @returns {ReadFailure} The failure
 */
function optionFailure(option, detail) {
  const report = "Report Issue, with the lines Show Logs shows.";
  // A page's rows come from a setting; the reader's other options are the viewer's own
  if (option === "limit") {
    return failure("option", {
      title: "A setting or option isn't valid",
      summary: "The QVD reader can't use the number of rows a page was asked to show.",
      advice: [
        `A page's rows come from the setting ${PAGE_SIZE_SETTING}, a whole number ` +
          "from 10 to 1,000. Check it, in Settings or in settings.json, then Retry.",
        `If it is set right, this is a bug in the viewer. ${report}`,
      ],
      detail,
      actions: [RETRY, PAGE_SIZE_SETTINGS, SHOW_LOGS, REPORT_ISSUE],
    });
  }
  // No setting gives these, so a retry would fail the same way
  return failure("option", {
    title: "A setting or option isn't valid",
    summary: option
      ? `The QVD reader can't use the value the viewer gave for its option ${option}.`
      : "The QVD reader can't use an option the viewer gave it.",
    advice: [`This is a bug in the viewer. ${report}`],
    detail,
    actions: [SHOW_LOGS, REPORT_ISSUE],
  });
}

/**
 * A path the reader's check refused
 * @param {string|null} reason - qvdjs's reason: null_byte, outside_allowed_directory
 *   or changed_after_check
 * @param {string|null} detail - The reader's message
 * @returns {ReadFailure} The failure
 */
function pathFailure(reason, detail) {
  const summaries = {
    null_byte: "The path contains a null character, which no file's path can.",
    outside_allowed_directory:
      "The file turned out to be outside the folder it was opened in, so the viewer didn't read it. " +
      "That happens when a link in its path points somewhere else, or changes while the file opens.",
    changed_after_check:
      "The file at this path was replaced, by another file or a link, while it was being opened, " +
      "so the viewer didn't read it.",
  };
  return failure("path", {
    title: "The viewer refused this file's path",
    summary: summaries[reason] ?? "The viewer's check of the file's path refused it.",
    advice: [
      "Open the file from the folder it is really in, rather than through a link. Then Retry.",
      "If it happens again, Report Issue, with the lines Show Logs shows.",
    ],
    detail,
    actions: [RETRY, SHOW_LOGS, REPORT_ISSUE],
  });
}

/**
 * A file the reader found damaged, or that isn't a QVD: the one kind that is corruption
 * @param {string} name - The file's name
 * @param {string|null} detail - The reader's message
 * @param {boolean} headerRead - Whether its header has been read since: then it is a
 *   QVD, and only its rows are damaged
 * @param {boolean} onDisk - Whether it is a file on disk, not a version of one
 * @returns {ReadFailure} The failure
 */
function damagedFailure(name, detail, headerRead, onDisk) {
  const causes =
    "That happens when a reload stopped before it had stored the file, when another program " +
    "changed it, or when a copy or download of it was cut short";
  const notQvd = "when it isn't a QVD: a CSV or Parquet file renamed .qvd, say.";
  return failure("damaged", {
    title: "This QVD file appears to be corrupted or damaged",
    summary: headerRead
      ? `The QVD reader could read the header of ${name}, but its data is damaged.`
      : `The QVD reader found ${name} damaged, or not a QVD at all.`,
    advice: onDisk
      ? [
          headerRead ? `${causes}.` : `${causes}, or ${notQvd}`,
          "If it is being copied or stored right now, wait until that is done, then Retry.",
          "Otherwise, store it again from Qlik Sense or QlikView, or copy it again from where it came from.",
        ]
      : [
          "That happens when this version was already damaged when it was saved" + (headerRead ? "." : `, or ${notQvd}`),
          "In a Git repository, the .gitattributes file may also be the cause: as text, or with a textconv " +
            "filter, Git changes what is in a QVD. Mark QVD files as binary there.",
          "Open another version of the file, or the file itself.",
        ],
    detail,
    dataOnly: true,
  });
}

/**
 * A version that couldn't be fetched, or whose temporary copy can't be read
 * @param {VersionError} error - Why
 * @param {import('../shownFile.mjs').ShownFile} file - The version
 * @returns {ReadFailure} The failure
 */
function versionFailure({ problem, cause, size, leftBytes }, { name, fromSourceControl }) {
  // Not git show with its output sent to a file: PowerShell writes that as text, which damages a QVD
  const checkOut =
    "heck the commit out into a folder of its own, such as with this command in a terminal, and open the file " +
    "from there: git worktree add ../older <commit>";
  const saveIt = fromSourceControl
    ? `C${checkOut}`
    : "Copy the file to this computer, and open it from there.";
  const parts = {
    missing: {
      title: "This version can't be found",
      summary: `VS Code found no ${name}.`,
      advice: fromSourceControl
        ? [
            "The file may not be in this version: it may have been added later, or deleted, moved or renamed before.",
            "Git may also have failed for another reason, such as a commit that isn't in this clone. Its own " +
              "messages are in the Output panel, under Git. Then Retry.",
          ]
        : ["It may have been moved, renamed or deleted. Open it from where it is now, or Retry."],
    },
    empty: {
      title: "This version is empty",
      summary: `${name} has nothing in it, so it isn't a QVD.`,
      advice: ["Open another version of the file, or the file itself."],
    },
    lfs: {
      title: "This version is kept in Git LFS",
      summary:
        `Git has only a pointer to ${name}. The file itself` +
        `${size === null ? "" : `, ${shownSize(size)},`} is kept in Git LFS, which the viewer doesn't read from.`,
      advice: [
        "Check out the commit, with Git LFS installed, and open the file from the Explorer.",
        `Or, to leave your own files as they are, c${checkOut}`,
      ],
    },
    large: {
      title: "This version is too large to open here",
      summary:
        leftBytes === null
          ? `${name} is ${shownSize(size)}. The viewer opens files that aren't on disk up to 1 GiB, as they are ` +
            "read whole into memory first."
          : `${name} is ${shownSize(size)}. A file that isn't on disk is read whole into memory first, and this ` +
            `computer has ${shownSize(leftBytes)} left for that.`,
      advice: [saveIt],
    },
    unavailable: {
      title: "This version can't be fetched now",
      summary: `No extension in VS Code gives the viewer ${name}.`,
      advice: [
        "The extension that shows such files may be turned off, or still be starting. In a folder you haven't " +
          "trusted, VS Code's own Git support is off.",
        "Then Retry.",
      ],
    },
    permission: {
      title: "You don't have permission to read this version",
      summary: `VS Code wasn't allowed to read ${name}.`,
      advice: ["Check that you are signed in where the file is kept, and may read it. Then Retry."],
    },
    unknown: {
      title: "This version couldn't be fetched",
      summary: `VS Code failed to get ${name}.`,
      advice: ["Retry.", "If it fails again, Report Issue, with the lines Show Logs shows."],
      actions: [RETRY, SHOW_LOGS, REPORT_ISSUE],
    },
    copy: {
      title: "This version couldn't be written to a temporary file",
      summary:
        `The viewer reads ${name} from a temporary copy, and writing it failed` +
        `${cause?.code ? `. The system said ${cause.code}` : ""}.`,
      advice: ["Check that there is room on the disk your temporary folder is on, and that you may write there. Then Retry."],
    },
    copyGone: {
      title: "The viewer's copy of this version can't be read any more",
      summary: `The viewer reads ${name} from a temporary copy, which another program has deleted, changed or locked.`,
      advice: ["Retry gets the version again."],
      actions: [FETCH_AGAIN, SHOW_LOGS],
      dataOnly: true,
    },
  };
  return failure("version", { detail: cause?.message ?? null, ...parts[problem] });
}

/**
 * A file another program holds
 * @param {string} name - The file's name
 * @param {string} code - EBUSY, EAGAIN on a network share, or EPERM on Windows
 * @param {string|null} detail - The system's message
 * @returns {ReadFailure} The failure
 */
function lockedFailure(name, code, detail) {
  const advice = [
    "A Qlik Sense or QlikView reload that stores this QVD holds it until the reload is done. " +
      "So can a copy, a backup or a virus scan.",
    "Wait until that is done, then Retry.",
  ];
  if (code === "EPERM") {
    // Windows says EPERM for a file it won't let this account read, too, so the
    // page says both
    advice.push("If it stays this way after that, check that your Windows account may read the file.");
    return failure("locked", {
      title: "Windows won't let VS Code read this file",
      summary:
        `Windows refused to let VS Code read ${name} (${code}). Most often another program ` +
        "holds it. It can also mean that your account may not read it.",
      advice,
      detail,
    });
  }
  return failure("locked", {
    title: "The file is in use by another program",
    summary: `Another program holds ${name}, so VS Code can't read it now (${code}).`,
    advice,
    detail,
  });
}

/**
 * A file the system won't let VS Code read
 * @param {string} name - The file's name
 * @param {string} code - EACCES, or EPERM outside Windows
 * @param {string} platform - As process.platform gives it
 * @param {string|null} detail - The system's message
 * @returns {ReadFailure} The failure
 */
function permissionFailure(name, code, platform, detail) {
  const advice = ["Check the file's permissions, or ask its owner to let you read it."];
  if (platform === "darwin" && code === "EPERM") {
    // macOS's privacy protection refuses with EPERM, whatever the file's permissions
    advice.push(
      "On macOS, VS Code may also need your permission to read files in this folder: see System " +
        "Settings, Privacy & Security, Files and Folders or Full Disk Access."
    );
  }
  advice.push("Then Retry.");
  return failure("permission", {
    title: "You don't have permission to read this file",
    summary: `The system didn't let VS Code read ${name} (${code}).`,
    advice,
    detail,
  });
}
