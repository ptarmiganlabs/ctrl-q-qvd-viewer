# Testing Guide for Ctrl-Q QVD Viewer

How the extension is tested, how to run the tests, and how to write one that can fail.

## The Two Runs

Every test is in a `test/*.test.js` file, written for Mocha with its `suite()` and `test()`. There are two ways to run them:

| | `npm run test:unit` | `npm test` |
| --- | --- | --- |
| Runs | The files that need no VS Code | Every file |
| In | Mocha, in four time zones at once | Two versions of VS Code: the oldest the extension supports, and the latest stable |
| Takes | About 15 seconds | About 4 minutes |
| Needs | `npm ci` and `npm run compile` | `npm ci` and `npm run compile` |
| Use it | While you work | Before a pull request |

Nothing lists which files need VS Code. [`test/runUnit.mjs`](../test/runUnit.mjs) asks esbuild what each test file imports, and a file needs VS Code if it, or anything it imports, imports VS Code's API. So a new test file is run without VS Code as soon as it can be, and in VS Code always. The run says which files it leaves to `npm test`.

The tests of dates, of profiling and of exports must stay in the unit run, as they most need the time zones. If one of them comes to import VS Code's API, the run fails and says which file does it. Put a test that needs VS Code in another file, as [`test/pageRequests.test.js`](../test/pageRequests.test.js) does.

### Time Zones

A date that is read in the computer's zone where it should be read in UTC, or the other way around, looks right on a computer in UTC, as those of the CI are. The unit tests therefore run in:

- **UTC**
- **America/New_York**: behind UTC, with daylight saving time
- **Asia/Kolkata**: ahead of UTC, by 5 hours and a half
- **Pacific/Kiritimati**: 14 hours ahead, so that its date is another than UTC's for most of a day

Before its tests start, each run checks that Node is in the zone it was given. The zones are in [`test/unitZone.js`](../test/unitZone.js).

## Running Tests

### Unit Tests

```bash
npm run test:unit
```

They test `src/` as it is, so there is no need to build again after a change. Only a page's scripts and styles are read from the build, in `dist/`.

Name files to run those alone, and a zone to run one zone. What the script doesn't know goes to Mocha:

```bash
npm run test:unit -- --zone UTC test/statistics.test.js --grep mode
```

### All Tests, in VS Code

```bash
npm run compile
npm test
```

`npm test` runs the linter first, and then the tests in the two versions of VS Code, one after the other. It downloads the versions to `.vscode-test/` the first time. The editor runs the extension as it was last built, in `dist/`, so build it again after a change in `src/`.

To run some of the tests in one version, without the linter:

```bash
npx vscode-test --label stable --run test/extension.test.js --grep damaged
```

The labels are `minimum` and `stable`, from [`.vscode-test.mjs`](../.vscode-test.mjs).

### Coverage

```bash
npm run test:coverage
npm run test:coverage:vscode
```

The first reports which lines of `src/` the unit tests run, in UTC, and writes the report to `coverage/unit/index.html`. It leaves out files that no unit test loads, so a file missing from it isn't untested: most of `src/webview/` and the editor itself are tested in VS Code.

The second does the same for every test, in the stable VS Code, and writes to `coverage/vscode/index.html`. Its report also counts the tests and the packages in the build, so read the rows for `src`, not the total. Run `npm run compile` first.

There is no lowest coverage to reach. A line that runs isn't a line that is checked: use the reports to find code that no test reaches.

## What the Tests Cover

| Area | Files in `test/` |
| --- | --- |
| Reading QVDs, memory and the queue of reads | `qvdReader`, `readQueue`, `memoryGuard`, `views`, `pagesFirst` |
| Profiling and dates | `profiler`, `profileIdentity`, `statistics`, `dataQuality`, `stringAnalysis`, `stringFormats`, `sortedNumbers`, `histogram`, `dateRules`, `temporalAnalysis`, `temporalCadence` |
| Exports | `exporters`, `exportSource`, `parquetExport`, `zonedTimestamps`, `exportRead` |
| Files that change, and older versions of a file | `fileWatch`, `fileState`, `refresh`, `versionCopies`, `shownVersion` |
| Pages, and what they ask the extension for | `pages`, `pageRequests`, `pageEscaping`, `dataGrid`, `charts`, `clientFiles`, `readFailure`, `editorJobs`, `notices`, `help`, `aboutPanel` |
| QVDs opened in a real editor | `extension` |
| The extension's manifest and the test setup | `manifest`, `testRunnerConfig` |

`profileIdentity` compares profiling's results with those of the old profiler, a frozen copy in `test/legacyProfiler/`. Don't edit that copy.

### What a Real Editor Shows

The tests in `extension.test.js` open QVDs in VS Code and check what is drawn: the fields, the rows, the counter below the grid, and the page for a file that can't be read. [`test/shownPages.js`](../test/shownPages.js) makes that possible. It adds a script to each page the extension sets, which reports what the page shows each time it changes.

Most other tests of the pages use the stand-ins for VS Code's objects in [`test/fakes.js`](../test/fakes.js), which are much faster.

## Test Data

In `test-data/`:

- **lego/**: related tables from a few rows to 580,000, with the CSV files they were made from
- **stockholm_temp/**: 98,543 rows of daily temperatures, as QVD, CSV and Parquet
- **misc/**: a QVD with no rows, and a damaged one
- **chicago_taxi_rides/**: three months of taxi rides, as QVD and Parquet
- **fake_data/large_qvd/**: scripts that make CSV files of 20 and 30 million rows, for a large QVD

Most tests of values make their own rows, or write a small QVD with qvdjs to a temporary folder.

## Writing a Test

### Make It Able to Fail

A test is worth having only if it fails when the code is wrong. So before you keep one, break the code it covers, see it fail, and put the code back.

- **Check the value, not that there is one.** `assert.ok(result.skewness)` passes for any number but 0. Work out the right answer by hand, and compare with that.
- **Don't pass after a wait.** Wait for what should happen, and fail if it doesn't come.
- **Don't skip when something is missing.** A test that returns early when a file isn't there passes forever once the file is renamed. `this.skip()` is for what a computer can't do, such as making a symlink on Windows without the right to.

### A Unit Test

```javascript
const assert = require("assert");

suite("Statistical Analysis Test Suite", () => {
  let calculateStatistics;

  suiteSetup(async () => {
    ({ calculateStatistics } = await import("../src/qvdStatistics.mjs"));
  });

  test("The median of an even number of values is the mean of the middle two", () => {
    const rows = [1, 2, 5, 9].map((amount) => ({ amount }));

    assert.strictEqual(calculateStatistics(rows, "amount").descriptive.median, 3.5);
  });
});
```

The tests are CommonJS and the source is ES modules, so a test imports the source in `suiteSetup()`.

Keep these in mind:

- Several files run at the same time, and so do the four zones. Write to a folder of the test's own, from `fs.mkdtempSync()`, and delete it afterwards.
- A date a test makes should say which zone it is in: `new Date(Date.UTC(2024, 0, 15))`, not `new Date(2024, 0, 15)`.
- Text with numbers in it follows the computer's language. Make what is expected with `toLocaleString()`, too, or allow for any separator.

### A Test in a Real Editor

```javascript
const path = require("path");
const assert = require("assert");
const { PATIENCE_MS, watchPages } = require("./shownPages");

suite("Integration Test Suite", () => {
  let editor;

  setup(() => {
    editor = watchPages();
  });

  teardown(() => editor.stop());

  test("A damaged QVD opens with a page that says so", async function () {
    // Longer than its waits together, so that a wait that fails says what the page last showed
    this.timeout(3 * PATIENCE_MS);
    const page = await editor.open(path.join(__dirname, "..", "test-data", "misc", "damaged.qvd"));
    await editor.until(page, ({ shows }) => shows.failure, "Why it can't be shown");

    assert.strictEqual(page.shows.failure.kind, "damaged");
  });
});
```

## Debugging

- **One test**: use `--grep`, as above. The unit run refuses `.only`, so that one left in a unit test by mistake fails the CI.
- **Breakpoints in a unit test**: open a JavaScript Debug Terminal in VS Code and run `npx mocha --ui tdd --timeout 0 test/statistics.test.js`. Without `--timeout 0`, a test paused for 2 seconds fails.
- **The extension's log**: each run in VS Code prints it. In the editor itself it is in the Output panel, under **Ctrl-Q QVD Viewer**.
- **Tests of changed files that are late on a Mac**: check first whether `fseventsd` is busy, in Activity Monitor. macOS tells of changed files through it.

## In CI

Pull requests, on Linux and Windows, and each push to `main`, on Linux, run the linter, the unit tests and then `npm test`. Coverage isn't run in CI.
