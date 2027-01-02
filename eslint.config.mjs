import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: [
      "node_modules/**",
      "out/**",
      "dist/**",
      "coverage/**",
      ".vscode-test/**",
      ".claude/**",
      // A frozen copy of the old profiler, the reference for profiling's results: never edited, so not linted
      "test/legacyProfiler/**",
      // Vendored, minified or bundled code, which isn't ours to fix
      "**/*.min.js",
      "**/*bundle*.js",
    ],
  },
  // ESLint's recommended rules, as errors, so that lint, and with it the tests and CI, fails on them
  js.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: {
        ...globals.commonjs,
        ...globals.node,
        ...globals.mocha,
        ...globals.browser,
      },

      ecmaVersion: 2022,
      sourceType: "module",
    },

    rules: {
      // A parameter that an API passes, named with a leading _, is unused on purpose
      "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    // The extension's code handles whole QVD files, so a spread call can meet one element per row
    files: ["src/**/*.js", "src/**/*.mjs"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: ":matches(CallExpression, NewExpression) > SpreadElement",
          message:
            "A spread argument passes one argument per element, which overflows the stack from about 120,000. Use a loop or reduce instead.",
        },
      ],
    },
  },
  {
    // Scripts the webviews inline: plain browser scripts, run after Chart.js and Tabulator
    files: ["src/webview/client/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        Chart: "readonly",
        Tabulator: "readonly",
      },
      sourceType: "script",
    },
  },
];
