import "dotenv/config";
import amqp from "amqplib";
import { z } from "zod";
import { runAllocation } from "../runAllocation";

const QUEUE = "logistics.allocation-jobs";
const FAILED_QUEUE = `${QUEUE}.failed`;

const eventSchema = z.object({
  eventType: z.literal("AllocationRequested"),
  payload: z.object({
    runId: z.string().uuid(),
    examId: z.string(),
  }),
});

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function start() {
  while (true) {
    let connection: Awaited<ReturnType<typeof amqp.connect>>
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

      console.log("Allocation worker connected");

      await channel.consume(QUEUE, async (message) => {
        if (!message) return;

        try {
          const event = eventSchema.parse(
            JSON.parse(message.content.toString())
          );

          const result = await runAllocation(
            event.payload.examId,
            event.payload.runId
          );

          channel.ack(message);

          console.log("Allocation completed:", result);
        } catch (error) {
          console.error("Allocation failed:", error);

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
              // Closed channel will requeue unacknowledged jobs
            }
          }
        }
      });

      await closed;
    } catch (error) {
      console.error("Worker connection error:", error);
    } finally {
      await connection?.close().catch(() => {});
    }

    await sleep(2000);
  }
}

start();