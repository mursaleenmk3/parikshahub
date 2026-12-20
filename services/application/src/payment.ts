import { z } from "zod";
import { prisma } from "./db";

// Accept only confirmed gateway charges with a valid
// transaction identifier and positive integer amount in paise.
export const paidChargeSchema = z.object({
  merchantReference: z.string(),
  transactionId: z.string().uuid(),
  amountPaise: z.number().int().positive(),
  status: z.literal("PAID"),
});

export type PaidCharge = z.infer<typeof paidChargeSchema>;

/**
 * Confirms payment and records candidate eligibility atomically.
 *
 * The payment update, eligibility update and outbox insertion
 * either commit together or roll back together.
 */
export async function confirmPayment(charge: PaidCharge) {
  return prisma.$transaction(async (tx) => {
    // Identify the existing payment using its stable
    // merchant reference, rather than creating a new payment.
    const payment = await tx.payment.findUniqueOrThrow({
      where: {
        merchantReference: charge.merchantReference,
      },
    });

    // Reject a gateway confirmation for an unexpected amount.
    if (payment.amountPaise !== charge.amountPaise) {
      throw new Error("Payment amount mismatch");
    }

    // Conditional update allows only an unpaid payment
    // to transition to PAID, including concurrent callbacks.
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

    // No updated rows means the payment was already confirmed.
    // Return the existing payment for an identical callback.
    if (updated.count === 0) {
      const existing = await tx.payment.findUniqueOrThrow({
        where: { id: payment.id },
      });

      // Repeated callbacks must reference the same gateway charge.
      // A different transaction ID indicates conflicting payment data.
      if (existing.gatewayTransactionId !== charge.transactionId) {
        throw new Error("Conflicting gateway transaction");
      }

      return existing;
    }

    // Mark the application eligible only after successfully
    // transitioning its payment to PAID.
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

    // Store the eligibility event in the same transaction.
    // This prevents a committed payment from losing its
    // corresponding eligibility event during a service crash.
    await tx.outboxEvent.create({
      data: {
        eventType: "ApplicationEligible",
        aggregateId: application.id,
        correlationId: application.id,

        // One logical eligibility event per application.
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

    // Return the final confirmed payment record.
    return tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });
  });
}