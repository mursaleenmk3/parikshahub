# ParikshaHub incident review — transaction startup and candidate delivery

**19 December 2026 · Windows development environment · Node 22.16.0 · Prisma 6.19.0 · PostgreSQL 16 · RabbitMQ 4.1**

## Outcome

| Finding | Severity | Evidence and disposition |
| --- | --- | --- |
| Application publisher times out acquiring a transaction | High | Reproduced four times in 15.5 seconds under accelerated connection renewal. The patched worker completed 116 polls in 120 seconds with zero errors. The restarted stack also continued polling across a normal connection change. |
| Evaluation can exhaust all candidate retries during connection renewal | High | Reproduced five P2028 errors with the exact failed bytes on private queues. The same test passed after the change. The historical exception remains unconfirmed because the old console output was lost. |
| Candidate retries lose AMQP identifiers and failure context | Medium | Reproduced missing metadata at retry count 5. Verified the patched failed delivery retained identifiers and a bounded error code. |

**Recovery was an idempotent replay.** Both `EXAM-2026` snapshots and their processing markers already existed at first inspection. The failed queue still held one matching message. The patched handler returned `duplicate: true` on recovery. The two database snapshots and processing timestamps were identical before and after. Only that delivery was acknowledged.

## Scope of changes

| File | Change |
| --- | --- |
| `services/application/src/workers/outbox.ts:52,113–117` | Give transaction acquisition 10 seconds. Retain the existing 15-second execution timeout. |
| `services/evaluation/src/candidateAllocated.ts:24,61` | Give the import transaction 10 seconds to start. Leave the execution timeout and data checks intact. |
| `services/evaluation/src/workers/candidate.ts:3,52–87` | Log attempt and identifiers, preserve AMQP metadata and attach a safe error code to retries and failed messages. |
| `tests/candidate-allocated.ts:1–61` | Exercise delayed acquisition, duplicate delivery and conflict rollback using the actual service and PostgreSQL. |
| `docs/transaction-and-candidate-incident.md` | This review. |

No changes to the frontend, Logistics, payment code, dependencies, environment files, schemas or migrations. No databases reset, tables dropped, Docker volumes removed or queues purged. The working tree had no commits and the project files were already untracked, so the snippets below document the source changes directly. Nothing was staged or committed.

## 1. Application outbox transaction startup

**Impact and location.** High. While a publisher is repeatedly reconnecting, committed eligibility events can remain unpublished and delay allocation. In `services/application/src/workers/outbox.ts:52`, Prisma failed before the transaction callback could select an event. The old options at line 113 governed execution time only.

**Original report**

```text
PrismaClientKnownRequestError: Transaction API error:
Unable to start a transaction in the given time.
Code: P2028
Location: services/application/src/workers/outbox.ts:52
```

**Reproduction log** (selected error fields and stack frame)

```text
Outbox publisher connected
Publisher error: PrismaClientKnownRequestError P2028 Unable to start a transaction in the given time.
at async run (.../services/application/src/workers/outbox.ts:52:24)
{ polls: 4, slow: 1, errors: 4, connections: 4 }
```

### Root cause and controls

Prisma’s generated runtime defaults `maxWait` to 2,000 ms. Acquiring a replacement connection through the configured `localhost:55432` repeatedly took longer than this. The startup deadline expired before the callback ran. The outer error handler then closed RabbitMQ and retried. A fresh client’s first connection can succeed despite taking over two seconds. The useful reproduction is a **warm pool replacing a connection**.

| Control | Observation |
| --- | --- |
| Name resolution and binding | Node returned `::1` before `127.0.0.1`. Compose publishes PostgreSQL on `127.0.0.1:55432` only. |
| Cold connection, same database | `localhost` took 2,118 ms to enter the callback. IPv4 took 12 ms. Subsequent warm transactions completed in 2–3 ms. |
| Test client with `max_connection_lifetime=1`, polls 1.25 s apart | Original Application options failed at 2,018 and 2,014 ms. With IPv4 the two renewals succeeded in 19 and 22 ms. With `localhost` and the new wait they succeeded in 2,075 and 2,063 ms. |
| Capacity and contention | Prisma reported a nine-connection pool for the test client. The server snapshot showed ten clients including the diagnostic session against a 100-connection maximum. No deadlocks, fatal sessions or “too many clients” errors were seen. The sampled PostgreSQL container used 0.24% CPU and about 41 MiB. These are snapshots, not a historical load trace. |
| Polling and lifecycle | All three publishers reuse a module-level Prisma client and await one poll at a time. Each sleeps 500 ms on empty results. No per-poll client creation or overlapping polling loop was found. |

The measured delay explains the failure without requiring pool exhaustion or a locked outbox row. IPv6 fallback is a likely explanation for the hostname difference. The exact network path was not traced. No global DNS, pool-size or hostname changes were made.

### Three-publisher comparison

| Property | Application before → after | Logistics | Evaluation |
| --- | --- | --- | --- |
| Transaction acquisition | 2 s default → 10 s | 10 s | 10 s |
| Execution timeout | 15 s → 15 s | 15 s | 15 s |
| Claim and idle wait | One due row, `FOR UPDATE SKIP LOCKED`, 500 ms | Same | Same |
| Confirmation and channel lifecycle | Persistent publish, `waitForConfirms()`, no separate confirm timer or mandatory-return check | 5 s confirm deadline, mandatory routing, close/return handlers | Same as Logistics |

See `services/logistics/src/workers/outbox.ts:120–224` and `services/evaluation/src/workers/outbox.ts:141–210`. The Application confirmation differences occur after acquisition. They were outside the demonstrated startup failure and remain a separate resilience consideration.

**Before**

```ts
}, { timeout: 15000 });
```

**After**

```ts
}, {
  // Acquiring a replacement connection has a separate deadline.
  maxWait: 10000,
  timeout: 15000,
});
```

This allows the measured acquisition delay without lengthening the transaction’s execution budget. The row lock, confirmation before updating `publishedAt`, retry schedule, connection cleanup and polling interval are unchanged.

**Verification.** With `max_connection_lifetime=2` on a test-only client, the patched worker completed 116 successful polls, 29 over 1.5 s, zero errors and one broker connection in 120 s. A second test held the only test connection for 2.8 s and published a real scenario 01 event on a private exchange. Exactly one persistent delivery carried the outbox ID. The database showed a publication timestamp and zero failed attempts. In the normal restarted stack the polling backend changed from PID 291 at age 298 s to PID 350 at age 11 s. The new connection continued committing. At 327 seconds the stack had one Application publisher connection log, zero P2028s and zero process exits.

## 2. CandidateAllocated retry exhaustion

**Impact and location.** High. An allocation can remain absent from scoring and the admin count if the import never commits. `services/evaluation/src/workers/candidate.ts:44` originally called the handler. `services/evaluation/src/candidateAllocated.ts:24–61` started an interactive transaction with the same two-second default.

**Original evidence.** The original worker console was lost when services restarted. No retained exception was present on the failed delivery. The following broker fields were observed directly.

```yaml
queue: evaluation.candidate-allocated.failed
x-retry-count: 5
deliveryMode: 2
eventId: 4d894c86-f1c5-4c8e-bbf9-ba5ed68f7740
applicationId: 68c0355e-20fa-4d3d-acdf-81d270804d4d
eventType: CandidateAllocated
version: 1
```

**Captured replay log** (actual pre-patch exception, shortened stack)

```text
Evaluation candidate consumer connected
Candidate import failed: PrismaClientKnownRequestError P2028 Unable to start a transaction in the given time.
at async <anonymous> (.../services/evaluation/src/workers/candidate.ts:44:26)
isolated failed delivery { 'x-retry-count': 5 } undefined undefined
[ 'P2028', 'P2028', 'P2028', 'P2028', 'P2028' ]
```

### Reproduction and diagnosis

1. Read the single failed delivery with manual acknowledgements. Check the event ID, application, version and payload against Logistics. Return the original to its queue while investigating. The existing Zod validator accepted it.
2. Copy the original body bytes into a private, exclusive test queue. Redirect only the test worker’s main and failed queue names to private queues on the same broker. Start a fresh retry sequence. The body and event ID stay unchanged.
3. Warm a separate Evaluation client, set its connection lifetime to one second and wait 1.35 s before delivery. Use the original worker, handler, actual database and the existing retry delays. The worker failed before it could even check `ProcessedEvent` on all five deliveries.
4. Repeat with the patch. The worker logged `Candidate imported: { duplicate: true }`. Both private queues ended empty. This verifies the replay path. Fresh imports were verified separately on unique test exams.

**What is confirmed.** The code and local connectivity can reproduce the precise failure pattern with a valid, unchanged event. The transaction failed after validation and before the first write. **What remains unknown.** The failed message did not preserve the old exception or indicate who had already completed the import. This experiment cannot prove all five original deliveries failed for the same reason, or establish when the dashboard originally showed one candidate.

**Before**

```ts
return prisma.$transaction(async (tx) => {
  // ProcessedEvent insert and candidate upsert
});
```

**After**

```ts
return prisma.$transaction(async (tx) => {
  // Same ProcessedEvent insert and candidate upsert
}, { maxWait: 10000 });
```

The handler still parses before opening the transaction. It inserts the event marker with `skipDuplicates`, returns on a duplicate, upserts by application ID and rejects conflicting candidate, exam or shift values. A failure rolls back both the marker and the candidate write. No validation condition was relaxed.

### Data and recovery audit

| EXAM-2026 application | Logistics event | Published UTC | Evaluation processed UTC | Shift |
| --- | --- | --- | --- | --- |
| `68c0355e-20fa-4d3d-acdf-81d270804d4d` | `4d894c86-f1c5-4c8e-bbf9-ba5ed68f7740` | 15:42:00.339 | 15:42:02.409 | 1 |
| `f91fab64-1651-4500-8a99-4f9c14689581` | `69c43f7c-6e17-42a9-97a9-06b44fc69764` | 14:23:25.755 | 14:23:27.826 | 1 |

All timestamps above are from 19 December 2026. The SQL timestamp values were interpreted as UTC consistently with Prisma. The first raw Node `pg` comparison used the Windows local time zone and shifted dates by 5 h 30 min. Explicit UTC parsing and a Prisma comparison confirmed the stored calendar dates and full event timestamp matched. No data corrections were needed.

- `services/logistics/src/runAllocation.ts:70–108` writes allocations and outbox records together. The candidate event uses a per-application deduplication key and `skipDuplicates`. `services/logistics/src/workers/outbox.ts:91–99,136–165` binds the Evaluation queue and sends a persistent, mandatory envelope with the outbox ID.
- `services/evaluation/prisma/schema.prisma:25–38,156–159` and `services/evaluation/prisma/migrations/202612190003_init/migration.sql:8–17,119–124,144–147` agree with the live primary keys on application and event IDs and the unique candidate/exam index. The three service initialization migrations were recorded as finished. The Application and Logistics outbox deduplication and due-event indexes are present in their initialization SQL at lines 84–87 and 142–145 respectively.
- Before acknowledgement, the recovery script required exactly one failed delivery, no competing failed-queue consumer, retry count 5 and an exact envelope match, including `occurredAt`, correlation ID and payload. It checked both Evaluation rows against their allocations and outbox payloads, including candidate identity, name, date of birth and shift, without printing private fields.
- The script invoked `consumeCandidateAllocated` on the original bytes, required a duplicate result and compared both rows and both event markers again. Only then did it acknowledge that delivery. No new event ID, marker deletion, manual candidate insert, blind republish or queue purge was used.
- Live `GET /api/evaluation/admin/exams/EXAM-2026/candidates` through Vite returned HTTP 200 with exactly the two IDs above. The revisions request also returned 200. The React browser test rendered **Imported candidates: 2** and **Simulated scanned responses for 2 candidates** using a read-only local copy of these API responses with names masked. The real admin key stayed server-side. This separates API authentication from rendering. The existing UI shows a count, not an individual roster (`apps/web/src/AdminPortal.tsx:61–75,491,515`).
- After restart, scenarios 02 and 04 supplied 11 fresh allocations across their own exams. The candidate worker logged 11 successful imports. The new regression also verified first import, same-ID replay, and rollback of a conflicting event.

## 3. Retry metadata loss

**Impact and location.** Medium. At `services/evaluation/src/workers/candidate.ts:51–77` before the patch, sending a new RabbitMQ message preserved the body and headers but omitted the AMQP message ID, correlation ID and content type. When console logs were lost, operators had no error code on the delivery. The JSON event ID survived, so database deduplication still worked.

**Before** (send options and observed fields)

```ts
{
  persistent: true,
  headers: {
    ...message.properties.headers,
    "x-retry-count": retries + 1,
  },
}
```

```text
isolated failed delivery { 'x-retry-count': 5 } undefined undefined
```

**After** (selected lines 56–82)

```ts
const code = error instanceof Prisma.PrismaClientKnownRequestError
  ? error.code
  : "IMPORT_FAILED";

// sendToQueue options
{
  persistent: true,
  messageId: message.properties.messageId,
  correlationId: message.properties.correlationId,
  contentType: message.properties.contentType,
  headers: {
    ...message.properties.headers,
    "x-retry-count": retries + 1,
    "x-last-error-code": code,
  },
}
```

The retry log includes the message ID, attempt number and code. The new header contains a Prisma code or a generic fallback. No exception text, connection string or candidate details are added to broker headers. The 1, 2, 4 and 8 second delays, five total attempts, prefetch of one, persistence, publisher confirms and acknowledgement order are unchanged.

**Verification.** On private queues, a test started at retry count 4 and held the test client’s sole connection for 12.5 s. The new 10-second bound expired as intended. The fifth delivery retained the original content, message ID, correlation ID, JSON content type and persistence. The worker logged attempt 5 with P2028. The failed headers were:

```text
{ 'x-last-error-code': 'P2028', 'x-retry-count': 5 }
```

## Verification record

| Check | Result |
| --- | --- |
| 01 · payment timeout and duplicate callbacks | Passed twice. One charge, one eligibility event. Used a separate PostgreSQL 16 container with RAM-backed storage, generated test credentials and isolated ports. Only endpoint addresses in the scenario were substituted in memory. No extra demo application was created. |
| 02 · allocation | Passed. Deterministic ordering, accessibility, capacity, district and time priority, no duplicate seats. |
| 04 · crash and recovery | Passed. Verified zero admit consumers before starting. Only the Logistics publisher ran alongside the test. Killed the test worker at 4/8. Recovered all eight unique records and PDFs. Repeated batch generated no new jobs. |
| 07 · scanning | Passed. Resume, missing and duplicate chunks, four processed sheets, cross-hub deduplication. |
| 10 · revision | Passed. Rescoring, history, corrected marks, dropped question, normalization, merit order and explanations. |
| `tests/candidate-allocated.ts` | TAP 1 passed, 0 failed. A 2.5 s hold on a one-connection test pool exceeded the old acquisition budget. One marker and one unchanged candidate remained after replay and conflict. |
| TypeScript | Exit 0 for Evaluation, tests and the Application worker. |
| Restart and final checks | `npm run dev:all` relaunched in the background. All 14 services produced startup output. After 398 s, one Application publisher connection, zero P2028s and zero process exits. All 12 RabbitMQ queues had zero ready and unacknowledged messages. Each of six work queues had one consumer. Pending outbox counts were zero of 4 Application, 45 Logistics and 13 Evaluation records. |

### Commands and independent checks

From the repository root, the following are the command forms used for diagnostics and tests. Temporary Node harnesses supplied service settings in memory and filtered output. The standard root `npm test` script is a placeholder. Use the individual commands below.

```powershell
docker compose ps
docker compose logs --no-color postgres | Select-String 'ERROR:|FATAL:|WARNING:|too many clients'
docker compose logs --no-color rabbitmq | Select-String 'missed heartbeats|alarm|unexpectedly closed'
docker stats --no-stream
docker compose exec -T rabbitmq rabbitmqctl -q list_queues name messages_ready messages_unacknowledged consumers
docker compose exec -T postgres psql -U postgres -d postgres -c "SELECT datname,numbackends,deadlocks,sessions_fatal FROM pg_stat_database"
node_modules/.bin/tsc.cmd --noEmit -p services/evaluation
node_modules/.bin/tsc.cmd --noEmit -p tests
node_modules/.bin/tsc.cmd --noEmit --strict --target ES2022 --module NodeNext --skipLibCheck --types node services/application/src/workers/outbox.ts
node --env-file=services/evaluation/.env --import tsx --test tests/candidate-allocated.ts
```

Scenario 04 requires a separate run. Stop the development processes first and confirm that `logistics.admit-card-jobs` has zero consumers and no pending jobs. Keep Docker up. Run the Logistics outbox in one terminal and scenario 04 in another. Stop that standalone publisher when the test exits, before starting `dev:all`.

```powershell
node --env-file=services/logistics/.env --import tsx services/logistics/src/workers/outbox.ts
# In the second terminal
node --env-file=services/logistics/.env --import tsx tests/scenario-04.ts
```

With the full stack running, use separate terminals for the stack and tests. The target environment already has the stack running. Avoid starting a second copy.

```powershell
npm run dev:all
# In the test terminal
node --env-file=services/logistics/.env --import tsx tests/scenario-02.ts
node --env-file=services/evaluation/.env --import tsx tests/scenario-07.ts
node --env-file=services/evaluation/.env --import tsx tests/scenario-10.ts
```

Scenario 01 was executed with `node --input-type=module -` using the contents of `tests/scenario-01.mjs` with only host/port replacements. The isolated Application and gateway ran via `node --import tsx src/index.ts` from their workspaces on ports 34001 and 34002. PostgreSQL used a dynamically assigned loopback port. The ordinary equivalent, `node --env-file=.env tests/scenario-01.mjs`, writes a new `EXAM-2026` applicant to whichever stack it targets. Use an isolated test stack for that command.

To repeat the accelerated Application check on an **idle test stack**, start one publisher with a process-local connection lifetime. This example uses the same polling code with a two-second lifetime. It can publish any due event, so use an isolated database and broker. Stop after observing the test window. The measurement harness also counted resolved transactions, durations and error codes in memory.

```powershell
node --env-file=services/application/.env --require tsx/cjs -e "const u=new URL(process.env.DATABASE_URL); u.searchParams.set('max_connection_lifetime','2'); process.env.DATABASE_URL=u.href; require('./services/application/src/workers/outbox.ts')"
```

Representative read-only cross-checks, run in their respective databases:

```sql
-- applications_db
SELECT count(*) AS total, count(*) FILTER (WHERE "publishedAt" IS NULL) AS pending
FROM "OutboxEvent";

-- logistics_db
SELECT a."applicationId", o.id, o."publishedAt", o.attempts
FROM "Allocation" a
JOIN "EligibleApplication" e ON e.id = a."applicationId"
LEFT JOIN "OutboxEvent" o ON o."aggregateId" = a."applicationId"
  AND o."eventType" = 'CandidateAllocated'
WHERE e."examId" = 'EXAM-2026';

-- evaluation_db
SELECT "applicationId", "shiftNumber" FROM "EvaluationCandidate"
WHERE "examId" = 'EXAM-2026' ORDER BY 1;
SELECT "eventId", "processedAt" FROM "ProcessedEvent"
WHERE "eventId" IN ('4d894c86-f1c5-4c8e-bbf9-ba5ed68f7740',
                    '69c43f7c-6e17-42a9-97a9-06b44fc69764');
```

## Limitations and operational notes

- The controlled replay proves a reproducible failure mechanism. Establishing the original incident’s exact exception and the reason the row was already present would require contemporaneous worker or audit logs. The original delivery is now acknowledged. The Logistics outbox retains the source event.
- The 10-second wait remains finite. A longer outage can still exhaust retries. Publisher confirms and database commit are separate steps. A crash between them can cause redelivery, so consumers still need idempotency.
- No production load test or long-duration availability guarantee is implied. Other code paths with default transaction options were outside the demonstrated failures.
- Existing synthetic scenario records and PDFs remain under their unique test exams. The regression adds a unique `IMPORT-TEST-*` candidate and marker on each run. The isolated scenario 01 container stopped after each run. The restored background stack writes to Git-ignored `dev-verification.log` and `dev-verification-error.log`. Keep raw logs and environment files private.
