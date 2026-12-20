type ScoredCandidate = {
  applicationId: string;
  scoreId: string;
  shiftNumber: number;
  rawQuarterPoints: number;
  wrongCount: number;
  dateOfBirth: Date;
};

function calculateStatistics(values: number[]) {
  const mean =
    values.reduce((sum, value) => sum + value, 0) /
    values.length;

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

export function normalizeAndRank(
  candidates: ScoredCandidate[]
) {
  if (candidates.length === 0) {
    throw new Error("No scored candidates");
  }

  const overall = calculateStatistics(
    candidates.map((c) => c.rawQuarterPoints / 4)
  );

  const scoresByShift = new Map<number, number[]>();

  for (const candidate of candidates) {
    const scores =
      scoresByShift.get(candidate.shiftNumber) ?? [];

    scores.push(candidate.rawQuarterPoints / 4);

    scoresByShift.set(candidate.shiftNumber, scores);
  }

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

    const marks =
      shift.sd === 0
        ? overall.mean
        : ((raw - shift.mean) / shift.sd) *
            overall.sd +
          overall.mean;

    return {
      ...candidate,
      normalizedHundredths: Math.round(marks * 100),
    };
  });

  // Merit list ordering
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
    statistics: {
      overall,
      shifts: Object.fromEntries(shiftStatistics),
    },

    entries: normalized.map((candidate, index) => ({
      applicationId: candidate.applicationId,
      scoreId: candidate.scoreId,
      normalizedHundredths:
        candidate.normalizedHundredths,
      meritRank: index + 1,
    })),
  };
}