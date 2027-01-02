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
- #169: a date field's dates come in a calendar unit, its cadence (day, the days of
  the week it uses, week, month, quarter or year), inferred from its distinct calendar
  days, with dates far from the rest, such as 9999-12-31, left out and listed. Gaps are
  runs of periods of the cadence with no date, and none are counted without a cadence;
  trends count rows per calendar period, empty periods included, and leave out a first
  or last period the dates may not fill. The frozen gaps and trends assume daily data,
  so `calendarCadence()` gives a date field the cadence, dates left out, gaps and trends
  that `src/temporal/` gives for the distinct dates the frozen reference reads from all
  of the field's rows, with each one's rows. The test still fails if profiling a file
  in chunks hands `src/temporal/` other dates or counts; `test/temporalCadence.test.js`
  checks `src/temporal/` itself. It also describes the span in calendar months, by
  `src/temporal/` too, and puts the quarters in time order, by year and then quarter.
- #170: string analysis reads Nordic and other European values. `internationalStrings()`
  gives a text field these from `src/stringFeatures.mjs`, for the distinct texts of the
  frozen reference's own rows and each one's rows. The test still fails if profiling a
  file in chunks hands it other texts, counts or samples; `test/stringFormats.test.js`
  checks what it says of them, against results written out.
  - **ID numbers, phone numbers and URLs** are told apart by dates, check digits and
    country codes, and by the rest of the field, rather than by patterns that overlap. ID
    numbers also say how many pass their check digit, and how many rows only look like one.
  - **Prefixes and suffixes** are the longest that values share, never a whole value.
  - **Letters** are letters in every script, and digits digits, so å isn't a special
    character. Replaced only in a field with a character outside ASCII.
  - **Upper, lower and title case** count those letters too, so Öst isn't lower case.
    Replaced in the same fields only.
  - **Percentages of characters** are of code points, as lengths are, so that an emoji is
    one character and not half of one. Replaced in the same fields only.
- #305: a field's quality score, level and colour come from one set of limits, those of
  `docs/PROFILING.md`, and its issues and warnings from the same. `currentAssessment()`
  gives a field the assessment that `src/qvdDataQuality.mjs` makes of the frozen profiler's
  own counts and evenness. The test still fails if profiling a file in chunks gives it
  others, and every other quality metric is still the frozen modules' own.
  `test/dataQuality.test.js` checks the assessment itself, against scores written out.
