const assert = require("assert");

// What the package holds today, in kinds
const ORDINARY = [
  "extension.vsixmanifest",
  "[Content_Types].xml",
  "extension/package.json",
  "extension/readme.md",
  "extension/LICENSE.txt",
  "extension/dist/extension.js",
  "extension/dist/webview/chart.umd.js",
  "extension/dist/webview/shared.css",
  "extension/media/ctrl-q-logo.png",
];

// One for each pattern, and one in upper case
const SENSITIVE = [
  ".env",
  ".env.local",
  ".envrc",
  "server.pem",
  "server.key",
  "server.p12",
  "server.pfx",
  "server.cer",
  "server.crt",
  "server.der",
  "id_rsa",
  "id_dsa",
  "id_ecdsa.pub",
  "id_ed25519",
  "credentials.json",
  "service-account-ci.json",
  "gcloud.json",
  "aws-credentials",
  ".npmrc",
  ".pypirc",
  ".dockercfg",
  ".docker/config.json",
  "privatekey.txt",
  "private.key.old",
  "passwords.txt",
  "secrets.yaml",
  "auth.json",
  "local.db",
  "local.sqlite",
  "local.sqlite3",
  "token.txt",
  "settings.bak",
  "settings.backup",
  "SERVER.PEM",
];

suite("Package Check Test Suite", () => {
  let check;

  suiteSetup(async () => {
    check = await import("../scripts/check-package.mjs");
  });

  test("The files the extension is made of pass", () => {
    assert.deepStrictEqual(check.findSensitive(ORDINARY), []);
    assert.deepStrictEqual(check.findMissing(ORDINARY), []);
  });

  test("A file that looks like a secret is found, in any folder", () => {
    for (const name of SENSITIVE) {
      const file = `extension/dist/${name}`;
      assert.deepStrictEqual(check.findSensitive([...ORDINARY, file]), [file], name);
    }
  });

  test("A package without the extension's own files is found", () => {
    assert.deepStrictEqual(check.findMissing(["extension/package.json"]), ["extension/dist/extension.js"]);
    assert.deepStrictEqual(check.findMissing([]), ["extension/package.json", "extension/dist/extension.js"]);
  });
});
