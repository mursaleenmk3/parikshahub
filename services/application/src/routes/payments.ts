import { Router } from "express";
import { prisma } from "../db";
import { requireAuth } from "../middleware/requireAuth";
import { confirmPayment, paidChargeSchema } from "../payment";
import { createHmac, timingSafeEqual } from "node:crypto";
const router = Router();

router.post("/:applicationId/pay", requireAuth, async (req, res) => {
    const applicationId = req.params.applicationId;

if (typeof applicationId !== "string") {
  return res.status(400).json({
    message: "Invalid application ID",
  });
}
 const application = await prisma.application.findFirst({
  where: {
    id: applicationId,
    candidateId: res.locals.candidateId,
  },
});

  if (!application) {
    return res.status(404).json({
      message: "Application not found",
    });
  }

  if (application.feeWaived) {
    return res.status(409).json({
      message: "Payment not required",
    });
  }

  await prisma.payment.createMany({
    data: [{
      applicationId: application.id,
      merchantReference: `fee-${application.id}`,
      amountPaise: application.feePaise,
    }],
    skipDuplicates: true,
  });

  const payment = await prisma.payment.findUniqueOrThrow({
    where: { applicationId: application.id },
  });

  if (payment.status === "PAID") {
    return res.json(payment);
  }

  try {
    const response = await fetch(
      `${process.env.GATEWAY_URL}/charges`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          merchantReference: payment.merchantReference,
          amountPaise: payment.amountPaise,
          simulateTimeout:
            process.env.ENABLE_FAULT_INJECTION === "true" &&
            req.headers["x-simulate-timeout"] === "true",
        }),
        signal: AbortSignal.timeout(1500),
      }
    );

    if (!response.ok) {
      throw new Error("Gateway request failed");
    }

    const charge = paidChargeSchema.parse(await response.json());

    if (charge.merchantReference !== payment.merchantReference) {
      throw new Error("Payment reference mismatch");
    }

    const confirmed = await confirmPayment(charge);

    return res.json(confirmed);
  } catch {
    await prisma.payment.updateMany({
      where: {
        id: payment.id,
        status: { not: "PAID" },
      },
      data: { status: "UNKNOWN" },
    });

    return res.status(202).json({
      message: "Payment verification pending. Do not pay again.",
    });
  }
});
router.post("/:applicationId/reconcile", requireAuth, async (req, res) => {
  const applicationId = req.params.applicationId;

  if (typeof applicationId !== "string") {
    return res.status(400).json({
      message: "Invalid application ID",
    });
  }

  const payment = await prisma.payment.findFirst({
    where: {
      applicationId,
      application: {
        candidateId: res.locals.candidateId,
      },
    },
  });

  if (!payment) {
    return res.status(404).json({
      message: "Payment not found",
    });
  }

  if (payment.status === "PAID") {
    return res.json(payment);
  }

  try {
    const response = await fetch(
      `${process.env.GATEWAY_URL}/charges/${encodeURIComponent(payment.merchantReference)}`,
      { signal: AbortSignal.timeout(3000) }
    );

    if (!response.ok) {
      throw new Error("Gateway verification unavailable");
    }

    const charge = paidChargeSchema.parse(await response.json());

    if (charge.merchantReference !== payment.merchantReference) {
      throw new Error("Payment reference mismatch");
    }

    const confirmed = await confirmPayment(charge);

    return res.json(confirmed);
  } catch {
    return res.status(202).json({
      message: "Payment verification still pending",
    });
  }
});
router.post("/callback", async (req, res) => {
  const result = paidChargeSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      message: "Invalid callback",
    });
  }

  const charge = result.data;
  const signature = req.headers["x-gateway-signature"];

  if (
    typeof signature !== "string" ||
    !/^[a-f0-9]{64}$/i.test(signature)
  ) {
    return res.status(401).json({
      message: "Invalid signature",
    });
  }

  const message = JSON.stringify([
    charge.merchantReference,
    charge.transactionId,
    charge.amountPaise,
    charge.status,
  ]);

  const expected = createHmac(
    "sha256",
    process.env.GATEWAY_CALLBACK_SECRET!
  ).update(message).digest("hex");

  if (!timingSafeEqual(
    Buffer.from(signature, "hex"),
    Buffer.from(expected, "hex")
  )) {
    return res.status(401).json({
      message: "Invalid gateway signature",
    });
  }

  await confirmPayment(charge);

  return res.json({
    message: "Callback processed",
  });
});
export default router;