import "dotenv/config";
import amqp from "amqplib";
import { z } from "zod";
import { prisma } from "../db";

const QUEUE = "logistics.application-eligible";
const DLQ = `${QUEUE}.failed`;

const eventSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.literal("ApplicationEligible"),
  version: z.literal(1),
  correlationId: z.string(),
  payload: z.object({
    applicationId: z.string(),
    candidateId: z.string(),
    examId: z.string(),
    candidateName: z.string(),
    dateOfBirth: z.string(),
    photoKey: z.string().nullable(),
    districtPreferences: z.array(z.string()),
    requiresGroundFloor: z.boolean(),
    requiresScribe: z.boolean(),
    submittedAt: z.string(),
  }),
});

const sleep = (ms: number) =>
  new Promise(resolve => setTimeout(resolve, ms));

async function run() {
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

      await channel.assertQueue(QUEUE, { durable: true });
      await channel.assertQueue(DLQ, { durable: true });

      await channel.bindQueue(
        QUEUE,
        "parikshahub.events",
        "ApplicationEligible"
      );

      await channel.prefetch(1);

      console.log("Eligibility consumer connected");

      await channel.consume(QUEUE, async (msg) => {
        if (!msg) return;

        try {
          const event = eventSchema.parse(
            JSON.parse(msg.content.toString())
          );

          const { applicationId, dateOfBirth, submittedAt, ...data } =
            event.payload;

          await prisma.$transaction(async (tx) => {
            const processed = await tx.processedEvent.createMany({
              data: [{ eventId: event.eventId }],
              skipDuplicates: true,
            });

            if (processed.count === 0) return;

            await tx.eligibleApplication.upsert({
              where: { id: applicationId },
              update: {},
              create: {
                id: applicationId,
                ...data,
                dateOfBirth: new Date(dateOfBirth),
                submittedAt: new Date(submittedAt),
              },
            });
          });

          channel.ack(msg);

          console.log("Eligibility event handled:", event.eventId);

        } catch (error) {
          console.error("Consumer processing failed:", error);

          const retries = Number(
            msg.properties.headers?.["x-retry-count"] || 0
          );

          try {
            const destination = retries < 4 ? QUEUE : DLQ;

            if (retries < 4) {
              await sleep(1000 * 2 ** retries);
            }

            channel.sendToQueue(destination, msg.content, {
              persistent: true,
              messageId: msg.properties.messageId,
              correlationId: msg.properties.correlationId,
              headers: {
                ...msg.properties.headers,
                "x-retry-count": retries + 1,
              },
            });

            await channel.waitForConfirms();
            channel.ack(msg);
          } catch {
            try {
              channel.nack(msg, false, true);
            } catch {
              // Closed connection will requeue unacknowledged messages.
            }
          }
        }
      }, { noAck: false });

      await new Promise<void>((resolve) => {
        connection!.once("close", () => resolve());
        channel.once("close", () => resolve());
      });

    } catch (error) {
      console.error(error);
    } finally {
      if (connection) {
        await connection.close().catch(() => {});
      }
    }

    await sleep(2000);
  }
}

run().catch(console.error);