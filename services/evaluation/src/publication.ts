import { z } from "zod";

import { prisma } from "./db";
import { Prisma } from "../generated/prisma";
import { now } from "./clock";

const keyVersionsSchema = z.record(
  z.string(),
  z.object({
    keyId: z.string(),
    version: z.number().int(),
  })
);

async function validatePublication(
  tx: Prisma.TransactionClient,
  revisionId: string
) {
  const revision = await tx.resultRevision.findUniqueOrThrow({
    where: { id: revisionId },
  });

  if (revision.status !== "READY") {
    throw new Error("Result is not ready");
  }

  const keyVersions = keyVersionsSchema.parse(
    revision.keyVersions
  );

  for (const [shift, selected] of Object.entries(keyVersions)) {
    const latest = await tx.answerKey.findFirst({
      where: {
        examId: revision.examId,
        shiftNumber: Number(shift),
      },
      orderBy: { version: "desc" },
    });

    if (
      !latest ||
      !latest.isFinal ||
      latest.id !== selected.keyId
    ) {
      throw new Error("Latest final answer key required");
    }
  }

  const pendingBatches = await tx.scanBatch.count({
    where: {
      examId: revision.examId,
      status: { not: "COMPLETED" },
    },
  });

  if (pendingBatches > 0) {
    throw new Error("Incomplete scan batches");
  }

  const sheets = await tx.answerSheet.count({
    where: {
      examId: revision.examId,
    },
  });

  const results = await tx.resultEntry.count({
    where: {
      revisionId,
    },
  });

  if (sheets === 0 || sheets !== results) {
    throw new Error("Some answer sheets are not scored");
  }

  return revision;
}

// Schedule publication
export async function schedulePublication(
  revisionId: string,
  scheduledAt: Date
) {
  return prisma.$transaction(async (tx) => {
    const initial = await tx.resultRevision.findUniqueOrThrow({
      where: { id: revisionId },
    });

    await tx.$queryRaw`
      SELECT 1 AS locked
      FROM pg_advisory_xact_lock(hashtext(${initial.examId}))
    `;

    await validatePublication(tx, revisionId);

    return tx.resultRevision.update({
      where: { id: revisionId },
      data: { scheduledAt },
    });
  });
}

// Publish results whose release time has arrived
export async function publishDueResults() {
  const due = await prisma.resultRevision.findMany({
    where: {
      status: "READY",
      scheduledAt: { lte: now() },
    },
  });

  for (const revision of due) {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT 1 AS locked
          FROM pg_advisory_xact_lock(hashtext(${revision.examId}))
        `;

        const current = await tx.resultRevision.findUniqueOrThrow({
          where: { id: revision.id },
        });

        if (
          current.status !== "READY" ||
          !current.scheduledAt ||
          current.scheduledAt > now()
        ) {
          return;
        }

        await validatePublication(tx, current.id);

        await tx.resultRevision.update({
          where: { id: current.id },
          data: {
            status: "PUBLISHED",
            publishedAt: now(),
          },
        });
      });
    } catch (error) {
      console.error("Result publication blocked:", error);
    }
  }
}