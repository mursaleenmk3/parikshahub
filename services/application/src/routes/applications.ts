import { Router } from "express";
import { z } from "zod";
import { Prisma } from "../../generated/prisma";
import { prisma } from "../db";
import { requireAuth } from "../middleware/requireAuth";

const router = Router();

router.use(requireAuth);

const applicationSchema = z.object({
  examId: z.literal("EXAM-2026"),
  districtPreferences: z.array(
    z.string().trim().min(1)
  ).length(3).refine(
    (districts) => new Set(districts).size === 3,
    "District preferences must be unique"
  ),
  requiresGroundFloor: z.boolean().default(false),
  requiresScribe: z.boolean().default(false),
});

router.post("/", async (req, res) => {
  const result = applicationSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      errors: result.error.flatten(),
    });
  }

  try {
    const application = await prisma.application.create({
      data: {
        ...result.data,
        candidateId: res.locals.candidateId,
        feePaise: 50000,
      },
    });

    return res.status(201).json(application);
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        message: "Application already submitted",
      });
    }

    return res.status(500).json({
      message: "Application submission failed",
    });
  }
});

router.get("/", async (_req, res) => {
  const applications = await prisma.application.findMany({
    where: {
      candidateId: res.locals.candidateId,
    },
    include: {
      payment: true,
    },
  });

  return res.json(applications);
});

export default router;