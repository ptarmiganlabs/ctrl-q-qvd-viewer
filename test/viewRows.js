/**
 * What the tests of searching and sorting read: names with å, ä and ö and numbers in them, amounts that are
 * numbers, text and null, days that are duals, a field whose name is a number,
 * and one with a dot in it, as Qlik's QUALIFY names a field
 * @param {function(number, string): *} dual - Makes a dual
 * @returns {{columns: Array<string>, rows: Array<Array<*>>}} Its fields and rows
 */
function fixture(dual) {
  const columns = ["Name", "Amount", "Day", "2023", "Orders.Region"];
  const names = ["Örjan", "Åsa", "Zed", "Ärla", "Item 10", "Item 9", null, "åsa", "Bo", "Item 9"];
  const amounts = [10, -2.5, "n/a", 0, null, 1000, 7, -2.5, "N/A", 3];
  // Their serials and their text, which sorts otherwise: 13 Jan before 2 Feb
  const days = [
    [42412, "2/2/2016"],
    [42382, "13/1/2016"],
    null,
    [42383, "14/1/2016"],
    [42412, "2/2/2016"],
    [42382, "13/1/2016"],
    [42400, "31/1/2016"],
    [42383, "14/1/2016"],
    [42382, "13/1/2016"],
    null,
  ];
  const regions = ["North", "south", "North", "East", "West", "south", "North", null, "east", "West"];
  const rows = names.map((name, i) => [
    name,
    amounts[i],
    days[i] ? dual(days[i][0], days[i][1]) : null,
    i % 3,
    regions[i],
  ]);
  return { columns, rows };
}

module.exports = { fixture };
