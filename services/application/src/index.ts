import "dotenv/config";
import express from "express";
import pino from "pino";
import { prisma } from "./db";
import authRouter from "./routes/auth";
import applicationRouter from "./routes/applications";
import paymentRouter from "./routes/payments";
const app = express();
const logger = pino({ name: "application-service" });

const PORT = Number(process.env.PORT || 3001);

app.use(express.json());
app.use("/auth", authRouter);
app.use("/applications", applicationRouter);
app.use("/payments", paymentRouter);
app.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;

    res.json({
      service: "application-service",
      status: "healthy",
      database: "connected",
    });
  } catch {
    res.status(503).json({
      status: "unhealthy",
      database: "unavailable",
    });
  }
});

app.listen(PORT, () => {
  logger.info({ port: PORT }, "Application service started");
});