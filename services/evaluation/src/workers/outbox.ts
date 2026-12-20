import "dotenv/config";
import amqp, { type ConfirmChannel } from "amqplib";
import { prisma } from "../db";
import { Prisma } from "../../generated/prisma";

const EXCHANGE = "parikshahub.events";

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

type OutboxRow = {
  id: string;
  eventType: string;
  eventVersion: number;
  aggregateId: string;
  correlationId: string;
  payload: Prisma.JsonValue;
  createdAt: Date;
  attempts: number;
};

async function waitForConfirm(channel: ConfirmChannel) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      channel.waitForConfirms(),

      new Promise<void>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("RabbitMQ confirmation timeout"));
        }, 5000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function run() {
  let retryDelay = 1000;

  while (true) {
    let connection:
      | Awaited<ReturnType<typeof amqp.connect>>
      | undefined;

    try {
      connection = await amqp.connect(
        process.env.RABBITMQ_URL!
      );

      const channel = await connection.createConfirmChannel();

      let channelOpen = true;
      let messageReturned = false;

      connection.on("error", console.error);
      channel.on("error", console.error);

      channel.on("close", () => {
        channelOpen = false;
      });

      connection.on("close", () => {
        channelOpen = false;
      });

      channel.on("return", () => {
        messageReturned = true;
      });

      // Common event exchange
      await channel.assertExchange(EXCHANGE, "topic", {
        durable: true,
      });

      // Evaluation scan batch queue
      await channel.assertQueue("evaluation.scan-batch-jobs", {
        durable: true,
      });

      await channel.bindQueue(
        "evaluation.scan-batch-jobs",
        EXCHANGE,
        "ScanBatchReady"
      );
      await channel.assertQueue("evaluation.result-revision-jobs", {
  durable: true,
});

await channel.bindQueue(
  "evaluation.result-revision-jobs",
  EXCHANGE,
  "ResultRevisionRequested"
);

      retryDelay = 1000;

      console.log("Evaluation outbox publisher connected");

      let lastIdleLog = 0;

      while (channelOpen) {
        const result = await prisma.$transaction(
          async (tx) => {
            const events = await tx.$queryRaw<OutboxRow[]>`
              SELECT * FROM "OutboxEvent"
              WHERE "publishedAt" IS NULL
                AND "nextAttemptAt" <= NOW()
              ORDER BY "createdAt"
              LIMIT 1
              FOR UPDATE SKIP LOCKED
            `;

            const event = events[0];

            if (!event) {
              return { status: "empty" } as const;
            }

            try {
              messageReturned = false;

              channel.publish(
                EXCHANGE,
                event.eventType,
                Buffer.from(
                  JSON.stringify({
                    eventId: event.id,
                    eventType: event.eventType,
                    version: event.eventVersion,
                    aggregateId: event.aggregateId,
                    correlationId: event.correlationId,
                    occurredAt: event.createdAt.toISOString(),
                    payload: event.payload,
                  })
                ),
                {
                  persistent: true,
                  mandatory: true,
                  contentType: "application/json",
                  messageId: event.id,
                  correlationId: event.correlationId,
                }
              );

              await waitForConfirm(channel);

              if (messageReturned) {
                throw new Error(
                  `Unroutable event: ${event.eventType}`
                );
              }
            } catch (error) {
              console.error("Publishing attempt failed:", error);

              await tx.outboxEvent.update({
                where: { id: event.id },
                data: {
                  attempts: { increment: 1 },
                  nextAttemptAt: new Date(
                    Date.now() +
                      Math.min(
                        60000,
                        1000 * 2 ** Math.min(event.attempts, 6)
                      )
                  ),
                },
              });

              return { status: "retry" } as const;
            }

            await tx.outboxEvent.update({
              where: { id: event.id },
              data: {
                publishedAt: new Date(),
              },
            });

            return {
              status: "published",
              eventId: event.id,
            } as const;
          },
          {
            maxWait: 10000,
            timeout: 15000,
          }
        );

        if (result.status === "published") {
          console.log("Event published:", result.eventId);
        }

        if (result.status === "retry") {
          throw new Error("Publishing failed; reconnecting");
        }

        if (result.status === "empty") {
          if (Date.now() - lastIdleLog >= 10000) {
            console.log(
              "Evaluation publisher polling: no pending events"
            );

            lastIdleLog = Date.now();
          }

          await sleep(500);
        }
      }

      throw new Error("RabbitMQ channel closed");
    } catch (error) {
      console.error("Evaluation publisher error:", error);

      if (connection) {
        await connection.close().catch(() => {});
      }

      await sleep(retryDelay);

      retryDelay = Math.min(retryDelay * 2, 30000);
    }
  }
}

run().catch(console.error);