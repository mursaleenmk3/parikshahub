import "dotenv/config";
import { prisma } from "./db";

async function main() {
  const examId = "EXAM-2026";

  const run = await prisma.$transaction(async (tx) => {
    const allocationRun = await tx.allocationRun.create({
      data: {
        examId,
        status: "PENDING",
      },
    });

    await tx.outboxEvent.create({
      data: {
        eventType: "AllocationRequested",
        aggregateId: allocationRun.id,
        correlationId: allocationRun.id,
        dedupeKey: `allocation-${allocationRun.id}`,
        payload: {
          runId: allocationRun.id,
          examId,
        },
      },
    });

    return allocationRun;
  });

  console.log("Allocation job created:", run.id);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());