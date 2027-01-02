<h1 align="center">Ctrl-Q QVD Viewer</h1>

<p align="center"><strong>View and export Qlik Sense and QlikView QVD files in VS Code</strong></p>

<p align="center">
<a href="https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer"><img src="https://img.shields.io/badge/VS%20Code%20Marketplace-Ctrl--Q%20QVD%20Viewer-blue" alt="VS Code Marketplace"></a>
<a href="https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer"><img src="https://img.shields.io/badge/Source-GitHub-lightgrey" alt="Source"></a>
<a href="https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer"><img src="https://img.shields.io/badge/Project%20Status-Active-brightgreen" alt="Project Status: Active"></a>
<a href="https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-green" alt="License: MIT"></a>
<a href="https://github.com/sponsors/ptarmiganlabs"><img src="https://img.shields.io/badge/Sponsor-%E2%9D%A4-db61a2?logo=githubsponsors" alt="Sponsor Ptarmigan Labs on GitHub"></a>
</p>

<p align="center">
<a href="https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer">VS Code Marketplace</a> ·
<a href="https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/discussions">Questions</a> ·
<a href="https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/issues">Report a bug</a> ·
<a href="https://github.com/sponsors/ptarmiganlabs">❤️ Sponsor</a>
</p>

<p align="center">
  <img src="docs/img/ctrl-q-qvd-viewer-demo.gif" alt="Ctrl-Q QVD Viewer in VS Code: a QVD of order lines shown as a table, then its schema, the Region field profiled as a bar chart, and the Export menu with eleven formats" width="880">
</p>

A Visual Studio Code extension for viewing and exporting Qlik Sense and QlikView QVD files. View
data, metadata, schema, lineage and data profiles directly within VS Code. Designed for Qlik
developers, admins and data engineers.

## ❤️ Support the project

Ctrl-Q QVD Viewer is free and open source, under the MIT licence. If you use it, please consider sponsoring its development: sponsorships pay for maintenance, bug fixes and new features, and keep the project going.

**[❤️ Sponsor Ptarmigan Labs on GitHub](https://github.com/sponsors/ptarmiganlabs)**

Other ways to help:

- ⭐ **Star the repository**: it helps others find the project.
- 💬 **Share your feedback** in [Discussions](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/discussions): tell us how you use it.
- 🐛 **Report issues** in [Issues](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/issues).
- 🍴 **Contribute**: pull requests are welcome.

_Maintained by [Göran Sander](https://github.com/mountaindude) and supported by [Ptarmigan Labs](https://ptarmiganlabs.com)._

---

## Features

- **View QVD Files**: Open and view QVD files created by Qlik Sense or QlikView
- **Display Metadata**: View comprehensive metadata about QVD files including:
  - File creation information
  - Table creator details
  - Total number of records
  - Field definitions with types, symbols, and technical details
  - Lineage information (if available in the QVD file)
- **Data Browsing**: Page through every row of a QVD, however large, in a formatted table. The viewer reads one page at a time, wherever it is in the file, so a file of 30 million rows opens as quickly as a small one
- **Data Profiling**: Analyze value distributions in your QVD fields ([detailed documentation](docs/PROFILING.md))
  - Select 1-3 fields for comparison
  - View frequency distributions in interactive bar charts
  - **Statistical Analysis for Numeric Fields** (Beta):
    - Descriptive statistics (min, max, mean, median, mode, sum, count)
    - Spread measures (standard deviation, variance, range, IQR)
    - Distribution metrics (quartiles, percentiles, skewness, kurtosis)
    - Outlier detection using 1.5 × IQR method
    - Histogram visualization for numeric distributions
  - Each field gets one kind of analysis, decided from all of its rows: dates, numbers or text
  - **Temporal Analysis for Date/Time Fields** (Beta):
    - Qlik dates and timestamps found from the QVD's field tags and dual values, and text dates read in a few strict forms. A number on its own is never taken for a date
    - Dates shown as they are in the file, whatever your time zone
    - Time range analysis (earliest, latest, span, missing values)
    - Temporal pattern detection (daily, weekly, monthly, quarterly, yearly)
    - Distribution visualizations across different time granularities
    - Gap detection and time series continuity analysis
  - **String Analysis for Text Fields** (Beta):
    - String length analysis (min, max, average, distribution)
    - Pattern detection (email, phone, URL, numeric patterns)
    - Character composition analysis (letters, digits, special characters)
    - Whitespace and formatting detection (leading/trailing, multiple spaces)
    - Empty string and null value analysis
  - **Data Quality Assessment**: A 0-100 quality score per field, with color-coded indicators and recommendations
  - See detailed value counts and percentages in sortable tables
  - Export profiling results as Qlik .qvs scripts for further analysis
  - Automatic warning for large files before loading all data
  - Open results as Markdown or Visual Analysis in separate windows
  - **Note**: All analysis features (statistical, temporal, string) are in beta and subject to refinement
- **Export Data**: Export QVD data to multiple formats:
  - **Apache Arrow** - High-performance columnar format for analytics (Beta)
  - **Avro** - Compact binary format with schema evolution support (Beta)
  - **CSV** - Comma-separated values for universal compatibility
  - **Excel** - Microsoft Excel (.xlsx) with styled headers
  - **JSON** - JavaScript Object Notation with pretty formatting
  - **Parquet** - Apache Parquet for efficient columnar storage
  - **PostgreSQL** - SQL script for PostgreSQL database import (Beta)
  - **Qlik Sense Inline Script** - Qlik load script with inline table (with row limit selection)
  - **SQLite** - Portable database file with SQL query support (Beta)
  - **XML** - Extensible markup language for enterprise systems
  - **YAML** - Human-readable structured data format
- **Configurable Page Size**: Choose how many rows a page shows (default: 100, range: 10-1,000), in Settings or below the table
- **Refresh**: When a QVD that is open changes on disk, as when a reload stores it again, the viewer says so. **🔄 Refresh** shows the new file, and keeps your tab, page, search, sort and column order. See [When a QVD Changes While It Is Open](#when-a-qvd-changes-while-it-is-open)
- **About Panel**: Version information, a feature overview, help links and links to the other Ptarmigan Labs tools
- **Help from Inside VS Code**: A **❓ Help** button in the viewer, and commands that open this guide, ask a question or report a bug. See [Getting Help](#getting-help)
- **Extension Logs**: An output channel that shows what the extension did, for troubleshooting
- **Read-Only Access**: Safe viewing without modifying original QVD files

## Part of the Ptarmigan Labs tools

Ctrl-Q QVD Viewer is one of a set of free, open source tools for Qlik Sense and QlikView developers and admins, all MIT licensed and all sponsored by [Ptarmigan Labs](https://ptarmiganlabs.com). See them all at [ptarmiganlabs.com/products](https://ptarmiganlabs.com/products/).

### The Butler family

- **[Butler](https://butler.ptarmiganlabs.com)**: Reload failure alerts, task scheduling, a key-value store and more for Qlik Sense Enterprise on Windows
- **[Butler SOS](https://butler-sos.ptarmiganlabs.com)**: Real-time operational metrics for client-managed Qlik Sense, for dashboards in Grafana and elsewhere
- **[Butler Sheet Icons](https://butler-sheet-icons.ptarmiganlabs.com)**: Automatic sheet icons (thumbnails) for client-managed Qlik Sense and Qlik Cloud

### Ctrl-Q

- **[Ctrl-Q](https://ctrl-q.ptarmiganlabs.com)**: Automate Qlik Sense Enterprise on Windows admin tasks from the command line
- **[Ctrl-Q QVD Viewer](https://ptarmiganlabs.com/products/ctrl-q-qvd-viewer/)** (this extension): View and export QVD files in VS Code

### The .qs library: Qlik Sense extensions

Extensions for both client-managed Qlik Sense and Qlik Cloud:

- **[Onboard.qs](https://ptarmiganlabs.com/products/onboard-qs/)**: Interactive onboarding tours for Qlik Sense apps, no coding required
- **[HelpButton.qs](https://ptarmiganlabs.com/products/helpbutton-qs/)**: A configurable, context-aware help button in the Qlik Sense app toolbar
- **[Chatbox.qs](https://ptarmiganlabs.com/products/chatbox-qs/)** (pre-release): Chat-style conversations from the Qlik Sense data model
- **[QvsView.qs](https://ptarmiganlabs.com/products/qvsview-qs/)** (pre-release): A read-only Qlik load script viewer with syntax highlighting

### More tools

- **[qvdjs](https://ptarmiganlabs.com/products/qvdjs/)**: Read and write QVD files from Node.js. This extension reads QVD files with it
- **[qs-jwt](https://qs-jwt.ptarmiganlabs.com)**: Create JWTs for Qlik Sense Enterprise on Windows and Qlik Cloud
- **[qs-log-scanner](https://ptarmiganlabs.com/products/qs-log-scanner/)**: A terminal UI for exploring Qlik Sense log events sent over UDP

## Getting Started

### Requirements

- **Visual Studio Code 1.107 or later**, released in December 2025. The extension runs in VS Code on Windows, macOS and Linux.

The extension supports the VS Code releases of at least the last 12 months. Once a quarter, its minimum moves up to the newest VS Code release that is at least 12 months old. An older VS Code keeps the last version of the extension that supports it, which the Marketplace offers it on its own.

VS Code 1.101 and 1.102 can't install this version. The Marketplace offers them version 1.4.0 instead, which can't open any QVD file on Windows 11 24H2 and later or on Windows Server 2025. There each file fails with "the file was replaced by a different one after it was checked". The Node.js those versions of VS Code run extensions on gets a file's volume wrong when it looks the file up by name, so the check that the file opened is the file found sees two different files. If you see that message:

- **Update VS Code** (**Help → Check for Updates**), and then the extension.
- **If you can't update VS Code**, install version 1.3.2 instead, which opens QVD files there: in the Extensions view, open the extension's gear menu, choose **Install Specific Version…**, and pick 1.3.2. Then turn off auto-update for the extension in that menu, so that VS Code doesn't bring back 1.4.0.

### Quick Start (3 Steps)

1. **Install the Extension**

   - Open VS Code
   - Go to Extensions (`Ctrl+Shift+X` or `Cmd+Shift+X` on Mac)
   - Search for "Ctrl-Q QVD Viewer" or just "QVD"
   - Select the extension, click "Install"

2. **Open a QVD File**

   - Click on any `.qvd` file in your workspace

3. **Start Viewing**
   - The QVD file will open and automatically show a data preview, with schema, metadata and lineage information in separate tabs

That's it! You're ready to view QVD files in VS Code. If you get stuck, see [Getting Help](#getting-help).

### First-Time Setup: Setting Default Editor

When you open your first QVD file, VS Code might show this dialog:

> ⚠️ **"There are multiple default editors available for the resource."**
>
> - **Configure Default** | **Keep Ctrl-Q QVD Viewer**

**What does this mean?**

This dialog appears when multiple extensions can handle `.qvd` files. VS Code needs to know which one to use by default.

Some XML viewers can view QVD files since they are partly XML-based, but they won't be able to preview the actual data and metadata properly like Ctrl-Q QVD Viewer does.

**What should you do?**

Choose one of these options:

- **Click "Keep Ctrl-Q QVD Viewer"** _(Recommended)_

  - Uses this extension to open QVD files
  - You can always change this later
  - This is the quickest option to get started

- **Click "Configure Default"**
  - Opens settings to choose your preferred editor
  - Select "Ctrl-Q QVD Viewer" from the list
  - This sets it as the permanent default

**Tip:** If you accidentally choose the wrong editor, you can always:

1. Right-click on any `.qvd` file
2. Select "Open With..."
3. Choose "Ctrl-Q QVD Viewer"
4. Check "Configure default editor for '\*.qvd'..." to make it permanent

### Changing Settings (Optional)

By default, a page of the Data tab shows 100 rows. Pick another page size below the table, or change the default:

1. Open Settings: File → Preferences → Settings (or `Ctrl+,`)
2. Search for "Ctrl-Q QVD"
3. Find "Ctrl-Q QVD Viewer: Page Size"
4. Adjust the value (10-1,000 rows)

QVDs that are open change to the new page size at once. One whose page size you picked below the table keeps it.

### When a QVD Changes While It Is Open

A notice above the tabs says when the file on disk isn't the one you see any more:

- **It has changed:** click **Refresh** in the notice to show the new file. You keep your tab, page, search, sort, column order and the fields you ticked to profile. Profiling results are cleared, as they are the old file's. Until you refresh, the page stays as it was. Another page, search or sort needs the new file, so the table stays on the rows it shows. A search you make meanwhile is done on the new file once you refresh.
- **It is being written:** the notice says so until the file is whole. That can take minutes for a large QVD.
- **It is gone, or isn't complete:** the page stays as it was, and **Refresh** looks at the file again.

On a network drive, VS Code may not be told about changes. The viewer then finds out when you come back to VS Code or to the file's tab, or ask for other rows. The **🔄 Refresh** button at the top of the viewer looks at the file at any time.

### Opening an Older Version from Source Control

When VS Code opens an older version of a QVD, such as with **Open File (HEAD)** in the Source Control view, the viewer shows that version's own data. The line under the header says which version it is, and when it was read. Exports and profiling use that version too, and suggest names that say so, such as `sales (HEAD).csv`.

- **When the version changes:** HEAD, a branch and the index stand for another version of the file after a commit, a checkout or `git add`. A notice says so, and **Refresh** shows the new one. Until then the page keeps the version it read, and other rows, searches, exports and profiling use that one too. A commit's own version never changes, so it has no Refresh.
- **A temporary copy:** the viewer reads the version from a copy in your temporary folder, and deletes it when you close the editor. On macOS and Linux only you can open the copy. If VS Code crashes, the copy stays there until the viewer starts again, which matters if the QVD is confidential.
- **Size:** a version can be up to 1 GiB, as VS Code reads it whole into memory. Check a larger one out into a folder of its own, such as with `git worktree add ../older <commit>`, and open the file there.
- **Git LFS:** Git has only a pointer to such a file, so the viewer can't show its older versions. Check out the commit, and open the file itself.

The same goes for other files that aren't on your disk, such as those an extension shows from a server.

### Opening QVDs in a Folder You Haven't Trusted

VS Code opens a folder in Restricted Mode until you say that you trust its authors. The viewer works there too: you can look at QVDs, search, sort, profile and export them. Two things are different:

- **The folder can't turn off the protection of CSV exports.** The folder's own value for `csvEscapeFormulas` isn't used, only the one in your user settings. The folder's other values for the viewer's settings are used.
- **Older versions from Git can't be shown**, as VS Code turns its own Git support off.

Both change as soon as you trust the folder. For an older version that is open already, click **Retry**.

### Opening QVDs in a Folder That Isn't on Your Disk

Some extensions open a folder straight from a server, which VS Code calls a virtual workspace. The viewer reads a QVD there as it reads [an older version](#opening-an-older-version-from-source-control): whole into memory, up to 1 GiB, and then from a temporary copy. Exports and profiling scripts are saved on your disk. The save dialog starts in the first open folder that is on your disk, or in your home folder if there is none.

## Installation

### From the VS Code Marketplace

Install [Ctrl-Q QVD Viewer](https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer) from the Marketplace, or search for "Ctrl-Q QVD Viewer" in VS Code's Extensions view, as in [Quick Start](#quick-start-3-steps).

### From VSIX (Local Installation)

1. Clone this repository
2. Install dependencies: `npm install`
3. Build and package the extension: `npx vsce package`. This runs the production build (`npm run package`) and writes a `.vsix` file to the project root
4. Install in VS Code: in the Extensions view, open the `...` menu, choose **Install from VSIX...** and pick the `.vsix` file

### From Source (Development)

See [Development](#development) section below.

## Usage

### Opening QVD Files

There are two ways to open a QVD file:

1. **From File Explorer**: Click on any `.qvd` or `.QVD` file in the VS Code Explorer sidebar
2. **Using Command Palette**:
   - Press `Ctrl+Shift+P` (Windows/Linux) or `Cmd+Shift+P` (Mac)
   - Type "Open QVD File" and select the command
   - Choose a QVD file from the file picker

### Commands

The extension adds these commands to the Command Palette:

- **QVD: Open QVD File**: Pick a QVD file and open it in the viewer
- **QVD: Refresh**: Look at the open QVD on disk again, and show it as it is now, as the **🔄 Refresh** button in the viewer does. It is listed while a QVD is open in the active tab
- **QVD: About**: Show the About panel, also opened by the **ℹ️ About** button in the viewer
- **QVD: Show Extension Logs**: Show the extension's output channel, which helps when something goes wrong
- **QVD: Open Documentation**: Open this guide in the browser, as the **❓ Help** button in the viewer does
- **QVD: Ask a Question**: Open [GitHub Discussions](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/discussions)
- **QVD: Report Issue**: Report a bug with VS Code's issue reporter, which adds the VS Code, OS and extension versions itself

The viewer's **⚙️ Settings** button opens the extension's settings.

### What You'll See

The extension displays QVD files in five tabs. The Data, Schema, File Metadata and Lineage tabs each have a search box that filters what the tab shows.

#### 1. Data

A table of the file's rows, with all its columns in file order, a page at a time. Go to any page of the file, the last one included: only the rows of the page shown are read.

Search and sort cover every row of the file. Type in the search box to see only the rows with a cell that holds the text, in any case. Click a column's header to sort every row by it: numbers and dates by value, text as your language sorts it, and empty cells last. A large file takes a while to search or sort, so a bar shows how far it has got, with a Cancel button. Paging through the result is then as quick as before.

The first page of a large file takes a few seconds, because the viewer reads each field's values once. A bar below the tabs shows how far it has got, with a Cancel button. Later pages take milliseconds.

Its search box searches the page shown, not the whole file. Right-click a cell to copy its value.

#### 2. Field Information / Schema

Each field shows:

- Field name
- Number of unique values (symbols)
- Tags, such as `$numeric`, `$integer`, `$text`, `$date` or `$timestamp`, which say what kind of values the field holds
- Number format, the only type a QVD stores for a field: `INTEGER`, `REAL`, `MONEY`, `DATE`, `TIME`, `TIMESTAMP` or, most often, `UNKNOWN`, and its format string, if any
- Comment (if any)
- Where its values are stored in the file: offset, length, bit offset, bit width and bias

#### 3. File Metadata

- Qlik Sense or QlikView document that created the QVD
- Creation date and time (UTC)
- Table name and creator details
- Total number of records
- Comments (if any)
- Tags (if any)
- ...and more

#### 4. Lineage Information

Where the data in the QVD came from, as Qlik recorded it: a list of entries, each with a `Discriminator` (the source, such as a file path, a database connection, `INLINE`, or a `STORE` into another file) and a `Statement` (the SQL statement that read a database source, often empty for other sources).

#### 5. Data Profiling

Analyze value distributions for selected fields to understand data patterns and frequency.

**How to Use Profiling:**

1. Navigate to the **📊 Profiling** tab. At its top, a **📦 QVD File Structure** chart shows how much of the file its header, symbol tables and index table take
2. Tick the checkboxes of 1-3 fields in the field selector
3. Click **"▶️ Run Profiling"** to analyze the data
4. View results for each field including:
   - **Basic Statistics**: Total rows, unique values, NULL/empty count, frequency distribution
   - **Statistical Analysis** (for numeric fields, Beta): Descriptive statistics, spread measures, distribution metrics, outlier detection, and histogram visualization
   - **Temporal Analysis** (for date/time fields, Beta): Time range analysis, temporal patterns, distribution across time granularities, and gap detection
   - **String Analysis** (for text fields, Beta): Length analysis, pattern detection (email, phone, URL), character composition, and whitespace/formatting detection
   - **Interactive Chart**: Bar chart showing top 20 most frequent values
   - **Data Quality Assessment**: A quality score with color-coded indicators and recommendations
   - **Detailed Table**: Complete distribution with values, counts, and percentages

**Features:**

- **Field Comparison**: Compare value distributions across up to 3 fields simultaneously
- **Automatic Analysis Type Detection**: The extension automatically applies the appropriate analysis based on field content (numeric, temporal, or string)
- **Visual Analysis**: Interactive charts powered by Chart.js for clear data visualization
- **Export to QVS**: The **💾 Export to QVS Script** button generates a Qlik .qvs script with the frequency tables, to load into Qlik Sense for further analysis. You choose the delimiter and how many values per field to include (top 20, 100, 1,000, 10,000 or all)
- **Any File Size**: Only the fields profiled are read, a chunk of rows at a time, so profiling's memory follows their distinct values, not the file's size
- **Progress and Cancel**: A notification says which field and pass profiling is on, and how many rows it has read. Its **Cancel** button stops profiling

**Note:**

- Profiling reads every row of the fields you select, two or three times. On a file of tens of millions of rows that takes minutes, and a field with tens of millions of distinct values needs a few GB of the computer's memory: profiling says so, and doesn't start, where it isn't there.
- All analysis features (statistical, temporal, string) are in beta and subject to change and refinement based on user feedback.

### Exporting Data

The Ctrl-Q QVD Viewer allows you to export QVD data to various formats for further analysis or integration with other tools.

#### How to Export

1. Open a QVD file in the viewer
2. Click the **"📤 Export"** button in the top-right corner
3. Select your desired format from the dropdown menu (sorted alphabetically):
   - **Export to Arrow** - High-performance columnar format for analytical workloads (Beta)
   - **Export to Avro** - Binary format with schema for Hadoop/Kafka ecosystems (Beta)
   - **Export to CSV** - Universal text format, compatible with Excel and most data tools
   - **Export to Excel** - Native Excel format (.xlsx) with formatted headers
   - **Export to JSON** - Structured format ideal for web applications and APIs
   - **Export to Parquet** - Efficient columnar format for big data and analytics
   - **Export to PostgreSQL** - SQL script for importing data into PostgreSQL databases (Beta)
   - **Export to Qlik Inline Script** - Qlik Sense load script with inline table
   - **Export to SQLite** - Self-contained database file with SQL support (Beta)
   - **Export to XML** - Structured markup for enterprise integration
   - **Export to YAML** - Human-readable format for configuration and data exchange
4. For **Qlik Inline Script** and **PostgreSQL** exports, you'll be prompted to select the number of rows, counted from the first:
   - Choose from predefined options: 100, 500, 1,000, 5,000, 10,000, or All rows (the prompt shows how many there are)
   - Or choose **Custom...** and enter a number, from 1 up to the number of rows in the file
   - **Qlik Inline Script** then asks for the delimiter: tab, pipe, comma, semicolon, or auto-detect. The `qlikInlineDelimiter` setting picks the default
   - **PostgreSQL** then asks whether to include a `CREATE TABLE` statement. If so, it asks for the table name (default `qvd_data`) and whether to drop an existing table of that name first
5. Choose the destination folder and file name in the save dialog, and click "Save"
6. For **Parquet**, **Avro**, **Arrow**, **SQLite** and **PostgreSQL** exports of a QVD with timestamps, you'll then be asked which time zone they were read in. Keep **No time zone** to export them as the wall clocks the QVD holds (see Export Details). Finding out whether a large QVD holds timestamps takes a pass over the file, so the question can take a while to appear

#### Export Details

- **All data is exported**: The export includes all rows from the QVD file, not just the preview data shown in the viewer (except for Qlik Inline Script and PostgreSQL where you can limit rows)
- **Files of any size**: an export reads the QVD a chunk of rows at a time and writes each chunk before it reads the next, so a QVD far larger than VS Code's memory exports. A format with column types (Parquet, Excel, Avro, Arrow, SQLite and PostgreSQL) first reads the file once to work out each column's type, and Arrow reads its text fields once more for their dictionaries. What an export needs is worked out before anything is written. One that doesn't fit, such as Arrow with tens of millions of distinct texts, is refused with what it needs and what is left
- **A failed export leaves no partial file**: every format writes to a temporary file next to the destination, which replaces the destination only once it is whole. A file that was there before stays as it was
- **Automatic schema inference**: Data types are automatically detected and preserved in supported formats (Parquet, Excel, Avro, Arrow, SQLite, PostgreSQL)
- **Codes stay as Qlik shows them**: text becomes a number only when it is a plain decimal such as `42`, `-7` or `3.14`, with at most 15 significant digits. Codes such as `0901`, `000000`, `1e3` and `8E5597` stay text. So do blank cells. Earlier versions read them as numbers, so `0901` came out as `901` and a blank cell as `0`. In Parquet, Avro, Arrow, SQLite and PostgreSQL, a blank cell in a column of numbers is written as NULL, and in Excel as an empty cell. A column holding an integer beyond 2^53 gets a floating-point type, and in Avro so does one holding 9007199254740991, or a whole number below -4503599627370496, which are written exactly. Earlier versions failed for 9007199254740991 and its negative, and wrote the other numbers below -4503599627370496 as positive ones, without a message
- **Dates and timestamps are dates in formats that have them**: Parquet, Avro, Arrow, SQLite, PostgreSQL and Excel write a field of dates or timestamps as such. That is a field tagged `$date` or `$timestamp`, or one in which every value is a date whose text Qlik shows. A field holds timestamps when it is tagged `$timestamp`, when its text shows a time of day, even at midnight, or when any value exported has one, even where Qlik shows only the day. Otherwise it holds dates. They are wall clocks with no time zone, as in the QVD: Parquet `DATE` or `TIMESTAMP` with `isAdjustedToUTC=false`, Avro `date` or `local-timestamp-millis`, Arrow `Date32` or a timestamp with no time zone, PostgreSQL `DATE` or `TIMESTAMP`, and text such as `2016-01-13 06:15:00` in SQLite. Excel formats them as `yyyy-mm-dd` or `yyyy-mm-dd hh:mm:ss`, with milliseconds where they have them, and writes a column with a date before 1900-03-01, which Excel can't show, as text. CSV, JSON, YAML, XML and Qlik inline write the text Qlik shows, as the viewer does. Earlier versions wrote every date as that text
- **Timestamps can be exported as the instants they were**: nothing in a QVD says which time zone its timestamps were read in. When the rows to export hold timestamps, an export to Parquet, Avro, Arrow, SQLite or PostgreSQL asks for that zone. **No time zone**, the default, writes the wall clocks as above. **UTC** is for timestamps that already are UTC, as Qlik's `UTC()` gives them, where `Now()` gives local time. This computer's zone is offered too, though the QVD's may be another, and **Other time zone…** lists every zone VS Code knows. The `exportTimeZone` setting names the zone offered first. Given a zone, the export writes each timestamp as the instant it was: Parquet `TIMESTAMP` with `isAdjustedToUTC=true`, which pyarrow reads as `timestamp[ms, tz=UTC]`, Avro `timestamp-millis`, Arrow a timestamp in that zone, PostgreSQL `TIMESTAMPTZ` with the wall clock and its offset, such as `2016-01-13 06:15:00-06`, and SQLite UTC text, such as `2016-01-13 12:15:00Z`. Dates have no time zone and stay dates. Excel has no time zones, so it writes the wall clocks, as the text formats do
- **Daylight saving time**: where a zone's clocks went forward, a timestamp in the time they skipped never showed on them. It is moved forward past that time, as 02:30 on 2016-03-13 in America/Chicago becomes 03:30 CDT, 08:30 UTC. Where the clocks went back, a timestamp in the time they showed twice is taken as the first, as 01:30 on 2016-11-06 becomes 01:30 CDT, 06:30 UTC. That is the rule of Temporal, java.time and RFC 5545. The message after the export says how many timestamps were moved or taken as the first, and the output log lists the first few of each field. Timestamps in skipped time suggest that they weren't read in the zone named
- **CSV files start with the header row**: the QVD's field names, in QVD order, even when there are no rows. Every value is quoted, and the file is UTF-8. Earlier versions wrote six lines starting with `#` before the header row. A load that skipped them, such as `header is 6 lines` in Qlik or `skiprows=6` in pandas, must stop doing so, or it will skip the first rows of data
- **CSV files are safe to open in a spreadsheet**: text that Excel, LibreOffice or Google Sheets would run as a formula, such as `=HYPERLINK(…)`, gets an apostrophe in front. Numbers such as `-5`, and text such as `+46 70 123 45 67` that only looks like one, are left alone. The `csvEscapeFormulas` setting turns this off
- **Fields in QVD order**: every format writes the QVD's fields in the order the QVD has them, a name such as `2019` included. Earlier versions put names that look like whole numbers first
- **Field names Avro and XML don't allow**: Avro takes only letters, digits and `_`, not starting with a digit. Each other character becomes `_`, and a leading digit gets a `_` before it: `Order Date` is `Order_Date`, and `2019` is `_2019`. The QVD's own name is kept as the field's `doc`. In XML, each character a name can't hold is written `_xHHHH_`, its code point in hex, as .NET's `XmlConvert` writes it: `Order Date` is `<Order_x0020_Date>`, and `2019` is `<_x0032_019>`. Where two names would be written the same, as an empty name and `_` are, the second gets `_2` after it. A character XML can't hold at all, such as a control character, becomes U+FFFD. Every name XML allows is kept as it is, such as `_text` and `_comment`, whose values earlier versions lost or misplaced. Earlier versions also failed for Avro, and wrote XML that parsers rejected
- **Field names that differ only in case**: SQLite takes `id` and `ID` for the same name, where Qlik takes them for two. The first field keeps its name, and a later one gets `_2` after it, or the next number that no field has: `id` and `ID_2`. Only the letters A to Z count, so `Å` and `å` stay as they are. Earlier versions failed
- **XML values read back as they were**: a value holding `&amp;` or a carriage return is written so that an XML parser gives back the same text. In earlier versions `&amp;` came back as `&`, and a carriage return as a line feed
- **Names and values that quote, bracket or delimit**: in SQLite, a field name holding `"` works, and in a Qlik inline script, a value holding the delimiter is quoted and a `]` is doubled, rather than the delimiter becoming a space. A name or value that starts with a single quote, such as `'abc'` or `'s-Hertogenbosch`, is put in double quotes too: Qlik would otherwise take the quotes away, or run the value on into the next one. A line break in a Qlik field name or value is written as a space, so the header stays one row, and a name that then reads as another field's gets `_2` after it. A row whose first field is empty or blank starts with it in double quotes, `""`: Qlik takes a tab at the start of a line away, so with the tab delimiter such a row loaded one column to the left. A name or value with a blank or a tab at either end is put in double quotes, and the script sets Qlik's `Verbatim` variable to 1 for its own table, so that they are kept. It then puts `Verbatim` back as it was, so the rest of your load script isn't affected. A line break at the end of a value therefore loads as a blank. In a field holding both `12` and the same number with a blank before or after it, Qlik shows them all as the first one loaded
- **Compressed Parquet files**: Parquet files are compressed with Zstandard (ZSTD), and hold each field's smallest and largest value for every group of rows, so that a reader can skip the groups it doesn't need. Earlier versions wrote them uncompressed, and several times larger
- **A QVD with no rows keeps its fields**: CSV and Excel write the header row, Parquet, Arrow, Avro and SQLite their schema or table, PostgreSQL its `CREATE TABLE`, and Qlik inline the INLINE table's header row, each with no rows. Earlier versions wrote a made-up field named `empty`, or no fields at all
- **Excel files hold every row**: a sheet holds at most 1,048,576 rows, so past 1,048,575 rows below the header row an export continues on sheets named `Data 2`, `Data 3` and so on, each with the header row
- **Excel files hold characters that XML can't**: a control character, such as U+0007, is written the way Excel writes it, `_x0007_`, and Excel reads it back as the character. Text that looks like that already stays the text it is. Earlier versions left control characters out. A program that doesn't know this way of writing shows the code instead
- **Beta formats**: Some export formats are marked as Beta, indicating they are fully functional but may receive additional enhancements based on user feedback
- **Progress and Cancel**: Once the questions are answered, a notification says how far the export has got. It says "Starting…" while it waits for another large read to finish. Then, for a format with column types, it says "Reading field types", for a Qlik script whose delimiter is detected "Counting delimiters", and then "Writing", each with the rows done so far. Its **Cancel** button stops the export, and leaves no file behind: a file it was to replace stays as it was. When the export is done, a message offers to open the folder with the file
- **One at a time**: An editor runs one export or profiling at a time. While one runs, its **Export** and **Run Profiling** buttons are greyed out, and another is refused until it finishes or is cancelled. Exports and profiling in other editors wait their turn, as large reads do

## Extension Settings

This extension contributes the following settings:

- `ctrl-q-qvd-viewer.pageSize`: Rows a page of the Data tab shows (default: 100, min: 10, max: 1000). A new value reaches QVDs that are open too. The page size can also be changed below the table, and one picked there stays
- `ctrl-q-qvd-viewer.maxPreviewRows`: No longer used, since the Data tab reads one page at a time. Use `pageSize` instead
- `ctrl-q-qvd-viewer.qlikInlineDelimiter`: The delimiter offered first when exporting a Qlik inline load script: `tab`, `pipe`, `comma`, `semicolon` or `auto-detect` (default: `tab`). Each export can pick another
- `ctrl-q-qvd-viewer.csvEscapeFormulas`: Put an apostrophe before CSV text that a spreadsheet would run as a formula (default: true). Turn it off if the files are only read by programs. A folder's own value is used only once you [trust the folder](#opening-qvds-in-a-folder-you-havent-trusted)
- `ctrl-q-qvd-viewer.csvByteOrderMark`: Start CSV files with a UTF-8 byte order mark, which Excel on Windows needs to show å, ä, ö and other non-ASCII text (default: false). Python's `csv` module then reads the mark as part of the first column name, unless the file is opened with `encoding="utf-8-sig"`
- `ctrl-q-qvd-viewer.exportTimeZone`: The time zone a QVD's timestamps were read in, offered first when an export asks for one: an IANA zone such as `America/Chicago`, `UTC`, an alias such as `US/Central`, or an offset such as `-06:00` (default: empty, for no time zone). An export that would use a zone VS Code doesn't know is refused

To change these settings:

1. Go to File → Preferences → Settings (or `Ctrl+,`)
2. Search for "Ctrl-Q QVD"
3. Adjust the value you want to change

## Getting Help

- **This guide**: the viewer's ❓ **Help** button opens it, as does **QVD: Open Documentation** in the Command Palette (`Ctrl+Shift+P` or `Cmd+Shift+P` on Mac)
- **Questions**: ask in [GitHub Discussions](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/discussions), or run **QVD: Ask a Question**
- **Bugs**: run **QVD: Report Issue**. It opens VS Code's issue reporter with this extension picked, which adds the VS Code, OS and extension versions itself. You can also [open an issue on GitHub](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/issues/new/choose), with the bug report form. A page that says why a file couldn't be shown has a **Report Issue** button too, when the cause may be a bug
- **Logs**: **QVD: Show Extension Logs** shows what the extension did. Lines from it around the problem help a bug report. Issues and discussions are public, so leave out data, file names and paths you can't share
- **About**: the viewer's ℹ️ **About** button, or **QVD: About**, has the same links and the extension's version

## Development

This section provides a quick overview for developers. For detailed information, see the following documentation:

- **[BUILD.md](docs/BUILD.md)** - Comprehensive build and development guide including prerequisites (Node.js 22 or later), setup, testing, and debugging
- **[BUNDLING.md](docs/BUNDLING.md)** - Extension bundling with esbuild, build scripts, and optimization details
- **[TESTING.md](docs/TESTING.md)** - The test strategy and how to run the tests
- **[CI_CD.md](docs/CI_CD.md)** - CI/CD setup with GitHub Actions, automated testing, and release workflows
- **[PUBLISHING.md](docs/PUBLISHING.md)** - Publishing to VS Code Marketplace, including account setup and deployment
- **[SECURITY_SCANNING.md](docs/SECURITY_SCANNING.md)** - Security scanning before the extension is published
- **[VSCODE_SUPPORT.md](docs/VSCODE_SUPPORT.md)** - Which VS Code versions the extension supports, and how the minimum moves
- **[PAGINATION.md](docs/PAGINATION.md)** - How the Data tab reads a QVD one page at a time
- **[PROFILING.md](docs/PROFILING.md)** - The profiling and data quality features in detail
- **[QVD_FORMAT.md](docs/QVD_FORMAT.md)** - The QVD file format

### Test Data

Sample QVD files are provided in the `test-data/` directory for testing. You can also create your own test QVD files by exporting data from Qlik Sense or QlikView.

For more details on building, testing, and packaging, see **[BUILD.md](docs/BUILD.md)**.

## Known Issues

- The extension currently provides read-only access to QVD files

## Contributing

Contributions are welcome! Report bugs in [GitHub Issues](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/issues), ask questions in [GitHub Discussions](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/discussions), and send pull requests.

## License

MIT. See the [LICENSE](LICENSE) file for details.

---

**Part of the Butler, Ctrl-Q and .qs family of open source tools for Qlik Sense and QlikView, sponsored by [Ptarmigan Labs](https://ptarmiganlabs.com)**  
Learn more at [ptarmiganlabs.com/products](https://ptarmiganlabs.com/products/)
