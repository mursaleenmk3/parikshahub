import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { prisma } from "../services/logistics/src/db";
import { planAllocation } from "../services/logistics/src/allocation";
import { runAllocation } from "../services/logistics/src/runAllocation";

const examId = `TEST-${randomUUID()}`;

async function main() {
  // Create 5 test candidates
  const candidates = [
    { name: "A", floor: true, scribe: true, time: 5, prefs: ["A", "B", "C"] },
    { name: "B", floor: false, scribe: false, time: 1, prefs: ["A", "B", "C"] },
    { name: "C", floor: false, scribe: false, time: 2, prefs: ["A", "B", "C"] },
    { name: "D", floor: false, scribe: false, time: 3, prefs: ["B", "A", "C"] },
    { name: "E", floor: false, scribe: true, time: 4, prefs: ["A", "B", "C"] },
  ].map((c) => ({
    id: `${examId}-${c.name}`,
    candidateId: randomUUID(),
    examId,
    candidateName: `Test Candidate ${c.name}`,
    dateOfBirth: new Date("2000-01-01"),
    submittedAt: new Date(1700000000000 + c.time * 1000),
    districtPreferences: c.prefs,
    requiresGroundFloor: c.floor,
    requiresScribe: c.scribe,
  }));

  // Only 3 seats available
  const seats = [
    {
      id: `${examId}-S1`,
      district: "A",
      groundFloor: true,
      scribeSupported: true,
    },
    {
      id: `${examId}-S2`,
      district: "A",
      groundFloor: false,
      scribeSupported: false,
    },
    {
      id: `${examId}-S3`,
      district: "B",
      groundFloor: false,
      scribeSupported: false,
    },
  ];

  // TEST 1: Deterministic allocation
  const first = planAllocation(candidates, seats);

  const second = planAllocation(
    [...candidates].reverse(),
    [...seats].reverse()
  );

  assert.deepEqual(first, second);

  console.log("PASS: Deterministic allocation");

  // Save test candidates
  await prisma.eligibleApplication.createMany({
    data: candidates,
  });

  // Create test centres and shifts
  for (const district of ["A", "B"]) {
    await prisma.centre.create({
      data: {
        id: `${examId}-${district}`,
        name: `Test Centre ${district}`,
        district,
      },
    });

    await prisma.centreShift.create({
      data: {
        id: `${examId}-SHIFT-${district}`,
        centreId: `${examId}-${district}`,
        examId,
        shiftNumber: 1,
        startsAt: new Date(),
      },
    });
  }

  // Save available seats
  await prisma.seat.createMany({
    data: seats.map((s, index) => ({
      id: s.id,
      centreShiftId: `${examId}-SHIFT-${s.district}`,
      seatNumber: index + 1,
      groundFloor: s.groundFloor,
      scribeSupported: s.scribeSupported,
    })),
  });

  // TEST 2: Concurrent allocation attempts
  await Promise.all([
    runAllocation(examId),
    runAllocation(examId),
  ]);

  const allocations = await prisma.allocation.findMany({
    where: {
      application: { examId },
    },
  });

  assert.equal(allocations.length, 3);

  assert.equal(
    new Set(allocations.map((a) => a.seatId)).size,
    3
  );

  assert.equal(
    new Set(allocations.map((a) => a.applicationId)).size,
    3
  );

  console.log("PASS: No over-allocation or duplicate seats");

  const actual = new Map(
    allocations.map((a) => [a.applicationId, a.seatId])
  );

  // TEST 3: Accessibility
  assert.equal(actual.get(`${examId}-A`), `${examId}-S1`);

  console.log("PASS: Accessibility requirements");

  // TEST 4: District preference and application time
  assert.equal(actual.get(`${examId}-B`), `${examId}-S2`);
  assert.equal(actual.get(`${examId}-D`), `${examId}-S3`);

  console.log("PASS: District preference and application time");

  // TEST 5: Insufficient seats
  assert.equal(actual.has(`${examId}-C`), false);
  assert.equal(actual.has(`${examId}-E`), false);

  console.log("PASS: Unavailable seats handled");

  console.log("SCENARIO 02 PASSED");
}

main()
  .catch((error) => {
    console.error("SCENARIO 02 FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());