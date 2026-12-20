import { z } from "zod";

import { prisma } from "./db";
import { calculateScore } from "./scoring";
import { normalizeAndRank } from "./normalization";

// Each result revision references a specific answer-key
// identifier and version for every included examination shift.
const keyVersionsSchema = z.record(
  z.string(),
  z.object({
    keyId: z.string(),
    version: z.number().int(),
  })
);

/**
 * Processes a result revision using its selected answer keys.
 *
 * Scores, normalized marks, merit ranks and revision status
 * are committed atomically. Previously created score records
 * and published result revisions remain preserved.
 */
export async function processResultRevision(
  revisionId: string
) {
  return prisma.$transaction(
    async (tx) => {
      const initial = await tx.resultRevision.findUniqueOrThrow({
        where: { id: revisionId },
      });

      // Serialize examination-level operations using a
      // transaction-scoped PostgreSQL advisory lock.
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${initial.examId}))
      `;

      // Reload the revision after acquiring the lock because
      // another worker may have completed it while waiting.
      const revision = await tx.resultRevision.findUniqueOrThrow({
        where: { id: revisionId },
      });

      // Repeated delivery of an already-processed revision
      // does not create another set of result entries.
      if (revision.status !== "DRAFT") {
        return { alreadyCompleted: true };
      }

      // Prevent scoring while known scan batches remain incomplete.
      const pendingBatches = await tx.scanBatch.count({
        where: {
          examId: revision.examId,
          status: { not: "COMPLETED" },
        },
      });

      if (pendingBatches > 0) {
        throw new Error("Incomplete scan batches");
      }

      // Use the answer-key versions stored in this revision,
      // not whichever keys happen to be latest during execution.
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

        // Ensure the selected key belongs to the correct
        // examination, shift and recorded version.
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

        // Each sheet and answer-key combination owns a score record.
        // Reuse existing records without overwriting historical marks.
        // A revised key creates a separate score record.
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

      // Normalization depends on the overall score distribution.
      // A change in one shift may affect normalized marks
      // and merit ranks across other shifts as well.
      const normalized = normalizeAndRank(candidates);

      // Store revision-specific results while retaining
      // entries belonging to previous result revisions.
      await tx.resultEntry.createMany({
        data: normalized.entries.map((entry) => ({
          revisionId,
          ...entry,
        })),
      });

      // READY means scoring has completed successfully.
      // Publication is a separate validated and scheduled operation.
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

    // Scoring receives a separate acquisition deadline
    // and a larger execution budget for batch processing.
    { maxWait: 10000, timeout: 60000 }
  );
}