import { z } from "zod";
import { GetObjectCommand } from "@aws-sdk/client-s3";

import { prisma } from "./db";
import { s3, bucket } from "./storage";
import { sha256 } from "./batchUpload";

const sheetSchema = z.object({
  sourceSheetId: z.string().min(1),
  applicationId: z.string().min(1),

  answers: z.array(
    z.enum(["A", "B", "C", "D"]).nullable()
  ).length(150),
});

export async function processScanBatch(batchId: string) {
  const batch = await prisma.scanBatch.findUniqueOrThrow({
    where: { id: batchId },
    include: {
      chunks: {
        orderBy: { chunkNumber: "asc" },
      },
    },
  });

  if (batch.status === "COMPLETED") {
    return { alreadyCompleted: true };
  }

  if (
    batch.status !== "QUEUED" &&
    batch.status !== "PROCESSING"
  ) {
    throw new Error("Batch is not ready");
  }

  if (batch.chunks.length !== batch.expectedChunks) {
    throw new Error("Missing chunks");
  }

  const totalBytes = batch.chunks.reduce(
    (total, chunk) => total + chunk.sizeBytes,
    0
  );

  if (totalBytes > 10 * 1024 * 1024) {
    throw new Error("Batch exceeds local processing limit");
  }

  await prisma.scanBatch.updateMany({
    where: {
      id: batchId,
      status: "QUEUED",
    },
    data: { status: "PROCESSING" },
  });

  const buffers: Buffer[] = [];

  // Reassemble uploaded chunks
  for (const chunk of batch.chunks) {
    const response = await s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: chunk.objectKey,
      })
    );

    if (!response.Body) {
      throw new Error("Chunk missing in object storage");
    }

    const content = Buffer.from(
      await response.Body.transformToByteArray()
    );

    if (sha256(content) !== chunk.checksum) {
      throw new Error("Stored chunk checksum mismatch");
    }

    buffers.push(content);
  }

  const content = Buffer.concat(buffers);

  // Verify complete batch integrity
  if (sha256(content) !== batch.checksum) {
    throw new Error("Complete batch checksum mismatch");
  }

  const sheets = z.array(sheetSchema).min(1).parse(
    JSON.parse(content.toString("utf8"))
  );

  const applicationIds = sheets.map(
    (sheet) => sheet.applicationId
  );

  if (new Set(applicationIds).size !== sheets.length) {
    throw new Error("Duplicate candidate in batch");
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${batchId}))
      `;

      const current = await tx.scanBatch.findUniqueOrThrow({
        where: { id: batchId },
      });

      if (current.status === "COMPLETED") {
        return { alreadyCompleted: true };
      }

      // Validate allocated candidates and shift
      const candidates = await tx.evaluationCandidate.findMany({
        where: {
          applicationId: { in: applicationIds },
          examId: batch.examId,
          shiftNumber: batch.shiftNumber,
        },
      });

      if (candidates.length !== sheets.length) {
        throw new Error("Unknown candidate or incorrect shift");
      }

      const rows = sheets.map((sheet) => ({
        applicationId: sheet.applicationId,
        sourceSheetId: sheet.sourceSheetId,
        answers: sheet.answers,
        examId: batch.examId,
        shiftNumber: batch.shiftNumber,
        batchId,
        contentHash: sha256(JSON.stringify(sheet)),
      }));

      const inserted = await tx.answerSheet.createMany({
        data: rows,
        skipDuplicates: true,
      });

      // Ensure duplicates have identical content
      const saved = await tx.answerSheet.findMany({
        where: {
          applicationId: { in: applicationIds },
        },
      });

      for (const row of rows) {
        const existing = saved.find(
          (sheet) => sheet.applicationId === row.applicationId
        );

        if (
          !existing ||
          existing.contentHash !== row.contentHash ||
          existing.sourceSheetId !== row.sourceSheetId
        ) {
          throw new Error("Conflicting answer sheet");
        }
      }

      await tx.scanBatch.update({
        where: { id: batchId },
        data: {
          status: "COMPLETED",
          completedAt: new Date(),
        },
      });

      return {
        sheetsCreated: inserted.count,
        sheetsProcessed: sheets.length,
      };
    },
    { maxWait: 10000, timeout: 60000 }
  );
}