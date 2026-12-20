# ParikshaHub

### Examination management designed for correctness under failure.

An event-driven examination platform addressing the requirements of a
fictional state recruitment board with approximately 900,000 applicants.

Built to preserve payment correctness, fair seat allocation, recoverable
background processing and traceable examination results.

> Algohire Software Engineer Take-Home Assessment

## Highlights

| Verified capability | Result |
|---|---:|
| Mandatory scenario suite | **5/5 PASS** |
| Complete automated test suite | **7/7 PASS** |
| Randomized invariant testing | **160 actions, 20 sequences** |
| Worker crash recovery | **8/8 admit cards recovered** |
| Authenticated PDF downloads | **200/200 successful per run** |
| Result-day lookups | **1,000/1,000 successful** |
| Independent worker scaling | **2 concurrent instances tested** |

All measurements are from scaled-down local tests, not production
capacity guarantees.

---

## Architecture

```mermaid
flowchart TB
    UI["Candidate & Admin Portals"]

    UI --> A["Application Service"]
    UI --> L["Logistics Service"]
    UI --> E["Evaluation Service"]

    A --> ADB[("Application DB + Outbox")]
    L --> LDB[("Logistics DB + Outbox")]
    E --> EDB[("Evaluation DB + Outbox")]

    A <-->|Payments| G["Payment Simulator"]

    ADB -->|Outbox Publisher| MQ["RabbitMQ"]
    LDB -->|Outbox Publisher| MQ
    EDB -->|Outbox Publisher| MQ

    MQ --> LW["Logistics Workers"]
    MQ --> EW["Evaluation Workers"]

    LW --> LDB
    EW --> EDB

    LW --> S3[("Object Storage")]
    EW --> S3

    classDef app fill:#1e3a8a,color:#fff,stroke:#60a5fa
    classDef log fill:#14532d,color:#fff,stroke:#4ade80
    classDef eval fill:#581c87,color:#fff,stroke:#c084fc
    classDef infra fill:#7c2d12,color:#fff,stroke:#fb923c

    class A,ADB app
    class L,LDB,LW log
    class E,EDB,EW eval
    class MQ,S3 infra


```

| Service | Responsibility |
|---|---|
| Application | Registration, applications, payments and eligibility |
| Logistics | Seat allocation, accessibility and admit cards |
| Evaluation | Answer sheets, scoring, normalization and result publication |

Each service owns a separate logical PostgreSQL database.
Cross-service communication uses asynchronous events.

---

## Engineering Decisions

| Concept | Implementation |
|---|---|
| Transactional outbox | Business changes and outgoing events committed together |
| Idempotency | Duplicate payments, events and jobs handled safely |
| Database locking | Exam-level advisory locks and uniqueness constraints |
| Fair allocation | District preference, accessibility and application time |
| Worker isolation | Independently restartable and scalable workers |
| Fault recovery | Persistent queues, retries and failed-message queues |
| Resumable uploads | Chunk tracking, checksums and deduplication |
| Versioned results | Historical scores and answer-key revisions preserved |
| Scheduled publication | Final-key validation and release-time checks |
| Access control | JWT authentication and candidate ownership validation |

Detailed implementation decisions and trade-offs are documented in
[Solution](docs/solution.md).

---
## Key Implementation Files

| Engineering Concept | Implementation |
|---|---|
| Payment Idempotency | [payment.ts](services/application/src/payment.ts) |
| Transactional Outbox | [outbox.ts](services/application/src/workers/outbox.ts) |
| Fair Seat Allocation | [allocation.ts](services/logistics/src/allocation.ts) |
| Admit Card Recovery | [generateAdmitCard.ts](services/logistics/src/generateAdmitCard.ts) |
| Event Deduplication | [candidateAllocated.ts](services/evaluation/src/candidateAllocated.ts) |
| Scoring | [scoring.ts](services/evaluation/src/scoring.ts) |
| Normalization | [normalization.ts](services/evaluation/src/normalization.ts) |
| Result Revision | [processResultRevision.ts](services/evaluation/src/processResultRevision.ts) |

These files include targeted comments explaining business rules,
correctness guarantees, concurrency handling and recovery mechanisms.
---
## Quick Start

**Prerequisites:** Docker and Docker Compose.

No host Node.js installation is required to run the containerized platform.

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml up --build -d
```

Database migrations, examination centres and seats are initialized
automatically by the bootstrap container.

**Application:** http://localhost:5173

Check container status:

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml ps -a
```

The bootstrap container is expected to exit successfully.
Wait for the APIs and workers to complete startup.

---

## Demo Access

### Candidate Portal

Register a synthetic candidate using:

| Field | Value |
|---|---|
| Name | Demo Candidate |
| Email | candidate@example.test |
| Password | DemoPass123! |
| Date of birth | 2000-01-01 |
| Phone | 9999999999 |

Candidate accounts must be registered manually.

<!-- Add actual candidate portal screenshot here -->

### Admin Portal

Local demonstration access key:

```text
local_admin_demo_key
```

<!-- Add actual admin portal screenshot here -->

### End-to-End Workflow

1. Register and submit an examination application.
2. Complete the simulated payment.
3. Allocate seats.
4. Generate and download the admit card.
5. Upload simulated answer sheets.
6. Create answer keys and score candidates.
7. Publish and view examination results.
8. Revise the answer key, rescore and publish corrections.

---

## Automated Testing

### Run the Complete Suite

With the Docker stack running, execute from Windows PowerShell:

```powershell
powershell -File scripts/test-docker.ps1 -Project parikshahub
```

### Run Individual Scenarios

```powershell
# 01 — Payment timeout and idempotency
powershell -File scripts/test-docker.ps1 -Project parikshahub -Scenario 01

# 02 — Seat allocation
powershell -File scripts/test-docker.ps1 -Project parikshahub -Scenario 02

# 04 — Admit card worker crash recovery
powershell -File scripts/test-docker.ps1 -Project parikshahub -Scenario 04

# 07 — Resumable answer sheet uploads
powershell -File scripts/test-docker.ps1 -Project parikshahub -Scenario 07

# 10 — Result revision and publication
powershell -File scripts/test-docker.ps1 -Project parikshahub -Scenario 10

# Candidate import regression
powershell -File scripts/test-docker.ps1 -Project parikshahub -Scenario candidate

# Randomized invariants
powershell -File scripts/test-docker.ps1 -Project parikshahub -Scenario random
```

### Verification Results

| Scenario | Verified behavior | Status |
|---|---|---|
| 01 | One charge despite timeout and duplicate callbacks | PASS |
| 02 | Deterministic allocation without duplicate seats | PASS |
| 04 | Recover all admit cards after terminating a worker | PASS |
| 07 | Resume interrupted uploads without duplicate sheets | PASS |
| 10 | Rescoring, normalization and scheduled publication | PASS |
| Candidate | Transaction acquisition, deduplication and rollback | PASS |
| Randomized | Allocation invariants across 160 actions | PASS |

**Final result: 7/7 tests passed in the Dockerized environment.**

Scenario 04 requires an empty admit card queue without competing
consumers. The Docker test wrapper manages the dedicated crash test.

Scenario 01 verifies duplicate callbacks using a reduced delay;
the full one-hour delay was not simulated.

<!-- Add actual 7/7 test summary screenshot here -->

---

## Performance Benchmarks

### Admit Card Generation

| Workers | PDFs | Duration | Throughput |
|---:|---:|---:|---:|
| 1 | 50 | 12.40 s | 4.03 PDFs/s |
| 2 | 50 | 4.81 s | 10.39 PDFs/s |

- Observed throughput improvement: **2.58x**
- Authenticated downloads: **200/200 successful per run**
- Concurrent download clients: **10**

### Result-Day Load

| Concurrency | Requests | Requests/sec | P95 latency |
|---:|---:|---:|---:|
| 10 | 200 | 92.47 | 73.22 ms |
| 25 | 300 | 155.96 | 235.29 ms |
| 50 | 500 | 184.58 | 426.31 ms |

**1,000 successful requests with zero failures.**

The result benchmark repeatedly queried three published candidate results.

These measurements were collected from local workloads. Machine load
and connection warmth may influence the observed scaling improvement.

Benchmark scripts:

- `tests/load-admit.ts`
- `tests/load-results.ts`

See [Operations](docs/operations.md) for reproduction commands,
capacity projections and bottlenecks.

---

## Worker Scaling and Recovery

Scale admit card generation independently:

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml up -d --no-build --scale admit-worker=2 admit-worker
```

Restart only the admit card workers:

```bash
docker compose --env-file .env.example -p parikshahub -f compose.yaml -f compose.runtime.yaml restart admit-worker
```

Independent worker restart and RabbitMQ reconnection were verified locally.

---

## Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend | Node.js, Express, TypeScript |
| Database | PostgreSQL, Prisma |
| Messaging | RabbitMQ |
| Object storage | SeaweedFS (S3-compatible) |
| Authentication | JWT |
| Infrastructure | Docker Compose |

Redis is provisioned; distributed caching is not implemented.

---

## Repository Structure

```text
parikshahub/
├── apps/web/
├── services/
│   ├── application/
│   ├── logistics/
│   └── evaluation/
├── simulators/payment-gateway/
├── infra/
├── scripts/
├── tests/
└── docs/
```

---

## Documentation

| Document | Description |
|---|---|
| [Solution](docs/solution.md) | Requirements, architecture and trade-offs |
| [OpenAPI](docs/openapi.yaml) | Implemented HTTP API contracts |
| [Events](docs/events.md) | Event contracts and messaging behavior |
| [Operations](docs/operations.md) | Deployment, benchmarks and scaling |
| [Incident Review](docs/transaction-and-candidate-incident.md) | Debugging, root cause and recovery |

---

## Scope and Limitations

- Production-scale capacity has not been validated with 900,000 candidates.
- Advanced scenarios involving notifications, objections, centre
  cancellation, photo reissue and department integrations are incomplete.
- Answer sheet ingestion uses simulated scanned responses.
- Four high-severity Prisma dependency audit findings remain unresolved.
- Detailed limitations and AI-assisted development disclosures are
  recorded in the solution document.

## Live Demo & Walkthrough

| Resource | Link |
|---|---|
| Live Application | [Open ParikshaHub](https://regulate-blush-alias.ngrok-free.dev/) |
| Walkthrough Video | [Watch Demo](https://drive.google.com/file/d/1wEKcFo_vQOcnnVhhCLwgV6pfXXAEYDW9/view?usp=sharing) |

### Demo Credentials

**Candidate Portal**

Register a new candidate using synthetic details, or use
the demonstration credentials provided in the submission form.

**Admin Portal**

Live admin access credentials are provided separately in the
submission form.

For local Docker installations, use:

```text
local_admin_demo_key
```

> The live demonstration is temporarily exposed through an
> ngrok tunnel. All examination data and payments are simulated.
> This environment is intended for evaluation, not production use.

---
<!-- Insert public walkthrough video link before submission -->