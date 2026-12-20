import "dotenv/config";
import amqp from "amqplib";
import { prisma } from "../db";
import { Prisma } from "../../generated/prisma";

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

async function run() {
  let retryDelay = 1000;

  while (true) {
    let connection;

    try {
      connection = await amqp.connect(process.env.RABBITMQ_URL!);
      const channel = await connection.createConfirmChannel();

      connection.on("error", console.error);
      channel.on("error", console.error);

      await channel.assertExchange("parikshahub.events", "topic", {
        durable: true,
      });

      await channel.assertQueue("logistics.application-eligible", {
        durable: true,
      });

      await channel.bindQueue(
        "logistics.application-eligible",
        "parikshahub.events",
        "ApplicationEligible"
      );

      retryDelay = 1000;

      console.log("Outbox publisher connected");

      while (true) {
        const result = await prisma.$transaction(async (tx) => {
          const events = await tx.$queryRaw<OutboxRow[]>`
            SELECT * FROM "OutboxEvent"
            WHERE "publishedAt" IS NULL
              AND "nextAttemptAt" <= NOW()
            ORDER BY "createdAt"
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          `;

          const event = events[0];

          if (!event) return "empty";

          try {
            channel.publish(
              "parikshahub.events",
              event.eventType,
              Buffer.from(JSON.stringify({
                eventId: event.id,
                eventType: event.eventType,
                version: event.eventVersion,
                aggregateId: event.aggregateId,
                correlationId: event.correlationId,
                occurredAt: event.createdAt.toISOString(),
                payload: event.payload,
              })),
              {
                persistent: true,
                contentType: "application/json",
                messageId: event.id,
                correlationId: event.correlationId,
              }
            );

            await channel.waitForConfirms();
          } catch (error) {
            await tx.outboxEvent.update({
              where: { id: event.id },
              data: {
                attempts: { increment: 1 },
                nextAttemptAt: new Date(
                  Date.now() + Math.min(
                    60000,
                    1000 * 2 ** Math.min(event.attempts, 6)
                  )
                ),
              },
            });

            return "retry";
          }

          await tx.outboxEvent.update({
            where: { id: event.id },
            data: { publishedAt: new Date() },
          });

          console.log("Event published:", event.id);

          return "published";
        }, {
          // Acquiring a replacement connection has a separate deadline.
          maxWait: 10000,
          timeout: 15000,
        });

        if (result === "retry") {
          throw new Error("Publishing failed; reconnecting");
        }

        if (result === "empty") {
          await sleep(500);
        }
      }
    } catch (error) {
      console.error("Publisher error:", error);

      if (connection) {
        await connection.close().catch(() => {});
      }

      await sleep(retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30000);
    }
  }
}

run().catch(console.error);
