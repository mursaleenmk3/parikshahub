import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { prisma } from "../services/logistics/src/db";
import { runAllocation } from "../services/logistics/src/runAllocation";

const SEQUENCES = 20;
const ACTIONS = 8;
const CAPACITY = 8;

const SEED = 20261220;
let state = SEED;

// Seeded random number generator
function random(max: number) {
  state = (
    Math.imul(state, 1664525) + 1013904223
  ) >>> 0;

 return Math.floor((state / 2 ** 32) * max);
}

async function testSequence(sequence: number) {
  const examId = `RANDOM-${randomUUID()}`;

  await prisma.centre.create({
    data: {
      id: examId,
      name: "Random Test Centre",
      district: "Test District",
    },
  });

  await prisma.centreShift.create({
    data: {
      id: examId,
      centreId: examId,
      examId,
      shiftNumber: 1,
      startsAt: new Date(),
    },
  });

  const seatIds = Array.from(
    { length: CAPACITY },
    (_, i) => `${examId}-SEAT-${i + 1}`
  );

  await prisma.seat.createMany({
    data: seatIds.map((id, i) => ({
      id,
      centreShiftId: examId,
      seatNumber: i + 1,
    })),
  });

  let candidateCount = 0;
  const previous = new Map<string, string>();

  async function addCandidates(count: number) {
    for (let i = 0; i < count; i++) {
      candidateCount++;

      await prisma.eligibleApplication.create({
        data: {
          id: `${examId}-APP-${candidateCount}`,
          candidateId: randomUUID(),
          candidateName: `Test Candidate ${candidateCount}`,
          examId,
          dateOfBirth: new Date("2000-01-01"),
          districtPreferences: [
            "Test District",
            "District B",
            "District C",
          ],
          requiresGroundFloor: false,
          requiresScribe: false,
          submittedAt: new Date(),
        },
      });
    }
  }

  async function verify(allocated: boolean) {
    const rows = await prisma.allocation.findMany({
      where: { application: { examId } },
    });

    assert.ok(
      rows.length <= CAPACITY,
      "Centre capacity exceeded"
    );

    assert.equal(
      new Set(rows.map((row) => row.seatId)).size,
      rows.length,
      "Duplicate seat allocation"
    );

    assert.equal(
      new Set(rows.map((row) => row.applicationId)).size,
      rows.length,
      "Candidate received multiple seats"
    );

    for (const row of rows) {
      assert.ok(seatIds.includes(row.seatId));
    }

    const current = new Map(
      rows.map((row) => [
        row.applicationId,
        row.seatId,
      ])
    );

    for (const [applicationId, seatId] of previous) {
      assert.equal(
        current.get(applicationId),
        seatId,
        "Existing allocation changed"
      );
    }

    if (allocated) {
      assert.equal(
        rows.length,
        Math.min(candidateCount, CAPACITY),
        "Unexpected unallocated candidates"
      );
    }

    for (const [applicationId, seatId] of current) {
      previous.set(applicationId, seatId);
    }
  }

  await addCandidates(2);

  for (let action = 0; action < ACTIONS; action++) {
    switch (random(4)) {
      case 0:
        await addCandidates(random(3) + 1);
        await verify(false);
        break;

      case 1:
        await runAllocation(examId);
        await verify(true);
        break;

      case 2:
        await Promise.all([
          runAllocation(examId),
          runAllocation(examId),
        ]);

        await verify(true);
        break;

      case 3:
        await runAllocation(examId);
        await runAllocation(examId);
        await verify(true);
        break;
    }
  }

  // Final allocation and repeatability check
  await runAllocation(examId);
  await verify(true);

  await runAllocation(examId);
  await verify(true);

  console.log(`PASS: Sequence ${sequence}`);
}

async function main() {
  console.log("Random seed:", SEED);

  for (let i = 1; i <= SEQUENCES; i++) {
    await testSequence(i);
  }

  console.log(
    `PASS: ${SEQUENCES} randomized sequences`
  );

  console.log(
    `PASS: ${SEQUENCES * ACTIONS} randomized actions`
  );

  console.log("Invariants preserved");
}

main()
  .catch((error) => {
    console.error("INVARIANT TEST FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());