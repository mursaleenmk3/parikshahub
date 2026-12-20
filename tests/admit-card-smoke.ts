import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { GetObjectCommand } from "@aws-sdk/client-s3";

import { prisma } from "../services/logistics/src/db";
import { requestAdmitCards } from "../services/logistics/src/requestAdmitCards";
import { s3, bucket } from "../services/logistics/src/storage";

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const result = await requestAdmitCards("EXAM-2026");

  console.log("Jobs requested:", result);

  // Wait for background worker
  for (let attempt = 0; attempt < 30; attempt++) {
    const card = await prisma.admitCard.findFirst({
      where: {
        application: { examId: "EXAM-2026" },
        status: "READY",
        revokedAt: null,
      },
    });

    if (card?.objectKey) {
      const response = await s3.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: card.objectKey,
        })
      );

      assert.ok(response.Body);

      const pdf = Buffer.from(
        await response.Body.transformToByteArray()
      );

      assert.equal(
        pdf.subarray(0, 5).toString(),
        "%PDF-"
      );

      await mkdir("tests/output", { recursive: true });

      await writeFile(
        "tests/output/admit-card-test.pdf",
        pdf
      );

      console.log("PASS: Admit card generated");
      console.log("PASS: PDF stored in object storage");
      console.log("PASS: PDF downloaded successfully");

      return;
    }

    await sleep(1000);
  }

  throw new Error("Admit card generation timed out");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());