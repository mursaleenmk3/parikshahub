import { z } from "zod";
import { prisma } from "./db";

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

export async function consumeCandidateAllocated(
  input: unknown
) {
  const event = candidateAllocatedSchema.parse(input);

  return prisma.$transaction(async (tx) => {
    const processed = await tx.processedEvent.createMany({
      data: [{
        eventId: event.eventId,
      }],
      skipDuplicates: true,
    });

    if (processed.count === 0) {
      return { duplicate: true };
    }

    const data = event.payload;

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
  }, { maxWait: 10000 });
}
