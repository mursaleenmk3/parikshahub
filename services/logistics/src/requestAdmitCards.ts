import "dotenv/config";
import { prisma } from "./db";

export async function requestAdmitCards(examId: string) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${examId}))
      `;

      const allocations = await tx.allocation.findMany({
        where: {
          application: { examId },
        },
      });

      if (allocations.length === 0) {
        return { cardsCreated: 0, jobsCreated: 0 };
      }

      const created = await tx.admitCard.createMany({
        data: allocations.map((allocation) => ({
          applicationId: allocation.applicationId,
          version: 1,
          status: "PENDING",
        })),
        skipDuplicates: true,
      });

      const cards = await tx.admitCard.findMany({
        where: {
          application: { examId },
          version: 1,
          status: "PENDING",
          revokedAt: null,
        },
      });

      const jobs = await tx.outboxEvent.createMany({
        data: cards.map((card) => ({
          eventType: "AdmitCardRequested",
          aggregateId: card.id,
          correlationId: card.applicationId,
          dedupeKey: `admit-card-${card.id}`,
          payload: {
            cardId: card.id,
          },
        })),
        skipDuplicates: true,
      });

      return {
        cardsCreated: created.count,
        jobsCreated: jobs.count,
      };
    },
    { maxWait: 10000, timeout: 60000 }
  );
}