const assert = require("assert");
const packageJson = require("../package.json");

const PREFIX = "ctrl-q-qvd-viewer.";

/**
 * The settings a folder the user hasn't trusted may set: what each of them can do at most
 */
const HARMLESS = {
  pageSize: "held to 10 to 1,000 rows a page",
  maxPreviewRows: "no longer read",
  qlikInlineDelimiter: "names the choice listed first in a question the export asks",
  csvByteOrderMark: "puts three bytes at the start of a CSV file, or leaves them out",
  exportTimeZone: "names the choice listed first in a question the export asks, or has the export refused",
};

suite("Manifest Test Suite", () => {
  const { untrustedWorkspaces, virtualWorkspaces } = packageJson.capabilities ?? {};

  test("The viewer works in a folder that isn't trusted, without the folder's settings that could do harm", () => {
    // VS Code only looks at restrictedConfigurations when the support is "limited"
    assert.strictEqual(untrustedWorkspaces?.supported, "limited");
    assert.ok(untrustedWorkspaces.description, "VS Code shows the user what is limited");

    // A new setting is in neither list, and fails here until someone has judged it
    const restricted = untrustedWorkspaces.restrictedConfigurations;
    const harmless = Object.keys(HARMLESS).map((name) => PREFIX + name);
    assert.deepStrictEqual(
      [...restricted, ...harmless].sort(),
      Object.keys(packageJson.contributes.configuration.properties).sort()
    );
    // It turns off what keeps a QVD's text from running as a formula in a spreadsheet
    assert.ok(restricted.includes(`${PREFIX}csvEscapeFormulas`));
  });

  test("The viewer works in a folder that isn't on disk, and says what is limited there", () => {
    assert.strictEqual(virtualWorkspaces?.supported, "limited");
    assert.ok(virtualWorkspaces.description, "VS Code shows the user what is limited");
  });
});
