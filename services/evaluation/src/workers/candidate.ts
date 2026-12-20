import "dotenv/config";
import amqp from "amqplib";
import { Prisma } from "../../generated/prisma";

import { consumeCandidateAllocated } from "../candidateAllocated";

const QUEUE = "evaluation.candidate-allocated";
const FAILED_QUEUE = `${QUEUE}.failed`;

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function start() {
  while (true) {
    let connection:
      | Awaited<ReturnType<typeof amqp.connect>>
      | undefined;

    try {
      connection = await amqp.connect(
        process.env.RABBITMQ_URL!
      );

      connection.on("error", console.error);

      const channel = await connection.createConfirmChannel();

      channel.on("error", console.error);

      const closed = new Promise<void>((resolve) => {
        channel.once("close", () => resolve());
      });

      await channel.assertQueue(QUEUE, { durable: true });
      await channel.assertQueue(FAILED_QUEUE, { durable: true });

      await channel.prefetch(1);

      console.log("Evaluation candidate consumer connected");

      await channel.consume(QUEUE, async (message) => {
        if (!message) return;

        try {
          const result = await consumeCandidateAllocated(
            JSON.parse(message.content.toString())
          );

          channel.ack(message);

          console.log("Candidate imported:", result);
        } catch (error) {
          const retries = Number(
            message.properties.headers?.["x-retry-count"] ?? 0
          );
          const code = error instanceof Prisma.PrismaClientKnownRequestError
            ? error.code
            : "IMPORT_FAILED";
          console.error("Candidate import failed:", {
            messageId: message.properties.messageId,
            attempt: retries + 1,
            code,
          }, error);

          try {
            if (retries < 4) {
              await sleep(1000 * 2 ** retries);
            }

            channel.sendToQueue(
              retries >= 4 ? FAILED_QUEUE : QUEUE,
              message.content,
              {
                persistent: true,
                messageId: message.properties.messageId,
                correlationId: message.properties.correlationId,
                contentType: message.properties.contentType,
                headers: {
                  ...message.properties.headers,
                  "x-retry-count": retries + 1,
                  "x-last-error-code": code,
                },
              }
            );

            await channel.waitForConfirms();
            channel.ack(message);
          } catch {
            try {
              channel.nack(message, false, true);
            } catch {
              // Closed channel requeues the message
            }
          }
        }
      });

      await closed;
    } catch (error) {
      console.error("Candidate consumer error:", error);
    } finally {
      await connection?.close().catch(() => {});
    }

    await sleep(2000);
  }
}

start();
