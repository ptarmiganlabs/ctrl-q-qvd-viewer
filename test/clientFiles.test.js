const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const clientDir = path.join(root, "src", "webview", "client");
// The webviews' own scripts and styles, which the pages inline
const files = fs.readdirSync(clientDir).filter((name) => /\.(js|css)$/.test(name));

suite("Client Files Test Suite", () => {
  test("The pages inline each of the webviews' own files as it is, and none can end the element it is in", () => {
    assert.ok(files.includes("html.js") && files.includes("dataGrid.js"), files.join(" "));
    for (const name of files) {
      const source = fs.readFileSync(path.join(clientDir, name), "utf8");
      assert.strictEqual(fs.readFileSync(path.join(root, "dist", "webview", name), "utf8"), source, `${name} is copied as it is`);
      assert.doesNotMatch(source, /<\/(script|style)|<!--/i, name);
    }
  });

  test("The build copies nothing else, but the libraries", () => {
    const copied = fs.readdirSync(path.join(root, "dist", "webview"));
    const libraries = ["chart.umd.js", "tabulator.min.css", "tabulator.min.js"];
    const extra = copied.filter((name) => ![...files, ...libraries].includes(name));
    assert.deepStrictEqual(extra, [], "delete dist and build again if these are left from another branch");
  });
});
