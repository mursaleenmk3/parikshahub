import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import jwt from "jsonwebtoken";

import { prisma } from "../services/logistics/src/db";
import { runAllocation } from "../services/logistics/src/runAllocation";
import { requestAdmitCards } from "../services/logistics/src/requestAdmitCards";

const TOTAL = 50;
const REQUESTS = 200;
const CONCURRENCY = 10;

const examId = `LOAD-ADMIT-${randomUUID()}`;

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.ceil(sorted.length * p) - 1] ?? 0;
}

async function main() {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error("JWT_SECRET is missing");
  }

  // Create isolated test fixtures
  await prisma.centre.create({
    data: {
      id: examId,
      name: "Load Test Centre",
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

  const candidates = Array.from(
    { length: TOTAL },
    (_, i) => ({
      id: `${examId}-APP-${i + 1}`,
      candidateId: randomUUID(),
      candidateName: `Load Candidate ${i + 1}`,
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
    })
  );

  await prisma.seat.createMany({
    data: candidates.map((_, i) => ({
      id: `${examId}-SEAT-${i + 1}`,
      centreShiftId: examId,
      seatNumber: i + 1,
    })),
  });

  await prisma.eligibleApplication.createMany({
    data: candidates,
  });

  await runAllocation(examId);

  // Measure PDF generation through the real queue and worker
  const generationStart = performance.now();

  await requestAdmitCards(examId);

  let ready = 0;

  while (performance.now() - generationStart < 180000) {
    ready = await prisma.admitCard.count({
      where: {
        application: { examId },
        status: "READY",
      },
    });

    if (ready === TOTAL) break;

    await sleep(250);
  }

  assert.equal(ready, TOTAL, "Not all PDFs were generated");

  const generationSeconds =
    (performance.now() - generationStart) / 1000;

  console.log("PDF generation completed:", {
    candidates: TOTAL,
    seconds: generationSeconds.toFixed(2),
    cardsPerSecond: (TOTAL / generationSeconds).toFixed(2),
  });

  // Prepare authorized test identities
  const users = candidates.map((candidate) => ({
    applicationId: candidate.id,
    token: jwt.sign(
      { role: "candidate" },
      secret,
      {
        subject: candidate.candidateId,
        expiresIn: "10m",
      }
    ),
  }));

  // Measure real authenticated PDF downloads
  let nextRequest = 0;
  let successful = 0;
  let failed = 0;
  const latencies: number[] = [];

  const downloadStart = performance.now();

  async function downloadWorker() {
    while (nextRequest < REQUESTS) {
      const index = nextRequest++;
      const user = users[index % users.length];

      const started = performance.now();

      try {
        const response = await fetch(
          `http://127.0.0.1:3002/candidate/admit-cards/${user.applicationId}/download`,
          {
            headers: {
              Authorization: `Bearer ${user.token}`,
            },
            signal: AbortSignal.timeout(15000),
          }
        );

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const pdf = Buffer.from(await response.arrayBuffer());

        assert.equal(pdf.subarray(0, 4).toString(), "%PDF");

        successful++;
      } catch (error) {
        failed++;

        if (failed <= 3) {
          console.error(error);
        }
      } finally {
        latencies.push(performance.now() - started);
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: CONCURRENCY },
      () => downloadWorker()
    )
  );

  const seconds = (performance.now() - downloadStart) / 1000;

  console.table({
    requests: REQUESTS,
    concurrency: CONCURRENCY,
    successful,
    failed,
    durationSeconds: seconds.toFixed(2),
    requestsPerSecond: (REQUESTS / seconds).toFixed(2),
    p50_ms: percentile(latencies, 0.5).toFixed(2),
    p95_ms: percentile(latencies, 0.95).toFixed(2),
    p99_ms: percentile(latencies, 0.99).toFixed(2),
  });

  assert.equal(failed, 0);
}

main()
  .catch((error) => {
    console.error("LOAD TEST FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());