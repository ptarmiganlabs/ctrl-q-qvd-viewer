/**
 * Runs the tests that need no VS Code, in plain Mocha, in several time zones at once
 *
 *   npm run test:unit
 *   npm run test:unit -- --zone UTC test/statistics.test.js --grep mode
 *
 * --zone runs one zone, and may be repeated. Names of test files run those alone. Anything else
 * goes to Mocha, but choose a reporter only with one zone: a run of several goes by Mocha's count.
 *
 * Which tests need VS Code isn't written down anywhere: a test file does if it, or anything it
 * imports, imports VS Code's API. So a new test file runs here as soon as it can, and `npm test`
 * runs every test file in VS Code in any case.
 */
import { spawn } from "child_process";
import { existsSync, readdirSync, writeSync } from "fs";
import { createRequire } from "module";
import { availableParallelism } from "os";
import { dirname, join, relative, resolve } from "path";
import { fileURLToPath } from "url";
import { build } from "esbuild";
import configs from "../.vscode-test.mjs";
import unitZone from "./unitZone.js";

const { ZONES } = unitZone;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The tests of dates, profiling and exports, which most need the other time zones. An import that takes
// one of them out of this run fails it, rather than leaving the file to VS Code unnoticed.
const ALWAYS_HERE = [
  "dataQuality",
  "dateRules",
  "exporters",
  "histogram",
  "profileIdentity",
  "profiler",
  "statistics",
  "stringAnalysis",
  "stringFormats",
  "temporalAnalysis",
  "temporalCadence",
  "zonedTimestamps",
].map((name) => `test/${name}.test.js`);

// The files `npm test` runs, all of which are sorted here. Another pattern there would need
// another way to find them
const PATTERN = "test/**/*.test.js";

// What reads the pages' scripts and styles from the built extension
const READS_BUILD = "src/webview/assetLoader.mjs";

/**
 * Say why nothing can be run, and end
 * @param {string} why - Why
 */
function giveUp(why) {
  // Not console.error(), which may not have written it yet when the process ends
  writeSync(process.stderr.fd, `${why}\n`);
  process.exit(1);
}

/**
 * Every test file
 * @returns {Array<string>} Their paths from the root, with slashes
 */
function testFiles() {
  if (configs.some(({ files }) => files !== PATTERN)) {
    giveUp(`.vscode-test.mjs no longer runs ${PATTERN}, which test/runUnit.mjs goes by.`);
  }
  return readdirSync(join(root, "test"), { recursive: true })
    .filter((name) => name.endsWith(".test.js"))
    .map((name) => `test/${name.replaceAll("\\", "/")}`)
    .sort();
}

/**
 * What a test file needs, as the file and all it imports say
 * @param {string} file - The test file, from the root
 * @returns {Promise<{vscode: Array<string>, build: boolean}>} vscode: the files among them that
 *   import VS Code's API; build: whether any reads the built extension
 */
async function needsOf(file) {
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: [file],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    format: "esm",
    outdir: "unused",
    packages: "external",
    external: ["vscode"],
    // Errors are thrown
    logLevel: "silent",
  }).catch((error) => giveUp(`${file} can't be read: ${error.message}`));
  return {
    vscode: Object.entries(metafile.inputs)
      .filter(([, { imports }]) => imports.some(({ path }) => path === "vscode"))
      .map(([path]) => path),
    build: READS_BUILD in metafile.inputs,
  };
}

/**
 * Run test files in a time zone
 * @param {string} zone - The zone
 * @param {Array<string>} files - The files, from the root
 * @param {object} options
 * @param {Array<string>} options.mochaArgs - More arguments for Mocha
 * @param {number} options.jobs - Files to run at a time
 * @param {boolean} options.alone - Whether it is the only zone, and may write as it goes
 * @returns {Promise<{zone: string, failed: boolean, output: string}>} How it went
 */
function runIn(zone, files, { mochaArgs, jobs, alone }) {
  const args = [
    createRequire(import.meta.url).resolve("mocha/bin/mocha.js"),
    // As the tests run in VS Code
    ...["--ui", "tdd", "--timeout", String(configs[0].mocha.timeout)],
    ...["--require", "./test/unitZone.js", "--parallel", "--jobs", String(jobs)],
    // A run that finds no test at all has checked nothing
    "--fail-zero",
    // Nor one of a .only left in by mistake. With one job Mocha would take it, and pass
    "--forbid-only",
    ...(alone ? [] : ["--reporter", "dot", "--no-color"]),
    ...mochaArgs,
    ...files,
  ];
  return new Promise((done, reject) => {
    const mocha = spawn(process.execPath, args, {
      cwd: root,
      env: { ...process.env, TZ: zone, UNIT_TEST_ZONE: zone },
      stdio: alone ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    const output = [];
    mocha.stdout?.on("data", (data) => output.push(data));
    mocha.stderr?.on("data", (data) => output.push(data));
    mocha.on("error", reject);
    // Without a code when it was killed, which is a failure, too
    mocha.on("close", (code) => done({ zone, failed: code !== 0, output: Buffer.concat(output).toString() }));
  });
}

const zones = [];
const named = [];
const mochaArgs = [];
const given = process.argv.slice(2);
while (given.length > 0) {
  const arg = given.shift();
  if (arg === "--zone") {
    zones.push(given.shift());
  } else if (arg.startsWith("--zone=")) {
    zones.push(arg.slice("--zone=".length));
  } else if (arg.endsWith(".test.js")) {
    named.push(relative(root, resolve(arg)).replaceAll("\\", "/"));
  } else {
    mochaArgs.push(arg);
  }
}
for (const zone of zones) {
  if (!Object.hasOwn(ZONES, zone ?? "")) {
    giveUp(`--zone takes one of ${Object.keys(ZONES).join(", ")}, not ${zone}.`);
  }
}

const all = testFiles();
const needs = new Map(await Promise.all(all.map(async (file) => [file, await needsOf(file)])));
const problems = [];
for (const file of new Set([...ALWAYS_HERE, ...named])) {
  const importers = needs.get(file)?.vscode;
  if (!importers) {
    problems.push(`${file} isn't there`);
  } else if (importers.length > 0) {
    problems.push(`${file}: VS Code's API is imported by ${importers.join(", ")}`);
  }
}
if (problems.length > 0) {
  giveUp(`These are to run without VS Code, and can't:\n  ${problems.join("\n  ")}`);
}

const unit = all.filter((file) => needs.get(file).vscode.length === 0);
const files = named.length > 0 ? named : unit;
const readers = files.filter((file) => needs.get(file).build);
if (readers.length > 0 && !existsSync(join(root, "dist", "webview"))) {
  giveUp(`The extension isn't built, and ${readers.join(", ")} read(s) its dist/. Run npm run compile first.`);
}
const inZones = zones.length > 0 ? zones : Object.keys(ZONES);
console.log(`Test files run here: ${files.length}, in ${inZones.join(", ")}.`);
if (named.length === 0) {
  const left = all.filter((file) => !unit.includes(file)).map((file) => file.slice("test/".length, -".test.js".length));
  console.log(`Left to npm test, which runs every file in VS Code: ${left.length}, as they need it: ${left.join(", ")}.`);
}

const jobs = Math.max(1, Math.floor(availableParallelism() / inZones.length));
const alone = inZones.length === 1;
const runs = await Promise.all(inZones.map((zone) => runIn(zone, files, { mochaArgs, jobs, alone })));
process.exitCode = runs.some(({ failed }) => failed) ? 1 : 0;
if (!alone) {
  for (const { zone, failed, output } of runs) {
    const counts = output.split("\n").filter((line) => /^\s+\d+ (passing|pending)\b/.test(line));
    if (failed) {
      console.log(`\n${zone} FAILED\n${output}`);
    } else if (!counts.some((line) => line.includes("passing"))) {
      // As when a test, or what it tests, ends the process: with one job that is Mocha's own
      process.exitCode = 1;
      console.log(`\n${zone} FAILED: it ended before Mocha gave its count\n${output}`);
    } else {
      console.log(`${zone}: ${counts.map((line) => line.trim()).join(", ")}`);
    }
  }
}
