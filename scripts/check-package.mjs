/**
 * Checks the packaged extension: that no file in it looks like a secret, that the extension itself
 * is in it, and that it isn't unexpectedly large
 *
 *   npx vsce package
 *   node scripts/check-package.mjs ctrl-q-qvd-viewer-X.Y.Z.vsix
 *
 * It reads the .vsix itself, not the list of what vsce would pack, since that file is what the
 * GitHub release and the Marketplace get. docs/SECURITY_SCANNING.md describes the check.
 */
import { execFileSync } from "child_process";
import { statSync } from "fs";
import { pathToFileURL } from "url";

// Matched anywhere in a file's path, in upper or lower case
const SENSITIVE_PATTERNS = [
  /\.env$/i,
  /\.env\./i,
  /\.envrc$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.cer$/i,
  /\.crt$/i,
  /\.der$/i,
  /id_rsa/i,
  /id_dsa/i,
  /id_ecdsa/i,
  /id_ed25519/i,
  /credentials\.json$/i,
  /service-account.*\.json$/i,
  /gcloud\.json$/i,
  /aws-credentials/i,
  /\.npmrc$/i,
  /\.pypirc$/i,
  /\.dockercfg$/i,
  /\.docker\/config\.json$/i,
  /privatekey/i,
  /private\.key/i,
  /password/i,
  /secrets\./i,
  /auth\.json$/i,
  /\.db$/i,
  /\.sqlite$/i,
  /\.sqlite3$/i,
  /token/i,
  /\.bak$/i,
  /\.backup$/i,
];

// Without these the extension doesn't start
const REQUIRED_FILES = ["extension/package.json", "extension/dist/extension.js"];

const LARGE_BYTES = 50 * 1024 * 1024;

/**
 * The files whose names look like they hold a secret
 *
 * @param {string[]} files - Paths in the package
 * @returns {string[]} Those of them that match a pattern
 */
export function findSensitive(files) {
  return files.filter((file) => SENSITIVE_PATTERNS.some((pattern) => pattern.test(file)));
}

/**
 * The files the extension needs and the package lacks
 *
 * @param {string[]} files - Paths in the package
 * @returns {string[]} The missing ones
 */
export function findMissing(files) {
  return REQUIRED_FILES.filter((file) => !files.includes(file));
}

function main(vsix) {
  if (!vsix) {
    throw new Error("Name the .vsix file to check");
  }

  const files = execFileSync("unzip", ["-Z1", vsix], { encoding: "utf8" }).split("\n").filter(Boolean);
  const bytes = statSync(vsix).size;
  console.log(`${vsix}: ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);

  const sensitive = findSensitive(files);
  if (sensitive.length > 0) {
    console.error("\nThese files in the package look like they hold secrets:");
    sensitive.forEach((file) => console.error(`  - ${file}`));
    console.error("\nLeave them out with .vscodeignore. If one holds a real secret, check that it was never");
    console.error("committed, and replace the secret. See docs/SECURITY_SCANNING.md.");
  }

  const missing = findMissing(files);
  if (missing.length > 0) {
    console.error(`\nThe package lacks files the extension needs: ${missing.join(", ")}`);
  }

  if (bytes > LARGE_BYTES) {
    // Shown on the run's page by GitHub Actions
    console.log("::warning::The package is larger than 50 MB");
  }

  if (sensitive.length > 0 || missing.length > 0) {
    process.exitCode = 1;
  } else {
    console.log("No file in it looks like a secret");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]);
}
