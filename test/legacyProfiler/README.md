# Frozen profiler: the reference for profiling results

These modules are a copy of `src/qvdProfiler.mjs` and the modules it calls, as they were
once #157 was fixed: every distinct value is counted, and the distribution shows the most
frequent ones. They profile an array of rows, held in memory.

The extension now profiles a QVD a chunk at a time, keeping counts per distinct value
rather than the rows (`src/fieldProfile.mjs`). `test/profileIdentity.test.js` checks that
its results are identical to these modules' on the test data, number for number.

**Do not edit them** to follow a change in `src/`. They are what "identical" is measured
against. A deliberate change to profiling results is made in `src/`, and the identity test
then says which results differ, and is changed to expect that.

The deliberate changes so far, which `referenceProfile()` in `test/profileIdentity.test.js`
applies to these modules' results before they are compared:

- #238: a field of one value is constant, not "Highly Skewed": no skew warning, the 5
  points that warning cost given back, and not yellow for it.
- #158 and #171: a field gets one kind of analysis at most, decided from all of its rows,
  in the order dates, numbers, text, each at nine in ten of the rows with a value. A Qlik
  date comes from the field's `$date`/`$timestamp` tags or its duals, never a plain number;
  text dates are read strictly (`src/temporal/dateDetection.mjs`), with the order of dates
  with slashes told by the field, never guessed; and dates are wall clocks, bucketed by
  their UTC fields. String analysis counts date strings the same way. `oneKindWithDates()`
  makes the frozen results so: a date field's range, distribution, gaps and trends are the
  frozen modules' own, of the dates its rows hold now.
- #250: the distribution's "(NULL/Empty)" entry, the count of rows with no value, is
  marked `nullOrEmpty: true`, so that the profiling script can tell it from a value that
  reads the same. `markedNoValueRow()` adds the mark.
