import { prisma } from "./db";

export async function requestResultRevision(
  examId: string,
  reason: string
) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${examId}))
      `;

      const pendingBatches = await tx.scanBatch.count({
        where: {
          examId,
          status: { not: "COMPLETED" },
        },
      });

      if (pendingBatches > 0) {
        throw new Error("Some batches are incomplete");
      }

      const shifts = await tx.answerSheet.findMany({
        where: { examId },
        distinct: ["shiftNumber"],
        select: { shiftNumber: true },
      });

      if (shifts.length === 0) {
        throw new Error("No answer sheets found");
      }

      const keyVersions: Record<
        string,
        { keyId: string; version: number }
      > = {};

      for (const shift of shifts) {
        const key = await tx.answerKey.findFirst({
          where: {
            examId,
            shiftNumber: shift.shiftNumber,
          },
          orderBy: { version: "desc" },
        });

        if (!key) {
          throw new Error(
            `Missing answer key for shift ${shift.shiftNumber}`
          );
        }

        keyVersions[String(shift.shiftNumber)] = {
          keyId: key.id,
          version: key.version,
        };
      }

      const latest = await tx.resultRevision.findFirst({
        where: { examId },
        orderBy: { version: "desc" },
      });

      const revision = await tx.resultRevision.create({
        data: {
          examId,
          version: (latest?.version ?? 0) + 1,
          status: "DRAFT",
          keyVersions,
          statistics: {},
          reason,
        },
      });

      await tx.outboxEvent.create({
        data: {
          eventType: "ResultRevisionRequested",
          aggregateId: revision.id,
          correlationId: revision.id,
          dedupeKey: `result-revision-${revision.id}`,
          payload: {
            revisionId: revision.id,
          },
        },
      });

      return revision;
    },
    { maxWait: 10000, timeout: 60000 }
  );
}