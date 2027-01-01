// The time zones the unit tests run in, and a check, which Mocha loads before the tests,
// that Node has the one it was given. A zone it doesn't know, or takes no notice of, gives no
// error: the dates are then those of UTC or of the computer's own zone, and the tests pass.

// Each zone's offsets, in minutes as getTimezoneOffset() gives them, in January and in July
const ZONES = {
  UTC: [0, 0],
  // Behind UTC, with daylight saving time
  "America/New_York": [300, 240],
  // Ahead, and not by whole hours
  "Asia/Kolkata": [-330, -330],
  // As far ahead as there is: 14 hours, so that its date is another one than UTC's for most of a day
  "Pacific/Kiritimati": [-840, -840],
};

const zone = process.env.UNIT_TEST_ZONE;
if (zone) {
  const offsets = [0, 6].map((month) => new Date(2026, month, 15).getTimezoneOffset());
  if (String(offsets) !== String(ZONES[zone])) {
    throw new Error(`The tests were to run in ${zone}, whose offsets are ${ZONES[zone]}. Node's are ${offsets}`);
  }
}

module.exports = { ZONES };
