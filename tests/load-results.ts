import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import jwt from "jsonwebtoken";

import { prisma } from "../services/evaluation/src/db";

const EXAM_ID = "EXAM-2026";

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1] ?? 0;
}

async function main() {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error("JWT_SECRET missing");
  }

  const now = new Date();

  const revision = await prisma.resultRevision.findFirstOrThrow({
    where: {
      examId: EXAM_ID,
      status: "PUBLISHED",
      publishedAt: { lte: now },
      scheduledAt: { lte: now },
    },
    orderBy: { version: "desc" },
  });

  const entries = await prisma.resultEntry.findMany({
    where: { revisionId: revision.id },
    include: { score: true },
  });

  const candidates = await prisma.evaluationCandidate.findMany({
    where: { examId: EXAM_ID },
  });

  const users = entries.map((entry) => {
    const candidate = candidates.find(
      (c) => c.applicationId === entry.applicationId
    );

    if (!candidate) {
      throw new Error("Candidate missing");
    }

    return {
      applicationId: entry.applicationId,

      token: jwt.sign(
        { role: "candidate" },
        secret,
        {
          subject: candidate.candidateId,
          expiresIn: "15m",
        }
      ),

      expectedRank: entry.meritRank,
      expectedRaw: entry.score.rawQuarterPoints / 4,
      expectedNormalized: entry.normalizedHundredths / 100,
    };
  });

  assert.ok(users.length > 0, "No published results");

  console.log("Published revision:", revision.version);
  console.log("Unique candidates:", users.length);

  const configurations = [
    { requests: 200, concurrency: 10 },
    { requests: 300, concurrency: 25 },
    { requests: 500, concurrency: 50 },
  ];

  const results = [];

  for (const config of configurations) {
    let next = 0;
    let successful = 0;
    let failed = 0;

    const latencies: number[] = [];
    const started = performance.now();

    async function client() {
      while (next < config.requests) {
        const user = users[next++ % users.length];
        const requestStart = performance.now();

        try {
          const response = await fetch(
            `http://127.0.0.1:3003/candidate/results/${user.applicationId}`,
            {
              headers: {
                Authorization: `Bearer ${user.token}`,
              },
              signal: AbortSignal.timeout(15000),
            }
          );

          assert.equal(response.status, 200);

          const result = await response.json();

          // Verify actual result correctness
          assert.equal(result.revisionVersion, revision.version);
          assert.equal(result.meritRank, user.expectedRank);
          assert.equal(result.currentRawMarks, user.expectedRaw);
          assert.equal(
            result.currentNormalized,
            user.expectedNormalized
          );

          successful++;
        } catch (error) {
          failed++;

          if (failed <= 3) {
            console.error(error);
          }
        } finally {
          latencies.push(
            performance.now() - requestStart
          );
        }
      }
    }

    await Promise.all(
      Array.from(
        { length: config.concurrency },
        () => client()
      )
    );

    const seconds =
      (performance.now() - started) / 1000;

    results.push({
      concurrency: config.concurrency,
      requests: config.requests,
      successful,
      failed,
      seconds: seconds.toFixed(2),
      requestsPerSecond:
        (config.requests / seconds).toFixed(2),
      p50_ms: percentile(latencies, 0.5).toFixed(2),
      p95_ms: percentile(latencies, 0.95).toFixed(2),
      p99_ms: percentile(latencies, 0.99).toFixed(2),
    });
  }

  console.log("\nRESULT DAY LOAD TEST");
  console.table(results);

  if (results.some((result) => result.failed > 0)) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error("LOAD TEST FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());