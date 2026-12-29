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

module.exports = { recordingWebview, fakePanel };
