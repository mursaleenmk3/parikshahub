type ScoredCandidate = {
  applicationId: string;
  scoreId: string;
  shiftNumber: number;
  rawQuarterPoints: number;
  wrongCount: number;
  dateOfBirth: Date;
};

/**
 * Calculates population statistics for an examination
 * or an individual shift.
 */
function calculateStatistics(values: number[]) {
  const mean =
    values.reduce((sum, value) => sum + value, 0) /
    values.length;

  // Population variance uses the total number of scored
  // candidates, rather than the sample variance denominator.
  const variance =
    values.reduce(
      (sum, value) => sum + (value - mean) ** 2,
      0
    ) / values.length;

  return {
    mean,
    sd: Math.sqrt(variance),
    count: values.length,
  };
}

/**
 * Normalizes raw marks across examination shifts and
 * generates a deterministic merit list.
 *
 * Normalized mark =
 * ((Raw - Shift Mean) / Shift SD) * Overall SD + Overall Mean
 */
export function normalizeAndRank(
  candidates: ScoredCandidate[]
) {
  // An empty examination has no meaningful scoring statistics.
  if (candidates.length === 0) {
    throw new Error("No scored candidates");
  }

  // Raw marks are stored as integer quarter-points to avoid
  // floating-point accumulation during question-level scoring.
  // Divide by four to recover actual examination marks.
  const overall = calculateStatistics(
    candidates.map((c) => c.rawQuarterPoints / 4)
  );

  const scoresByShift = new Map<number, number[]>();

  // Group candidates by shift because different question
  // papers may produce different score distributions.
  for (const candidate of candidates) {
    const scores =
      scoresByShift.get(candidate.shiftNumber) ?? [];

    scores.push(candidate.rawQuarterPoints / 4);

    scoresByShift.set(candidate.shiftNumber, scores);
  }

  // Calculate the mean and standard deviation once per shift,
  // rather than recalculating them for every candidate.
  const shiftStatistics = new Map(
    [...scoresByShift].map(([shift, scores]) => [
      shift,
      calculateStatistics(scores),
    ])
  );

  const normalized = candidates.map((candidate) => {
    const raw = candidate.rawQuarterPoints / 4;

    const shift = shiftStatistics.get(
      candidate.shiftNumber
    )!;

    // Convert the candidate's relative position within their
    // shift to the overall examination score distribution.
    // A zero-variance shift uses the overall mean to avoid
    // division by zero.
    const marks =
      shift.sd === 0
        ? overall.mean
        : ((raw - shift.mean) / shift.sd) *
            overall.sd +
          overall.mean;

    return {
      ...candidate,

      // Store normalized marks as integer hundredths,
      // preserving the required two-decimal precision.
      normalizedHundredths: Math.round(marks * 100),
    };
  });

  // Merit ordering:
  // 1. Higher normalized marks.
  // 2. Fewer incorrect answers.
  // 3. Earlier date of birth.
  // 4. Application ID for deterministic final tie-breaking.
  normalized.sort(
    (a, b) =>
      b.normalizedHundredths -
        a.normalizedHundredths ||
      a.wrongCount - b.wrongCount ||
      a.dateOfBirth.getTime() -
        b.dateOfBirth.getTime() ||
      a.applicationId.localeCompare(b.applicationId)
  );

  return {
    // Preserve statistics for auditing each result revision
    // and explaining future normalization changes.
    statistics: {
      overall,
      shifts: Object.fromEntries(shiftStatistics),
    },

    // Keep the source score reference alongside the normalized
    // mark and its one-based position in the merit list.
    entries: normalized.map((candidate, index) => ({
      applicationId: candidate.applicationId,
      scoreId: candidate.scoreId,
      normalizedHundredths:
        candidate.normalizedHundredths,
      meritRank: index + 1,
    })),
  };
}