# Extension Bundling

This extension uses [esbuild](https://esbuild.github.io/) to bundle the source code into a single file, so that it loads faster and the package stays small. It doesn't run in VS Code for the Web (github.dev, vscode.dev): it reads QVDs with Node.js.

For more details on bundling VS Code extensions, see the [official documentation](https://aka.ms/vscode-bundle-extension).

## Development Scripts

- **`npm run compile`** - Compiles the extension with sourcemaps for development
- **`npm run watch`** - Watches for changes and automatically rebuilds
- **`npm run package`** - Creates a production build (minified, no sourcemaps)
- **`npm test`** - Runs tests

## Build Output

The bundled extension is output to `dist/extension.js`. The `main` field in `package.json` points to this bundled file.

### Development Build

- Includes sourcemaps for debugging
- Not minified for easier troubleshooting
- About 4.9 MB, and a sourcemap of 2.9 MB

### Production Build

- Minified for smallest size
- No sourcemaps
- About 2.3 MB

## Publishing

When publishing the extension, the `vscode:prepublish` script automatically runs `npm run package` to create an optimized production build. The `.vscodeignore` file excludes:

- Source files (`src/`)
- Node modules (`node_modules/`)
- Build configuration (`esbuild.js`, `jsconfig.json`)
- Test files and data

Only the `dist/` folder and necessary assets are included in the published extension.

## VS Code Compatibility

The extension is bundled as CommonJS (CJS) format, which is required by VS Code. The esbuild configuration handles ESM-to-CJS conversion, including proper handling of `import.meta.url` for file path resolution.
