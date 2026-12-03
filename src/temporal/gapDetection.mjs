/**
 * Gap Detection Analysis
 * Counts the periods of a field's cadence that have no date, and its coverage (#169)
 */

import { periodsName } from "./cadence.mjs";

// The gaps listed, the largest first
const LISTED_GAPS = 10;

/**
 * A run of periods with no date
 * @typedef {object} Gap
 * @property {Date} from - The last date before it
 * @property {Date} to - The first date after it
 * @property {number} missing - The periods it leaves out
 * @property {string} description - Those, for a person: "2 missing months"
 */

/**
 * Count the gaps in a field's dates, in its cadence
 * Each period of the cadence from the first date's to the last date's is expected to
 * hold a date, and a gap is a run of periods that hold none. Rows that share a date,
 * or dates that share a period, are no gap.
 * @param {{days: Array<number>, first: Array<number>, last: Array<number>}} calendar -
 *   The field's distinct calendar days, in ascending order, and the time of each one's
 *   first and last date: see calendarDays()
 * @param {import("./cadence.mjs").CalendarUnit} unit - The cadence's calendar unit
 * @returns {{unit: string, hasGaps: boolean, gapCount: number, missingPeriods: number,
 *   largestGap: Gap|null, gaps: Array<Gap>, coverage: number, expectedPeriods: number,
 *   presentPeriods: number, periodName: string}} The gaps, the largest ten of them
 *   listed largest first, and the share of expected periods that hold a date
 */
export function detectDateGaps({ days, first, last }, unit) {
  // The largest gaps so far, largest first, the earlier first of the same size: kept
  // to the ten listed, as a field can have tens of thousands
  const largest = [];
  let gapCount = 0;
  let missingPeriods = 0;
  let presentPeriods = 0;
  let previous = null;
  let previousLast = 0;
  let firstPeriod = 0;
  for (let i = 0; i < days.length; i++) {
    const period = unit.period(days[i]);
    if (period !== previous) {
      if (previous === null) {
        firstPeriod = period;
      } else if (period - previous > 1) {
        const missing = period - previous - 1;
        missingPeriods += missing;
        gapCount++;
        if (largest.length < LISTED_GAPS || missing > largest[largest.length - 1].missing) {
          let at = largest.length;
          while (at > 0 && missing > largest[at - 1].missing) {
            at--;
          }
          largest.splice(at, 0, { from: previousLast, to: first[i], missing });
          largest.length = Math.min(largest.length, LISTED_GAPS);
        }
      }
      presentPeriods++;
      previous = period;
    }
    previousLast = last[i];
  }

  const expectedPeriods = previous === null ? 0 : previous - firstPeriod + 1;
  const gaps = largest.map(({ from, to, missing }) => ({
    from: new Date(from),
    to: new Date(to),
    missing,
    description: periodsName(unit, missing, "missing"),
  }));
  return {
    unit: unit.name,
    hasGaps: gapCount > 0,
    gapCount,
    missingPeriods,
    largestGap: gaps[0] ?? null,
    gaps,
    coverage: expectedPeriods > 0 ? (presentPeriods / expectedPeriods) * 100 : 100,
    expectedPeriods,
    presentPeriods,
    periodName: unit.names[1],
  };
}
