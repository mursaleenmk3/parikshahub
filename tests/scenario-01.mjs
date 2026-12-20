import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

// Support both local and containerized environments.
const API =
  process.env.TEST_APP_URL ?? "http://localhost:3001";

const GATEWAY =
  process.env.TEST_GATEWAY_URL ?? "http://localhost:4001";

const DB_HOST = process.env.TEST_DB_HOST ?? "localhost";
const DB_PORT = process.env.TEST_DB_PORT ?? "55432";

async function request(method, url, body, headers = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const raw = await response.text();

  try {
    return {
      status: response.status,
      data: JSON.parse(raw),
    };
  } catch {
    throw new Error(
      `${method} ${url} failed (${response.status}): ${raw}`
    );
  }
}

async function run() {
  const email = `test-${randomUUID()}@example.com`;
  const password = "TestPassword123";

  // 1. Register candidate
  const registration = await request(
    "POST",
    `${API}/auth/register`,
    {
      name: "Scenario One Candidate",
      email,
      password,
      phone: "9876543210",
      dateOfBirth: "2003-05-15",
    }
  );

  assert.equal(registration.status, 201);

  // 2. Login
  const login = await request(
    "POST",
    `${API}/auth/login`,
    { email, password }
  );

  assert.equal(login.status, 200);

  const auth = {
    Authorization: `Bearer ${login.data.token}`,
  };

  // 3. Submit application
  const application = await request(
    "POST",
    `${API}/applications`,
    {
      examId: "EXAM-2026",
      districtPreferences: [
        "Vijayapura",
        "Bagalkot",
        "Kalaburagi",
      ],
    },
    auth
  );

  assert.equal(application.status, 201);

  const applicationId = application.data.id;
  const reference = `fee-${applicationId}`;

  // 4. Simulate an ambiguous payment outcome.
  // The gateway may have charged the candidate despite timing out.
  const payment = await request(
    "POST",
    `${API}/payments/${applicationId}/pay`,
    undefined,
    {
      ...auth,
      "x-simulate-timeout": "true",
    }
  );

  assert.equal(payment.status, 202);

  console.log("PASS: Payment timeout handled");

  // 5. Verify the gateway actually charged the candidate
  const charge = await request(
    "GET",
    `${GATEWAY}/charges/${reference}`
  );

  assert.equal(charge.data.status, "PAID");

  // 6. Deliver the same success callback twice.
  // Repeated delivery must not create another payment or event.
  for (let i = 0; i < 2; i++) {
    const callback = await request(
      "POST",
      `${GATEWAY}/simulate/callback/${reference}`
    );

    assert.equal(
      callback.status,
      200,
      JSON.stringify(callback.data)
    );

    await new Promise((resolve) =>
      setTimeout(resolve, 1000)
    );
  }

  console.log("PASS: Duplicate callbacks accepted");

  // 7. Verify the final application state
  const applications = await request(
    "GET",
    `${API}/applications`,
    undefined,
    auth
  );

  const final = applications.data.find(
    (item) => item.id === applicationId
  );

  assert.ok(final, "Application not found");

  assert.equal(final.payment.status, "PAID");

  assert.equal(
    final.payment.gatewayTransactionId,
    charge.data.transactionId
  );

  assert.ok(final.eligibleAt);

  // 8. Read each service's database in the test harness
  // to independently verify the charge and event invariants.
  const appDb = new pg.Pool({
    connectionString:
      `postgresql://application_user:${encodeURIComponent(process.env.APP_DB_PASSWORD)}@${DB_HOST}:${DB_PORT}/applications_db`,
  });

  const gatewayDb = new pg.Pool({
    connectionString:
      `postgresql://gateway_user:${encodeURIComponent(process.env.GATEWAY_DB_PASSWORD)}@${DB_HOST}:${DB_PORT}/gateway_db`,
  });

  try {
    const events = await appDb.query(
      `SELECT COUNT(*)::int AS count
       FROM "OutboxEvent"
       WHERE "aggregateId" = $1
       AND "eventType" = 'ApplicationEligible'`,
      [applicationId]
    );

    const charges = await gatewayDb.query(
      `SELECT COUNT(*)::int AS count
       FROM charges
       WHERE merchant_reference = $1`,
      [reference]
    );

    assert.equal(events.rows[0].count, 1);
    assert.equal(charges.rows[0].count, 1);

    console.log("PASS: Exactly one charge");
    console.log("PASS: Exactly one eligibility event");
  } finally {
    await appDb.end();
    await gatewayDb.end();
  }

  console.log("SCENARIO 01 PASSED");
}

run().catch((error) => {
  console.error("SCENARIO FAILED:", error);
  process.exitCode = 1;
});