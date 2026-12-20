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

export function planAllocation(
  candidates: Candidate[],
  seats: Seat[]
) {
  const availableSeats = [...seats].sort(
    (a, b) => a.id.localeCompare(b.id)
  );

  const allocations: {
    applicationId: string;
    seatId: string;
  }[] = [];

  const assignedCandidates = new Set<string>();
  const assignedSeats = new Set<string>();

  const priority = (candidate: Candidate) =>
    Number(candidate.requiresGroundFloor) +
    Number(candidate.requiresScribe);

  const orderedCandidates = [...candidates].sort(
    (a, b) =>
      a.submittedAt.getTime() -
        b.submittedAt.getTime() ||
      a.id.localeCompare(b.id)
  );

  for (const level of [2, 1, 0]) {
    for (let preference = 0; preference < 3; preference++) {
      for (const candidate of orderedCandidates) {
        if (priority(candidate) !== level) continue;

        if (assignedCandidates.has(candidate.id)) continue;

        const district =
          candidate.districtPreferences[preference];

        const compatibleSeats = availableSeats.filter(
          (seat) =>
            !assignedSeats.has(seat.id) &&
            seat.district === district &&
            (!candidate.requiresGroundFloor ||
              seat.groundFloor) &&
            (!candidate.requiresScribe ||
              seat.scribeSupported)
        );

        compatibleSeats.sort(
          (a, b) =>
            Number(a.groundFloor) +
            Number(a.scribeSupported) -
            Number(b.groundFloor) -
            Number(b.scribeSupported)
        );

        const seat = compatibleSeats[0];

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

  return {
    allocations,
    unallocated: orderedCandidates
      .filter((c) => !assignedCandidates.has(c.id))
      .map((c) => c.id),
  };
}