import { z } from "zod";

import { prisma } from "./db";
import { calculateScore } from "./scoring";
import { normalizeAndRank } from "./normalization";

const keyVersionsSchema = z.record(
  z.string(),
  z.object({
    keyId: z.string(),
    version: z.number().int(),
  })
);

export async function processResultRevision(
  revisionId: string
) {
  return prisma.$transaction(
    async (tx) => {
      const initial = await tx.resultRevision.findUniqueOrThrow({
        where: { id: revisionId },
      });

      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${initial.examId}))
      `;

      const revision = await tx.resultRevision.findUniqueOrThrow({
        where: { id: revisionId },
      });

      if (revision.status !== "DRAFT") {
        return { alreadyCompleted: true };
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

      const keyVersions = keyVersionsSchema.parse(
        revision.keyVersions
      );

      const sheets = await tx.answerSheet.findMany({
        where: { examId: revision.examId },
        include: { candidate: true },
      });

      if (sheets.length === 0) {
        throw new Error("No sheets to score");
      }

      const candidates = [];

      for (const sheet of sheets) {
        const selectedKey =
          keyVersions[String(sheet.shiftNumber)];

        if (!selectedKey) {
          throw new Error("Missing shift key");
        }

        const key = await tx.answerKey.findUniqueOrThrow({
          where: { id: selectedKey.keyId },
        });

        if (
          key.examId !== revision.examId ||
          key.shiftNumber !== sheet.shiftNumber ||
          key.version !== selectedKey.version
        ) {
          throw new Error("Answer key mismatch");
        }

        const calculated = calculateScore(
          sheet.answers,
          key.questions
        );

        const score = await tx.score.upsert({
          where: {
            sheetId_keyId: {
              sheetId: sheet.id,
              keyId: key.id,
            },
          },
          create: {
            sheetId: sheet.id,
            keyId: key.id,
            ...calculated,
          },
          update: {},
        });

        candidates.push({
          applicationId: sheet.applicationId,
          scoreId: score.id,
          shiftNumber: sheet.shiftNumber,
          rawQuarterPoints: score.rawQuarterPoints,
          wrongCount: score.wrongCount,
          dateOfBirth: sheet.candidate.dateOfBirth,
        });
      }

      const normalized = normalizeAndRank(candidates);

      await tx.resultEntry.createMany({
        data: normalized.entries.map((entry) => ({
          revisionId,
          ...entry,
        })),
      });

      await tx.resultRevision.update({
        where: { id: revisionId },
        data: {
          status: "READY",
          statistics: normalized.statistics,
        },
      });

      return {
        revisionId,
        scored: candidates.length,
        status: "READY",
      };
    },
    { maxWait: 10000, timeout: 60000 }
  );
}