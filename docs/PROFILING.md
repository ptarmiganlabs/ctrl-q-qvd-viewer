# QVD Data Profiling

The data profiling feature in Ctrl-Q QVD Viewer helps you understand the distribution and frequency of values within your QVD fields. This is especially valuable when working with dimensional data in star-schema models.

## Overview

Data profiling analyzes value distributions in QVD fields, providing:

- **Visual analysis** with interactive bar charts showing top values
- **Detailed tables** with complete frequency distributions
- **Statistical summaries** including total rows, unique values, and NULL counts
- **Data quality assessment** with color-coded indicators and actionable recommendations
- **Export capabilities** to generate Qlik .qvs scripts for further analysis

## Accessing the Profiling Feature

1. Open a QVD file in VS Code
2. Click on the **📊 Profiling** tab (located to the right of the Lineage tab)
3. Select 1-3 fields to profile using the checkbox grid
4. Click **▶️ Run Profiling** to analyze the data

## Field Selection

The profiling tab presents all fields in the QVD as checkboxes with their unique value counts:

```
☐ customer_id (1,234 unique values)
☐ region (5 unique values)
☐ product_category (15 unique values)
```

**Selection Rules:**

- Select a minimum of 1 field
- Select a maximum of 3 fields (for comparison)
- Attempting to select more than 3 fields shows a warning and prevents selection

## Large Files

Profiling reads only the fields you select, a chunk of rows at a time, so it works on a QVD of any size. For QVD files with more than 10,000,000 rows, a banner says that profiling will take a while:

> ⏱️ **Large file:** This QVD contains 46,900,000 rows. Profiling reads every row of the fields you select, two or three times each, which takes a while on a file this size.

While profiling runs, a notification says how far it has got, such as "Profiling Amount (2 of 3): pass 2 of up to 3, 10,000,000 of 46,900,000 rows". A field takes two passes, or three for a numeric one, and the notification says "up to" until the earlier passes have shown how many it needs. Its **Cancel** button stops profiling, and the Profiling tab says it was cancelled. An editor profiles or exports one thing at a time: while profiling runs, its **Run Profiling** and **Export** buttons are greyed out.

## Profiling Results

After clicking "Run Profiling", the extension reads the selected fields from the QVD and computes value distributions. Results are displayed for each selected field:

### Statistics Card

Each field shows:

- **Total Rows**: Number of rows analyzed
- **Unique Values**: Count of distinct values in the field
- **NULL/Empty**: Count of null or empty values

### Which Analysis a Field Gets

Each field gets one kind of analysis at most, decided from all of its rows. Nulls, empty values and blank text don't count either way. The kinds are tried in this order:

1. **Dates**, when at least 90% of the rows with a value are dates. A date is one of these:
   - **A Qlik date or timestamp.** The field is tagged `$date` or `$timestamp`, or the value is a dual whose text shows the date its number is. Qlik doesn't always tag a date field, and it drops the tags from a field with a blank, so the dual is checked too. A plain number is never a date.
   - **Text in one of the date forms profiling reads:** see [Supported date forms](#temporal-analysis-interpretation).
2. **Numbers**, when at least 90% of the rows with a value are numbers: the field gets statistics.
3. **Text**, otherwise: the field gets string analysis.

A field of dates written with slashes, where no day or month is above 12, can't tell whether the day or the month comes first. Profiling doesn't guess. The field gets string analysis, with a note that says why.

### Statistical Analysis for Numeric Fields

For fields with predominantly numeric values (≥90% numeric), the profiling includes comprehensive statistical analysis:

#### Descriptive Statistics
- **Min/Max**: Minimum and maximum values
- **Mean**: Average value
- **Median**: Middle value (50th percentile)
- **Mode**: Most frequently occurring value(s)
- **Sum**: Total of all values
- **Count**: Number of non-null numeric values

#### Spread Measures
- **Range**: Difference between max and min
- **Standard Deviation**: Measure of data spread
- **Variance**: Square of standard deviation
- **Interquartile Range (IQR)**: Q3 - Q1, representing the middle 50% of data

#### Distribution Metrics
- **Quartiles**: Q1 (25th percentile), Q2 (median), Q3 (75th percentile)
- **Percentiles**: 10th, 25th, 50th, 75th, and 90th percentiles
- **Skewness**: Measure of distribution asymmetry
  - Negative: Left-skewed (tail extends left)
  - Zero: Symmetric distribution
  - Positive: Right-skewed (tail extends right)
- **Kurtosis**: Measure of tail heaviness (excess kurtosis)
  - Negative: Lighter tails than normal distribution
  - Zero: Similar to normal distribution
  - Positive: Heavier tails than normal distribution

#### Outlier Detection
Using the 1.5 × IQR method:
- **Outlier Count**: Number of values outside [Q1 - 1.5×IQR, Q3 + 1.5×IQR]
- **Outlier Percentage**: Proportion of outliers in the dataset
- **Lower/Upper Bounds**: Boundaries for outlier detection
- **Sample Outliers**: List of the first 10 outlier values (if any)

### Temporal Analysis for Date/Timestamp Fields

For fields with predominantly date or timestamp values (≥90% dates), the profiling includes specialized temporal analysis.

Dates and times are wall clocks, as Qlik's are. A date is shown, and counted by year, month and weekday, as it is in the file, whatever time zone VS Code runs in.

#### Date Range Analysis
- **Earliest Date**: The oldest date in the dataset. A field of timestamps shows the time of day too.
- **Latest Date**: The most recent date in the dataset
- **Time Span**: The time from the earliest date to the latest, in calendar months and years ("2 years, 3 months", "11 months"), or under a month in weeks and days ("3 weeks, 2 days"). A date stands for its whole day, so dates span to the end of the last one: 2023-01-01 to 2023-12-31 is 1 year, 2023-01-15 to 2023-03-14 is 2 months, and 2023-01-01 to 2023-01-07 is 1 week. A month runs to the same day of the next month, or to its last day if it is shorter: 2023-01-29 to 2023-02-27 is 1 month, as is 2023-01-31 to 2023-02-27. Timestamps span the time from the first to the last, time of day included; on two days less than a day apart, in hours.
- **Cadence**: The calendar unit the dates come in: daily, the days of the week the field uses (such as Monday to Friday), weekly, monthly, quarterly or yearly. See [Cadence](#cadence) below.
- **Left Out**: Dates at either end far from the rest, such as `9999-12-31`, with their rows, when there are any. See [Dates Far from the Rest](#dates-far-from-the-rest) below.
- **Format**: How the dates are stored
  - Qlik date or Qlik timestamp, with one of the field's values as Qlik shows it
  - YYYY-MM-DD
  - D.M.YYYY
  - D/M/YYYY or M/D/YYYY, whichever the field's values tell
  - "with time" after a text form whose values have a time of day

**Example:**
- Earliest: 2022-01-01
- Latest: 2024-12-31
- Time Span: 3 years
- Cadence: Daily
- Format: Qlik date, shown as 2022-01-01

#### Temporal Distribution
Distribution of dates across different time periods:

- **Yearly Distribution**: Count of records per year
- **Monthly Distribution**: Count of records per month (January through December)
- **Day of Week Distribution**: Count of records per day (Sunday through Saturday)
- **Quarterly Distribution**: Count of records per quarter (Q1-Q4 by year), in time order: by year, then quarter

**Example:**
```
Yearly: 2022 (1,250), 2023 (2,840), 2024 (3,120)
Monthly: January (520), February (480), March (540), ...
Day of Week: Monday (890), Tuesday (920), ...
```

This helps identify:
- Seasonal patterns in the data
- Business cycles and trends
- Data collection patterns
- Weekday vs. weekend activity

#### Cadence
Gaps and trends are counted in the calendar unit the dates come in, the field's cadence, not in days. A field of monthly dates misses a month when a month has no date, not 30 days; one of weekday dates has no gap over a weekend.

The cadence is inferred from the field's distinct calendar days. A timestamp counts as the day it falls on, whatever its time of day; a week starts on a Monday.

- **Units**: day, the days of the week the field uses, week, month, quarter and year.
- **A unit fits** the days when nine in ten of them are alone in their period: a month with one date, a week with one date. Day always fits.
- **The days of the week a field uses** are all but those that together hold one in ten of its days or fewer, the emptiest first: Monday to Friday, Monday to Saturday, Sunday to Thursday, or Monday, Wednesday and Friday. A day the field doesn't use counts as the used day before it. They fit when they are two to six days of the week, and the dates step over the others at least twice, as from a Friday to the Monday after it: once could be chance.
- **A unit is regular** when at least half the steps between the periods the dates fall in are one period.
- **The cadence** is the coarsest unit that fits and is regular.

So the first of each month, the last day of each month, or the first weekday of each month are all monthly, and a stray date, one in ten or fewer, doesn't change that: it falls in its month like any other. Dates kept Monday to Saturday are "Daily, Monday to Saturday", with no gap on Sundays.

A field has no cadence when it has fewer than four distinct days ("Too few dates to tell"), or when no unit fits and is regular ("No regular calendar unit"): birth dates, release dates, dates every other week or every half year, or on scattered days. Such a field gets no gap figures, as counting days missing between dates that were never daily says nothing.

#### Dates Far from the Rest
Qlik data holds dates that stand for no date: `9999-12-31` in the ValidTo field of a record still valid, or `1899-12-30` and `1900-01-01` for a date stored as zero. Counted with the rest, one such date would make millions of missing days, and decades of empty periods in the trend.

A date, or a few dates, at either end is far from the rest when the step to the rest is more than a year, and more than twice the rest's whole span. Nearer, it may be one of them: a date a month after a few weeks of others is a gap, which is what gap detection is there to show. How many rows hold it doesn't matter, as `9999-12-31` often holds most of a ValidTo field's rows. The dates left out are one in ten of the field's distinct days at most, or one, so that a real part of the data, such as a year of it long before the rest, is kept.

Dates far from the rest are left out of the cadence, gaps and trend, and listed as **Left Out**, for example "1 date far from the rest: 9999-12-31 (1,234 rows)". The date range and the distributions still show them.

#### Gap Detection
Counts the periods of the cadence with no date, from the earliest date's period to the latest's:

- **Has Gaps**: Whether any period between the first and the last has no date. "Not counted: no cadence" for a field without one
- **Gap Count**: Runs of periods with no date: two missing months in a row are one gap
- **Coverage**: The periods with a date, out of those from the first date's to the last date's, as a percentage and as counts in the cadence's unit
- **Largest Gap**: The run that misses the most periods, in the cadence's unit. The gaps, the ten largest of them listed largest first, go from the last date before each to the first date after it

**Example** (monthly dates, May and June 2024 missing):
- Has Gaps: Yes
- Gap Count: 1
- Coverage: 94.4% (34 of 36 months)
- Largest Gap: 2 missing months

This helps identify:
- Data collection issues
- Business closure periods (holidays)
- System downtime or data loss
- Incomplete data sets

#### Time Series Trends
Fits a straight line to the rows per calendar period, from the first date's period to the last's:

- **Periods**: days over a span of a month or less, weeks over a year or less, months beyond, but never finer than the cadence: weekday dates are counted per weekday, so weekends aren't empty days, and quarterly dates per quarter. A period with no rows counts as none, rather than being left out.
- **Partial periods**: a first or last period the dates may not fill is left out. That is one where a step of the cadence (a day, without one) before the first date, or after the last, is still in that period: a span that ends on a Wednesday leaves its last week out. A period of the cadence's own unit is never partial, with two exceptions. Counted by day, the first and last days of timestamps with a time of day are left out, as an extract of them most often starts and ends at some time of day; timestamps all at midnight have whole days, as dates do. And a first date on a day of the week a weekday field doesn't use, such as a stray Saturday, falls in the used day before it, which has no date of its own, so that period is left out.
- **Trend Type**: Classification of the slope, relative to the mean rows per period
  - Strong Growth / Strong Decline: more than 20% of the mean per period
  - Moderate Growth / Moderate Decline: 5% to 20%
  - Constant: under 5%
  - Insufficient Data: fewer than four distinct days, fewer than three complete periods, or no rows in any complete period
- **Description**: Human-readable explanation of the trend

**Example:**
- Trend Type: Moderate Growth
- Description: Moderate growth trend detected
- Analysis: Based on 12 monthly periods

This helps identify:
- Business growth or decline
- Seasonal cycles
- Data quality issues (sudden drops or spikes)
- Long-term patterns

#### Data Quality Metrics
Specific quality metrics for temporal data:

- **Valid Dates**: Count of rows whose value is a date
- **Invalid Dates**: Count of rows whose value isn't a date: other text, a number, or a date that doesn't exist, such as 31.02.2023
- **Null Count**: Number of null or empty values
- **Valid Percentage**: Percentage of total values that are valid dates

**Example:**
- Valid Dates: 4,850
- Invalid Dates: 15
- Null Count: 135
- Valid %: 97.0%

### String Analysis for Text Fields

For fields of text, the profiling shows how long the values are, what they share, which characters they are made of and which known formats they are in.

#### Length Statistics

The shortest, longest and average length, and the most common one, in characters as Qlik's `Len()` counts them: an emoji is one.

#### Common Prefixes and Suffixes

The longest starts and endings that different values share, from 2 to 10 characters, with the rows that have them:

- **What is listed**: one that at least two different values and 1 row in 50 have. At least half of its values are at least twice as long as it is, and a whole value is never one.
- **One root, not its first letters**: a shorter one is listed next to a longer one only where its rows are split. In a field of `SE-STH-1001`, `SE-GBG-1002` and `SE-MMA-1003`, `SE-` is listed, and then `SE-ST`, `SE-GB` and `SE-MM`.
- **What nearly all share**: the longest that 9 rows in 10 share is always listed.

#### Character Composition

The share of the field's characters that are letters, digits, whitespace and special characters. Letters and digits are those of every script, so the å in Umeå is a letter. **Non-ASCII** counts the same characters another way: those that a system that only takes ASCII can't hold.

#### Case Analysis

Rows in upper case, in lower case, and in both. Title case is a value of both where each word starts with a capital letter and has no other, such as `Åsa Öberg`. Values without letters that have case, such as `12-34` or `東京`, are in none.

#### Format Detection

- **Email Addresses**
- **Phone Numbers**, with their countries:
  - With a country code: `+46 70 174 06 05`, `+44 (0)20 7946 0958`, `0046 70-174 06 05`.
  - As a country writes its own: `070-174 06 05`, `020 7946 0958`, `(555) 123-4567`, and the eight digits of Denmark and Norway, `12 34 56 78`. A number that starts with 0 is **National**, as several countries write them the same way.
  - Those that start with 0 may be codes: one in ten numbered like `4711-123-456` does. In a field with ten or more different values of digits and separators, they count only when at least half of those values are phone numbers. Numbers that start with + are left out of that comparison.
  - Digits alone, `0701740605` or `0046701740605`, only where nine in ten of the field's distinct values of digits alone look like phone numbers.
- **SSN/ID Numbers**, with their countries: personal ID numbers of Sweden, Denmark, Norway, Finland, Iceland, the US, the UK, Germany, France, the Netherlands and Belgium.
  - A date in one must exist: `991332-1234` isn't one.
  - Swedish and Danish numbers are both six digits and four. The date tells them apart, then the check digit, then the rest of the field. **SE or DK** means that nothing tells.
  - Digits alone, `111222333`, only where nine in ten of the field's distinct values with that many digits are valid.
  - **ID Check Digits** says how many have a valid check digit. One that doesn't is still counted.
  - **Unconfirmed IDs** look like ID numbers but aren't counted: the field has ten or more different ones of the form, and fewer than half of those with a date have a valid check digit. Order numbers that start with a date, such as `240115-0011`, look like that.
- **URLs**: a value that starts with `http://`, `https://` or `www.`, or a site's name with a common ending in lower case, such as `example.com/path`. After `http://`, `https://` or `www.`, the path can have spaces in it. File names (`report.pdf`) and abbreviations (`St.Louis`) aren't.
- **Date Strings**, in the forms under [Supported date forms](#temporal-analysis-interpretation)

A format is what a value looks like, not proof of what it is. Known limits:

- Column names such as `art.no` and `customer.no` count as URLs, as Norwegian sites end the same way. An address with a less common ending and no `http://`, such as `bit.ly/x`, doesn't.
- US SSNs written without hyphens count only in a field that also has some with hyphens. Nothing else tells nine digits from an article number, so a field of only `123456789` and the like shows no US ID numbers, even if they are SSNs.
- Padded numbers and product numbers (EAN-13) that all start with 00 and one country's code, such as `0046500000010`, count as phone numbers if they are as long as that country's.
- ID numbers made up for a test system most often have invalid check digits, so a field of them shows as unconfirmed.
- Iceland issues ID numbers without a valid check digit from 14 December 2026. Those are read as Danish.
- Norway changes its check digits for numbers issued from 2032. Those that only pass the new check aren't read yet.

### Data Quality Assessment

Every profiled field includes a comprehensive data quality assessment with actionable insights:

#### Quality Score
- **Overall Score**: 0-100 quality score with color-coded indicator
  - 🟢 **Green (80-100)**: Good quality data
  - 🟡 **Yellow (50-79)**: Fair quality with warnings
  - 🔴 **Red (0-49)**: Poor quality requiring attention
- **Quality Level**: Good, Fair, or Poor, which the color always follows
- **Issues & Warnings**: What keeps the field from being Good. A Poor field always has an issue, and a Fair one a warning

[Understanding Quality Scores](#understanding-quality-scores) says what counts, and the **?** next to the score says it in the extension.

#### Completeness Metrics
- **Non-Null Percentage**: Percentage of values that are not null or undefined
- **Fill Rate**: Percentage of values that are populated (excluding empty strings)
- **Missing Values**: Count and percentage of null/undefined values
- **Empty Strings**: Count and percentage of empty string values (if present)

**Example:**
- Non-Null %: 95.2% (19,040 out of 20,000 values)
- Fill Rate: 92.8% (some non-null values are empty strings)
- Missing Values: 960 (4.8%)

#### Cardinality Analysis
- **Cardinality Ratio**: Unique values / Total rows
- **Classification** with automatic categorization:
  - **High Cardinality (>80%)**: Potential identifier or key field
    - *Recommendation*: Consider using as primary key or unique identifier
  - **Medium Cardinality (5-80%)**: Good for filtering and grouping
    - *Recommendation*: Balanced selectivity for analysis operations
  - **Low Cardinality (<5%, or 3 unique values or fewer)**: Dimension candidate
    - *Recommendation*: Suitable for filtering, grouping, and categorical analysis
  - A field of 3 unique values or fewer is always low, whatever its ratio: yes and no in a file of two rows are still a category

**Example:**
- Cardinality Ratio: 87.3% (17,460 unique values out of 20,000 rows)
- Classification: High Cardinality
- Recommendation: Potential identifier/key field. Consider using as a primary key.

#### Uniqueness Score
- **Unique Percentage**: Percentage of values that appear only once
- **Duplicate Count**: Total number of duplicate value occurrences
- **Duplicated Distinct Values**: Number of unique values that have duplicates
- **Top Duplicated Values**: List of most frequently duplicated values with counts

**Example:**
- Unique Values: 65.2% (13,040 unique out of 20,000)
- Duplicate Count: 6,960 (34.8% are duplicates)
- Duplicated Distinct Values: 420
- Top Duplicates: "Unknown" appears 1,200 times (6.0%)

#### Distribution Quality
- **Evenness Score**: 0-100% measure using Pielou's evenness index
  - Higher scores indicate more even distribution across values
  - Lower scores indicate skewed/concentrated distributions
- **Shannon Entropy**: Information entropy measure (higher = more diverse)
- **Distribution Type**: Classification of distribution pattern
  - Very Even (≥80%)
  - Moderately Even (60-79%)
  - Slightly Skewed (40-59%)
  - Moderately Skewed (20-39%)
  - Highly Skewed (<20%)

**Example:**
- Evenness Score: 42.3%
- Distribution Type: Slightly Skewed
- Shannon Entropy: 4.126 (indicates moderate diversity)

#### Actionable Recommendations

The quality assessment provides context-specific recommendations based on the field's characteristics:

- **High Cardinality Fields**: Suggests using as identifiers or keys
- **Low Cardinality Fields**: Recommends as dimensions for filtering
- **Poor Completeness**: Highlights data quality issues requiring attention
- **Highly Skewed Distributions**: Identifies concentrated value patterns

### Visualizations

#### Interactive Bar Chart (Categorical Fields)
- Displays the **top 20 most frequent values**
- Uses VS Code theme colors for consistency
- Responsive design adapts to window size
- Interactive tooltips on hover

#### Histogram (Numeric Fields)
- Displays **value distribution across bins**
- Bins calculated dynamically (up to 20 bins using square root rule)
- Shows frequency distribution visually
- X-axis shows value ranges, Y-axis shows frequency

### Distribution Table

- Shows **complete value distribution** with pagination
- Columns: Value, Count, Percentage
- Features:
  - Sortable columns
  - Search/filter capabilities
  - Pagination (25 items per page by default)
  - Configurable page sizes (10, 25, 50, 100 items)

### Truncation Notice

If a field has more than 1,000 unique values, the distribution shows the 1,000 most frequent. Values as frequent come in the order they first occur in the file. Every value is still counted: the unique values, cardinality, duplicates and evenness are those of the whole field.

> Showing top 1,000 unique values

## Opening Results in New Windows

Each profiled field has an **"Open in new Window"** dropdown button with two options:

### 📝 Markdown

Opens the profiling results as markdown in a new editor column:

- Text-based format
- Easy to save as a `.md` file
- Good for documentation and sharing
- Contains statistics and complete distribution table

**Example Markdown Output:**

```markdown
# Profiling: color_id

**Source:** inventory_parts.qvd

## Statistics

- **Total Rows:** 580,251
- **Unique Values:** 131
- **NULL/Empty:** 0

## Value Distribution

| Value | Count   | Percentage |
| ----- | ------- | ---------- |
| 0     | 115,176 | 19.85%     |
| 15    | 66,549  | 11.47%     |
| 71    | 55,317  | 9.53%      |

...
```

### 📊 Visual Analysis

Opens an interactive webview panel with visualizations:

- Statistics cards
- Interactive Chart.js bar chart (top 20 values)
- Tabulator table with complete distribution
- Full pagination and search capabilities
- VS Code theme integration

**When to use each option:**

- **Markdown**: For documentation, reports, or text-based analysis
- **Visual Analysis**: For interactive exploration and data visualization

## Exporting to QVS Scripts

Click the **💾 Export to QVS Script** button to create a Qlik Sense/QlikView load script containing the frequency data.

### Export Options

#### 1. Delimiter Selection

Choose the delimiter for the INLINE statement:

- **Tab** (\\t) - Good general purpose delimiter (default)
- **Pipe** (|) - Recommended when data contains commas
- **Comma** (,) - Standard CSV-style
- **Semicolon** (;) - Alternative to comma

#### 2. Row Limit Selection

Choose how many values to export per field:

- **Top 20 values**
- **Top 100 values**
- **Top 1,000 values**
- **Top 10,000 values**
- **All values (complete)**

### Generated QVS Script

The exported script includes:

- Header comments with generation date and source QVD
- Field statistics in comments, with the number of rows that are null or empty
- INLINE LOAD statements with the chosen delimiter
- Proper delimiter specification in the statement
- One table, `Distribution`, holding every field's values, with a `Field` column naming the field each row is of. The first field's LOAD makes the table, and each further field's is concatenated to it. Earlier versions loaded each field into a table of its own, `[field_Distribution]`, all with the same three fields, so Qlik added them all to the first, and which field a row was of was lost
- A value holding the delimiter is quoted, and a `]` is doubled, so that the value stays whole and doesn't end the INLINE table. A value that starts with a single quote, such as `'abc'` or `'s-Hertogenbosch`, is put in double quotes, as Qlik would otherwise take the quotes away, or run the value on into the next one.
- A value with a blank or a tab at either end keeps them: it is put in double quotes, and the script sets Qlik's `Verbatim` variable to 1 before the first field's LOAD. After the last one it puts `Verbatim` back as it was, so the rest of your load script isn't affected, and removes the variable it kept it in, `vCtrlQVerbatim`. Earlier versions loaded such a value without them, so that `a` and the same with a blank before it were one value in Qlik, though two in the profile
- A value that reads as a number, with a blank or a tab at either end, is loaded as text, also when it is a number the QVD shows that way. As a number, it would be the same value to Qlik as the number without them, and Qlik shows one text for both, whichever field they are of
- A line break in a value, or in a field or QVD name in a comment, is written as a space, so that a comment stays a comment and a row stays one row. One at the end of a value is a space there, too. The `Field` column keeps a field name's line breaks, written as `Chr(13)` and `Chr(10)`, so that it is the name the QVD has
- The rows that are null or empty, which the profile shows as "(NULL/Empty)", are a row of their own at the end of each field's values, kept whatever the row limit. Its `NullOrEmpty` is 1, where every value's is 0, and its `Value` is null: the script writes `(NULL/Empty)` there, so that no line starts with the delimiter, and the LOAD makes it null. So it is no value of the field in a list box, a filter or a distinct count, yet its `Count` is there, and selecting `NullOrEmpty` = 1 finds it. Earlier versions loaded it as the value `(NULL/Empty)`, which a field holding that text couldn't be told apart from

**Example with Pipe delimiter, top 100 values:**

```qlik
// QVD Profiling Data Export
// Generated: 2025-11-03T07:00:00.000Z
// Source QVD: inventory_parts.qvd
// Delimiter: Pipe (|)
// Max rows per field: 100

// Verbatim keeps the blanks at either end of the values below. It is put back after them
LET vCtrlQVerbatim = Verbatim;
SET Verbatim = 1;

// Field: color_id
// Total Rows: 580,251
// Unique Values: 131
// NOTE: Exporting top 100 values out of 131 total

Distribution:
LOAD If(NullOrEmpty = 1, Null(), If(Len(Value) > Len(Trim(Value)), Text(Value), Value)) AS Value, Count, Percentage, NullOrEmpty, 'color_id' AS Field INLINE [
Value|Count|Percentage|NullOrEmpty
0|115176|19.85|0
15|66549|11.47|0
71|55317|9.53|0
4|50217|8.65|0
72|43913|7.57|0
...
] (Delimiter is '|');

LET Verbatim = vCtrlQVerbatim;
LET vCtrlQVerbatim = Null();
```

### Using the QVS Script

1. Save the generated script with your preferred filename
2. Open it in Qlik Sense or QlikView
3. Run the script to load the frequency data into the `Distribution` table
4. Use the data for:
   - Building frequency analysis dashboards
   - Identifying data quality issues
   - Understanding value distributions
   - Comparing field characteristics

## Use Cases

### 1. Dimension Analysis in Star Schemas

Profile dimension fields to understand their distribution:

- Customer segments
- Product categories
- Geographic regions
- Time periods

**Example:** Profile a `customer_type` field to discover 70% are "Retail" customers and 30% are "Wholesale".

**Quality Insights:**
- Cardinality: 2 unique values (0.002%) - Low Cardinality
- Recommendation: Perfect dimension candidate for filtering
- Distribution: Very Even (70/30 split)
- Completeness: 100% (no missing values)

### 2. Data Quality Checks

Identify data issues through profiling:

- Unexpected NULL values
- Unusual value frequencies
- Data entry errors
- Outliers or anomalies

**Example:** Discover that a `country` field has 15 variations of "United States" due to inconsistent data entry.

**Quality Insights:**
- Quality Score: 77/100 (Fair)
- Warning: 12.0% of values are missing
- Cardinality: Medium (127 unique values for 195 countries)
- Top Duplicates: Multiple variants of same country names
- Recommendation: Standardize country names to improve quality

**Numeric Field Example:** Profile a `temperature` field and find:
- Mean: 22.5°C, Median: 21.8°C (slightly right-skewed)
- 15 outliers (0.3%) detected above 45°C
- Standard deviation: 8.2°C indicates moderate variability
- Quality Score: 95/100 (Good)
- Completeness: 97.5% (2.5% missing)

### 3. Performance Optimization

Understand field characteristics for optimization:

- High-cardinality fields (many unique values)
- Low-cardinality fields (few unique values)
- Null percentages
- Distribution patterns

**Example:** Identify that an `order_id` field has 1 million unique values (100% cardinality) while `order_status` has only 5 unique values.

**Quality Insights:**
- `order_id`: High Cardinality (99.8%) - Excellent primary key candidate
- `order_status`: Low Cardinality (0.025%) - Perfect dimension for filtering
- Distribution Quality: `order_status` is slightly skewed (80% "completed", 5% each of the others)
- Both fields have 100% completeness

### 4. Quantitative Analysis

Use statistical metrics for numeric fields:

- **Sales Analysis**: Analyze revenue distribution, identify high-value outliers
- **Inventory Management**: Monitor stock levels, detect unusual quantities
- **Performance Metrics**: Understand response times, identify bottlenecks
- **Sensor Data**: Analyze temperature, pressure, or other measurements

**Example:** Profile an `order_amount` field:
- Mean: $125, Median: $89 (distribution skewed by high-value orders)
- Q1: $45, Q3: $178 (IQR: $133)
- 87 outliers (2.1%) above $423 requiring review

### 5. Temporal Analysis for Time-Series Data

Use temporal analysis for date/timestamp fields:

- **Transaction Analysis**: Understand when sales/orders occur
- **Event Tracking**: Analyze event patterns over time
- **Log Analysis**: Identify logging patterns and gaps
- **Maintenance Records**: Track maintenance schedules and gaps
- **Sensor Readings**: Analyze temporal patterns in IoT data

**Example:** Profile a `transaction_date` field:
- Date Range: 2022-01-01 to 2024-12-31 (3 years)
- Cadence: Daily
- Format: YYYY-MM-DD
- Yearly Distribution: 2022 (12,450), 2023 (18,720), 2024 (22,130) - showing growth
- Gap Analysis: 15 gaps, largest gap 21 missing days (holiday period)
- Coverage: 94.5% (1,036 of 1,096 days)
- Trend: Strong growth trend detected
- Day of Week: Higher activity Monday-Friday, lower on weekends

**Quality Insights:**
- Valid Dates: 53,250 (99.8%)
- Invalid Dates: 50 (0.1%)
- Null Count: 50 (0.1%)
- Trend indicates business growth
- Gaps correlate with known holiday periods
- Weekend activity suggests 24/7 operations with reduced load

### 6. Documentation and Analysis

Export profiling results for:

- Creating data dictionaries
- Documenting field characteristics
- Sharing insights with team members
- Building data quality reports
- Statistical analysis reports

## Performance Considerations

### How a Field Is Read

Profiling reads only the fields selected, one after another, through the QVD's columns, a chunk of rows at a time. It never holds the rows. For each field it keeps a few numbers per distinct value: how many rows hold it, its number, its date, a hash of its text. Those take about 60 bytes per distinct value, in memory outside VS Code's extension heap, and up to about 1 GB of the heap whatever the field. So the memory profiling needs depends on the largest selected field's distinct values, not on how many rows the file has: a field with a value of its own in each of 50 million rows needs about 3 GB of the computer's memory.

A field is read two or three times:

1. Each distinct value's rows are counted, and what each value is as a number and as a date is noted. The sum of the numbers is taken. At the end of this pass, the field's kind of analysis is decided from all of its rows.
2. Each distinct value is analyzed once, at its first row, now that its rows are known: the distribution, duplicates and evenness, string analysis and dates. Each row adds to the variance.
3. For a numeric field, each row adds to the skewness and kurtosis.

The results are the same, number for number, as profiling every row held in memory.

Before profiling starts, the memory it needs is worked out from the QVD's header. If it doesn't fit in what is left on the computer, or in what VS Code gives its extensions, profiling is refused, and the message names the field.

Profiling lets VS Code and its other extensions run between chunks of its work, and between the steps of the work between passes, such as sorting tens of millions of distinct numbers. On a 50-million-row QVD, the longest wait it caused was about a quarter of a second.

Text fields with more than 500,000 distinct prefixes or suffixes have their common prefixes and suffixes estimated rather than counted, and the results say so.

### Best Practices

1. Profile smaller QVDs first to understand the feature
2. On a very large QVD, profile the fields you need, one at a time: each is read in full
3. Select only the fields you need (1-3 max)
4. Use row limits when exporting to QVS for performance
5. Consider the "Top 100" or "Top 1,000" options for large distributions

## Comparison with Qlik Sense

The profiling feature provides similar insights to Qlik Sense's field profiling, but:

**Advantages:**

- Available directly in VS Code (no need to load data into Qlik)
- Works on QVD files without a Qlik Sense app
- Quickly analyze multiple fields side-by-side
- Export frequency data for use in any application

**Limitations:**

- Maximum of 3 fields at once (Qlik Sense handles more)
- The distribution shows the 1,000 most frequent values per field
- A field's distinct values must fit in memory: about 60 bytes each, outside VS Code's extension heap
- No associative model or filtering capabilities

## Interpreting Data Quality Metrics

### Understanding Quality Scores

The quality score says how complete a field's values are, and how evenly spread. Use it to find the fields to look at first. Three things count, and the worst of them decides the level. One share of rows below the limit for Fair is enough for Poor:

| Level | Score | Rows not null | Rows with a value | Evenness Score |
| --- | --- | --- | --- | --- |
| 🟢 **Good** | 80-100 | 90% or more | 80% or more | 30% or more |
| 🟡 **Fair** | 50-79 | 70% or more | 50% or more | Any |
| 🔴 **Poor** | 0-49 | Less than 70% | Less than 50% | Any |

- **Rows not null** is the card's Non-Null %.
- **Rows with a value** is its Fill Rate: rows that are neither null nor empty text. Empty text counts less than nulls, so its limits are lower.
- **Evenness Score** is below 30% when a few values make up nearly all rows, as when 99 of 100 rows hold the same one. A field with one value in every row is constant, not uneven, and loses nothing for it.

Cardinality and uniqueness don't count.

Within a level, the score follows the shares, and the lowest of these is the field's score, rounded down:

- **Rows not null**: 100% gives 100, 90% gives 80, 70% gives 50 and 0% gives 0, in straight lines between them
- **Rows with a value**: the share itself, so 65% gives 65
- **Evenness Score below 30%**: 79 at most

| Field | Score |
| --- | --- |
| 1 of 5 values is null | 65, Fair |
| 35 of 100 values are null | 46, Poor |
| 35 of 100 values are empty text | 65, Fair |
| 4 of 5 values are empty text | 20, Poor |
| 99 of 100 rows hold the same value | 79, Fair |

A low score can be fine: a field that is meant to be mostly empty, such as an end date or a comment, gets one too.

### Cardinality Classification Guide

**High Cardinality (>80% unique)**
- Each row has a mostly unique value
- Examples: IDs, timestamps, transaction numbers
- **Use for**: Primary keys, unique identifiers
- **Avoid for**: Grouping operations (too many groups)

**Medium Cardinality (5-80% unique)**
- Balanced between uniqueness and repetition
- Examples: customer names, product SKUs, zip codes
- **Use for**: Filtering, joins, moderate grouping
- **Ideal for**: Most analytical operations

**Low Cardinality (<5% unique, or 3 unique values or fewer whatever the share)**
- Few distinct values with high repetition
- Examples: status codes, categories, yes/no flags
- **Use for**: Dimensions, filters, grouping
- **Ideal for**: Aggregation and segmentation

### Distribution Quality Interpretation

**Very Even Distribution (≥80%)**
- Values are distributed uniformly
- Each value appears with similar frequency
- Indicates well-balanced data

**Moderately Even (60-79%)**
- Mostly balanced with some variation
- Acceptable for most use cases

**Skewed (<60%)**
- Some values dominate the distribution
- Common in real-world data
- Consider implications for analysis:
  - May need stratified sampling
  - Dominant values will drive aggregates
  - Consider filtering out extremes for certain analyses

### Temporal Analysis Interpretation

**Supported Date Forms**

Qlik's own dates and timestamps are recognised from the QVD itself: see [Which Analysis a Field Gets](#which-analysis-a-field-gets). Dates written as text are read in these forms, strictly:

1. **Year first**: `YYYY-MM-DD`, month and day with one digit or two (e.g., `2024-01-15`, `2016-1-13`)
2. **Day first, with dots**: `D.M.YYYY` (e.g., `15.1.2024`, `15.01.2024`)
3. **With slashes**: `D/M/YYYY` or `M/D/YYYY` (e.g., `15/01/2024`, `1/15/2024`). A field decides which, from a value whose first or second part is above 12. Where no value tells, the field isn't read as dates.

Any of them may have a time of day after it, such as `10:30`, `10:30:00`, `10:30:00.250` or `10:30:00 PM`, and the year-first form a `T` before it and a time zone after it (`2024-01-15T10:30:00Z`). The date and time are taken as written.

What isn't read as a date:

- A year with fewer than four digits, such as `1/15/24`
- A date that doesn't exist, such as `31.02.2023`, rather than one rolled over into another month
- A number, such as `20240115` or a Unix timestamp like `1704067200`, unless the QVD says the field holds dates
- A month written out, such as `January 15, 2024`. String analysis still counts it as a date string.

**Gap Analysis Guidelines**

Coverage is counted in the field's cadence: days, the days of the week it uses, weeks, months, quarters or years. A weekday field has no gaps over weekends, and a monthly one none between the first of one month and the next.

- **No Gaps (100% coverage)**: Complete data set, every period from the first to the last has a date
- **High Coverage (90-99%)**: Mostly complete with minor gaps (holidays)
- **Medium Coverage (70-89%)**: Significant gaps, investigate data collection
- **Low Coverage (<70%)**: Major data quality issues, requires attention
- **Not counted**: The field has no cadence: too few dates, or dates in no regular calendar unit
- **Left Out**: Dates far from the rest, such as `9999-12-31`, aren't counted: check that they stand for no date

**Trend Interpretation**

- **Strong Growth/Decline**: Consider business expansion, seasonal effects, or data quality issues
- **Moderate Growth/Decline**: Normal business evolution
- **Constant**: Stable operations or balanced data collection
- **Cyclical Patterns**: Look at monthly/quarterly distributions for seasonality

## Tips and Tricks

1. **Compare Field Distributions**: Select 2-3 related fields to compare their distributions visually

2. **Identify Key Dimensions**: Profile dimension tables to understand which fields have good cardinality for filtering

3. **Find Data Quality Issues**: Look for unexpected values, NULL counts, or unusual distributions

4. **Use Quality Scores for Prioritization**: Focus on fields with lower quality scores for data cleansing efforts

5. **Leverage Cardinality Recommendations**: Follow the cardinality-based recommendations for optimal field usage

6. **Monitor Distribution Skewness**: Highly skewed distributions may require special handling in analysis

7. **Track Completeness Over Time**: Compare completeness metrics across different data loads to identify data quality trends

8. **Export for Documentation**: Use the Markdown option to create data dictionaries with quality metrics

9. **Temporal Analysis for Time-Series**: Profile date fields to identify gaps, trends, and seasonal patterns in your data

10. **Verify Date Formats**: Check the detected format to ensure dates are being parsed correctly

11. **Use Gap Detection**: Identify missing data periods that may indicate system downtime or data collection issues

12. **Analyze Trends**: Use trend analysis to validate business growth assumptions or detect anomalies

9. **Build Analysis Apps**: Export to QVS and load into Qlik Sense for deeper analysis

10. **Check Before Loading**: Profile QVDs before deciding whether to load them into Qlik apps

11. **Identify Duplicate Patterns**: Review top duplicated values to understand data repetition patterns

12. **Use Evenness Score**: Low evenness scores indicate opportunities for data normalization or segmentation

## Troubleshooting

### Profiling Takes Too Long

- Check the file size (number of rows): each selected field's rows are read two or three times
- Select fewer fields (1 instead of 3)

### "Maximum of 3 fields" Warning

- Uncheck some fields before selecting more
- The limit prevents memory and performance issues

### Truncated Results

- This is normal for high-cardinality fields (>1,000 unique values)
- Use the "All values" export option if you need the complete distribution
- Consider if you really need all values for your analysis

### Profiling Refused for Memory

- The message names the field whose distinct values don't fit: a field of an ID per row, in a file of tens of millions of rows
- Fields are profiled one after another, so leaving that field out lets the others be profiled
- Close other QVD editors whose searches or sorts hold memory

## Related Features

- **Data Tab**: View the actual data values in the QVD
- **Schema Tab**: See field definitions and technical details
- **Export Feature**: Export entire datasets to various formats
- **Lineage Tab**: Understand the data transformation history

## Feedback and Contributions

Found a bug or have a feature suggestion? Please:

- Open an issue on [GitHub](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer)
- Contribute improvements via pull requests
- Share your use cases and workflows

---

For more information about Ctrl-Q QVD Viewer, see the [main README](../README.md).
