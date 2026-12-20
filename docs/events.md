# ParikshaHub — Event Contracts

## 1. Messaging Overview

ParikshaHub uses RabbitMQ for asynchronous communication between
microservices and background workers.

Events are persisted through the transactional outbox before being
published to the message broker.

The system uses at-least-once delivery with idempotent processing.

## 2. Event Flow

```mermaid
flowchart LR
    A["Application Service"]
    L["Logistics Service"]
    E["Evaluation Service"]

    A -->|ApplicationEligible| L
    L -->|CandidateAllocated| E

    L -->|AllocationRequested| AW["Allocation Worker"]
    L -->|AdmitCardRequested| PW["Admit Card Worker"]

    E -->|ScanBatchReady| SW["Scan Worker"]
    E -->|ResultRevisionRequested| RW["Scoring Worker"]
```

All event delivery shown above occurs through RabbitMQ and dedicated
outbox publishers.

---

## 3. Common Event Envelope

Events use a versioned JSON envelope.

```json
{
  "eventId": "11111111-1111-4111-8111-111111111111",
  "eventType": "CandidateAllocated",
  "version": 1,
  "aggregateId": "application-id",
  "correlationId": "application-id",
  "occurredAt": "2026-12-20T10:00:00.000Z",
  "payload": {}
}
```

The empty payload above illustrates the common envelope only.
Actual payloads are defined below.

| Field | Purpose |
|---|---|
| eventId | Unique event identifier |
| eventType | Event or job type |
| version | Event contract version |
| aggregateId | Associated business entity |
| correlationId | Identifier connecting related operations |
| occurredAt | Event creation timestamp |
| payload | Event-specific business data |

The `dedupeKey` is an internal outbox field used to prevent
creating duplicate logical events. It is not part of the common
published envelope.

---

## 4. Event Registry

| Event | Producer | Consumer | Version |
|---|---|---|---|
| ApplicationEligible | Application | Eligibility worker | 1 |
| AllocationRequested | Logistics | Allocation worker | 1 |
| CandidateAllocated | Logistics | Evaluation candidate consumer | 1 |
| AdmitCardRequested | Logistics | Admit card worker | 1 |
| ScanBatchReady | Evaluation | Scan worker | 1 |
| ResultRevisionRequested | Evaluation | Scoring worker | 1 |

---

## 5. Event Payloads

All examples contain synthetic identifiers and candidate information.

### 5.1 ApplicationEligible

Produced when payment confirmation makes an application eligible
for seat allocation.

**Producer:** Application service

**Consumer:** Logistics eligibility worker

**Source:** `services/application/src/payment.ts`

**Queue:** `logistics.application-eligible`

**Deduplication key:** `eligible-${applicationId}`

```json
{
  "applicationId": "application-id",
  "candidateId": "candidate-id",
  "examId": "EXAM-2026",
  "districtPreferences": [
    "Vijayapura",
    "Bagalkot",
    "Kalaburagi"
  ],
  "requiresGroundFloor": false,
  "requiresScribe": false,
  "submittedAt": "2026-12-20T09:00:00.000Z",
  "candidateName": "Demo Candidate",
  "dateOfBirth": "2000-01-01T00:00:00.000Z",
  "photoKey": "photos/demo-candidate.jpg"
}
```

Payment confirmation and the eligibility outbox record are
committed in the same transaction.

The consumer imports the candidate's eligibility snapshot into
the Logistics database.

### 5.2 AllocationRequested

Produced when an administrator requests examination seat allocation.

**Producer:** Logistics service

**Consumer:** Allocation worker

**Source:** `services/logistics/src/index.ts`

**Queue:** `logistics.allocation-jobs`

**Deduplication key:** `allocation-${runId}`

```json
{
  "runId": "allocation-run-id",
  "examId": "EXAM-2026"
}
```

The worker uses examination-level locking and checks whether
the allocation run has already completed.

### 5.3 CandidateAllocated

Produced after a candidate receives an examination seat.

**Producer:** Logistics service

**Consumer:** Evaluation candidate consumer

**Source:** `services/logistics/src/runAllocation.ts`

**Queue:** `evaluation.candidate-allocated`

**Deduplication key:** `candidate-allocated-${applicationId}`

```json
{
  "applicationId": "application-id",
  "candidateId": "candidate-id",
  "examId": "EXAM-2026",
  "candidateName": "Demo Candidate",
  "dateOfBirth": "2000-01-01T00:00:00.000Z",
  "shiftNumber": 1
}
```

The event imports the candidate's examination and shift information
into Evaluation without accessing the Logistics database directly.

Duplicate event identifiers are ignored.

Conflicting candidate snapshots cause the transaction to roll back.

### 5.4 AdmitCardRequested

Produced when admit card generation is requested.

**Producer:** Logistics service

**Consumer:** Admit card worker

**Source:** `services/logistics/src/requestAdmitCards.ts`

**Queue:** `logistics.admit-card-jobs`

**Deduplication key:** `admit-card-${cardId}`

```json
{
  "cardId": "admit-card-id"
}
```

The worker retrieves the associated record, generates the PDF,
uploads it to object storage and marks the card ready.

Stable record and object identifiers support safe retries.

### 5.5 ScanBatchReady

Produced when an answer sheet upload batch is finalized.

**Producer:** Evaluation service

**Consumer:** Scan batch worker

**Source:** `services/evaluation/src/batchUpload.ts`

**Queue:** `evaluation.scan-batch-jobs`

**Deduplication key:** `scan-batch-${batchId}`

```json
{
  "batchId": "scan-batch-id"
}
```

The worker processes the finalized uploaded response batch.

Previously imported answer sheets are deduplicated through
database-level identifiers and constraints.

### 5.6 ResultRevisionRequested

Produced when an examination result revision is requested.

**Producer:** Evaluation service

**Consumer:** Scoring worker

**Source:** `services/evaluation/src/requestResultRevision.ts`

**Queue:** `evaluation.result-revision-jobs`

**Deduplication key:** `result-revision-${revisionId}`

```json
{
  "revisionId": "result-revision-id"
}
```

The worker processes the selected answer-key versions, computes
scores, normalization and merit ordering, and prepares the revision
for publication.

---

## 6. Queue Topology

Each main work queue has a corresponding failed-message queue.

| Work queue | Failed-message queue |
|---|---|
| logistics.application-eligible | logistics.application-eligible.failed |
| logistics.allocation-jobs | logistics.allocation-jobs.failed |
| logistics.admit-card-jobs | logistics.admit-card-jobs.failed |
| evaluation.candidate-allocated | evaluation.candidate-allocated.failed |
| evaluation.scan-batch-jobs | evaluation.scan-batch-jobs.failed |
| evaluation.result-revision-jobs | evaluation.result-revision-jobs.failed |

Total: 6 main queues and 6 failed queues.

---

## 7. Transactional Outbox

```mermaid
sequenceDiagram
    participant A as Business Service
    participant DB as PostgreSQL
    participant P as Outbox Publisher
    participant MQ as RabbitMQ

    A->>DB: Begin transaction
    A->>DB: Write business state
    A->>DB: Insert outbox event
    A->>DB: Commit

    P->>DB: Claim pending event
    P->>MQ: Publish persistent message
    MQ-->>P: Publisher confirmation
    P->>DB: Set publishedAt
```

The transactional outbox ensures that business data and outgoing
event records are committed together.

Publishers use `FOR UPDATE SKIP LOCKED` to claim pending events.

If publication succeeds but the subsequent database update fails,
the same event may be delivered again.

Therefore, consumers must remain idempotent.

---

## 8. Retry and Failure Handling

The consumer recovery pattern is:

1. Receive a message.
2. Validate its envelope and payload.
3. Execute the business operation.
4. Acknowledge successful processing.
5. Retry failed operations using bounded retry handling.
6. Move repeatedly failing messages to the corresponding failed queue.

The Evaluation candidate consumer specifically uses:

- Five total processing attempts.
- Exponential delays of 1, 2, 4 and 8 seconds.
- An `x-retry-count` message header.
- An `x-last-error-code` header for diagnostic information.
- Publisher confirmation before acknowledging a retried delivery.

Message identifiers and correlation identifiers are preserved
during candidate consumer retries.

Failed-message queues retain deliveries for investigation.
Operators must verify the business state before replaying events.

No automatic failed-queue redrive system is implemented.

---

## 9. Idempotency Guarantees

| Operation | Protection |
|---|---|
| Eligibility import | Processed event identifier |
| Allocation | Completed run check and unique seat constraints |
| Candidate import | ProcessedEvent and application identifier |
| Admit card generation | Unique card record and stable object key |
| Answer sheet processing | Batch checksum and sheet identifiers |
| Scoring | Versioned score and result revision records |

These mechanisms protect business state against repeated delivery.

Exactly-once delivery is not claimed.

---

## 10. Event Versioning

The current event contract version is `1`.

Consumers validate expected event types and supported payload shapes.
The candidate consumer explicitly validates the version field.

Future compatibility should be maintained through:

- Additive optional payload fields.
- Explicit version changes for breaking contracts.
- Backward-compatible consumers during rolling deployments.
- Compatibility and replay testing.

A schema registry and complete event-version migration system
are not implemented.

---

## 11. Privacy and External Integrations

Internal candidate events contain information required by the
receiving domain, including candidate identity and date of birth.

RabbitMQ access must remain restricted to authorized service processes.

Candidate information and raw event payloads should not be exposed
through public logs or monitoring interfaces.

Signed department notifications, external event verification and
department delivery acknowledgements are outside the current
implementation scope.

---

## 12. Known Messaging Limitations

- At-least-once delivery can produce duplicate messages.
- Failed messages require manual investigation and controlled recovery.
- Extended database outages can exhaust consumer retries.
- Application outbox publishing does not yet implement the same
  mandatory-routing and confirmation-deadline safeguards as the
  Logistics and Evaluation publishers.
- Full cross-version event compatibility testing remains incomplete.

See the [Incident Review](transaction-and-candidate-incident.md)
for the reproduced transaction startup failure and candidate
delivery recovery.