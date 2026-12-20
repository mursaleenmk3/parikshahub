import { prisma } from "./db";
import { generateAdmitCardPDF } from "./admitCardPdf";
import { uploadPDF } from "./storage";

/**
 * Generates and stores an admit card for an existing allocation.
 *
 * Stable object keys and conditional database updates allow
 * interrupted generation jobs to be retried safely.
 */
export async function generateAdmitCard(cardId: string) {
  // Retrieve the candidate's existing allocation and examination
  // centre details required to construct the admit card.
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

  // Revoked cards must not be regenerated.
  if (card.revokedAt) {
    return { skipped: "Card revoked" };
  }

  // A repeated job should not generate an already-ready card.
  if (card.status === "READY") {
    return { alreadyGenerated: true };
  }

  const allocation = card.application.allocation;

  // Admit cards require a valid seat assignment.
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

  // The object key is deterministic for an application and
  // card version. Retrying an interrupted upload writes to
  // the same key rather than creating another PDF identifier.
  const objectKey =
    `admit-cards/${card.applicationId}/v${card.version}.pdf`;

  // Upload the PDF before marking the card ready.
  // This prevents publishing a ready record before storage
  // has confirmed the upload.
  await uploadPDF(objectKey, pdf);

  // Controlled delay for the worker crash test.
  // Simulates interruption between object storage upload
  // and the database status update.
  if (process.env.ENABLE_FAULT_INJECTION === "true") {
    const delay = Number(
      process.env.ADMIT_CARD_DELAY_MS ?? 0
    );

    if (Number.isFinite(delay) && delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  // Use a conditional update to avoid replacing an existing
  // ready state or marking a revoked card as ready.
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