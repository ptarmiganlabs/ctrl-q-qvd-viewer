/**
 * A webview's page for the tests: its scripts, and enough of a browser to run them
 */

const assert = require("assert");
const vm = require("vm");

/**
 * A page's script elements as the HTML parser finds them: each runs from its start
 * tag to the first </script after it, whatever that means to the script
 * @param {string} html - The page
 * @returns {Array<{tag: string, code: string}>} Its scripts
 */
function scriptsOf(html) {
  const lower = html.toLowerCase();
  const start = /<script\b[^>]*>/gi;
  const scripts = [];
  let match;
  while ((match = start.exec(html))) {
    const from = match.index + match[0].length;
    const end = lower.indexOf("</script", from);
    assert.ok(end >= 0, "each script ends");
    scripts.push({ tag: match[0], code: html.slice(from, end) });
    start.lastIndex = end;
  }
  return scripts;
}

/**
 * What the extension tells the QVD editor's page, as the page's script reads it
 * @param {string} html - The page
 * @returns {object|null} The page's pageData; null for a page that isn't the viewer's, such
 *   as an error page
 */
function pageDataOf(html) {
  const literal = /const pageData = (.*);/.exec(html);
  return literal && JSON.parse(literal[1]);
}

/**
 * A canvas's drawing context, as much of one as Chart.js uses, which keeps what is drawn
 * on it, and in which colour
 * @param {object} canvas - The canvas
 * @returns {object} The context, with what was drawn in its drawn: each a text, a fill or
 *   a line, with its colour, and a text's words
 */
function recordingContext(canvas) {
  const drawn = [];
  const saved = [];
  let state = {};
  const draw = {
    save: () => saved.push({ ...state }),
    restore: () => (state = saved.pop() ?? {}),
    measureText: (text) => ({ width: String(text).length * 6 }),
    fillText: (text) => drawn.push({ what: "text", color: state.fillStyle, text }),
    fill: () => drawn.push({ what: "fill", color: state.fillStyle }),
    fillRect: () => drawn.push({ what: "fill", color: state.fillStyle }),
    stroke: () => drawn.push({ what: "line", color: state.strokeStyle }),
    strokeRect: () => drawn.push({ what: "line", color: state.strokeStyle }),
  };
  // What Chart.js calls besides, such as moveTo(), draws nothing. It takes what has a length for a list
  const known = { canvas, drawn, length: undefined };
  return new Proxy(draw, {
    get: (_target, key) => (key in known ? known[key] : draw[key] ?? state[key] ?? (() => {})),
    set: (_target, key, value) => {
      state[key] = value;
      return true;
    },
  });
}

/**
 * A page for a webview's own scripts to run in, Chart.js among them: just enough of the
 * DOM and Tabulator for them. It keeps the HTML they write, the elements they make, the
 * tables they build, what they draw and what they post to the extension.
 * @param {Object<string, string>} [theme] - The variables VS Code sets for its theme, less
 *   their --vscode-, such as those of test/themes.js
 * @param {string} [kind] - The theme's kind, as VS Code tells it: vscode-dark, for one
 * @returns {object} The page
 */
function fakePage(theme = {}, kind = undefined) {
  const page = {
    written: [],
    untagged: [],
    created: [],
    tables: [],
    posted: [],
    listeners: {},
    elements: new Map(),
    // What document.querySelectorAll() finds, by selector: nothing unless a test says
    queries: new Map(),
  };
  const observers = [];
  const element = (tagName = "div") => {
    let html = "";
    let drawing;
    const classes = new Set();
    const el = {
      tagName: tagName.toUpperCase(),
      style: {},
      dataset: {},
      // An element's own listeners, by type, for a test to click it
      listeners: {},
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name) => (classes.has(name) ? classes.delete(name) : classes.add(name)),
        contains: (name) => classes.has(name),
      },
      children: [],
      textContent: "",
      value: "",
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      append(...children) {
        this.children.push(...children);
      },
      replaceChildren(...children) {
        this.children = children;
      },
      addEventListener(type, listener) {
        (this.listeners[type] ??= []).push(listener);
      },
      querySelector: () => element(),
      querySelectorAll: () => [],
      // A canvas is given a size, for a chart that fills it to have
      width: 600,
      height: 300,
      getContext() {
        return (drawing ??= recordingContext(this));
      },
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
    };
    Object.defineProperty(el, "innerHTML", {
      get: () => html,
      set: (value) => {
        html = String(value);
        page.written.push(html);
        // HTML the page's script wrote other than with html\`...\`, whose values it escapes
        if (html !== "" && value?.constructor?.name !== "HtmlMarkup") {
          page.untagged.push(html);
        }
      },
    });
    page.created.push(el);
    return el;
  };
  const document = {
    body: element("body"),
    documentElement: element("html"),
    getElementById(id) {
      if (!page.elements.has(id)) {
        page.elements.set(id, element());
      }
      return page.elements.get(id);
    },
    createElement: element,
    createTextNode: (data) => ({ nodeType: 3, data }),
    querySelector: (selector) => page.queries.get(selector)?.[0] ?? null,
    querySelectorAll: (selector) => page.queries.get(selector) ?? [],
    addEventListener() {},
  };
  document.body.dataset.vscodeThemeKind = kind;
  const context = vm.createContext({
    document,
    Tabulator: class {
      constructor(selector, options) {
        this.built = { selector, options, destroyed: false };
        page.tables.push(this.built);
      }
      on() {}
      destroy() {
        this.built.destroyed = true;
      }
      redraw() {}
      setFilter() {}
      clearFilter() {}
      setPage() {}
      getPage() {
        return 1;
      }
      getColumns() {
        return [];
      }
    },
    // Chart.js then takes its canvases for drawings of their own, and asks no more of the DOM
    OffscreenCanvas: class {
      static [Symbol.hasInstance]() {
        return true;
      }
    },
    MutationObserver: class {
      constructor(changed) {
        this.changed = changed;
      }
      observe(target, options) {
        observers.push({ target, options, changed: this.changed });
      }
    },
    acquireVsCodeApi: () => ({ postMessage: (message) => page.posted.push(message) }),
    getComputedStyle: () => ({
      color: theme.foreground ?? "rgb(0, 0, 0)",
      backgroundColor: theme["editor-background"] ?? "rgba(0, 0, 0, 0)",
      getPropertyValue: (name) => theme[name.replace("--vscode-", "")] ?? "",
    }),
    setTimeout: () => 0,
    clearTimeout: () => {},
    innerWidth: 1200,
    console: { log() {}, warn() {}, error() {} },
    addEventListener: (type, listener) => (page.listeners[type] ??= []).push(listener),
  });
  context.window = context;
  // Each script the page runs after Tabulator's, which is its first. A test can look at the
  // page after each of them: ran is given how many are left
  page.load = (html, ran = () => {}) => {
    const scripts = scriptsOf(html).slice(1);
    scripts.forEach(({ code }, index) => {
      vm.runInContext(code, context);
      ran(scripts.length - 1 - index);
    });
  };
  page.dispatch = (type, event = {}) => (page.listeners[type] ?? []).forEach((listener) => listener(event));
  // An element by its id, as the page's script gets it
  page.byId = (id) => document.getElementById(id);
  // A click on an element, as its own listeners take it
  page.click = (target) =>
    (target.listeners?.click ?? []).forEach((listener) => listener.call(target, { stopPropagation() {} }));
  // The charts there are: those made and not destroyed, the oldest first
  page.charts = () => Object.values(context.Chart.instances);
  // The tables there are, likewise
  page.liveTables = () => page.tables.filter(({ destroyed }) => !destroyed);
  // Another theme, as VS Code sets one: its variables, in the root element's style
  page.setTheme = (variables) => {
    theme = variables;
    for (const { target, options, changed } of observers) {
      if (target === document.documentElement && options.attributes && (options.attributeFilter ?? ["style"]).includes("style")) {
        changed([]);
      }
    }
  };
  // A value of the page's script, as it reads it
  page.read = (name) => JSON.parse(vm.runInContext(`JSON.stringify(${name})`, context));
  return page;
}

module.exports = { fakePage, pageDataOf, scriptsOf };
