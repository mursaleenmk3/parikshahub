// Run from the repo root with --env-file=services/evaluation/.env.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";

test("CandidateAllocated waits for a connection, deduplicates and rolls back conflicts", async (t) => {
  // Limit only this test process. Do this before constructing the service singleton.
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("connection_limit", "1");
  process.env.DATABASE_URL = url.href;
  const { prisma } = await import("../services/evaluation/src/db.js");
  const { consumeCandidateAllocated } = await import("../services/evaluation/src/candidateAllocated.js");
  t.after(() => prisma.$disconnect());

  const event = {
    eventId: randomUUID(),
    eventType: "CandidateAllocated",
    version: 1,
    payload: {
      applicationId: randomUUID(),
      candidateId: randomUUID(),
      examId: `IMPORT-TEST-${randomUUID()}`,
      candidateName: "Import Test",
      dateOfBirth: "2000-01-01T00:00:00.000Z",
      shiftNumber: 1,
    },
  };

  // Hold the only connection beyond Prisma's default 2 s acquisition deadline.
  let signalOccupied!: () => void;
  const occupied = new Promise<void>((resolve) => { signalOccupied = resolve; });
  const holder = prisma.$transaction(async () => {
    signalOccupied();
    await sleep(2500);
  });
  await Promise.race([occupied, holder]);
  const [result] = await Promise.all([consumeCandidateAllocated(event), holder]);
  assert.equal(result.imported, true);
  assert.deepEqual(await consumeCandidateAllocated(event), { duplicate: true });

  const conflictId = randomUUID();
  await assert.rejects(consumeCandidateAllocated({
    ...event,
    eventId: conflictId,
    payload: { ...event.payload, shiftNumber: 2 },
  }), /Conflicting candidate snapshot/);

  const markers = await prisma.processedEvent.findMany({
    where: { eventId: { in: [event.eventId, conflictId] } },
    select: { eventId: true },
  });
  assert.deepEqual(markers, [{ eventId: event.eventId }]);
  const candidates = await prisma.evaluationCandidate.findMany({
    where: { examId: event.payload.examId },
  });
  assert.deepEqual(candidates, [{
    ...event.payload,
    dateOfBirth: new Date(event.payload.dateOfBirth),
  }]);
});
