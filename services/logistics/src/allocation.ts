type Candidate = {
  id: string;
  districtPreferences: string[];
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
  submittedAt: Date;
};

type Seat = {
  id: string;
  district: string;
  groundFloor: boolean;
  scribeSupported: boolean;
};

/**
 * Computes deterministic seat assignments without modifying
 * the database or the original input arrays.
 *
 * Priority order:
 * 1. Accessibility requirements
 * 2. District preference
 * 3. Application submission time
 * 4. Candidate and seat identifiers for stable tie-breaking
 */
export function planAllocation(
  candidates: Candidate[],
  seats: Seat[]
) {
  // Stable seat ordering ensures repeated runs with identical
  // inputs produce the same allocation decisions.
  const availableSeats = [...seats].sort(
    (a, b) => a.id.localeCompare(b.id)
  );

  const allocations: {
    applicationId: string;
    seatId: string;
  }[] = [];

  // Track assignments to prevent allocating multiple seats
  // to one candidate or assigning a seat more than once.
  const assignedCandidates = new Set<string>();
  const assignedSeats = new Set<string>();

  // Candidates requiring both accessibility accommodations
  // receive priority over those requiring one or neither.
  const priority = (candidate: Candidate) =>
    Number(candidate.requiresGroundFloor) +
    Number(candidate.requiresScribe);

  // Earlier applications receive priority within each group.
  // Candidate ID resolves identical submission timestamps.
  const orderedCandidates = [...candidates].sort(
    (a, b) =>
      a.submittedAt.getTime() -
        b.submittedAt.getTime() ||
      a.id.localeCompare(b.id)
  );

  // Process accessibility groups before moving to candidates
  // with fewer accommodation requirements.
  for (const level of [2, 1, 0]) {
    // Within each group, attempt first-choice districts
    // before processing second and third choices.
    for (let preference = 0; preference < 3; preference++) {
      for (const candidate of orderedCandidates) {
        if (priority(candidate) !== level) continue;

        if (assignedCandidates.has(candidate.id)) continue;

        const district =
          candidate.districtPreferences[preference];

        // Only unassigned seats in the preferred district
        // satisfying all mandatory accommodations qualify.
        const compatibleSeats = availableSeats.filter(
          (seat) =>
            !assignedSeats.has(seat.id) &&
            seat.district === district &&
            (!candidate.requiresGroundFloor ||
              seat.groundFloor) &&
            (!candidate.requiresScribe ||
              seat.scribeSupported)
        );

        // Prefer the least specialized compatible seat.
        // This preserves additional accessible seats for
        // candidates who may need those facilities.
        compatibleSeats.sort(
          (a, b) =>
            Number(a.groundFloor) +
            Number(a.scribeSupported) -
            Number(b.groundFloor) -
            Number(b.scribeSupported)
        );

        const seat = compatibleSeats[0];

        // Allow later preference rounds to retry candidates
        // who cannot be accommodated in the current district.
        if (!seat) continue;

        allocations.push({
          applicationId: candidate.id,
          seatId: seat.id,
        });

        assignedCandidates.add(candidate.id);
        assignedSeats.add(seat.id);
      }
    }
  }

  // Explicitly return candidates who could not be allocated
  // rather than silently assigning incompatible seats.
  return {
    allocations,
    unallocated: orderedCandidates
      .filter((c) => !assignedCandidates.has(c.id))
      .map((c) => c.id),
  };
}