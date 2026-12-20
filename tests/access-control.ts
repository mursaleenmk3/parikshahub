import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { prisma } from "../services/evaluation/src/db";

async function main() {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error("JWT_SECRET missing");
  }

  const revision = await prisma.resultRevision.findFirstOrThrow({
    where: {
      examId: "EXAM-2026",
      status: "PUBLISHED",
    },
    orderBy: { version: "desc" },
  });

  const entries = await prisma.resultEntry.findMany({
    where: { revisionId: revision.id },
    take: 2,
  });

  assert.equal(entries.length, 2);

  const candidates = await prisma.evaluationCandidate.findMany({
    where: {
      applicationId: {
        in: entries.map((entry) => entry.applicationId),
      },
    },
  });

  assert.equal(candidates.length, 2);

  const [a, b] = candidates;

  const token = jwt.sign(
    { role: "candidate" },
    secret,
    {
      subject: a.candidateId,
      expiresIn: "10m",
    }
  );

  const headers = {
    Authorization: `Bearer ${token}`,
  };

  const endpoints = [
    {
      name: "Result",
      own: `http://127.0.0.1:3003/candidate/results/${a.applicationId}`,
      other: `http://127.0.0.1:3003/candidate/results/${b.applicationId}`,
    },
    {
      name: "Admit card",
      own: `http://127.0.0.1:3002/candidate/admit-cards/${a.applicationId}/download`,
      other: `http://127.0.0.1:3002/candidate/admit-cards/${b.applicationId}/download`,
    },
  ];

  for (const endpoint of endpoints) {
    const own = await fetch(endpoint.own, { headers });

    assert.equal(own.status, 200);
    await own.arrayBuffer();

    console.log(`PASS: Own ${endpoint.name} accessible`);

    const other = await fetch(endpoint.other, { headers });

    assert.ok(
      [403, 404].includes(other.status),
      "Another candidate's data is accessible"
    );

    await other.arrayBuffer();

    console.log(`PASS: Other candidate's ${endpoint.name} blocked`);

    const anonymous = await fetch(endpoint.own);

    assert.equal(anonymous.status, 401);
    await anonymous.arrayBuffer();

    console.log(`PASS: Anonymous ${endpoint.name} access blocked`);

    const invalid = await fetch(endpoint.own, {
      headers: {
        Authorization: "Bearer invalid-token",
      },
    });

    assert.equal(invalid.status, 401);
    await invalid.arrayBuffer();

    console.log(`PASS: Invalid token rejected`);
  }

  console.log("ACCESS CONTROL TEST PASSED");
}

main()
  .catch((error) => {
    console.error("ACCESS CONTROL FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());