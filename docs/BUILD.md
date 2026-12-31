# Build and Development Guide

This guide provides detailed instructions for building, testing, and developing the Ctrl-Q QVD Viewer extension.

## Prerequisites

Before you begin, ensure you have the following installed:

- **Node.js**: Version 22.x or later
  - Download from [nodejs.org](https://nodejs.org/)
  - Verify installation: `node --version`
- **npm**: Version 8.x or later (comes with Node.js)
  - Verify installation: `npm --version`
- **Visual Studio Code**: The minimum in `engines.vscode` in `package.json`, or later. See [VSCODE_SUPPORT.md](VSCODE_SUPPORT.md)

  - Download from [code.visualstudio.com](https://code.visualstudio.com/)

- **Git**: For version control
  - Download from [git-scm.com](https://git-scm.com/)

## Getting Started

### 1. Clone the Repository

```bash
git clone https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer.git
cd ctrl-q-qvd-viewer
```

### 2. Install Dependencies

```bash
npm install
```

This will install all required dependencies including:

- `qvdjs` - QVD file reading library
- Development dependencies for linting and testing

## Development Workflow

### Running the Extension in Development Mode

1. Open the project in VS Code:

   ```bash
   code .
   ```

2. Press `F5` or go to **Run → Start Debugging**

   - This launches a new VS Code window titled "[Extension Development Host]"
   - The extension is loaded and active in this window

3. In the Extension Development Host window:

   - Open a QVD file from the file explorer, or
   - Use Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) → "Open QVD File"

4. Make changes to the code in the main VS Code window

5. Reload the extension in the Extension Development Host window:
   - Press `Ctrl+R` (Windows/Linux) or `Cmd+R` (Mac)
   - Or use Command Palette → "Developer: Reload Window"

### Code Structure

```
ctrl-q-qvd-viewer/
├── src/
│   ├── extension.mjs            # Entry point: activation and commands
│   ├── qvdEditorProvider.mjs    # The custom editor for .qvd files
│   ├── qvdReader.mjs            # Reads a QVD's header, and queues its reads
│   ├── qvdPager.mjs             # The Data tab's pages of rows
│   ├── viewSearch.mjs, viewSort.mjs      # Search and sort of the whole file
│   ├── fileWatch.mjs            # Finds out when the open file has changed
│   ├── shownVersion.mjs, versionCopies.mjs # Older versions, read from temporary copies
│   ├── notices.mjs              # Shows VS Code's notifications, as plain text
│   ├── qvdProfiler.mjs, fieldSummary.mjs # Profiling
│   ├── exportRun.mjs, exportSource.mjs   # An export, and the rows it writes
│   ├── exporters/               # One file per export format
│   ├── temporal/                # Date analysis for profiling
│   └── webview/
│       ├── messageHandler.mjs   # Answers what the page asks for
│       ├── pageServer.mjs       # Answers its requests for rows
│       ├── templates/           # The pages' HTML
│       └── client/              # Scripts and styles the pages inline, such as dataGrid.js
├── esbuild.js                   # Bundles src/ into dist/
├── package.json                 # Extension manifest and dependencies
├── test/                        # Automated tests, *.test.js
└── test-data/                   # QVD files for testing
```

### Key Components

The source is ES modules (`.mjs`). esbuild bundles it into `dist/extension.js`, which VS Code loads: see [BUNDLING.md](BUNDLING.md).

- **src/extension.mjs**:

  - Handles extension activation
  - Registers custom editor provider
  - Registers commands

- **src/qvdReader.mjs**:

  - Reads a QVD's header with qvdjs: its fields, metadata and lineage
  - Runs large reads one at a time, within the memory there is

- **src/qvdEditorProvider.mjs**:

  - Implements VS Code's custom editor provider
  - Shows the page, or the error page when the file can't be read
  - Follows the open file, and says when it has changed on disk
  - Shows a file that isn't on disk, such as an older version from Git, from a temporary copy

- **src/webview/pageServer.mjs** and **src/qvdPager.mjs**:
  - Read the rows the Data tab asks for, one page at a time. See [PAGINATION.md](PAGINATION.md)

## Linting

The project uses ESLint for code quality. Run linting with:

```bash
npm run lint
```

This will check all JavaScript files for style and potential issues.

To fix auto-fixable issues:

```bash
npx eslint . --fix
```

## Testing

### Running Automated Tests

```bash
npm test
```

This will:

1. Run the linter
2. Execute automated tests in VS Code test environment

### Manual Testing

1. Start the extension in development mode (press `F5`)
2. Test the following scenarios:

   **Scenario 1: Open QVD from Explorer**

   - Navigate to the `test-data/lego` folder
   - Click on `sets.qvd`
   - Verify metadata and fields are displayed

   **Scenario 2: Open QVD via Command**

   - Press `Ctrl+Shift+P` / `Cmd+Shift+P`
   - Type "Open QVD File"
   - Select a QVD file
   - Verify it opens in the custom viewer

   **Scenario 3: Configuration**

   - Go to Settings → search for "Ctrl-Q QVD"
   - Change the "Page Size" value
   - Open a QVD file with more rows than that
   - Verify that a page shows that many rows, and that the last page can be reached

### Creating Test QVD Files

To test with real QVD files:

1. Export QVD files from Qlik Sense or QlikView
2. Place them in the `test-data` directory
3. Open them using the extension

## Building for Distribution

### Package the Extension

To create a `.vsix` package for distribution:

1. Package the extension with `vsce`, which `npm install` has installed:

   ```bash
   npx vsce package
   ```

   It makes the production build first. `npm run package` makes only that build, in `dist/`.

2. This creates a `.vsix` file in the project root (e.g., `ctrl-q-qvd-viewer-1.6.8.vsix`)

### Install the Package Locally

To install the packaged extension:

1. Open VS Code
2. Go to Extensions view (`Ctrl+Shift+X` / `Cmd+Shift+X`)
3. Click the "..." menu → "Install from VSIX..."
4. Select the `.vsix` file

### Publish to VS Code Marketplace

CI publishes the extension when a Release Please PR is merged, using Marketplace Trusted Publishing. See [PUBLISHING.md](./PUBLISHING.md) for the one-time setup and for publishing by hand.

## Debugging

### Debug Output

The extension logs to the VS Code Debug Console. To view:

1. In the main VS Code window (where you're developing)
2. Open Debug Console (`Ctrl+Shift+Y` / `Cmd+Shift+Y`)
3. Look for console.log output from the extension

### Breakpoints

Set breakpoints in any JavaScript file:

1. Click in the gutter next to a line number
2. Press `F5` to start debugging
3. Execution will pause at breakpoints

### Webview Debugging

To debug the webview content:

1. In the Extension Development Host window
2. Open a QVD file
3. Press `Ctrl+Shift+P` / `Cmd+Shift+P`
4. Type "Developer: Open Webview Developer Tools"
5. Use browser DevTools to inspect the webview

## Common Issues

### Issue: Extension not loading

**Solution**:

- Check the Output panel for errors
- Ensure all dependencies are installed: `npm install`
- Reload the Extension Development Host window

### Issue: QVD file not opening

**Solution**:

- Verify the file is a valid QVD file
- Check the Debug Console for error messages
- Ensure the file has read permissions

### Issue: Linter errors

**Solution**:

- Run `npm run lint` to see all errors
- Fix errors or run `npx eslint . --fix` for auto-fixable issues

## Best Practices

1. **Always run linter before committing**:

   ```bash
   npm run lint
   ```

2. **Test with various QVD files**:

   - Small files (< 100 rows)
   - Large files (> 10,000 rows)
   - Files with different field types

3. **Keep dependencies updated**:

   ```bash
   npm outdated
   npm update
   ```

4. **Follow VS Code extension guidelines**:
   - [Extension Guidelines](https://code.visualstudio.com/api/references/extension-guidelines)
   - [Extension API](https://code.visualstudio.com/api)

## Resources

- [VS Code Extension API](https://code.visualstudio.com/api)
- [VS Code Extension Samples](https://github.com/microsoft/vscode-extension-samples)
- [qvdjs Documentation](https://github.com/ptarmiganlabs/qvdjs)

## Getting Help

If you encounter issues:

1. Check existing GitHub issues
2. Create a new issue with:
   - Steps to reproduce
   - Expected behavior
   - Actual behavior
   - Error messages from Debug Console
   - VS Code version and OS

## Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Run tests and linter
5. Submit a pull request

See [README.md](../README.md) for more information.
