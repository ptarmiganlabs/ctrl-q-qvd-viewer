// Measures how long the Data tab's pages take while an export or profiling runs, and
// what the pages cost that job in speed. Run it with the extension host's heap, 4 GiB,
// on a machine that does nothing else, and with a large file, such as one of
// make-large-qvd.mjs --rows 50000000:
//
//   node --max-old-space-size=4096 scripts/measure-pages.mjs <file.qvd> [job ...]
//        [--seconds 15] [--every 1] [--runs 1] [--pages 20] [--editors 1] [--rows <n>]
//        [--open <other.qvd>] [--steps] [--repo <checkout>] [--out <dir>]
//
// A job is an export format, such as csv, or profile:<field>[,<field>]. Pages of 1,000
// rows are read through the pager the Data tab uses, at offsets spread over the file:
// first --pages of them with nothing else running, then for --seconds while each job
// runs, in each of --editors editors at once. The job is then cancelled.
//
// A page is asked for --every seconds after the one before, on average: each gap is drawn
// at random, from a quarter of that to seven quarters, or none at all for --every 0. An
// export reads and writes in a rhythm of some seconds, and pages at even gaps can fall at
// the same point of it each time, which says little about the others. How long a page
// takes varies so much with that point that a figure needs some 50 pages: --runs repeats
// the run with pages, and puts their pages together.
//
// Each job also runs without pages, before the first run with them and after each, for as
// long, so --runs 1 takes three times --seconds a job: about a minute as it is. Longer runs
// give steadier figures. Its speed is compared where every run got: the time each took to
// the last point they all reached, the middle one of each kind.
//
// --rows exports the first rows alone, so that a format with a census of its columns'
// types first is soon writing. --open also opens another QVD as an editor does, its
// header and first page, before each page; given the same QVD again, it says what a large
// file's first page takes beside the job. --steps accounts for what a page waits for:
// each read, look at the file and turn it asks for, and how long until it is called
// back. Watching them slows everything somewhat, so take the other figures without it.
// --repo measures another checkout's code, such as a worktree of origin/main.
// It prints Markdown tables, and how busy other programs kept the computer meanwhile:
// with more than a core or two of it, measure again. Exports go to --out, the system's
// temporary folder unless said, and are removed.

import { AsyncLocalStorage, createHook } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: "string", default: "15" },
    every: { type: "string", default: "1" },
    runs: { type: "string", default: "1" },
    pages: { type: "string", default: "20" },
    editors: { type: "string", default: "1" },
    rows: { type: "string", default: "0" },
    open: { type: "string" },
    steps: { type: "boolean", default: false },
    repo: { type: "string" },
    out: { type: "string" },
  },
});
const [file, ...jobs] = positionals;
if (!file) {
  console.error(
    "Usage: node --max-old-space-size=4096 scripts/measure-pages.mjs <file.qvd> [csv | profile:<field> ...]\n" +
      "       [--seconds 15] [--every 1] [--runs 1] [--pages 20] [--editors 1] [--rows <n>]\n" +
      "       [--open <other.qvd>] [--steps] [--repo <checkout>] [--out <dir>]"
  );
  process.exit(2);
}

const repo = resolve(options.repo ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
const { openPager } = await import(`${repo}/src/qvdPager.mjs`);
const { default: QvdReader, readLanes } = await import(`${repo}/src/qvdReader.mjs`);
const { runExport } = await import(`${repo}/src/exportRun.mjs`);
const { profileFile } = await import(`${repo}/src/qvdProfiler.mjs`);

const PAGE_ROWS = 1000;
const EXTENSIONS = { excel: "xlsx", sqlite: "db", postgres: "sql", qlik: "qvs" };
const filePath = resolve(file);
const seconds = Number(options.seconds);
const everyMs = Number(options.every) * 1000;
const gapMs = () => everyMs * (0.25 + 1.5 * Math.random());
const outDir = resolve(options.out ?? mkdtempSync(join(tmpdir(), "qvd-pages-")));

const sleep = (ms, signal) =>
  new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });

/**
 * What the steps of a page wait for: how long from when a page asks for a read of the
 * file, or a turn, until it is called back
 */
const steps = {
  page: new AsyncLocalStorage(),
  waiting: new Map(),
  start() {
    createHook({
      init: (id, type) => {
        const page = steps.page.getStore();
        if (page && !["PROMISE", "TickObject", "FILEHANDLE"].includes(type)) {
          steps.waiting.set(id, { type, page, at: performance.now() });
        }
      },
      before: (id) => {
        const step = steps.waiting.get(id);
        if (step) {
          steps.waiting.delete(id);
          step.page.push({ type: step.type, ms: performance.now() - step.at });
        }
      },
    }).enable();
  },
};
if (options.steps) {
  steps.start();
}

/**
 * A figure of a list that a share of it is at or below
 * @param {Array<number>} list - The figures
 * @param {number} share - Such as 0.95
 * @returns {number} The figure, NaN for an empty list
 */
function percentile(list, share) {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? NaN;
}

/**
 * The middle one of a list of figures, or the mean of the middle two
 * @param {Array<number>} list - The figures
 * @returns {number} The figure, NaN for an empty list
 */
function middle(list) {
  const sorted = [...list].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}

const mean = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
const shown = (value, digits = 0) => (Number.isFinite(value) ? value.toFixed(digits) : "");

/**
 * The columns a table gives a list of times: how many, median, mean, 95th percentile, slowest
 * @param {Array<number>} times - Milliseconds
 * @returns {string} The cells
 */
const timesOf = (times) =>
  [times.length, shown(percentile(times, 0.5)), shown(mean(times)), shown(percentile(times, 0.95)), shown(Math.max(...times))].join(" | ");

/**
 * An editor paging through the file, at offsets spread over it
 * @param {number} editor - Which, from 0: each pages through other rows
 * @returns {Promise<{page: function(): Promise<{ms: number, steps: Array<{type: string, ms: number}>}>, close: function(): Promise<void>}>} The editor
 */
async function openEditor(editor) {
  const pager = await openPager(filePath);
  let read = 0;
  return {
    async page() {
      // Steps of the golden ratio spread any number of offsets evenly
      const at = (editor * 0.37 + ++read * 0.6180339887) % 1;
      const offset = Math.floor(at * Math.max(0, pager.totalRows - PAGE_ROWS));
      const waited = [];
      const started = performance.now();
      await steps.page.run(options.steps ? waited : undefined, () => pager.page({ offset, limit: PAGE_ROWS }));
      return { ms: performance.now() - started, steps: waited };
    },
    close: () => pager.close(),
  };
}

/**
 * Open the other QVD as an editor does, its header and then its first page, and close it
 * @returns {Promise<number>} How long it took, in milliseconds
 */
async function openOther() {
  const other = resolve(options.open);
  const started = performance.now();
  await new QvdReader().readHeader(other);
  const pager = await openPager(other);
  await pager.page({ offset: 0, limit: 100 });
  const ms = performance.now() - started;
  await pager.close();
  return ms;
}

/**
 * Start a job as the extension does, in the large reads' lane
 * @param {string} job - An export format, or profile:<field>[,<field>]
 * @param {AbortSignal} signal - Cancels it
 * @param {function(string, number): void} onRows - Told the pass, and the rows read in it
 * @returns {Promise<*>} The job
 */
function startJob(job, signal, onRows) {
  if (job.startsWith("profile:")) {
    return readLanes.large.run(
      () =>
        profileFile(filePath, job.slice("profile:".length).split(","), {
          signal,
          onProgress: ({ field, pass, rows }) => onRows(`${field}, pass ${pass}`, rows),
        }),
      { signal }
    );
  }
  const target = join(outDir, `${basename(filePath, ".qvd")}.${EXTENSIONS[job] ?? job}`);
  // The dialogs' defaults, and UTC for a time zone
  const pick = (items) => items.find((item) => item.value === "UTC") ?? items.find((item) => item.value === "0") ?? items[0];
  return runExport({
    filePath,
    format: job,
    maxRows: Number(options.rows),
    lane: readLanes.large,
    signal,
    vscode: {
      window: { showQuickPick: async (items) => pick(items), showInputBox: async (input) => input.value, showSaveDialog: async () => ({ fsPath: target }) },
      workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
      Uri: { file: (fsPath) => ({ fsPath }) },
    },
    onProgress: ({ pass, rows }) => onRows(pass, rows),
  }).finally(() => rmSync(target, { force: true }));
}

/**
 * Run a job for a while, with or without pages beside it, and cancel it
 * @param {string} job - The job
 * @param {Array<object>} editors - The editors that page while it runs
 * @returns {Promise<{points: Map<string, number>, pages: Array<object>, opens: Array<number>, stallMs: number, cancelMs: number|null}>}
 *   points: when it reached each point, a pass and the rows read in it, in milliseconds;
 *   pages: each page read beside it, and the pass it was read in; opens: the times the
 *   other QVD took to open; stallMs: the event loop's longest stall; cancelMs: how long
 *   it ran on once cancelled, null for a job that was done before
 */
async function runBeside(job, editors) {
  const controller = new AbortController();
  const points = new Map();
  const pages = [];
  const opens = [];
  let pass = null;
  let ended = false;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  const over = new AbortController();
  delay.enable();
  const started = performance.now();
  const running = startJob(job, controller.signal, (name, rows) => {
    pass = name;
    points.set(`${name}:${rows}`, performance.now() - started);
  }).then(
    () => (ended = true),
    (error) => {
      ended = true;
      if (!controller.signal.aborted) {
        throw error;
      }
    }
  );
  running.catch(() => {}).then(() => over.abort());
  const timer = setTimeout(() => over.abort(), seconds * 1000);
  await Promise.all(
    editors.map(async (editor) => {
      await sleep(1000 + gapMs(), over.signal);
      while (!over.signal.aborted) {
        if (options.open) {
          const ms = await openOther();
          if (!ended) {
            opens.push(ms);
          }
          await sleep(gapMs(), over.signal);
          if (over.signal.aborted) {
            break;
          }
        }
        const during = pass;
        const page = await editor.page();
        // A page the job's end overtook had the thread to itself
        if (!ended) {
          pages.push({ ...page, during });
        }
        await sleep(gapMs(), over.signal);
      }
    })
  );
  if (!over.signal.aborted) {
    await new Promise((done) => over.signal.addEventListener("abort", done, { once: true }));
  }
  clearTimeout(timer);
  const cancelled = ended ? null : performance.now();
  controller.abort();
  await running;
  delay.disable();
  return { points, pages, opens, stallMs: delay.max / 1e6, cancelMs: cancelled === null ? null : performance.now() - cancelled };
}

// How long a step waits, in milliseconds: the longest of each group of a table
const WAITS = [1, 10, 50, 100, 250, Infinity];

/**
 * Print how long the steps of some pages waited, in groups by length, so that the time a
 * page takes is accounted for
 * @param {string} label - Which pages
 * @param {Array<{ms: number, steps: Array<{type: string, ms: number}>}>} pages - The pages
 */
function printSteps(label, pages) {
  const waits = pages.flatMap(({ steps: waited }) => waited.map(({ ms }) => ms));
  const waited = waits.reduce((sum, ms) => sum + ms, 0) / pages.length;
  const total = mean(pages.map(({ ms }) => ms));
  console.log(
    `\nWhat a page waits for, ${label}: ${shown(waits.length / pages.length)} steps a page, ` +
      `which wait ${shown(waited)} ms of the ${shown(total)} ms it takes, on average\n`
  );
  console.log("| Steps that wait | A page | Wait in all, a page (ms) |\n| --- | --: | --: |");
  WAITS.forEach((most, i) => {
    const least = WAITS[i - 1] ?? 0;
    const group = waits.filter((ms) => ms >= least && ms < most);
    const range = most === Infinity ? `${least} ms or more` : `${least} to ${most} ms`;
    console.log(`| ${range} | ${shown(group.length / pages.length, 1)} | ${shown(group.reduce((sum, ms) => sum + ms, 0) / pages.length)} |`);
  });
}

/**
 * What this computer's processors have done so far
 * @returns {{all: number, own: number}} Milliseconds busy, over every core: all, whatever
 *   ran; own, this process
 */
function processorTime() {
  const all = cpus().reduce((sum, { times }) => sum + times.user + times.nice + times.sys + times.irq, 0);
  const { user, system } = process.cpuUsage();
  return { all, own: (user + system) / 1000 };
}

const began = { ...processorTime(), at: performance.now() };
const editors = [];
for (let editor = 0; editor < Math.max(1, Number(options.editors)); editor++) {
  editors.push(await openEditor(editor));
}
// Each editor's first page walks the columns, which takes seconds on a large file
const firsts = [];
for (const editor of editors) {
  firsts.push((await editor.page()).ms);
}
const alone = [];
for (let i = 0; i < Number(options.pages); i++) {
  alone.push(await editors[i % editors.length].page());
}
const opensAlone = [];
for (let i = 0; options.open && i < 5; i++) {
  opensAlone.push(await openOther());
}

const results = [];
for (const job of jobs) {
  const without = [await runBeside(job, [])];
  const runs = [];
  for (let run = 0; run < Math.max(1, Number(options.runs)); run++) {
    runs.push(await runBeside(job, editors));
    without.push(await runBeside(job, []));
  }
  // The last point every run reached: the same rows, so the same work
  const common = [...runs[0].points.keys()].filter((point) => [...runs, ...without].every(({ points }) => points.has(point))).at(-1);
  results.push({
    job,
    pages: runs.flatMap(({ pages }) => pages),
    opens: runs.flatMap(({ opens }) => opens),
    common,
    alone: without.map(({ points }) => points.get(common) / 1000),
    beside: runs.map(({ points }) => points.get(common) / 1000),
    stallAloneMs: Math.max(...without.map(({ stallMs }) => stallMs)),
    stallMs: Math.max(...runs.map(({ stallMs }) => stallMs)),
    cancelMs: Math.max(...runs.map(({ cancelMs }) => cancelMs ?? NaN)),
  });
}

console.log(`\nPages of ${PAGE_ROWS.toLocaleString("en-US")} rows; the first page took ${firsts.map((ms) => shown(ms)).join(", ")} ms\n`);
console.log("| | Pages | Median (ms) | Mean (ms) | 95th percentile (ms) | Slowest (ms) |\n| --- | --: | --: | --: | --: | --: |");
console.log(`| Nothing else running | ${timesOf(alone.map(({ ms }) => ms))} |`);
for (const { job, pages } of results) {
  for (const pass of new Set(pages.map(({ during }) => during))) {
    const inPass = pages.filter(({ during }) => during === pass);
    console.log(`| ${job}: ${pass} | ${timesOf(inPass.map(({ ms }) => ms))} |`);
  }
}
if (options.open) {
  console.log("\n| Opening another QVD | Times | Median (ms) | Mean (ms) | 95th percentile (ms) | Slowest (ms) |\n| --- | --: | --: | --: | --: | --: |");
  console.log(`| Nothing else running | ${timesOf(opensAlone)} |`);
  for (const { job, opens } of results) {
    console.log(`| ${job} | ${timesOf(opens)} |`);
  }
}
if (results.length > 0) {
  console.log(
    "\n| Job | To | Alone (s) | With pages (s) | Slower with pages | Longest stall alone, with pages (ms) | Ran on once cancelled, at most (ms) |\n" +
      "| --- | --- | --: | --: | --: | --: | --: |"
  );
  for (const { job, common, alone: without, beside, stallAloneMs, stallMs, cancelMs } of results) {
    const list = (times) => times.map((s) => shown(s, 1)).join(", ");
    console.log(
      `| ${job} | ${common} | ${list(without)} | ${list(beside)} | ${shown((middle(beside) / middle(without) - 1) * 100, 1)}% | ` +
        `${shown(stallAloneMs)}, ${shown(stallMs)} | ${shown(cancelMs)} |`
    );
  }
}
if (options.steps) {
  printSteps("nothing else running", alone);
  for (const { job, pages } of results) {
    printSteps(job, pages);
  }
}
// Figures taken beside other work aren't worth much: say how much of it there was
const over = processorTime();
const others = (over.all - began.all - (over.own - began.own)) / (performance.now() - began.at);
console.log(`\nOther programs kept ${shown(Math.max(0, others), 1)} of this computer's ${cpus().length} cores busy meanwhile.`);
for (const editor of editors) {
  await editor.close();
}
if (!options.out) {
  rmSync(outDir, { recursive: true, force: true });
}
process.exit(0);
