/**
 * Lets the Data tab's pages go ahead of an export, profiling, a search or a sort
 *
 * All of them run on the extension host's one thread. A page of rows is thousands of
 * small reads of the file, one after another, and each is called back on a turn of the
 * event loop of its own. A long job runs a chunk of its work in most of those turns, so
 * that a page that takes a fifth of a second alone takes seconds beside it.
 *
 * So a job looks here between its chunks, and holds while a page is under way. A hold
 * can't last: it ends after MAX_HOLD_MS, as a page of a file on a share that stopped
 * answering would hold jobs for ever, and the pages it began with don't hold a job again.
 * One that started during it may, once. After a hold the job runs for at least as long as
 * it was held. However many editors page, and however fast, holds take
 * at most half of a job's time. In the other half, pages and the job take turns at the
 * thread, as they would without holds.
 *
 * Nothing that a page itself runs may await nextTurn(): the page would hold for itself.
 * It awaits eventLoopTurn().
 */

/**
 * The longest a job holds before it goes on: long enough for a large file's first page, which
 * walks every column
 */
export const MAX_HOLD_MS = 3000;

/**
 * Give the event loop a turn
 * @returns {Promise<void>} Resolves on the next turn
 */
export function eventLoopTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Create the arrangement between pages and jobs
 * @param {{maxHoldMs?: number, now?: function(): number}} [options] - maxHoldMs: the
 *   longest a job holds before it goes on; now: the clock, in milliseconds, for tests to replace
 * @returns {{first: function(function(): Promise<any>, AbortSignal=): Promise<any>, nextTurn: function(AbortSignal=): Promise<void>, waiting: number, holds: number}}
 *   first(work, signal) runs work, such as a page, that jobs hold for until it settles, or
 *   until its signal gives it up: nobody waits for it then, however long it takes to stop.
 *   nextTurn(signal) is what a job awaits between chunks: a turn of the event loop, and
 *   the end of what it holds for. waiting counts the work under way that jobs may hold
 *   for; holds, the times a job was held
 */
export function createPagesFirst({ maxHoldMs = MAX_HOLD_MS, now = () => performance.now() } = {}) {
  // The pages under way that a job may still hold for
  const holding = new Set();
  let holds = 0;
  // What a job that holds waits to be told: that no page is left to hold for
  let told = [];
  // When a job held last may be held again
  let notBefore = -Infinity;

  const letGo = (page) => {
    holding.delete(page);
    if (holding.size === 0) {
      const tell = told;
      told = [];
      tell.forEach((resolve) => resolve());
    }
  };

  /**
   * Hold a job until no page is left to hold for, its signal is aborted, or the longest hold is over
   * @param {AbortSignal} [signal] - Gives the job up
   * @returns {Promise<void>} Resolves once the job may go on
   */
  async function hold(signal) {
    holds++;
    const from = now();
    const held = [...holding];
    let timer;
    let abort;
    await new Promise((resolve) => {
      told.push(resolve);
      timer = setTimeout(() => {
        // These have held jobs for as long as they may
        held.forEach(letGo);
        resolve();
      }, maxHoldMs);
      abort = resolve;
      signal?.addEventListener("abort", abort, { once: true });
    });
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    const until = now();
    notBefore = until + (until - from);
  }

  return {
    get waiting() {
      return holding.size;
    },
    get holds() {
      return holds;
    },
    async first(work, signal) {
      const page = {};
      const givenUp = () => letGo(page);
      if (!signal?.aborted) {
        holding.add(page);
        signal?.addEventListener("abort", givenUp, { once: true });
      }
      try {
        return await work();
      } finally {
        signal?.removeEventListener("abort", givenUp);
        letGo(page);
      }
    },
    async nextTurn(signal) {
      await eventLoopTurn();
      if (holding.size > 0 && !signal?.aborted && now() >= notBefore) {
        await hold(signal);
      }
    },
  };
}

/**
 * The extension host's own: every editor's pages and jobs share its thread
 */
export const pagesFirst = createPagesFirst();
