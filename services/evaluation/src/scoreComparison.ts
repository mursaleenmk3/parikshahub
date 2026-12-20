import { prisma } from "./db";
import { z } from "zod";

const detailsSchema = z.array(
  z.object({
    questionNumber: z.number(),
    selectedAnswer: z.string().nullable(),
    correctOptions: z.array(z.string()),
    outcome: z.string(),
    quarterPoints: z.number(),
  })
);

export async function getScoreComparison(
  applicationId: string,
  revisionId: string,
  publicAt?: Date
) {
  const current = await prisma.resultEntry.findUniqueOrThrow({
    where: {
      revisionId_applicationId: {
        revisionId,
        applicationId,
      },
    },
    include: {
      score: true,
      revision: true,
    },
  });

  // Prevent access to unpublished results
  if (
    publicAt &&
    (
      current.revision.status !== "PUBLISHED" ||
      !current.revision.publishedAt ||
      current.revision.publishedAt > publicAt ||
      !current.revision.scheduledAt ||
      current.revision.scheduledAt > publicAt
    )
  ) {
    throw new Error("Result is not published");
  }

  // Fetch previous accessible revision
  const previous = await prisma.resultEntry.findFirst({
    where: {
      applicationId,

      revision: {
        examId: current.revision.examId,

        version: {
          lt: current.revision.version,
        },

        status: publicAt
          ? "PUBLISHED"
          : { in: ["READY", "PUBLISHED"] },

        publishedAt: publicAt
          ? { lte: publicAt }
          : undefined,

        scheduledAt: publicAt
          ? { lte: publicAt }
          : undefined,
      },
    },

    orderBy: {
      revision: { version: "desc" },
    },

    include: {
      score: true,
      revision: true,
    },
  });

  const currentDetails = detailsSchema.parse(
    current.score.details
  );

  const previousDetails = previous
    ? detailsSchema.parse(previous.score.details)
    : [];

  const oldByQuestion = new Map(
    previousDetails.map((detail) => [
      detail.questionNumber,
      detail,
    ])
  );

  const changedQuestions = currentDetails.flatMap(
    (detail) => {
      const old = oldByQuestion.get(detail.questionNumber);

      if (!old) return [];

      if (
        old.outcome === detail.outcome &&
        old.quarterPoints === detail.quarterPoints &&
        JSON.stringify(old.correctOptions) ===
          JSON.stringify(detail.correctOptions)
      ) {
        return [];
      }

      return [
        {
          questionNumber: detail.questionNumber,

          selectedAnswer: detail.selectedAnswer,

          oldCorrectOptions: old.correctOptions,

          newCorrectOptions: detail.correctOptions,

          previousOutcome: old.outcome,

          currentOutcome: detail.outcome,

          previousMarks: old.quarterPoints / 4,

          currentMarks: detail.quarterPoints / 4,

          difference:
            (detail.quarterPoints - old.quarterPoints) / 4,
        },
      ];
    }
  );

  return {
    previousRawMarks: previous
      ? previous.score.rawQuarterPoints / 4
      : null,

    currentRawMarks:
      current.score.rawQuarterPoints / 4,

    previousNormalized: previous
      ? previous.normalizedHundredths / 100
      : null,

    currentNormalized:
      current.normalizedHundredths / 100,

    meritRank: current.meritRank,

    revisionReason: current.revision.reason,

    changedQuestions,
  };
}