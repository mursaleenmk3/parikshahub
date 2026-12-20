import { prisma } from "./db";
import { generateAdmitCardPDF } from "./admitCardPdf";
import { uploadPDF } from "./storage";

export async function generateAdmitCard(cardId: string) {
  const card = await prisma.admitCard.findUniqueOrThrow({
    where: { id: cardId },
    include: {
      application: {
        include: {
          allocation: {
            include: {
              seat: {
                include: {
                  centreShift: {
                    include: {
                      centre: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  if (card.revokedAt) {
    return { skipped: "Card revoked" };
  }

  if (card.status === "READY") {
    return { alreadyGenerated: true };
  }

  const allocation = card.application.allocation;

  if (!allocation) {
    throw new Error("Seat not allocated");
  }

  const seat = allocation.seat;
  const shift = seat.centreShift;

  const pdf = await generateAdmitCardPDF({
    candidateName: card.application.candidateName,
    applicationId: card.applicationId,
    examId: card.application.examId,
    centreName: shift.centre.name,
    district: shift.centre.district,
    shiftNumber: shift.shiftNumber,
    startsAt: shift.startsAt,
    seatNumber: seat.seatNumber,
    version: card.version,
    qrToken: card.qrToken,
  });

  const objectKey =
    `admit-cards/${card.applicationId}/v${card.version}.pdf`;

  await uploadPDF(objectKey, pdf);

  // Controlled delay for the worker crash test
  if (process.env.ENABLE_FAULT_INJECTION === "true") {
    const delay = Number(
      process.env.ADMIT_CARD_DELAY_MS ?? 0
    );

    if (Number.isFinite(delay) && delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  await prisma.admitCard.updateMany({
    where: {
      id: card.id,
      status: { not: "READY" },
      revokedAt: null,
    },
    data: {
      status: "READY",
      objectKey,
      readyAt: new Date(),
    },
  });

  return { cardId, objectKey };
}