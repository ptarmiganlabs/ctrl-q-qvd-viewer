// Stand-ins for VS Code's objects, shared by the tests

/**
 * A webview that records what is posted to it, and the listener it is given
 * @param {Array<object>} [messages] - Where to record what is posted
 * @returns {object} The webview
 */
function recordingWebview(messages = []) {
  return {
    html: "",
    cspSource: "",
    asWebviewUri: (uri) => uri,
    postMessage: async (message) => {
      messages.push(message);
      return true;
    },
    onDidReceiveMessage(listener) {
      this.listener = listener;
      return { dispose: () => {} };
    },
  };
}

/**
 * An editor's panel, shown and active, which throws once it is closed as VS Code's does
 * @returns {object} The panel, with messages: what is posted to its page; pages: each
 *   page it was set to; send(message): a message from its page; show(visible): its tab
 *   shown or hidden; close(): closes it
 */
function fakePanel() {
  const messages = [];
  const pages = [];
  const webview = recordingWebview(messages);
  Object.defineProperty(webview, "html", {
    get: () => pages.at(-1) ?? "",
    set(html) {
      pages.push(html);
    },
  });
  const listeners = { dispose: [], state: [] };
  const listen = (kind) => (listener) => {
    listeners[kind].push(listener);
    return { dispose: () => {} };
  };
  let closed = false;
  return {
    messages,
    pages,
    visible: true,
    active: true,
    get webview() {
      if (closed) {
        throw new Error("Webview is disposed");
      }
      return webview;
    },
    onDidDispose: listen("dispose"),
    onDidChangeViewState: listen("state"),
    send: (message) => webview.listener(message),
    show(visible) {
      this.visible = visible;
      this.active = visible;
      listeners.state.forEach((listener) => listener({}));
    },
    close() {
      closed = true;
      listeners.dispose.forEach((listener) => listener());
    },
  };
}

/**
 * Files that aren't on disk, for VS Code to give as it gives an older Git revision: a file
 * system of a scheme of its own
 * @param {object} vscode - VS Code's API
 * @param {string} scheme - The scheme
 * @returns {object} The files, by their URI's query: set(query, bytes), where bytes may be an
 *   error to throw, or a function that gives either; times, a function for each query that
 *   gives when it last changed, 0 without; uri(filePath, query); reads: the queries read;
 *   dispose()
 */
function filesNotOnDisk(vscode, scheme) {
  const files = new Map();
  const times = new Map();
  const reads = [];
  const give = async ({ query }) => {
    const file = files.get(query);
    const bytes = typeof file === "function" ? await file() : file;
    if (bytes === undefined) {
      throw vscode.FileSystemError.FileNotFound(`${scheme}: ${query}`);
    }
    if (bytes instanceof Error) {
      throw bytes;
    }
    return bytes;
  };
  const refuse = () => {
    throw vscode.FileSystemError.NoPermissions("read only");
  };
  const registration = vscode.workspace.registerFileSystemProvider(
    scheme,
    {
      onDidChangeFile: () => ({ dispose: () => {} }),
      watch: () => ({ dispose: () => {} }),
      // No size, as some file systems give none, so that only the bytes count
      stat: async ({ query }) => ({ type: vscode.FileType.File, ctime: 0, mtime: times.get(query)?.() ?? 0, size: 0 }),
      readFile: async (uri) => {
        reads.push(uri.query);
        return give(uri);
      },
      readDirectory: () => [],
      createDirectory: refuse,
      writeFile: refuse,
      delete: refuse,
      rename: refuse,
    },
    { isReadonly: true }
  );
  return {
    reads,
    times,
    set: (query, bytes) => files.set(query, bytes),
    uri: (filePath, query) => vscode.Uri.file(filePath).with({ scheme, query }),
    dispose: () => registration.dispose(),
  };
}

module.exports = { recordingWebview, fakePanel, filesNotOnDisk };
