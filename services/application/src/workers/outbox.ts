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

/**
 * Publishes committed outbox events to RabbitMQ.
 *
 * Business transactions create durable outbox records first,
 * allowing publication to resume after service interruptions.
 *
 * Delivery is at least once, so consumers must be idempotent.
 */
async function run() {
  let retryDelay = 1000;

  // Keep the publisher running and reconnect after failures.
  while (true) {
    let connection;

    try {
      connection = await amqp.connect(process.env.RABBITMQ_URL!);

      // Publisher confirmations allow the worker to wait
      // for acknowledgement from the message broker.
      const channel = await connection.createConfirmChannel();

      connection.on("error", console.error);
      channel.on("error", console.error);

      // Durable messaging infrastructure is preserved
      // across normal broker restarts.
      await channel.assertExchange("parikshahub.events", "topic", {
        durable: true,
      });

      await channel.assertQueue("logistics.application-eligible", {
        durable: true,
      });

      // Route eligibility events to the Logistics consumer.
      await channel.bindQueue(
        "logistics.application-eligible",
        "parikshahub.events",
        "ApplicationEligible"
      );

      retryDelay = 1000;

      console.log("Outbox publisher connected");

      while (true) {
        const result = await prisma.$transaction(async (tx) => {
          // Claim one eligible unpublished event.
          // SKIP LOCKED allows multiple publishers to avoid
          // claiming the same currently locked database row.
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
            // Preserve the event identifier and correlation ID
            // so consumers can deduplicate repeated deliveries
            // and operators can trace related processing.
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

            // Do not mark the database record as published
            // until the broker confirms the publication.
            await channel.waitForConfirms();
          } catch (error) {
            // Retain the unpublished event and schedule
            // another attempt using exponential backoff,
            // capped at 60 seconds.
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

          // A crash after broker confirmation but before this
          // transaction commits may cause duplicate publication.
          // Consumer-side idempotency handles that possibility.
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: { publishedAt: new Date() },
          });

          console.log("Event published:", event.id);

          return "published";
        }, {
          // Connection acquisition and transaction execution
          // have separate deadlines. The extended acquisition
          // wait addresses the reproduced transaction startup issue.
          maxWait: 10000,
          timeout: 15000,
        });

        if (result === "retry") {
          throw new Error("Publishing failed; reconnecting");
        }

        // Avoid continuous database polling when no events
        // are currently ready for publication.
        if (result === "empty") {
          await sleep(500);
        }
      }
    } catch (error) {
      console.error("Publisher error:", error);

      // Release the failed broker connection before reconnecting.
      if (connection) {
        await connection.close().catch(() => {});
      }

      // Limit reconnect attempts during persistent
      // connection failures.
      await sleep(retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30000);
    }
  }
}

run().catch(console.error);