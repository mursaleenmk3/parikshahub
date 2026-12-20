import "dotenv/config";
import amqp from "amqplib";
import { z } from "zod";

import { processResultRevision } from "../processResultRevision";

const QUEUE = "evaluation.result-revision-jobs";
const FAILED_QUEUE = `${QUEUE}.failed`;

const eventSchema = z.object({
  eventType: z.literal("ResultRevisionRequested"),
  payload: z.object({
    revisionId: z.string().uuid(),
  }),
});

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

      console.log("Scoring worker connected");

      await channel.consume(QUEUE, async (message) => {
        if (!message) return;

        try {
          const event = eventSchema.parse(
            JSON.parse(message.content.toString())
          );

          const result = await processResultRevision(
            event.payload.revisionId
          );

          channel.ack(message);

          console.log("Result revision completed:", result);
        } catch (error) {
          console.error("Scoring failed:", error);

          const retries = Number(
            message.properties.headers?.["x-retry-count"] ?? 0
          );

          try {
            const target =
              retries >= 4 ? FAILED_QUEUE : QUEUE;

            if (retries < 4) {
              await sleep(1000 * 2 ** retries);
            }

            channel.sendToQueue(target, message.content, {
              persistent: true,
              headers: {
                ...message.properties.headers,
                "x-retry-count": retries + 1,
              },
            });

            await channel.waitForConfirms();
            channel.ack(message);
          } catch {
            try {
              channel.nack(message, false, true);
            } catch {
              // Closed channel requeues unacknowledged jobs
            }
          }
        }
      });

      await closed;
    } catch (error) {
      console.error("Scoring worker connection error:", error);
    } finally {
      await connection?.close().catch(() => {});
    }

    await sleep(2000);
  }
}

start();