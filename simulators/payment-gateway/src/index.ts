import "dotenv/config";
import express from "express";
import { Pool } from "pg";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

app.use(express.json());

const chargeSchema = z.object({
  merchantReference: z.string().min(1),
  amountPaise: z.number().int().positive(),
  simulateTimeout: z.boolean().default(false),
});

const columns = `
  merchant_reference AS "merchantReference",
  transaction_id AS "transactionId",
  amount_paise AS "amountPaise",
  charged_at AS "chargedAt"
`;

app.post("/charges", async (req, res) => {
  const result = chargeSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      message: "Invalid payment request",
    });
  }

  const { merchantReference, amountPaise, simulateTimeout } =
    result.data;

  const inserted = await pool.query(
    `INSERT INTO charges
      (merchant_reference, transaction_id, amount_paise)
     VALUES ($1, $2, $3)
     ON CONFLICT (merchant_reference) DO NOTHING
     RETURNING ${columns}`,
    [merchantReference, randomUUID(), amountPaise]
  );

  const charge = inserted.rows[0] || (
    await pool.query(
      `SELECT ${columns}
       FROM charges WHERE merchant_reference = $1`,
      [merchantReference]
    )
  ).rows[0];

  if (charge.amountPaise !== amountPaise) {
    return res.status(409).json({
      message: "Payment reference amount mismatch",
    });
  }

  if (simulateTimeout) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  return res.json({
    ...charge,
    status: "PAID",
  });
});

app.get("/charges/:reference", async (req, res) => {
  const result = await pool.query(
    `SELECT ${columns}
     FROM charges WHERE merchant_reference = $1`,
    [req.params.reference]
  );

  if (!result.rows[0]) {
    return res.status(404).json({ message: "Payment not found" });
  }

  return res.json({
    ...result.rows[0],
    status: "PAID",
  });
});
app.post("/simulate/callback/:reference", async (req, res) => {
  const result = await pool.query(
    `SELECT ${columns}
     FROM charges WHERE merchant_reference = $1`,
    [req.params.reference]
  );

  if (!result.rows[0]) {
    return res.status(404).json({
      message: "Payment not found",
    });
  }

  const charge = {
    ...result.rows[0],
    status: "PAID",
  };

  const message = JSON.stringify([
    charge.merchantReference,
    charge.transactionId,
    charge.amountPaise,
    charge.status,
  ]);

  const signature = createHmac(
    "sha256",
    process.env.GATEWAY_CALLBACK_SECRET!
  ).update(message).digest("hex");

  const response = await fetch(
    process.env.APPLICATION_CALLBACK_URL!,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-gateway-signature": signature,
      },
      body: JSON.stringify(charge),
    }
  );

 return res.status(response.ok ? 200 : 502).json({
  callbackResponse: response.status,
  callbackBody: await response.text(),
});
});
async function start() {
  const migration = readFileSync(
    "migrations/001_init.sql",
    "utf8"
  );

  await pool.query(migration);

  app.listen(Number(process.env.PORT || 4001), () => {
    console.log("Payment gateway simulator running");
  });
}

start().catch(console.error);