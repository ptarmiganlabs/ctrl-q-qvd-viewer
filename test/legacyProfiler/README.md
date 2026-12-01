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
