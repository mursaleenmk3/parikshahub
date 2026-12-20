import "dotenv/config";
import express, {
  Request,
  Response,
  NextFunction,
} from "express";

import { z } from "zod";
import { GetObjectCommand } from "@aws-sdk/client-s3";

import { prisma } from "./db";
import { requireAuth } from "./middleware/requireAuth";
import { requestAdmitCards } from "./requestAdmitCards";
import { s3, bucket } from "./storage";

const app = express();

app.use(express.json());

const examSchema = z.object({
  examId: z.string().min(1),
});

// Local admin authorization
function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (
    !process.env.ADMIN_API_KEY ||
    req.header("x-admin-key") !== process.env.ADMIN_API_KEY
  ) {
    return res.status(401).json({
      message: "Unauthorized admin",
    });
  }

  next();
}

// Health check
app.get("/health", async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;

  res.json({
    status: "ok",
    service: "logistics",
  });
});

// Admin: request allocation
app.post("/admin/allocate", requireAdmin, async (req, res) => {
  const { examId } = examSchema.parse(req.body);

  const run = await prisma.$transaction(async (tx) => {
    const allocationRun = await tx.allocationRun.create({
      data: {
        examId,
        status: "PENDING",
      },
    });

    await tx.outboxEvent.create({
      data: {
        eventType: "AllocationRequested",
        aggregateId: allocationRun.id,
        correlationId: allocationRun.id,
        dedupeKey: `allocation-${allocationRun.id}`,
        payload: {
          runId: allocationRun.id,
          examId,
        },
      },
    });

    return allocationRun;
  });

  res.status(202).json(run);
});

// Admin: generate admit cards
app.post(
  "/admin/admit-cards",
  requireAdmin,
  async (req, res) => {
    const { examId } = examSchema.parse(req.body);

    const result = await requestAdmitCards(examId);

    res.status(202).json(result);
  }
);

// Admin: check allocation job status
app.get(
  "/admin/allocation-runs/:runId",
  requireAdmin,
  async (req, res) => {
    const runId = z.string().parse(req.params.runId);

    const run = await prisma.allocationRun.findUnique({
      where: { id: runId },
    });

    if (!run) {
      return res.status(404).json({
        message: "Allocation run not found",
      });
    }

    res.json(run);
  }
);

// Candidate: view own allocation and admit card status
app.get(
  "/candidate/allocations",
  requireAuth,
  async (_req, res) => {
    const records = await prisma.eligibleApplication.findMany({
      where: {
        candidateId: res.locals.candidateId,
      },
      include: {
        allocation: {
          include: {
            seat: {
              include: {
                centreShift: {
                  include: {
                    centre: true,
                  },
                },
              },
            },
          },
        },
        admitCards: {
          orderBy: { version: "desc" },
          take: 1,
          select: {
            status: true,
            version: true,
            readyAt: true,
            revokedAt: true,
          },
        },
      },
    });

    res.json(records);
  }
);

// Candidate: securely download own admit card
app.get(
  "/candidate/admit-cards/:applicationId/download",
  requireAuth,
  async (req, res) => {
    const applicationId = z.string().parse(
      req.params.applicationId
    );

    const card = await prisma.admitCard.findFirst({
      where: {
        applicationId,
        application: {
          candidateId: res.locals.candidateId,
        },
      },
      orderBy: { version: "desc" },
    });

    if (!card) {
      return res.status(404).json({
        message: "Admit card not found",
      });
    }

    if (
      card.status !== "READY" ||
      card.revokedAt ||
      !card.objectKey
    ) {
      return res.status(409).json({
        message: "Admit card is not available",
      });
    }

    const response = await s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: card.objectKey,
      })
    );

    if (!response.Body) {
      throw new Error("PDF file unavailable");
    }

    const pdf = Buffer.from(
      await response.Body.transformToByteArray()
    );

    res.setHeader("Content-Type", "application/pdf");

    res.setHeader(
      "Content-Disposition",
      'attachment; filename="admit-card.pdf"'
    );

    res.send(pdf);
  }
);

// Public QR verification
app.get("/verify/admit-card/:token", async (req, res) => {
  const token = z.string().parse(req.params.token);

  const card = await prisma.admitCard.findUnique({
    where: { qrToken: token },
  });

  if (!card || card.revokedAt || card.status !== "READY") {
    return res.json({ valid: false });
  }

  const latest = await prisma.admitCard.findFirst({
    where: {
      applicationId: card.applicationId,
    },
    orderBy: { version: "desc" },
  });

  res.json({
    valid: latest?.id === card.id,
  });
});

// Centralized error handler
app.use(
  (
    error: unknown,
    _req: Request,
    res: Response,
    _next: NextFunction
  ) => {
    console.error(error);

    if (error instanceof z.ZodError) {
      return res.status(400).json({
        message: "Invalid request",
      });
    }

    res.status(500).json({
      message: "Internal server error",
    });
  }
);

app.listen(Number(process.env.PORT ?? 3002), () => {
  console.log("Logistics API running on port 3002");
});