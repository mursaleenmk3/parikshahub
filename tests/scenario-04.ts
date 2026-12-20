import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, ChildProcess } from "node:child_process";
import { once } from "node:events";
import { HeadObjectCommand } from "@aws-sdk/client-s3";

import { prisma } from "../services/logistics/src/db";
import { runAllocation } from "../services/logistics/src/runAllocation";
import { requestAdmitCards } from "../services/logistics/src/requestAdmitCards";
import { s3, bucket } from "../services/logistics/src/storage";

const TOTAL = 8;
const examId = `CRASH-TEST-${randomUUID()}`;

let worker: ChildProcess | undefined;

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function startWorker(delay: number) {
  worker = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "services/logistics/src/workers/admitCard.ts",
    ],
    {
      env: {
        ...process.env,
        ENABLE_FAULT_INJECTION: "true",
        ADMIT_CARD_DELAY_MS: String(delay),
      },
      stdio: "inherit",
    }
  );
}

async function stopWorker() {
  if (
    worker?.pid &&
    worker.exitCode === null &&
    worker.signalCode === null
  ) {
    const exited = once(worker, "exit");

    worker.kill("SIGKILL");

    await exited;
  }

  worker = undefined;
}

async function readyCount() {
  return prisma.admitCard.count({
    where: {
      application: { examId },
      status: "READY",
    },
  });
}

async function waitForReady(target: number) {
  for (let attempt = 0; attempt < 600; attempt++) {
    const count = await readyCount();

    if (count >= target) return count;

    await sleep(100);
  }

  throw new Error("Admit card generation timed out");
}

async function main() {
  // Create isolated test centre
  await prisma.centre.create({
    data: {
      id: examId,
      name: "Crash Test Centre",
      district: "Test District",
    },
  });

  await prisma.centreShift.create({
    data: {
      id: examId,
      centreId: examId,
      examId,
      shiftNumber: 1,
      startsAt: new Date(),
    },
  });

  // Create test seats and candidates
  for (let i = 1; i <= TOTAL; i++) {
    await prisma.seat.create({
      data: {
        id: `${examId}-SEAT-${i}`,
        centreShiftId: examId,
        seatNumber: i,
      },
    });

    await prisma.eligibleApplication.create({
      data: {
        id: `${examId}-APP-${i}`,
        candidateId: randomUUID(),
        candidateName: `Crash Test Candidate ${i}`,
        examId,
        dateOfBirth: new Date("2000-01-01"),
        districtPreferences: [
          "Test District",
          "District B",
          "District C",
        ],
        requiresGroundFloor: false,
        requiresScribe: false,
        submittedAt: new Date(),
      },
    });
  }

  await runAllocation(examId);

  // Slow generation for controlled crash testing
  startWorker(1500);

  await requestAdmitCards(examId);

  const beforeCrash = await waitForReady(4);

  assert.ok(beforeCrash < TOTAL);

  console.log(`Before crash: ${beforeCrash}/${TOTAL}`);

  // Simulate unexpected worker termination
  await stopWorker();

  console.log("PASS: Worker forcefully killed");

  // Resume without artificial delay
  startWorker(0);

  await waitForReady(TOTAL);

  const cards = await prisma.admitCard.findMany({
    where: {
      application: { examId },
    },
  });

  assert.equal(cards.length, TOTAL);

  assert.equal(
    new Set(cards.map((card) => card.objectKey)).size,
    TOTAL
  );

  for (const card of cards) {
    assert.equal(card.status, "READY");
    assert.ok(card.objectKey);

    await s3.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: card.objectKey,
      })
    );
  }

  console.log("PASS: All cards recovered");
  console.log("PASS: No duplicate admit card records or keys");
  console.log("PASS: All PDFs available in object storage");

  const duplicate = await requestAdmitCards(examId);

  assert.equal(duplicate.cardsCreated, 0);
  assert.equal(duplicate.jobsCreated, 0);

  console.log("PASS: Duplicate batch request handled");
  console.log("SCENARIO 04 PASSED");
}

main()
  .catch((error) => {
    console.error("SCENARIO 04 FAILED:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stopWorker();
    await prisma.$disconnect();
  });