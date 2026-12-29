# Paging the Data tab

The Data tab reads a QVD one page at a time, wherever that page is in the file. A file of 30 million rows opens as fast as a small one, and its last page is one click away.

## What happens when a QVD opens

1. **The header first.** `QvdEditorProvider.updateWebview()` reads the file's header with `QvdReader.readHeader()`. That takes milliseconds whatever the file's size, and none at all when the file hasn't changed since it was last read. The page is built from the header alone. The Schema, File Metadata and Lineage tabs and the structure chart are complete at once.
2. **The grid asks for a page.** The Data tab's grid (`src/webview/client/dataGrid.js`) is a Tabulator table with remote pagination. Its columns come from the file's field list, in file order. Each column is keyed by the field's position (`c0`, `c1`, …), never by its name: Tabulator would read a name with a dot in it as a path, and an object puts a name that is a number before the others. The page's Content Security Policy allows no `fetch`, so Tabulator's `ajaxRequestFunc` posts `{command: "page", requestId, offset, limit, headerKey}` to the extension, `headerKey` being the version of the file the page was made from.
3. **The extension answers from an open copy of the file.** `src/webview/pageServer.mjs` holds one pager per editor (`src/qvdPager.mjs`). The pager opens the file with qvdjs's `QvdDataFrame.open()`, which reads the header only, and reads each page with `rows({offset, limit})`. A page decodes only the values its rows use.
4. **The rows go back as arrays,** one value per field in file order, in `{command: "pageRows", requestId, offset, rows, totalRows}`. A page holds at most 1,000 rows, so no message comes near the longest string VS Code can send.

## What a page costs

The first page to touch a column walks that column's symbols once. On a file of a few gigabytes that takes seconds. While it runs, the grid shows "Reading field 3 of 21…" with a Cancel button, from qvdjs's `symbol-census` progress. Later pages take milliseconds.

qvdjs keeps the values a page decodes, for later pages, until the file is closed. The pager:

- **Prices each page first.** It calls qvdjs's `check()` before each page, which counts what the open copy holds already. It compares that with the heap left in the memory guard (`src/memoryGuard.mjs`), less what exports, profiling and other tabs have booked. A page that doesn't fit is refused with a message that says how much it needs and how much is left. It doesn't crash the extension host.
- **Books what the open copy holds,** so that other reads are priced against it.
- **Opens the file afresh** once the open copy holds more than 128 MiB, which lets go of those values.
- **Runs in the read queue's small lane,** one page at a time in the extension host, beside at most one large read, which leaves 128 MiB for it.

## Pages beside an export, profiling, a search or a sort

A page and a long job share the extension host's one thread. A page is small, but it is made of thousands of short reads of the file, one after another, and a job would run a chunk of its own work between many of them. So jobs let pages go first (`src/pagesFirst.mjs`):

- **A job holds while a page is under way.** Each job looks between its chunks, with `pagesFirst.nextTurn()` or the memory guard's `nextTurn()`, and goes on once the page is done, has failed or is given up. A page counts as under way from its turn on its own pager, not while it waits for that pager's search or sort. Opening a file holds jobs too, for its header and its first page.
- **A hold lasts at most 3 seconds,** which is enough for a large file's first page. A page that takes longer goes on beside the job, as the two take turns. It doesn't hold a job again, unless it started while the job was held already: then it may once more, for 3 seconds at most. So a page of a file on a share that has stopped answering costs a job 3 seconds, or less than 6.
- **After a hold, a job runs for at least as long as it was held,** whatever pages are asked for. However many editors page without a pause, holds take at most half of a job's time.
- **What a page still waits for** is the chunk under way. The longest are the calls in which qvdjs reads a chunk's values, which can't be held from outside. So a chunk's fields are read in several calls (`callsFor()` in `src/columnScan.mjs`), each of about 50,000 values the open file doesn't hold yet, and a field with more new values than that in a call of its own. The number of calls follows the values to read, not the number of fields, as each call opens the file and reads the chunk's rows again.

Whatever serves a page must take its own turns with `eventLoopTurn()`. With `nextTurn()` it would hold for itself.

`scripts/measure-pages.mjs` measures how long pages take beside a job, and what they cost it.

## Answers other than rows

| Message | When |
| --- | --- |
| `pageProgress {requestId, current, total}` | While a page walks columns: columns walked, of those it walks |
| `pageFailed {requestId, failure, html}` | The page couldn't be read. `failure` is `describeReadFailure()`'s account, `html` the notice that says so. The grid shows it above the table, and its Retry asks for the page again |
| `pageCancelled {requestId}` | The user cancelled the page with `{command: "cancelPage", requestId}` |
| `pageStale {requestId}` | The file isn't the one the page was made from any more. The grid stays on the rows it shows: see [When the file changes on disk](#when-the-file-changes-on-disk) |

A request supersedes the one before it, which is given up without an answer. The grid ignores an answer to a request it no longer waits for.

When the editor closes, its page server gives up what runs and closes the file.

## When the file changes on disk

An open editor follows its file, and says when a reload has stored it again. Nothing the user has on the page is thrown away for it: the new file is shown when the user asks for it, even on a page that shows no rows.

- **What starts a look** (`src/webview/fileFollower.mjs`): VS Code's file watcher, the tab being shown, the window getting focus, a page of rows that found the file changed, and the **Refresh** button and command. The watcher watches the file itself for `*`. A pattern of the folder and the file's name would take the brackets in `Sales [2026].qvd` as a pattern's. It watches the file's real path, as VS Code reports nothing for a linked one in a workspace.
- **What a look does** (`src/fileWatch.mjs`): it compares the file's inode, size and modification time with those of the file shown, so a look too many costs one `stat`. The page is made from the version found before its header is read. One more look follows ten seconds after the page is made, and after each look that found the file shown. Qlik keeps the old modification time until it has stored a file, so a new file that has grown to the old one's size reads like the old one until then. A network share may also tell of a change late, and the watcher not at all.
- **On a network share** the watcher may hear nothing. It heard nothing of a Qlik Sense reload that stored a QVD on an SMB share, seen from a Mac. The change is then found by the other looks: when the user comes back to the window or the tab, asks for rows, or clicks **Refresh**. The size and time a share gives can be some seconds old, six in that test.
- **A write that goes on** is waited for. The file is looked at again after 1 second, then more and more seldom, up to every 10 seconds. It is whole once two looks at least a second apart find the same version and qvdjs opens it, which it doesn't for a file shorter than its header says. A file another program holds counts as being written: Qlik holds the one it stores, and macOS then answers `EAGAIN` on a network share. After 30 seconds without a change the looks end, and the page says that the file isn't complete.
- **What the page is told:** `{command: "fileState", state, version}`, where `state` is `same`, `writing`, `incomplete`, `changed` or `gone`. `src/webview/client/fileState.js` shows it as a notice above the tabs.
- **What the old file holds** is let go of at the first look that finds another version: the pager closes, so that its memory is free and the file can be replaced.
- **Pages, searches and sorts after that** are answered `pageStale`. The grid goes back to the page, page size, search and sort it shows, from the rows it has, and says why. The text in the search box stays, and the refreshed page searches for it: in a file searched at Enter only, once Enter was pressed on it. Profiling doesn't start on a file that has changed, and answers `profilingStale`. An export reads the file as it is on disk when it starts, as it always did.
- **Refresh** sends `{command: "showFile", keep}`: the tab, first row, page size, search, sort, column order, scroll position, text typed in the search boxes and fields ticked to profile. `src/webview/keptView.mjs` checks each of them and drops what doesn't fit the new file, such as a sort by a field that is gone. The new page starts from the rest. Profiling results aren't kept, as they are the old file's. If the file has changed once more since the page was told, the page stays, and is told again.
- **An error page** is made again by itself once the file is there and can be read.
- **Not followed:** any editor whose tab isn't shown. A hidden tab looks when it is shown. Closing the editor ends the watcher, the looks and the listeners. For a version that isn't on disk, see [below](#files-that-arent-on-disk).

## Files that aren't on disk

VS Code opens an older Git revision with a `git:` URI, and other extensions have schemes of their own. The path in such a URI is another file's, for Git the working copy's, so reading it would show the wrong rows without a word. qvdjs reads by path only. The viewer therefore asks VS Code for the URI's own bytes, and reads them from a temporary copy (`src/shownVersion.mjs`).

- **One step:** the page before stays, with its rows served from its own copy, until the new copy's header has been read. Then the page, the copy and the page server's open file change together. A request that is still on its way from the old page gets no answer, as the new page numbers its requests afresh.
- **Who holds a copy:** the page server while its file is open, and an export or a profiling run from its start to its end. A copy is deleted once its editor has moved on and nobody holds it.
- **Memory:** VS Code hands over a file whole. Git's output takes a little over twice the file's size at its peak: 1.2 GB for 0.5 GB, and 4.7 GB for 2.2 GB. So a version over 1 GiB is refused, and so is one that 2.5 times its size wouldn't fit in the memory left. Those of 64 MiB or more are fetched one at a time, until their bytes are written. A fetch can't be stopped, only left, so one that hangs holds up large ones only, and those for no more than 5 seconds once its editor is closed.
- **A slow fetch:** VS Code shows nothing of an editor until the extension has set it up, so after 0.3 seconds the editor gets a page that says what it waits for.
- **A version that moves** (`src/followedVersion.mjs`): HEAD, a branch and the index come to be another file while their URI stays the same. The same looks as for a file on disk ask Git's extension for the file's hash. They start when that extension says its repository has changed, whoever changed it, when the tab is shown, when the window gets focus, and with **Refresh**. A file of another kind goes by the size and time its file system gives. A commit's version, by its full hash, never changes: it isn't followed, and its page has no Refresh.
- **Two versions are kept apart:** the page's rows are checked against the copy's, and the looks compare the source's. So a version that moves makes nothing stale: pages, searches, exports and profiling go on from the copy, and only the notice changes. Refresh fetches the new version and puts the user's place back, as for a file on disk.
- **A new version that can't be shown** leaves the page as it is, and the notice says why. When its own bytes are the reason, as for a Git LFS pointer, it isn't fetched again. Other reasons may pass, so **Refresh** tries it again. Nothing fetches it unasked, unless the editor has only an error page to lose.
- **The copies** (`src/versionCopies.mjs`) are in a folder of the extension host's own in the system's temporary folder, `ctrl-q-qvd-viewer-<pid>-XXXXXX`, with mode 0700 and the files 0600. The folder is deleted when the extension stops. One left by a crash is deleted the next time the extension starts in any window: its process no longer runs, and it is a real folder that belongs to this user.
- **What the user is told** names the version, such as `sales.qvd (HEAD~1)`, and never the copy's path (`src/shownFile.mjs`). qvdjs's and the system's messages are cleaned of it.
- **Not read:** Git LFS files, for which Git gives only a pointer, and what a `textconv` filter makes of a file, which Git's extension asks for: such a filter changes the bytes, and the file then reads as damaged.

## Settings

- `ctrl-q-qvd-viewer.pageSize`: rows a page shows (default 100, from 10 to 1,000). The grid also offers 25, 50, 100, 250, 500 and 1,000 below the table. A new value reaches open editors at once, or when their tab is shown, with `{command: "pageSize", size, sizes}`. The first row shown stays in view, and a size the user picked below the table stays as it is.
- `ctrl-q-qvd-viewer.maxPreviewRows` is no longer used. It is kept, marked deprecated, so that settings.json files that set it don't show it as unknown.

## Search and sort

Search and sort cover every row of the file, not just the page shown. The grid sends them with each page: `search`, the text typed, and `sort`, `{fieldIndex, descending}` from the column header clicked. One column sorts at a time. A third click puts the rows back in file order.

The pager makes a *view* the first time a page asks for a new search or sort. The view holds the row numbers of the search's rows, in the sort's order, and is kept for the pages that follow, so that paging through it takes milliseconds. It is made in the read queue's large lane, one at a time in the extension host. While it is made, the grid shows what it is doing ("Searching OrderID (field 3 of 21)…", "Sorting by Amount…") with a progress bar and a Cancel button. A new search or sort supersedes one still running. A cancelled or refused one puts the search box and the sort back as they were, and shows the view from before again.

- **Scanning** (`src/columnScan.mjs`): a field is read a chunk of rows at a time, with qvdjs's columnar pages. Each row's value is a code, the field's own symbol index, so a search or sort works out what it needs once per distinct value rather than once per row. Where most rows hold a value of their own, a chunk holds fewer rows: at most about 250,000 values a chunk decodes are new, which bounds the heap. The scan's file is opened afresh once it holds more than 512 MiB of decoded values.
- **Search** (`src/viewSearch.mjs`): a row matches when one of its cells shows text that holds the search text, whatever its case. A cell is matched as the grid shows it: a dual by its text, a number as it is written. An empty cell holds nothing to find.
- **Sort** (`src/viewSort.mjs`): numbers and duals come first, by their number, so dates sort by time and not by how their text reads. Text comes next, compared as the language VS Code shows, with numbers in it compared as numbers: "Item 9" before "Item 10", and å, ä and ö after z for a Swedish VS Code. Nulls come last, either way. Rows that sort the same keep their order in the file. The field's distinct values are ranked, then the rows are counted into place: two passes over the rows, however many there are.
- **Memory:** a view is priced before it starts: what its scans hold at most, its row numbers, and for a sort each distinct value's key. One that doesn't fit is refused with what it needs and what is left. A sort of more than 5,000,000 different text values is refused too, because comparing them as the language does would take minutes. The view's row numbers stay booked with the memory guard until another view takes its place, or the editor closes.

On a 1.87 GB QVD of 46.9 million rows and 17 fields, sorting by a field of 6 values took 1.3 s, and a search took about two minutes. Most of that time went on the three fields with a value of their own in every row, each taking about 30 s for qvdjs to decode.

## Exports

An export reads the file the same way, a chunk of rows at a time, and writes each chunk before it reads the next (`src/exportSource.mjs`, `src/exportRun.mjs`). It never holds the whole file, so a QVD of any size exports.

- **Rows:** the source reads every field's columnar page, and builds row objects for one chunk at a time, as the exporter asks for them. A row object is what a whole-file read made of the row: a dual's text, text that is a plain number as that number, and, for a format with date types, a field of dates as Dates. So every format writes what it wrote when it read the whole file.
- **Census:** a format with column types (Parquet, Excel, Avro, Arrow, SQLite and PostgreSQL) needs each column's type before it writes the first row, and a field holds dates only if all of its values are dates. So the source first reads the rows once more, and works out each column's type, which fields hold dates and of which kind, and whether the rows hold timestamps, from each distinct value. Arrow then reads its text fields once more for their dictionaries, which it writes once, before its first batch.
- **Dialogs:** the questions come first, then the save dialog. Only then does the census run, since a large file takes a while, and a format that can write instants asks for the time zone once the census knows the rows hold timestamps.
- **Memory:** what an export holds is priced once its questions are answered, before anything is written: the reader's open file, one chunk's row objects and what the exporter makes of them, and what the format keeps to the end, Arrow's dictionaries and Parquet's footer. A chunk with more text than the header suggested books more. An export that doesn't fit is refused with what it needs and what is left.
- **Parquet's row groups:** a Parquet file is written a row group at a time, of up to 100,000 rows, and the group being filled is held beside the chunk. A QVD with many fields or much text gets smaller groups, but never fewer than 4,096 rows in one, except the last. The export is priced with groups of 4,096 rows, as much text can close any group that early, and nothing is booked for what full groups need beyond that, at most some 62 MiB. With each chunk the export looks whether there is room for it, and where there isn't, it writes the group it holds and goes on with groups of 4,096 rows. So larger groups never get an export or another read refused.
- **Turns:** the census and the export run in the read queue's large lane, so they wait for a search, a sort or profiling, and those wait for them. The lane is let go between the census and the time zone question.
- **Files:** every format writes to a temporary file next to the destination, which replaces it once it is whole. An export that fails, or a file rewritten while it is exported, leaves the destination as it was.
- **Progress and Cancel:** an export or profiling run shows a notification as soon as it starts to read, or to wait for its turn to, with what pass it is on and the rows read, at most ten updates a second, and a Cancel button (`src/editorJobs.mjs`). Cancel gives the job up as closing the editor does, through the same signal: it stops at its next chunk, and an export's temporary file is removed. While the job holds for a page, its progress stands still, and in an exporter Cancel may wait for that page, 3 seconds at most. An editor runs one such job at a time, and tells its page with `jobState {busy}`, which greys out the Export and Run Profiling buttons. The page asks for it with `{command: "jobState"}` when it loads.
