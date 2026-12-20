import { prisma } from "./db";
import { questionsSchema } from "./scoring";

export async function createAnswerKey(
  examId: string,
  shiftNumber: number,
  questionData: unknown,
  isFinal: boolean,
  reason?: string
) {
  const questions = questionsSchema.parse(questionData);

  if (![1, 2, 3].includes(shiftNumber)) {
    throw new Error("Invalid shift number");
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${examId}))
      `;

      const latest = await tx.answerKey.findFirst({
        where: { examId, shiftNumber },
        orderBy: { version: "desc" },
      });

      return tx.answerKey.create({
        data: {
          examId,
          shiftNumber,
          version: (latest?.version ?? 0) + 1,
          questions,
          isFinal,
          reason,
        },
      });
    },
    { maxWait: 10000, timeout: 60000 }
  );
}