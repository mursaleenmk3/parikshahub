import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";

import { prisma } from "../services/evaluation/src/db";
import { createAnswerKey } from "../services/evaluation/src/answerKeys";
import { requestResultRevision } from "../services/evaluation/src/requestResultRevision";
import { getScoreComparison } from "../services/evaluation/src/scoreComparison";
import { schedulePublication } from "../services/evaluation/src/publication";

import {
  initializeBatch,
  uploadChunk,
  finalizeBatch,
  sha256,
} from "../services/evaluation/src/batchUpload";

const examId = `REVISION-TEST-${randomUUID()}`;

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function waitForBatch(batchId: string) {
  for (let i = 0; i < 60; i++) {
    const batch = await prisma.scanBatch.findUniqueOrThrow({
      where: { id: batchId },
    });

    if (batch.status === "COMPLETED") return;

    await sleep(1000);
  }

  throw new Error("Batch processing timed out");
}

async function waitForRevision(revisionId: string) {
  for (let i = 0; i < 60; i++) {
    const revision =
      await prisma.resultRevision.findUniqueOrThrow({
        where: { id: revisionId },
      });

    if (revision.status === "READY") return revision;

    await sleep(1000);
  }

  throw new Error("Result revision timed out");
}

async function waitForPublished(
  revisionId: string,
  scheduledAt: Date
) {
  const deadline = Date.now() + 30000;

  while (Date.now() < deadline) {
    const revision =
      await prisma.resultRevision.findUniqueOrThrow({
        where: { id: revisionId },
      });

    if (revision.status === "PUBLISHED") {
      assert.ok(revision.publishedAt);

      assert.ok(
        revision.publishedAt >= scheduledAt,
        "Result published before release time"
      );

      console.log(
        "Publication delay (ms):",
        revision.publishedAt.getTime() - scheduledAt.getTime()
      );

      return revision;
    }

    await sleep(200);
  }

  throw new Error("Publication timed out");
}

async function main() {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error("JWT_SECRET missing");
  }

  // Six candidates across two shifts
  const candidates = Array.from(
    { length: 6 },
    (_, index) => ({
      applicationId: randomUUID(),
      candidateId: randomUUID(),
      candidateName: `Test Candidate ${index + 1}`,
      examId,
      shiftNumber: index < 3 ? 1 : 2,
      dateOfBirth: new Date("2000-01-01"),
    })
  );

  await prisma.evaluationCandidate.createMany({
    data: candidates,
  });

  const token = jwt.sign(
    { role: "candidate" },
    secret,
    {
      subject: candidates[0].candidateId,
      expiresIn: "10m",
    }
  );

  async function readPublicResult() {
    return fetch(
      `http://127.0.0.1:3003/candidate/results/${candidates[0].applicationId}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    );
  }

  // First five answers; remaining answers blank
  const responses = [
    ["B", "B", "B", null, "B"],
    ["A", "A", "A", "A", null],
    ["B", "A", null, "C", null],
    ["A", "A", null, null, null],
    ["A", "B", null, null, null],
    ["A", "A", "A", null, null],
  ];

  // Upload through existing batch pipeline
  for (const shift of [1, 2]) {
    const sheets = candidates
      .map((candidate, index) => ({
        ...candidate,
        answers: [
          ...responses[index],
          ...Array(145).fill(null),
        ],
      }))
      .filter(
        (candidate) => candidate.shiftNumber === shift
      )
      .map((candidate) => ({
        sourceSheetId: randomUUID(),
        applicationId: candidate.applicationId,
        answers: candidate.answers,
      }));

    const content = Buffer.from(JSON.stringify(sheets));

    const batch = await initializeBatch({
      examId,
      hubId: `HUB-${shift}`,
      shiftNumber: shift,
      checksum: sha256(content),
      expectedChunks: 1,
    });

    await uploadChunk(
      batch.id,
      0,
      content,
      sha256(content)
    );

    await finalizeBatch(batch.id);
    await waitForBatch(batch.id);
  }

  console.log("PASS: All test answer sheets uploaded");

  // Initial answer keys
  const initialKey = Array.from(
    { length: 150 },
    (_, index) => ({
      correctOptions:
        index === 4 ? ["A", "B"] : ["A"],
      dropped: false,
    })
  );

  // Shift 1 is provisional
  await createAnswerKey(
    examId,
    1,
    initialKey,
    false,
    "Provisional shift one key"
  );

  await createAnswerKey(
    examId,
    2,
    initialKey,
    true,
    "Final shift two key"
  );

  const provisionalRevision = await requestResultRevision(
    examId,
    "Provisional scoring"
  );

  await waitForRevision(provisionalRevision.id);

  // Provisional keys must not be published
  await assert.rejects(
    () =>
      schedulePublication(
        provisionalRevision.id,
        new Date()
      ),
    /Latest final answer key required/
  );

  console.log(
    "PASS: Publication blocked for provisional answer key"
  );

  // Finalize shift 1 without changing answers
  await createAnswerKey(
    examId,
    1,
    initialKey,
    true,
    "Final shift one key"
  );

  const firstRevision = await requestResultRevision(
    examId,
    "Initial final scoring"
  );

  const initialResult = await waitForRevision(
    firstRevision.id
  );

  const initialEntries = await prisma.resultEntry.findMany({
    where: { revisionId: firstRevision.id },
    include: { score: true },
  });

  assert.equal(initialEntries.length, 6);

  const initialScoreCount = await prisma.score.count({
    where: {
      sheet: { examId },
    },
  });

  assert.equal(initialScoreCount, 9);

  console.log("PASS: Initial final scoring completed");

  // Schedule initial publication ten seconds ahead
  const firstRelease = new Date(Date.now() + 10000);

  await schedulePublication(
    firstRevision.id,
    firstRelease
  );

  const unpublished = await readPublicResult();

  assert.equal(unpublished.status, 202);

  assert.ok(
    Date.now() < firstRelease.getTime(),
    "Pre-publication test exceeded its time window"
  );

  console.log("PASS: Result hidden before release");

  await waitForPublished(
    firstRevision.id,
    firstRelease
  );

  const firstPublic = await readPublicResult();

  assert.equal(firstPublic.status, 200);

  const firstBody = await firstPublic.json();

  assert.equal(
    firstBody.revisionVersion,
    firstRevision.version
  );

  assert.equal(firstBody.currentRawMarks, 0.25);

  console.log("PASS: Initial result published");

  // Correct three answers and drop one question
  const revisedKey = structuredClone(initialKey);

  revisedKey[0].correctOptions = ["B"];
  revisedKey[1].correctOptions = ["B"];
  revisedKey[2].correctOptions = ["B"];

  revisedKey[3] = {
    correctOptions: [],
    dropped: true,
  };

  await createAnswerKey(
    examId,
    1,
    revisedKey,
    true,
    "Three corrected answers and one dropped question"
  );

  const secondRevision = await requestResultRevision(
    examId,
    "Revised answer key"
  );

  const revisedResult = await waitForRevision(
    secondRevision.id
  );

  const revisedEntries = await prisma.resultEntry.findMany({
    where: { revisionId: secondRevision.id },
    include: { score: true },
  });

  assert.equal(revisedEntries.length, 6);

  // Only affected-shift scores should be added
  const totalScores = await prisma.score.count({
    where: {
      sheet: { examId },
    },
  });

  assert.equal(totalScores, initialScoreCount + 3);

  console.log("PASS: Affected sheets rescored");
  console.log("PASS: Previous scores preserved");

  // Verify mathematical score change
  const comparison = await getScoreComparison(
    candidates[0].applicationId,
    secondRevision.id
  );

  assert.equal(comparison.previousRawMarks, 0.25);
  assert.equal(comparison.currentRawMarks, 5);
  assert.equal(comparison.changedQuestions.length, 4);

  console.log("PASS: Corrected marks and dropped question");

  // Normalization must be recomputed
  assert.notDeepEqual(
    initialResult.statistics,
    revisedResult.statistics
  );

  // Unaffected shift keeps raw score, normalization changes
  const before = initialEntries.find(
    (entry) =>
      entry.applicationId === candidates[3].applicationId
  )!;

  const after = revisedEntries.find(
    (entry) =>
      entry.applicationId === candidates[3].applicationId
  )!;

  assert.equal(before.scoreId, after.scoreId);

  assert.notEqual(
    before.normalizedHundredths,
    after.normalizedHundredths
  );

  console.log(
    "PASS: Normalization recomputed across shifts"
  );

  // Unique merit ranks
  assert.equal(
    new Set(
      revisedEntries.map((entry) => entry.meritRank)
    ).size,
    6
  );

  console.log("PASS: Merit list regenerated");

  // Schedule corrected revision
  const secondRelease = new Date(Date.now() + 10000);

  await schedulePublication(
    secondRevision.id,
    secondRelease
  );

  // Old published result stays available
  const beforeRelease = await readPublicResult();

  assert.equal(beforeRelease.status, 200);

  const previousPublic = await beforeRelease.json();

  assert.equal(
    previousPublic.revisionVersion,
    firstRevision.version
  );

  assert.equal(
    previousPublic.currentRawMarks,
    0.25
  );

  assert.ok(Date.now() < secondRelease.getTime());

  console.log(
    "PASS: Old published revision remains visible"
  );

  await waitForPublished(
    secondRevision.id,
    secondRelease
  );

  // Candidate sees corrected result after release
  const corrected = await readPublicResult();

  assert.equal(corrected.status, 200);

  const correctedBody = await corrected.json();

  assert.equal(
    correctedBody.revisionVersion,
    secondRevision.version
  );

  assert.equal(correctedBody.previousRawMarks, 0.25);
  assert.equal(correctedBody.currentRawMarks, 5);
  assert.equal(correctedBody.changedQuestions.length, 4);

  console.log("PASS: Corrected revision published");
  console.log("PASS: Published score change explained");

  // Verify old published revision is preserved
  const oldRevision =
    await prisma.resultRevision.findUniqueOrThrow({
      where: { id: firstRevision.id },
    });

  assert.equal(oldRevision.status, "PUBLISHED");

  const oldEntry =
    await prisma.resultEntry.findUniqueOrThrow({
      where: {
        revisionId_applicationId: {
          revisionId: firstRevision.id,
          applicationId: candidates[0].applicationId,
        },
      },
      include: {
        score: true,
      },
    });

  assert.equal(
    oldEntry.score.rawQuarterPoints / 4,
    0.25
  );

  console.log("PASS: Published history preserved");

  console.log("Score comparison:", correctedBody);
  console.log("SCENARIO 10 PASSED");
}

main()
  .catch((error) => {
    console.error("SCENARIO 10 FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());