# ParikshaHub — Operations and Capacity Planning

## 1. Local Deployment

### Requirements

- Docker
- Docker Compose

### Start the Platform

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml up --build -d
```

The bootstrap container initializes the database schemas and seeds
examination centres, shifts and seats.

### Local Endpoints

| Component | Address |
|---|---|
| Web application | http://localhost:5173 |
| Application API | http://localhost:3001 |
| Logistics API | http://localhost:3002 |
| Evaluation API | http://localhost:3003 |
| Payment simulator | http://localhost:4001 |
| RabbitMQ management | http://localhost:15673 |
| PostgreSQL | localhost:55432 |
| Object storage | http://localhost:9002 |
| Redis | localhost:6380 |

These endpoints and demonstration credentials are intended for
local development, not public production exposure.

### Verify Containers

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml ps -a
```

The bootstrap container should exit successfully.
Long-running APIs and workers should remain active.

### Stop the Platform

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml stop
```

Persistent database, broker and object storage volumes are preserved.

Avoid deleting volumes unless a deliberate environment reset is required.

---

## 2. Independent Worker Operations

The application separates HTTP APIs from asynchronous processing.

### Scale Admit Card Workers

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml up -d --no-build --scale admit-worker=2 admit-worker
```

### Scale Scoring Workers

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml up -d --no-build --scale scoring-worker=2 scoring-worker
```

### Restart an Individual Component

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml restart admit-worker
```

Independent admit card worker restart and two concurrent worker
instances were verified.

Scaling other worker types is supported by the container separation,
but their production scaling efficiency has not been measured.

Candidate-facing API replicas would require a load balancer or
reverse proxy rather than duplicate fixed host ports.

---

## 3. Queue Inspection

Inspect active consumers and pending deliveries:

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml exec -T -u rabbitmq rabbitmq rabbitmqctl -q list_queues name messages_ready messages_unacknowledged consumers
```

| Metric | Meaning |
|---|---|
| messages_ready | Jobs waiting for processing |
| messages_unacknowledged | Jobs delivered but not acknowledged |
| consumers | Active workers consuming the queue |

A growing queue can indicate insufficient processing capacity.

A non-empty failed queue requires investigation.

---

## 4. Worker Recovery and Safe Shutdown

### Unexpected Termination

The admit card crash-recovery scenario creates eight generation jobs.

The worker is terminated after four admit cards are completed.
A replacement worker then processes the remaining work.

Verified outcomes:

- All eight admit cards recovered.
- No duplicate admit card records.
- No duplicate object identifiers.
- All generated PDFs available in object storage.
- Repeated generation requests do not produce duplicate jobs.

### Planned Shutdown

For a controlled worker shutdown:

1. Pause new requests that enqueue work for the target worker.
2. Allow relevant outbox records to be published.
3. Inspect pending and unacknowledged queue messages.
4. Wait for the queue to drain.
5. Stop or restart the worker.
6. Verify consumer reconnection and job processing.

Do not purge queues to resolve a processing failure.

### Failed-Message Recovery

Inspect the failed event, its identifier, retry history and
corresponding database state.

Replay only after confirming that the original failure has been
resolved and that repeating the operation is safe.

Preserve the original event identifier during recovery.

---

## 5. Benchmark Environment

Performance measurements were collected using a local development
environment with Node.js, PostgreSQL, RabbitMQ and S3-compatible
object storage.

The service components and workers ran locally, while infrastructure
dependencies ran through Docker.

The measurements represent reduced synthetic workloads.

They are not production capacity commitments.

---

## 6. Admit Card Performance

### Generation Benchmark

| Metric | One worker | Two workers |
|---|---:|---:|
| Candidates | 50 | 50 |
| Total duration | 12.40 s | 4.81 s |
| Generation throughput | 4.03 PDFs/s | 10.39 PDFs/s |

Observed throughput improvement: approximately **2.58x**.

The improvement may also reflect differences in connection warmth,
runtime overhead and local machine load.

It does not establish linear worker scaling.

### Authenticated Download Benchmark

| Metric | First run | Second run |
|---|---:|---:|
| Requests | 200 | 200 |
| Concurrency | 10 | 10 |
| Successful | 200 | 200 |
| Failed | 0 | 0 |
| Duration | 5.39 s | 4.27 s |
| Requests/sec | 37.11 | 46.85 |
| P50 latency | 28.07 ms | 10.93 ms |
| P95 latency | 1047.38 ms | 72.10 ms |
| P99 latency | 4558.65 ms | 4208.79 ms |

All downloads succeeded, although high tail latency remains
an important performance concern.

---

## 7. Result-Day Performance

| Concurrency | Requests | Successful | Req/s | P50 | P95 | P99 |
|---:|---:|---:|---:|---:|---:|---:|
| 10 | 200 | 200 | 92.47 | 25.86 ms | 73.22 ms | 2129.48 ms |
| 25 | 300 | 300 | 155.96 | 147.02 ms | 235.29 ms | 260.28 ms |
| 50 | 500 | 500 | 184.58 | 246.05 ms | 426.31 ms | 442.47 ms |

Total successful requests: **1,000/1,000**.

Each response was checked against the expected published result values.

The benchmark repeatedly queried three unique candidate results.
A production-sized dataset would introduce different database,
memory and caching behavior.

---

## 8. Reproducing Local Benchmarks

Prerequisites: Node.js 22, npm and Docker.

Start the local development stack:

```bash
npm run start:local
```

Run the admit card benchmark in another terminal:

```bash
node --env-file=services/logistics/.env --import tsx tests/load-admit.ts
```

For a two-worker comparison, start another admit card worker:

```bash
npm run admit-worker -w services/logistics
```

Repeat the benchmark and compare throughput.

After creating and publishing demonstration examination results,
run the result lookup benchmark:

```bash
node --env-file=services/evaluation/.env --import tsx tests/load-results.ts
```

These commands reproduce the benchmark path used for the recorded
local measurements.

Do not run the host application stack alongside the containerized
application stack on the same ports.

Load tests create synthetic records or use existing demonstration
results. They should not target production data.

---

## 9. Production Capacity Analysis

### Admit Card Generation

Target population: 900,000 candidates.

At the measured one-worker throughput:

```text
900,000 / 4.03 / 3600 = approximately 62 hours
```

At the measured two-worker throughput:

```text
900,000 / 10.39 / 3600 = approximately 24.1 hours
```

These are arithmetic extrapolations, not verified completion times.

Production throughput depends on CPU availability, database capacity,
storage latency, document complexity and queue processing overhead.

**Proposed approach:**

- Generate PDFs before the download window opens.
- Scale independent generation workers.
- Monitor queue backlog and job completion rate.
- Reuse already-generated documents.
- Provision sufficient database and object storage throughput.

### Admit Card Downloads

900,000 downloads over 48 hours require an average of:

```text
900,000 / (48 * 3600) = 5.21 downloads per second
```

Average traffic is not the peak traffic requirement.

Large bursts are likely when admit cards become available.

**Proposed approach:**

- Private object storage.
- Short-lived authorized download links.
- CDN-backed distribution where appropriate.
- Candidate ownership verification before granting access.

These distribution optimizations are not implemented.

### Result-Day Traffic

Two million result lookups in the first hour require:

```text
2,000,000 / 3600 = approximately 556 requests per second
```

Measured local peak: 184.58 requests per second.

The production average target is approximately three times the
measured local throughput.

Three equivalent replicas would theoretically provide about
554 requests per second under ideal scaling, which is slightly
below the target and provides no peak headroom.

Adding replicas alone may also overload the shared database.

**Proposed approach:**

- Horizontally scaled result APIs.
- Redis caching keyed by examination, candidate and published revision.
- Dedicated read models or read replicas.
- Precomputed scores and merit positions.
- Connection pooling and database index optimization.
- Load balancing, rate limiting and peak-capacity testing.

Redis is provisioned locally but distributed caching is not implemented.

### Notification Delivery

Delivering 900,000 notifications within 30 minutes requires:

```text
900,000 / 1800 = 500 notifications per second
```

A provider limited to 100 SMS messages per second can submit
only 180,000 messages during that window.

At the stated 2% silent-drop rate, sending 900,000 messages
through that provider could leave approximately 18,000 silent failures.

Additional provider capacity, delivery tracking and alternative
channels are necessary.

The notification system is outside the implemented scope.

---

## 10. Scaling Bottlenecks

| Bottleneck | Potential mitigation |
|---|---|
| Single examination allocation transaction | Partition work carefully without violating allocation fairness |
| PDF generation CPU usage | Independent worker replicas |
| PostgreSQL connection pressure | Connection pooling and controlled concurrency |
| Database read traffic | Indexed read models, replicas and caching |
| Large scoring workloads | Batched processing and partitioned computations |
| Object storage traffic | Dedicated storage and authorized CDN distribution |
| Growing RabbitMQ backlog | Worker autoscaling and queue-age monitoring |
| External provider limitations | Additional capacity and delivery fallback |

These are proposed production improvements, not features claimed
to have been fully implemented.

---

## 11. Monitoring and Alerting

Recommended production monitoring:

| Component | Suggested alert condition |
|---|---|
| APIs | Sustained HTTP error rate above 1% |
| Result API | Sustained P95 latency above 500 ms |
| Workers | No active consumers while jobs are pending |
| RabbitMQ | Failed-message queue becomes non-empty |
| Outbox | Pending event age exceeds operational threshold |
| PostgreSQL | High connection usage or transaction acquisition errors |
| Object storage | Repeated PDF upload or download failures |
| Exam publication | Ready result remains unpublished past release time |

Thresholds are initial operational suggestions and require tuning
against production service-level objectives.

Centralized metrics, automated alert routing and distributed
tracing have not been implemented.

---

## 12. Estimated Monthly Infrastructure Cost

The following is an illustrative planning budget for an examination
month. It is not a verified cloud-provider quotation.

| Component | Assumed monthly cost |
|---|---:|
| Three API compute units | $90–180 |
| Four background worker compute units | $160–320 |
| PostgreSQL and backups | $200–400 |
| Message broker | $100–200 |
| Object storage and CDN | $50–150 |
| Load balancing, caching and monitoring | $50–200 |
| Estimated total | **$650–1,450** |

The number and size of compute units are planning assumptions,
not capacity-proven production requirements.

Actual costs depend on region, availability requirements, database
size, file sizes, bandwidth and examination traffic.

SMS, WhatsApp, payment gateway charges, taxes and operational staffing
are excluded.

Notification costs should be calculated separately using the
actual provider contract and message volume.

---

## 13. Production Readiness Checklist

Before real examination use:

- [ ] Generate production-sized synthetic datasets.
- [ ] Verify all required business invariants.
- [ ] Perform sustained and peak load testing.
- [ ] Verify database and broker failover.
- [ ] Implement backup and restoration drills.
- [ ] Enable centralized monitoring and alerts.
- [ ] Rotate secrets and enforce TLS.
- [ ] Resolve outstanding dependency vulnerabilities.
- [ ] Implement missing advanced examination scenarios.
- [ ] Validate infrastructure and notification costs.
- [ ] Perform security and privacy reviews.

## Conclusion

The current deployment demonstrates independent component operation,
tested crash recovery and measurable local throughput.

Production readiness requires additional capacity validation,
operational hardening and completion of advanced requirements.