import { z } from "zod";
import { prisma } from "./db";

// Validate the supported event type, contract version
// and candidate snapshot before accessing the database.
export const candidateAllocatedSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.literal("CandidateAllocated"),
  version: z.literal(1),

  payload: z.object({
    applicationId: z.string(),
    candidateId: z.string(),
    examId: z.string(),
    candidateName: z.string(),
    dateOfBirth: z.string().datetime(),
    shiftNumber: z.number().int().min(1).max(3),
  }),
});

/**
 * Imports an allocated candidate into the Evaluation database.
 *
 * The processed-event marker and candidate snapshot are
 * committed atomically to support safe message redelivery.
 */
export async function consumeCandidateAllocated(
  input: unknown
) {
  const event = candidateAllocatedSchema.parse(input);

  return prisma.$transaction(async (tx) => {
    // Record the event identifier using a unique constraint.
    // Duplicate deliveries do not create additional markers.
    const processed = await tx.processedEvent.createMany({
      data: [{
        eventId: event.eventId,
      }],
      skipDuplicates: true,
    });

    // An existing event marker indicates this event was
    // already processed successfully.
    if (processed.count === 0) {
      return { duplicate: true };
    }

    const data = event.payload;

    // Import the candidate into the local service database
    // without directly querying the Logistics database.
    // Preserve an existing snapshot rather than overwriting it.
    const candidate = await tx.evaluationCandidate.upsert({
      where: {
        applicationId: data.applicationId,
      },
      create: {
        ...data,
        dateOfBirth: new Date(data.dateOfBirth),
      },
      update: {},
    });

    // Reject conflicting candidate identity, examination
    // or shift information. Throwing an error rolls back
    // both the candidate operation and processed-event marker.
    if (
      candidate.candidateId !== data.candidateId ||
      candidate.examId !== data.examId ||
      candidate.shiftNumber !== data.shiftNumber
    ) {
      throw new Error("Conflicting candidate snapshot");
    }

    return {
      applicationId: data.applicationId,
      imported: true,
    };

    // Allow delayed database connection acquisition during
    // connection renewal without changing the execution timeout.
  }, { maxWait: 10000 });
}