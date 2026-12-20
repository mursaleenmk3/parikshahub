import "dotenv/config";
import express, {
  Request,
  Response,
  NextFunction,
} from "express";
import { z } from "zod";

import { prisma } from "./db";
import { requireAuth } from "./middleware/requireAuth";

import {
  initializeBatch,
  uploadChunk,
  getBatchStatus,
  finalizeBatch,
} from "./batchUpload";

import { createAnswerKey } from "./answerKeys";
import { requestResultRevision } from "./requestResultRevision";
import { getScoreComparison } from "./scoreComparison";

import {
  schedulePublication,
  publishDueResults,
} from "./publication";

import { now, setClock } from "./clock";

const app = express();

app.use(express.json({ limit: "1mb" }));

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
    service: "evaluation",
  });
});

// Admin: view allocated candidates
app.get(
  "/admin/exams/:examId/candidates",
  requireAdmin,
  async (req, res) => {
    const examId = z.string().parse(req.params.examId);

    const candidates = await prisma.evaluationCandidate.findMany({
      where: { examId },
      select: {
        applicationId: true,
        candidateName: true,
        shiftNumber: true,
      },
    });

    res.json(candidates);
  }
);

// Admin: initialize or resume batch
app.post(
  "/admin/batches",
  requireAdmin,
  async (req, res) => {
    res.json(await initializeBatch(req.body));
  }
);

// Admin: upload binary chunk
app.put(
  "/admin/batches/:batchId/chunks/:chunkNumber",
  requireAdmin,

  express.raw({
    type: "application/octet-stream",
    limit: "1mb",
  }),

  async (req, res) => {
    const batchId = z.string().uuid().parse(
      req.params.batchId
    );

    const chunkNumber = z.coerce.number()
      .int()
      .nonnegative()
      .parse(req.params.chunkNumber);

    const checksum = z.string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(req.header("x-chunk-checksum"));

    if (!Buffer.isBuffer(req.body)) {
      return res.status(400).json({
        message: "Binary chunk required",
      });
    }

    res.json(
      await uploadChunk(
        batchId,
        chunkNumber,
        req.body,
        checksum
      )
    );
  }
);

// Admin: get missing chunks and status
app.get(
  "/admin/batches/:batchId",
  requireAdmin,
  async (req, res) => {
    const batchId = z.string().parse(req.params.batchId);

    res.json(await getBatchStatus(batchId));
  }
);

// Admin: complete upload
app.post(
  "/admin/batches/:batchId/finalize",
  requireAdmin,
  async (req, res) => {
    const batchId = z.string().parse(req.params.batchId);

    res.status(202).json(
      await finalizeBatch(batchId)
    );
  }
);

// Admin: create versioned answer key
app.post("/admin/keys", requireAdmin, async (req, res) => {
  const data = z.object({
    examId: z.string().min(1),
    shiftNumber: z.number().int(),
    questions: z.unknown(),
    isFinal: z.boolean(),
    reason: z.string().optional(),
  }).parse(req.body);

  const key = await createAnswerKey(
    data.examId,
    data.shiftNumber,
    data.questions,
    data.isFinal,
    data.reason
  );

  res.status(201).json(key);
});

// Admin: request scoring or rescoring
app.post(
  "/admin/results/revisions",
  requireAdmin,
  async (req, res) => {
    const data = z.object({
      examId: z.string().min(1),
      reason: z.string().min(1),
    }).parse(req.body);

    const revision = await requestResultRevision(
      data.examId,
      data.reason
    );

    res.status(202).json(revision);
  }
);

// Admin: view result revisions
app.get(
  "/admin/exams/:examId/revisions",
  requireAdmin,
  async (req, res) => {
    const examId = z.string().parse(req.params.examId);

    res.json(
      await prisma.resultRevision.findMany({
        where: { examId },
        orderBy: { version: "desc" },
      })
    );
  }
);

// Admin: schedule result publication
app.post(
  "/admin/results/:revisionId/schedule",
  requireAdmin,
  async (req, res) => {
    const revisionId = z.string().parse(
      req.params.revisionId
    );

    const data = z.object({
      scheduledAt: z.string().datetime({ offset: true }),
    }).parse(req.body);

    await schedulePublication(
      revisionId,
      new Date(data.scheduledAt)
    );

    await publishDueResults();

    res.json(
      await prisma.resultRevision.findUnique({
        where: { id: revisionId },
      })
    );
  }
);

// Admin: controllable clock for local testing
app.post("/admin/clock", requireAdmin, async (req, res) => {
  if (process.env.ENABLE_FAULT_INJECTION !== "true") {
    return res.status(403).json({
      message: "Clock override disabled",
    });
  }

  const data = z.object({
    time: z.string().datetime({ offset: true }).nullable(),
  }).parse(req.body);

  setClock(data.time ? new Date(data.time) : null);

  await publishDueResults();

  res.json({ now: now() });
});

// Candidate: view own published result
app.get(
  "/candidate/results/:applicationId",
  requireAuth,
  async (req, res) => {
    const applicationId = z.string().parse(
      req.params.applicationId
    );

    const candidate = await prisma.evaluationCandidate.findFirst({
      where: {
        applicationId,
        candidateId: res.locals.candidateId,
      },
    });

    if (!candidate) {
      return res.status(404).json({
        message: "Candidate not found",
      });
    }

    const currentTime = now();

    const revision = await prisma.resultRevision.findFirst({
      where: {
        examId: candidate.examId,
        status: "PUBLISHED",
        publishedAt: { lte: currentTime },
        scheduledAt: { lte: currentTime },
      },
      orderBy: { version: "desc" },
    });

    if (!revision) {
      return res.status(202).json({
        message: "Result not published yet",
      });
    }

    const entry = await prisma.resultEntry.findUnique({
      where: {
        revisionId_applicationId: {
          revisionId: revision.id,
          applicationId,
        },
      },
    });

    if (!entry) {
      return res.status(404).json({
        message: "Result entry not available",
      });
    }

    const result = await getScoreComparison(
      applicationId,
      revision.id,
      currentTime
    );

    res.json({
      revisionVersion: revision.version,
      ...result,
    });
  }
);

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

// Scheduled publication checker
let publishing = false;

setInterval(async () => {
  if (publishing) return;

  publishing = true;

  try {
    await publishDueResults();
  } catch (error) {
    console.error("Publication checker failed:", error);
  } finally {
    publishing = false;
  }
}, 1000);

app.listen(Number(process.env.PORT ?? 3003), () => {
  console.log("Evaluation API running on port 3003");
});