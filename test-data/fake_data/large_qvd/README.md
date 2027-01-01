# Large QVD Test Files

This directory holds large QVD files for trying the extension on. Git ignores the files themselves: make them with the scripts below.

## Current Test Files

### orders_20m.qvd

- **Size:** ~514 MB
- **Rows:** 20 million
- **Columns:** 11
- **Type:** Low entropy (compresses well)
- **Generated from:** `generate-csv-20m-rows-11-cols.js`

### orders_30m_21col_low_entropy.qvd

- **Size:** ~1.7 GB
- **Rows:** 30 million
- **Columns:** 21
- **Type:** Low entropy (compresses well)
- **Generated from:** `generate-csv-30m-rows-21-cols.js`

### orders_30m_20col_high_entropy.qvd (Coming Soon)

- **Expected Size:** ~2.5-3 GB (high entropy data doesn't compress well)
- **Rows:** 30 million
- **Columns:** 20
- **Type:** High entropy with GUIDs, hashes, unique values
- **Generate from:** `generate-csv-30m-rows-20-cols-high-entropy.js`

## CSV Generators

The directory contains Node.js scripts to generate CSV files:

1. **generate-csv-20m-rows-11-cols.js**

   - Creates 20M rows with 11 columns
   - E-commerce order data
   - Low entropy (repeating values)
   - Run time: ~2-3 minutes

2. **generate-csv-30m-rows-21-cols.js**

   - Creates 30M rows with 21 columns
   - Extended e-commerce order data
   - Low entropy (repeating values)
   - Run time: ~3-5 minutes

3. **generate-csv-30m-rows-20-cols-high-entropy.js**
   - Creates 30M rows with 20 columns
   - High entropy data (GUIDs, hashes, unique emails, IPs)
   - **Worst case scenario** for QVD compression
   - Run time: ~5-8 minutes (slower due to crypto operations)
   - Expected CSV size: ~3-4 GB

## Usage

### Generate CSV Files

```bash
cd test-data/fake_data/large_qvd

# Generate 20M row CSV
node generate-csv-20m-rows-11-cols.js

# Generate 30M row, 21 column CSV
node generate-csv-30m-rows-21-cols.js

# Generate 30M row high entropy CSV
node generate-csv-30m-rows-20-cols-high-entropy.js
```

### Convert CSV to QVD

Use Qlik Sense or QlikView to load the CSV and save as QVD:

```qlik
// Example Qlik script
LOAD *
FROM [lib://path/to/orders_20m.csv]
(txt, utf8, embedded labels, delimiter is ',', msq);

STORE TableName INTO [lib://path/to/orders_20m.qvd] (qvd);
```

## Earlier Measurements

See `docs/history/PERFORMANCE_INVESTIGATION.md` for how large QVDs opened in 2025, before the viewer read a page at a time.

## Future Tests

- [ ] Test with 50M+ row QVD
- [ ] Test with very wide tables (100+ columns)
- [ ] Test with binary-heavy QVD files
- [ ] Test on network drives (Windows scenario)
- [ ] Test with corrupted/malformed QVD files
