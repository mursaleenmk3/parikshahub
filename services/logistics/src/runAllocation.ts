import { prisma } from "./db";
import { planAllocation } from "./allocation";

export async function runAllocation(
  examId: string,
  runId?: string
) {
  return prisma.$transaction(
    async (tx) => {
      // Prevent simultaneous allocation runs for the same exam
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${examId}))
      `;

      // Prevent duplicate job execution
      if (runId) {
        const run = await tx.allocationRun.findUniqueOrThrow({
          where: { id: runId },
        });

        if (run.examId !== examId) {
          throw new Error("Exam mismatch");
        }

        if (run.status === "COMPLETED") {
          return { alreadyCompleted: true };
        }
      }

      // Fetch unallocated eligible candidates
      const candidates = await tx.eligibleApplication.findMany({
        where: {
          examId,
          allocation: { is: null },
        },
      });

      // Fetch available seats
      const seats = await tx.seat.findMany({
        where: {
          allocation: { is: null },
          centreShift: {
            examId,
            centre: { active: true },
          },
        },
        include: {
          centreShift: {
            include: {
              centre: true,
            },
          },
        },
      });

      // Execute deterministic allocation algorithm
      const result = planAllocation(
        candidates,
        seats.map((seat) => ({
          id: seat.id,
          district: seat.centreShift.centre.district,
          groundFloor: seat.groundFloor,
          scribeSupported: seat.scribeSupported,
        }))
      );

      // Save allocations
      if (result.allocations.length > 0) {
        await tx.allocation.createMany({
          data: result.allocations,
        });
      }
      const allocatedCandidates = await tx.allocation.findMany({
  where: {
    application: { examId },
  },
  include: {
    application: true,
    seat: {
      include: {
        centreShift: true,
      },
    },
  },
});

if (allocatedCandidates.length > 0) {
  await tx.outboxEvent.createMany({
    data: allocatedCandidates.map((allocation) => ({
      eventType: "CandidateAllocated",
      aggregateId: allocation.applicationId,
      correlationId: allocation.applicationId,

      dedupeKey: `candidate-allocated-${allocation.applicationId}`,

      payload: {
        applicationId: allocation.applicationId,
        candidateId: allocation.application.candidateId,
        examId: allocation.application.examId,
        candidateName: allocation.application.candidateName,
        dateOfBirth:
          allocation.application.dateOfBirth.toISOString(),

        shiftNumber: allocation.seat.centreShift.shiftNumber,
      },
    })),
    skipDuplicates: true,
  });
}

      // Mark allocation job as completed
      if (runId) {
        await tx.allocationRun.update({
          where: { id: runId },
          data: {
            status: "COMPLETED",
            completedAt: new Date(),
            error: null,
          },
        });
      }

      return {
        allocated: result.allocations.length,
        unallocated: result.unallocated.length,
      };
    },
    {
      maxWait: 10000,
      timeout: 60000,
    }
  );
}