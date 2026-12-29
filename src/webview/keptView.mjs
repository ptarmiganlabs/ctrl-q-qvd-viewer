/**
 * What an editor's page holds when the user refreshes it, put back on the new page
 *
 * The old page sends it with {command: "showFile", keep}, written by whatToKeep() in
 * src/webview/client/fileState.js. Fields are named, not numbered, as the new file may
 * have others, in another order. Nothing of it is taken as it comes: a tab is one the
 * page has, a number is a whole one, a field is one the new file has. It goes into the
 * new page as data, written by scriptJson(), since a search is whatever was typed.
 */

/**
 * The page's tabs, as their buttons name them
 */
const TABS = ["data", "schema", "metadata", "lineage", "profiling"];

/**
 * The tabs with a search box of their own, the Data tab's aside
 */
const SEARCHED_TABS = ["schema", "metadata", "lineage"];

// Text longer than this wasn't typed into a search box to find something
const LONGEST_TEXT = 10_000;

// What a page of the grid may show: src/qvdPager.mjs refuses more
const MOST_ROWS_A_PAGE = 1000;

// The fields that can be profiled at a time
const MOST_TICKED = 3;

/**
 * What the new page starts with
 * @typedef {object} KeptView
 * @property {string} tab - The tab shown
 * @property {number} firstRow - The first row of the grid's page, counted from 0
 * @property {number|null} pageSize - Rows a page shows, when the user picked it; null for the setting's
 * @property {string} search - The search
 * @property {string} typed - What the search box says, which may not be searched for yet
 * @property {{fieldIndex: number, descending: boolean}|null} sort - The sort
 * @property {Array<number>|null} order - The columns' order, as positions in the file; null for the file's own
 * @property {{top: number, left: number}} scroll - How far the grid is scrolled
 * @property {Array<string>} ticked - The fields ticked for profiling
 * @property {{schema: string, metadata: string, lineage: string}} searches - The other tabs' search boxes
 */

function text(value) {
  return typeof value === "string" && value.length <= LONGEST_TEXT ? value : "";
}

function wholeNumber(value, least, most = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= least && value <= most ? value : null;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * What the page sent, as far as it fits the file as it is now
 * @param {*} keep - What the page sent
 * @param {Array<string>} fields - The file's field names, in file order
 * @returns {KeptView|null} What the new page starts with; null when nothing was sent
 */
export function checkedKeptView(keep, fields) {
  if (typeof keep !== "object" || keep === null) {
    return null;
  }
  const indexOf = new Map(fields.map((name, index) => [name, index]));

  const sortedIndex = indexOf.get(keep.sort?.field);
  const sort = sortedIndex === undefined ? null : { fieldIndex: sortedIndex, descending: keep.sort.descending === true };
  // The rows of a sort that is gone are other rows
  const sortIsGone = Boolean(keep.sort) && sort === null;

  // The fields still there in the order they had, each new one after the field before it in the file
  const order = [...new Set(list(keep.order).map((name) => indexOf.get(name)))].filter((index) => index !== undefined);
  const placed = new Set(order);
  for (let index = 0; order.length > 0 && index < fields.length; index++) {
    if (!placed.has(index)) {
      order.splice(index === 0 ? 0 : order.indexOf(index - 1) + 1, 0, index);
      placed.add(index);
    }
  }

  return {
    tab: TABS.includes(keep.tab) ? keep.tab : TABS[0],
    firstRow: sortIsGone ? 0 : wholeNumber(keep.firstRow, 0) ?? 0,
    pageSize: wholeNumber(keep.pageSize, 1, MOST_ROWS_A_PAGE),
    search: text(keep.search),
    typed: text(keep.typed),
    sort,
    order: order.some((index, place) => index !== place) ? order : null,
    scroll: { top: sortIsGone ? 0 : wholeNumber(keep.scroll?.top, 0) ?? 0, left: wholeNumber(keep.scroll?.left, 0) ?? 0 },
    ticked: list(keep.ticked)
      .filter((name) => indexOf.has(name))
      .slice(0, MOST_TICKED),
    searches: Object.fromEntries(SEARCHED_TABS.map((tab) => [tab, text(keep.searches?.[tab])])),
  };
}
