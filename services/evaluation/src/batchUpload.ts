import { createHash } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { z } from "zod";

import { prisma } from "./db";
import { s3, bucket } from "./storage";

export const batchSchema = z.object({
  examId: z.string().min(1),
  hubId: z.string().min(1),
  shiftNumber: z.number().int().min(1).max(3),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  expectedChunks: z.number().int().min(1).max(10000),
});

export function sha256(content: Buffer | string) {
  return createHash("sha256").update(content).digest("hex");
}

// 1. Initialize or recover an existing batch
export async function initializeBatch(input: unknown) {
  const data = batchSchema.parse(input);

  await prisma.scanBatch.createMany({
    data: [data],
    skipDuplicates: true,
  });

  const batch = await prisma.scanBatch.findUniqueOrThrow({
    where: {
      examId_checksum: {
        examId: data.examId,
        checksum: data.checksum,
      },
    },
  });

  if (batch.shiftNumber !== data.shiftNumber) {
    throw new Error("Batch shift mismatch");
  }

  if (
    batch.status === "UPLOADING" &&
    batch.expectedChunks !== data.expectedChunks
  ) {
    throw new Error("Chunk count mismatch");
  }

  return batch;
}

// 2. Upload an individual chunk
export async function uploadChunk(
  batchId: string,
  chunkNumber: number,
  content: Buffer,
  checksum: string
) {
  if (
    !Number.isInteger(chunkNumber) ||
    chunkNumber < 0
  ) {
    throw new Error("Invalid chunk number");
  }

  if (content.length === 0 || content.length > 1024 * 1024) {
    throw new Error("Invalid chunk size");
  }

  if (sha256(content) !== checksum) {
    throw new Error("Chunk checksum mismatch");
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${batchId}))
      `;

      const batch = await tx.scanBatch.findUniqueOrThrow({
        where: { id: batchId },
      });

      if (chunkNumber >= batch.expectedChunks) {
        throw new Error("Invalid chunk number");
      }

      const existing = await tx.scanChunk.findUnique({
        where: {
          batchId_chunkNumber: {
            batchId,
            chunkNumber,
          },
        },
      });

      if (existing) {
        if (existing.checksum !== checksum) {
          throw new Error("Conflicting chunk content");
        }

        return existing;
      }

      if (batch.status !== "UPLOADING") {
        throw new Error("Batch is not accepting chunks");
      }

      const objectKey =
        `scan-batches/${batchId}/${chunkNumber}-${checksum}`;

      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: content,
          ContentType: "application/octet-stream",
        })
      );

      return tx.scanChunk.create({
        data: {
          batchId,
          chunkNumber,
          checksum,
          objectKey,
          sizeBytes: content.length,
        },
      });
    },
    { maxWait: 10000, timeout: 60000 }
  );
}

// 3. Find missing chunks
export async function getBatchStatus(batchId: string) {
  const batch = await prisma.scanBatch.findUniqueOrThrow({
    where: { id: batchId },
    include: { chunks: true },
  });

  const received = new Set(
    batch.chunks.map((chunk) => chunk.chunkNumber)
  );

  const missingChunks = Array.from(
    { length: batch.expectedChunks },
    (_, index) => index
  ).filter((index) => !received.has(index));

  return {
    batchId,
    status: batch.status,
    receivedChunks: received.size,
    missingChunks,
  };
}

// 4. Complete upload and create processing job
export async function finalizeBatch(batchId: string) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtext(${batchId}))
      `;

      const batch = await tx.scanBatch.findUniqueOrThrow({
        where: { id: batchId },
        include: { chunks: true },
      });

      if (batch.status !== "UPLOADING") {
        return batch;
      }

      if (batch.chunks.length !== batch.expectedChunks) {
        throw new Error("Batch upload incomplete");
      }

      const updated = await tx.scanBatch.update({
        where: { id: batchId },
        data: { status: "QUEUED" },
      });

      await tx.outboxEvent.create({
        data: {
          eventType: "ScanBatchReady",
          aggregateId: batchId,
          correlationId: batchId,
          dedupeKey: `scan-batch-${batchId}`,
          payload: { batchId },
        },
      });

      return updated;
    },
    { maxWait: 10000, timeout: 60000 }
  );
}