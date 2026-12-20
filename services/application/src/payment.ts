import { z } from "zod";
import { prisma } from "./db";

export const paidChargeSchema = z.object({
  merchantReference: z.string(),
  transactionId: z.string().uuid(),
  amountPaise: z.number().int().positive(),
  status: z.literal("PAID"),
});

export type PaidCharge = z.infer<typeof paidChargeSchema>;

export async function confirmPayment(charge: PaidCharge) {
  return prisma.$transaction(async (tx) => {
    const payment = await tx.payment.findUniqueOrThrow({
      where: {
        merchantReference: charge.merchantReference,
      },
    });

    if (payment.amountPaise !== charge.amountPaise) {
      throw new Error("Payment amount mismatch");
    }

    const updated = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: { not: "PAID" },
      },
      data: {
        status: "PAID",
        gatewayTransactionId: charge.transactionId,
      },
    });

    if (updated.count === 0) {
      const existing = await tx.payment.findUniqueOrThrow({
        where: { id: payment.id },
      });

      if (existing.gatewayTransactionId !== charge.transactionId) {
        throw new Error("Conflicting gateway transaction");
      }

      return existing;
    }

    const application = await tx.application.update({
      where: { id: payment.applicationId },
      data: { eligibleAt: new Date() },
      include: {
        candidate: {
          select: {
            name: true,
            dateOfBirth: true,
            photoKey: true,
          },
        },
      },
    });

    await tx.outboxEvent.create({
      data: {
        eventType: "ApplicationEligible",
        aggregateId: application.id,
        correlationId: application.id,
        dedupeKey: `eligible-${application.id}`,
        payload: {
          applicationId: application.id,
          candidateId: application.candidateId,
          examId: application.examId,
          districtPreferences: application.districtPreferences,
          requiresGroundFloor: application.requiresGroundFloor,
          requiresScribe: application.requiresScribe,
          submittedAt: application.submittedAt.toISOString(),
          candidateName: application.candidate.name,
          dateOfBirth: application.candidate.dateOfBirth.toISOString(),
          photoKey: application.candidate.photoKey,
        },
      },
    });

    return tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });
  });
}