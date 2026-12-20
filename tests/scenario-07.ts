import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { prisma } from "../services/evaluation/src/db";

import {
  initializeBatch,
  uploadChunk,
  getBatchStatus,
  finalizeBatch,
  sha256,
} from "../services/evaluation/src/batchUpload";

import { ensureBucket } from "../services/evaluation/src/storage";

const examId = `UPLOAD-TEST-${randomUUID()}`;

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  await ensureBucket();

  // Create test candidates
  const candidates = Array.from({ length: 4 }, (_, i) => ({
    applicationId: randomUUID(),
    candidateId: randomUUID(),
    examId,
    candidateName: `Test Candidate ${i + 1}`,
    shiftNumber: 1,
    dateOfBirth: new Date("2000-01-01"),
  }));

  await prisma.evaluationCandidate.createMany({
    data: candidates,
  });

  // Simulate scanned responses
  const sheets = candidates.map((candidate) => ({
    sourceSheetId: randomUUID(),
    applicationId: candidate.applicationId,

    answers: Array.from(
      { length: 150 },
      () => "A"
    ),
  }));

  const content = Buffer.from(JSON.stringify(sheets));

  // Split batch into chunks
  const chunkSize = Math.ceil(content.length / 3);
  const chunks: Buffer[] = [];

  for (let i = 0; i < content.length; i += chunkSize) {
    chunks.push(content.subarray(i, i + chunkSize));
  }

  const manifest = {
    examId,
    hubId: "HUB-01",
    shiftNumber: 1,
    checksum: sha256(content),
    expectedChunks: chunks.length,
  };

  const batch = await initializeBatch(manifest);

  // Upload only the first two chunks
  for (let i = 0; i < 2; i++) {
    await uploadChunk(
      batch.id,
      i,
      chunks[i],
      sha256(chunks[i])
    );
  }

  console.log("Simulated upload interruption");

  // TEST 1: Identify missing chunks
  const interrupted = await getBatchStatus(batch.id);

  assert.equal(interrupted.receivedChunks, 2);
  assert.deepEqual(interrupted.missingChunks, [2]);

  console.log("PASS: Missing chunks detected");

  // TEST 2: Incomplete batch cannot be processed
  await assert.rejects(
    finalizeBatch(batch.id),
    /Batch upload incomplete/
  );

  console.log("PASS: Incomplete batch rejected");

  // TEST 3: Resume existing upload
  const resumed = await initializeBatch(manifest);

  assert.equal(resumed.id, batch.id);

  const status = await getBatchStatus(resumed.id);

  for (const index of status.missingChunks) {
    await uploadChunk(
      resumed.id,
      index,
      chunks[index],
      sha256(chunks[index])
    );
  }

  console.log("PASS: Upload resumed successfully");

  // TEST 4: Duplicate chunk
  await uploadChunk(
    batch.id,
    0,
    chunks[0],
    sha256(chunks[0])
  );

  const complete = await getBatchStatus(batch.id);

  assert.equal(complete.receivedChunks, chunks.length);
  assert.equal(complete.missingChunks.length, 0);

  console.log("PASS: Duplicate chunk handled");

  // Queue batch processing
  await finalizeBatch(batch.id);

  let processed = false;

  for (let attempt = 0; attempt < 60; attempt++) {
    const current = await prisma.scanBatch.findUniqueOrThrow({
      where: { id: batch.id },
    });

    if (current.status === "COMPLETED") {
      processed = true;
      break;
    }

    await sleep(1000);
  }

  assert.ok(processed, "Batch processing timed out");

  const sheetCount = await prisma.answerSheet.count({
    where: { examId },
  });

  assert.equal(sheetCount, 4);

  console.log("PASS: All 4 answer sheets processed");

  // TEST 5: Another hub submits the same batch
  const duplicate = await initializeBatch({
    ...manifest,
    hubId: "HUB-02",
  });

  assert.equal(duplicate.id, batch.id);

  await finalizeBatch(duplicate.id);

  assert.equal(
    await prisma.scanBatch.count({
      where: { examId },
    }),
    1
  );

  assert.equal(
    await prisma.answerSheet.count({
      where: { examId },
    }),
    4
  );

  assert.equal(
    await prisma.outboxEvent.count({
      where: {
        dedupeKey: `scan-batch-${batch.id}`,
      },
    }),
    1
  );

  console.log("PASS: Duplicate batch detected across hubs");
  console.log("PASS: No duplicate sheets or processing events");

  console.log("SCENARIO 07 PASSED");
}

main()
  .catch((error) => {
    console.error("SCENARIO 07 FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());