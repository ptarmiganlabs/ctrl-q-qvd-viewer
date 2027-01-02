/**
 * QVD Data Quality Metrics
 * Computes data quality metrics for QVD fields including completeness,
 * cardinality analysis, uniqueness, and distribution quality
 */

/**
 * Cardinality classification thresholds
 */
const CARDINALITY_THRESHOLDS = {
  HIGH: 0.8, // >80% unique values
  LOW: 0.05, // <5% unique values
};

/**
 * What a field needs to be Good, and to be Fair: below that it is Poor (#305). Percent of
 * all the field's rows, but for evenness, which is the field's Evenness Score in percent.
 * The score, the level, its colour, the issues and warnings, and the help on the card all
 * come from these. docs/PROFILING.md gives them too, and a test compares the two
 */
export const QUALITY_LIMITS = {
  // Rows that aren't null
  notNull: { good: 90, fair: 70 },
  // Rows with a value: neither null nor empty text
  withValue: { good: 80, fair: 50 },
  // Below this, a few values make up nearly all rows. It makes no field Poor
  evenness: { good: 30 },
};

/** The lowest score of a Good field, and of a Fair one: what a field just at a limit gets */
export const QUALITY_SCORES = { good: 80, fair: 50 };

/**
 * Calculate completeness metrics for a field
 * @param {number} totalRows - Number of rows
 * @param {number} nullCount - Number of null or undefined values
 * @param {number} emptyStringCount - Number of empty strings
 * @returns {Object} Completeness metrics
 */
function calculateCompletenessMetrics(totalRows, nullCount, emptyStringCount) {
  if (totalRows === 0) {
    return {
      nonNullPercentage: 0,
      fillRate: 0,
      missingCount: 0,
      missingPercentage: 0,
    };
  }

  const nonNullCount = totalRows - nullCount;
  const populatedCount = nonNullCount - emptyStringCount;

  return {
    nonNullPercentage: (nonNullCount / totalRows) * 100,
    fillRate: (populatedCount / totalRows) * 100,
    missingCount: nullCount,
    missingPercentage: (nullCount / totalRows) * 100,
    emptyStringCount,
    emptyStringPercentage: (emptyStringCount / totalRows) * 100,
  };
}

/**
 * Classify cardinality level and provide recommendations
 * @param {number} cardinalityRatio - Ratio of unique values to total rows
 * @param {number} uniqueValues - Absolute number of unique values
 * @returns {Object} Classification and recommendations
 */
function classifyCardinality(cardinalityRatio, uniqueValues) {
  // For very small numbers of unique values (≤3), always classify as Low
  // regardless of the ratio (binary/ternary fields are always low cardinality)
  if (uniqueValues <= 3) {
    return {
      level: "Low",
      classification: "Low Cardinality",
      color: "green",
      recommendation:
        "Good dimension candidate. Suitable for filtering, grouping, and categorical analysis.",
    };
  }

  if (cardinalityRatio > CARDINALITY_THRESHOLDS.HIGH) {
    return {
      level: "High",
      classification: "High Cardinality",
      color: "blue",
      recommendation:
        "Potential identifier/key field. Consider using as a primary key or unique identifier.",
    };
  } else if (cardinalityRatio < CARDINALITY_THRESHOLDS.LOW) {
    return {
      level: "Low",
      classification: "Low Cardinality",
      color: "green",
      recommendation:
        "Good dimension candidate. Suitable for filtering, grouping, and categorical analysis.",
    };
  } else {
    return {
      level: "Medium",
      classification: "Medium Cardinality",
      color: "yellow",
      recommendation:
        "Good for filtering and grouping operations. Balanced selectivity for analysis.",
    };
  }
}

/**
 * Uniqueness metrics, from the field's duplicates
 * @param {number} totalRows - Number of rows
 * @param {number} uniqueValues - Distinct values
 * @param {number} duplicateCount - Rows holding a value other rows hold too
 * @param {number} duplicatedDistinctValues - Distinct values more than one row holds
 * @param {Array<{value: string, count: number}>} topDuplicates - The most frequent of
 *   those, up to 10, most frequent first
 * @returns {Object} Uniqueness metrics
 */
function uniquenessFrom(totalRows, uniqueValues, duplicateCount, duplicatedDistinctValues, topDuplicates) {
  if (totalRows === 0) {
    return {
      uniquePercentage: 0,
      duplicateCount: 0,
      duplicatePercentage: 0,
      topDuplicates: [],
    };
  }

  return {
    uniquePercentage: (uniqueValues / totalRows) * 100,
    duplicateCount,
    duplicatePercentage: (duplicateCount / totalRows) * 100,
    duplicatedDistinctValues,
    topDuplicates: topDuplicates.map(({ value, count }) => ({
      value,
      count,
      percentage: ((count / totalRows) * 100).toFixed(2),
    })),
  };
}

/**
 * Calculate uniqueness score and duplicate information
 * @param {Array<Object>} data - Array of data rows
 * @param {string} fieldName - Field name to analyze
 * @param {number} uniqueValues - Pre-calculated unique value count
 * @param {Map} valueCounts - Map of value frequencies (optional, for efficiency)
 * @returns {Object} Uniqueness metrics
 */
function calculateUniquenessMetrics(
  data,
  fieldName,
  uniqueValues,
  valueCounts = null
) {
  const totalRows = data.length;

  if (totalRows === 0) {
    return uniquenessFrom(0, 0, 0, 0, []);
  }

  // Build value counts if not provided
  if (!valueCounts) {
    valueCounts = new Map();
    for (const row of data) {
      const value = row[fieldName];
      if (value !== null && value !== undefined && value !== "") {
        const valueStr = String(value);
        valueCounts.set(valueStr, (valueCounts.get(valueStr) || 0) + 1);
      }
    }
  }

  // Count values that appear more than once
  let duplicateValueCount = 0; // Number of duplicate occurrences
  let duplicatedDistinctValues = 0; // Number of distinct values that have duplicates

  for (const count of valueCounts.values()) {
    if (count > 1) {
      duplicateValueCount += count; // All occurrences of duplicated values
      duplicatedDistinctValues++;
    }
  }

  // Get top duplicated values (values with highest occurrence count)
  const topDuplicates = Array.from(valueCounts.entries())
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([value, count]) => ({ value, count }));

  return uniquenessFrom(totalRows, uniqueValues, duplicateValueCount, duplicatedDistinctValues, topDuplicates);
}

/**
 * Distribution evenness, from the Shannon entropy of the field's values
 * Pielou's evenness index: the entropy normalized by its maximum
 * @param {number} shannonEntropy - H = -Σ(p_i * log2(p_i)) over the distinct values
 * @param {number} distinctCount - Distinct values
 * @param {number} totalNonNull - Total non-null values
 * @returns {Object} Distribution quality metrics
 */
function distributionFrom(shannonEntropy, distinctCount, totalNonNull) {
  if (totalNonNull === 0 || distinctCount === 0) {
    return {
      evennessScore: 0,
      shannonEntropy: 0,
      maxEntropy: 0,
      isSkewed: false,
      skewness: "N/A",
    };
  }

  // One value in every row isn't spread out, so it can't be skewed either. Its
  // evenness is 0/0: shown as 0, with the label saying why
  if (distinctCount === 1) {
    return {
      evennessScore: 0,
      shannonEntropy: 0,
      maxEntropy: 0,
      isSkewed: false,
      skewness: "Constant (one value)",
    };
  }

  // Maximum entropy occurs when all values are equally distributed
  const maxEntropy = Math.log2(distinctCount);

  // Pielou's evenness index: J = H / H_max
  const evennessScore = maxEntropy > 0 ? shannonEntropy / maxEntropy : 0;

  // Determine if distribution is skewed
  // A distribution is considered skewed if evenness < 0.5
  const isSkewed = evennessScore < 0.5;

  // Classify skewness level
  let skewness;
  if (evennessScore >= 0.8) {
    skewness = "Very Even";
  } else if (evennessScore >= 0.6) {
    skewness = "Moderately Even";
  } else if (evennessScore >= 0.4) {
    skewness = "Slightly Skewed";
  } else if (evennessScore >= 0.2) {
    skewness = "Moderately Skewed";
  } else {
    skewness = "Highly Skewed";
  }

  return {
    evennessScore,
    shannonEntropy,
    maxEntropy,
    isSkewed,
    skewness,
  };
}

/**
 * Calculate distribution evenness score using Pielou's evenness index
 * Based on Shannon entropy normalized by maximum entropy
 * @param {Map} valueCounts - Map of value frequencies
 * @param {number} totalNonNull - Total non-null values
 * @returns {Object} Distribution quality metrics
 */
function calculateDistributionQuality(valueCounts, totalNonNull) {
  if (totalNonNull === 0 || valueCounts.size === 0) {
    return distributionFrom(0, 0, totalNonNull);
  }

  // Calculate Shannon entropy: H = -Σ(p_i * log2(p_i))
  let shannonEntropy = 0;
  for (const count of valueCounts.values()) {
    const probability = count / totalNonNull;
    if (probability > 0) {
      shannonEntropy -= probability * Math.log2(probability);
    }
  }

  return distributionFrom(shannonEntropy, valueCounts.size, totalNonNull);
}

/**
 * Whether a share of the rows is at least a limit, without rounding
 * @param {number} count - The rows counted
 * @param {number} totalRows - All rows, at least 1
 * @param {number} percent - The limit
 * @returns {boolean} True at the limit and above it
 */
function reaches(count, totalRows, percent) {
  return count * 100 >= percent * totalRows;
}

/**
 * The points a share of the rows gives: 100 for all rows, the lowest Good score at the
 * limit for Good, the lowest Fair score at the limit for Fair, 0 for no rows, and in a
 * straight line between them
 * @param {number} count - The rows counted
 * @param {number} totalRows - All rows, at least 1
 * @param {{good: number, fair: number}} limits - The limits, in percent
 * @returns {number} The points, rounded down, so that they never reach a level the share doesn't
 */
function pointsFor(count, totalRows, { good, fair }) {
  const [from, to, low, high] = reaches(count, totalRows, good)
    ? [good, 100, QUALITY_SCORES.good, 100]
    : reaches(count, totalRows, fair)
      ? [fair, good, QUALITY_SCORES.fair, QUALITY_SCORES.good]
      : [0, fair, 0, QUALITY_SCORES.fair];
  // Whole numbers up to the one division: 29 / 100 * 100 is less than 29, and would round
  // down to 28
  return Math.floor(
    (low * totalRows * (to - from) + (count * 100 - from * totalRows) * (high - low)) / (totalRows * (to - from))
  );
}

/**
 * Assess a field's quality: its score, the level and colour that follow from the score,
 * and why it isn't higher
 * The score is the lowest of what the rows that aren't null, the rows with a value and
 * the spread of the values allow. A level below Good always has an issue or a warning.
 * @param {number} totalRows - Number of rows, at least 1
 * @param {Object} completeness - Completeness metrics
 * @param {Object} distribution - Distribution quality metrics
 * @returns {{qualityScore: number, qualityLevel: string, issues: Array<string>, warnings: Array<string>, color: string}}
 *   The assessment
 */
export function assessQuality(totalRows, completeness, distribution) {
  const issues = [];
  const warnings = [];
  const { notNull, withValue, evenness } = QUALITY_LIMITS;
  const notNullRows = totalRows - completeness.missingCount;
  const valueRows = notNullRows - completeness.emptyStringCount;

  const missing = `${completeness.missingPercentage.toFixed(1)}% of values are missing`;
  if (!reaches(notNullRows, totalRows, notNull.fair)) {
    issues.push(`Critical: ${missing}`);
  } else if (!reaches(notNullRows, totalRows, notNull.good)) {
    warnings.push(missing);
  }

  // The fill rate counts the nulls too, which the checks above have covered, so it is
  // an issue only where the empty strings take it below a limit the nulls don't
  const emptyTextTakesItBelow = (limit) =>
    !reaches(valueRows, totalRows, limit) && reaches(notNullRows, totalRows, limit);
  if (emptyTextTakesItBelow(withValue.fair)) {
    issues.push("Critical: Low fill rate with many empty strings");
  } else if (emptyTextTakesItBelow(withValue.good)) {
    warnings.push(`Fill rate is ${completeness.fillRate.toFixed(1)}% (many empty strings)`);
  }

  // A field of one value has an evenness of 0, but isn't skewed (#238)
  const uneven = distribution.isSkewed && distribution.evennessScore < evenness.good / 100;
  if (uneven) {
    warnings.push(`Distribution is ${distribution.skewness.toLowerCase()}`);
  }

  const qualityScore = Math.min(
    pointsFor(notNullRows, totalRows, notNull),
    pointsFor(valueRows, totalRows, withValue),
    uneven ? QUALITY_SCORES.good - 1 : 100
  );
  const [qualityLevel, color] =
    qualityScore >= QUALITY_SCORES.good
      ? ["Good", "green"]
      : qualityScore >= QUALITY_SCORES.fair
        ? ["Fair", "yellow"]
        : ["Poor", "red"];
  return { qualityScore, qualityLevel, issues, warnings, color };
}

/**
 * Put the quality metrics together
 * @param {number} totalRows - Number of rows
 * @param {number} uniqueValues - Distinct values
 * @param {number} nullCount - Rows null or missing, without empty strings
 * @param {number} emptyStringCount - Rows ""
 * @param {Object} uniqueness - Uniqueness metrics
 * @param {Object} distribution - Distribution quality metrics
 * @returns {Object} Comprehensive quality metrics
 */
function metricsOf(totalRows, uniqueValues, nullCount, emptyStringCount, uniqueness, distribution) {
  // Calculate cardinality ratio
  const cardinalityRatio = totalRows > 0 ? uniqueValues / totalRows : 0;
  const cardinalityInfo = classifyCardinality(cardinalityRatio, uniqueValues);

  // Calculate completeness metrics
  const completeness = calculateCompletenessMetrics(
    totalRows,
    nullCount,
    emptyStringCount
  );

  // Cardinality analysis
  const cardinality = {
    ratio: cardinalityRatio,
    ...cardinalityInfo,
  };

  // Compile all metrics
  const metrics = {
    completeness,
    cardinality,
    uniqueness,
    distribution,
  };

  // Generate overall assessment
  const assessment = assessQuality(totalRows, completeness, distribution);

  return {
    ...metrics,
    assessment,
  };
}

/**
 * Calculate comprehensive data quality metrics for a field
 * @param {Array<Object>} data - Array of data rows
 * @param {string} fieldName - Field name to analyze
 * @param {number} uniqueValues - Pre-calculated unique value count
 * @param {number} nullCount - Pre-calculated count of null or undefined values, without empty strings
 * @param {Map} valueCounts - Optional pre-calculated value frequencies
 * @param {number|null} emptyStringCount - Optional pre-calculated count of empty strings
 * @returns {Object} Comprehensive quality metrics
 */
export function calculateDataQualityMetrics(
  data,
  fieldName,
  uniqueValues,
  nullCount,
  valueCounts = null,
  emptyStringCount = null
) {
  if (!data || data.length === 0) {
    return {
      error: "No data available for quality analysis",
    };
  }

  // Count empty strings if not provided
  if (emptyStringCount === null) {
    emptyStringCount = 0;
    for (const row of data) {
      if (row[fieldName] === "") {
        emptyStringCount++;
      }
    }
  }

  const totalRows = data.length;
  // The values the distribution counts: neither null nor empty
  const totalNonNull = totalRows - nullCount - emptyStringCount;

  // Calculate uniqueness metrics
  const uniqueness = calculateUniquenessMetrics(
    data,
    fieldName,
    uniqueValues,
    valueCounts
  );

  // Calculate distribution quality
  // Build value counts if not provided
  let counts = valueCounts;
  if (!counts) {
    counts = new Map();
    for (const row of data) {
      const value = row[fieldName];
      if (value !== null && value !== undefined && value !== "") {
        const valueStr = String(value);
        counts.set(valueStr, (counts.get(valueStr) || 0) + 1);
      }
    }
  }
  const distribution = calculateDistributionQuality(counts, totalNonNull);

  return metricsOf(totalRows, uniqueValues, nullCount, emptyStringCount, uniqueness, distribution);
}

/**
 * The data quality metrics of a field, from its summary
 * @param {object} summary - The field's rows, nulls, empty strings and distinct
 *   values, and its duplicates and entropy: see FieldSummarizer.summary()
 * @returns {Object} Comprehensive quality metrics
 */
export function qualityMetricsFrom({ totalRows, nullCount, emptyStringCount, quality }) {
  if (totalRows === 0) {
    return {
      error: "No data available for quality analysis",
    };
  }
  const { uniqueValues, duplicateCount, duplicatedDistinctValues, topDuplicates, shannonEntropy } = quality;
  const totalNonNull = totalRows - nullCount - emptyStringCount;
  const uniqueness = uniquenessFrom(totalRows, uniqueValues, duplicateCount, duplicatedDistinctValues, topDuplicates);
  const distribution = distributionFrom(shannonEntropy, uniqueValues, totalNonNull);
  return metricsOf(totalRows, uniqueValues, nullCount, emptyStringCount, uniqueness, distribution);
}

/**
 * Format quality metrics for display
 * @param {Object} quality - Quality metrics object
 * @returns {Object} Formatted metrics for UI display
 */
export function formatQualityMetrics(quality) {
  if (quality.error) {
    return { error: quality.error };
  }

  return {
    completeness: {
      nonNullPercentage: quality.completeness.nonNullPercentage.toFixed(2),
      fillRate: quality.completeness.fillRate.toFixed(2),
      missingCount: quality.completeness.missingCount,
      missingPercentage: quality.completeness.missingPercentage.toFixed(2),
      emptyStringCount: quality.completeness.emptyStringCount,
      emptyStringPercentage:
        quality.completeness.emptyStringPercentage.toFixed(2),
    },
    cardinality: {
      ratio: quality.cardinality.ratio.toFixed(4),
      ratioPercentage: (quality.cardinality.ratio * 100).toFixed(2),
      level: quality.cardinality.level,
      classification: quality.cardinality.classification,
      color: quality.cardinality.color,
      recommendation: quality.cardinality.recommendation,
    },
    uniqueness: {
      uniquePercentage: quality.uniqueness.uniquePercentage.toFixed(2),
      duplicateCount: quality.uniqueness.duplicateCount,
      duplicatePercentage: quality.uniqueness.duplicatePercentage.toFixed(2),
      duplicatedDistinctValues: quality.uniqueness.duplicatedDistinctValues,
      topDuplicates: quality.uniqueness.topDuplicates,
    },
    distribution: {
      evennessScore: quality.distribution.evennessScore.toFixed(3),
      evennessPercentage: (quality.distribution.evennessScore * 100).toFixed(1),
      shannonEntropy: quality.distribution.shannonEntropy.toFixed(3),
      maxEntropy: quality.distribution.maxEntropy.toFixed(3),
      isSkewed: quality.distribution.isSkewed,
      skewness: quality.distribution.skewness,
    },
    assessment: quality.assessment,
  };
}
