# ParikshaHub — Solution Design

## 1. Problem Understanding

The examination platform must support approximately 900,000 applicants
while preserving correctness across payments, seat allocation, admit card
generation, answer sheet processing and result publication.

The implementation prioritizes data integrity and failure recovery over
feature completeness.

## 2. Derived Requirements

| Requirement | Design response |
|---|---|
| Prevent duplicate payments | Idempotent payment references and callbacks |
| Preserve fair seat allocation | Deterministic ordering and database constraints |
| Recover interrupted jobs | Persistent queues and idempotent workers |
| Resume interrupted uploads | Chunk tracking and checksum verification |
| Preserve historical marks | Versioned answer keys, scores and result revisions |
| Prevent premature publication | Final-key validation and scheduled publication |
| Protect candidate information | Authentication and ownership-based authorization |
| Handle different workload patterns | Independent API processes and background workers |

### Conflicting Requirements

- **Speed versus correctness:** Allocation locking prevents concurrent
  runs from assigning the same seat, but limits parallel allocation
  within a single examination.

- **Throughput versus reliability:** Broker confirmation and database
  transactions add overhead but reduce the risk of losing committed events.

- **Fast publication versus completeness:** Publication is blocked when
  answer keys are provisional, uploaded batches are incomplete or
  available answer sheets have not been fully scored.

- **Notification deadlines versus provider capacity:** Sending 900,000
  notifications within 30 minutes requires approximately 500 messages
  per second. An SMS provider limited to 100 per second cannot meet this
  requirement alone. Additional capacity or alternative delivery channels
  would be required. This remains outside the implemented scope.

---

## 3. System Architecture

The solution uses three domain-oriented microservices.

| Service | Data ownership |
|---|---|
| Application | Candidates, applications, payments and eligibility |
| Logistics | Centres, shifts, seats, allocations and admit cards |
| Evaluation | Candidate snapshots, answer sheets, scores and results |

Each service owns its logical PostgreSQL database.
Services communicate through RabbitMQ rather than directly querying
another service's database.

The payment gateway is implemented as a separate simulator with its
own database.

### Cross-Service Event Flow

```mermaid
sequenceDiagram
    participant C as Candidate
    participant A as Application
    participant G as Payment Gateway
    participant M as RabbitMQ
    participant L as Logistics
    participant E as Evaluation

    C->>A: Submit application
    A->>G: Request payment
    G-->>A: Payment confirmation
    Note over A: Commit payment and outbox event
    A->>M: ApplicationEligible
    M->>L: Import eligible candidate
    Note over L: Allocate seat and commit outbox event
    L->>M: CandidateAllocated
    M->>E: Import candidate snapshot
    Note over L: Generate admit card asynchronously
    C->>L: Download admit card
    Note over E: Process sheets, score and publish
    C->>E: Retrieve published result
```

The diagram represents the logical workflow. Event publication is
performed by dedicated transactional outbox publishers.

---

## 4. Architecture Decision Records

### ADR-01: Microservices and Database Ownership

**Decision:** Separate Application, Logistics and Evaluation into
independent services with separate logical databases.

**Reason:** Each domain has different workload patterns, data ownership
and failure boundaries.

**Trade-off:** Distributed communication introduces eventual consistency,
operational complexity and duplicate event handling.

### ADR-02: Transactional Outbox

**Decision:** Store outgoing events in the same database transaction
as the associated business changes.

**Reason:** Avoid losing an event if a service crashes after committing
business data but before publishing to RabbitMQ.

**Trade-off:** Events may be delivered more than once when publication
succeeds but updating the outbox record fails.

### ADR-03: At-Least-Once Delivery and Idempotency

**Decision:** Use durable queues, publisher confirmations, acknowledgement
after successful processing and event deduplication.

**Reason:** Repeated delivery is preferable to silently losing work.

**Trade-off:** Consumers require unique identifiers, database constraints
and transactional processing.

The implementation does not claim exactly-once message delivery.

### ADR-04: Independent Background Workers

**Decision:** Separate allocation, admit card generation, scanning,
scoring, candidate consumption and event publication into workers.

**Reason:** Expensive background tasks should not block candidate-facing
HTTP requests.

**Trade-off:** Additional processes require monitoring, queue management
and retry handling.

### ADR-05: Transactional Seat Allocation

**Decision:** Use deterministic ordering, database uniqueness constraints
and examination-level advisory locks.

**Reason:** Concurrent execution must not allocate the same seat twice
or assign multiple seats to one application.

**Trade-off:** Large examination runs may create long transactions.
Production allocation at full applicant scale remains unverified.

### ADR-06: Versioned Examination Results

**Decision:** Store answer-key versions, historical scores and result
revisions instead of overwriting published marks.

**Reason:** Candidates must be able to understand why their marks changed.

**Trade-off:** Historical records increase database storage requirements.

### ADR-07: Object Storage

**Decision:** Store admit card PDFs and uploaded answer sheet chunks in
S3-compatible object storage.

**Reason:** Binary files should be stored independently of relational
business records.

**Trade-off:** Database state and object storage writes cannot share a
single atomic transaction. Stable object identifiers and retries are
used to support recovery.

---

## 5. Business Logic

### Payment Processing

A stable payment reference identifies each examination fee payment.

When the payment gateway times out, the application does not assume
that payment failed. Payment reconciliation and callbacks determine
the final state.

Repeated callbacks must not create additional charges or additional
eligibility events.

### Seat Allocation

Allocation considers:

- Available seat capacity.
- Candidate accessibility requirements.
- Ordered district preferences.
- Application submission time.
- Stable identifiers for deterministic tie-breaking.

Previously allocated seats are preserved during repeated allocation runs.

The implemented allocation strategy is deterministic, but global
optimization across all possible assignments is not claimed.

### Admit Card Generation

Admit cards are generated by asynchronous workers and stored in
object storage.

Stable record and object identifiers allow interrupted jobs to resume
without creating duplicate admit card records.

### Answer Sheet Processing

Uploads are divided into chunks with checksum validation.

The system tracks missing chunks, rejects incomplete batches and
deduplicates repeated uploads and answer sheets.

The implementation processes simulated scanned response data,
rather than performing optical mark recognition.

### Scoring

| Answer outcome | Marks |
|---|---:|
| Correct | +1 |
| Incorrect | -0.25 |
| Blank | 0 |
| Dropped question | +1 |

Multiple accepted answer options are supported.

### Normalization

Marks are normalized across examination shifts using:

```text
Normalized Score =
((Raw Score - Shift Mean) / Shift Standard Deviation)
* Overall Standard Deviation + Overall Mean
```

A zero-variance shift uses the overall mean as a fallback.

Normalized marks are rounded to two decimal places.

Merit ordering considers normalized marks, incorrect answers,
date of birth and deterministic tie-breaking.

### Result Publication

A result revision must be ready and satisfy publication validation
before release.

The system checks:

- Latest selected answer keys are final.
- Existing scan batches are complete.
- Available answer sheets have corresponding result entries.
- Scheduled publication time has arrived.

Previously published results remain available while a corrected
revision is being prepared.

The current checks do not independently prove that every expected
physical examination sheet has been uploaded.

---

## 6. Invariant Coverage

| Invariant | Status |
|---|---|
| Payment uniqueness and refund correctness | Partial — duplicate payment prevention implemented; objection refunds incomplete |
| Examination seat capacity | Verified |
| Unique and deterministic allocation | Verified |
| Answer sheet deduplication | Verified |
| Traceable marks and answer-key versions | Verified |
| Final answer keys and scheduled publication | Verified with reduced fixtures |
| Numbered corrections and explanations | Verified |
| Invalidating replaced admit cards | Not fully implemented |
| Notification delivery guarantees | Not implemented |
| Candidate data isolation | Verified through access-control tests |

---

## 7. Assessment Scenario Coverage

| Scenario | Description | Status |
|---|---|---|
| 01 | Payment timeout and repeated callbacks | Passed with reduced delay |
| 02 | Seat allocation | Passed with synthetic candidates |
| 03 | Centre cancellation and reallocation | Not implemented |
| 04 | Admit card worker crash recovery | Passed with 8 candidates |
| 05 | Photo correction and regeneration priority | Not implemented |
| 06 | Downloads during admit card generation | Partial — download load measured separately |
| 07 | Interrupted and duplicate uploads | Passed |
| 08 | Unreadable answer sheet review | Not implemented |
| 09 | Objections and refunds | Not implemented |
| 10 | Revised answer keys and result corrections | Passed |
| 11 | Scoring worker crash recovery | Not independently verified |
| 12 | Scheduled release and peak result access | Partial — publication and reduced load verified |
| 13 | SMS delivery failure and fallback | Not implemented |
| 14 | Post-publication correction and department delivery | Partial — result versioning implemented |
| 15 | Offline attendance | Not implemented |
| 16 | Corrupt scan handling | Partial — checksum and upload validation |
| 17 | Event version compatibility | Partial — versioned envelopes implemented |
| 18 | Merit list reconstruction | Partial — merit recalculation implemented |

The mandatory scenario suite was exercised using scaled-down
synthetic fixtures.

Advanced scenarios are not marked as passed unless their complete
behavior was verified.

---

## 8. Testing Strategy

### Automated Integration Tests

The automated suite exercises actual service logic, PostgreSQL
transactions, RabbitMQ messaging and object storage.

**Final result: 7/7 passed.**

### Randomized Testing

- Fixed random seed: 20261220.
- 20 randomized sequences.
- 160 allocation actions.
- Repeated and concurrent allocation requests.
- Unique seat and application assignment checks.
- Preservation of existing allocations.

These tests provide evidence for the tested sequences, rather than
a mathematical proof for all possible execution sequences.

### Fault Injection

The implementation was tested against:

- Simulated payment timeout.
- Duplicate payment callbacks.
- Forced admit card worker termination.
- Interrupted uploads.
- Duplicate events.
- Delayed database transaction acquisition.

### Access Control

Separate tests verified candidate-specific access to admit cards and
results, cross-candidate access rejection, anonymous access rejection
and invalid JWT rejection.

### Load Testing

Measured local workloads:

- 50 admit cards per generation run.
- One-worker and two-worker comparisons.
- 200 authenticated downloads per run.
- 1,000 result lookups across different concurrency levels.

Detailed results and production limitations are recorded in
[Operations](operations.md).

---

## 9. Known Limitations

- Full-scale allocation of 900,000 candidates has not been tested.
- Result-day measurements use three unique published candidate results.
- Exact simultaneous result visibility across multiple production
  instances has not been established.
- Shared PostgreSQL infrastructure remains a potential bottleneck.
- Redis is provisioned but distributed result caching is not implemented.
- Advanced scheduling, objection refunds, centre cancellation,
  offline attendance and notification delivery remain incomplete.
- Production monitoring and distributed tracing require further work.
- Four high-severity dependency audit findings remain unresolved.

The submission should be treated as a tested assessment implementation,
not a production-certified examination platform.

---

## 10. AI-Assisted Development

AI assistance was used during architecture planning, code generation,
debugging, test implementation and documentation.

Generated changes were exercised through local execution,
automated integration tests, database inspection, queue inspection
and fault-injection testing.

A significant example was the Prisma transaction startup incident,
which was investigated using controlled reproductions and regression
tests.

See [Incident Review](transaction-and-candidate-incident.md).

AI-generated code was not considered correct solely because it
compiled or appeared plausible. Verification was based on observed
test behavior.

---

## Conclusion

ParikshaHub demonstrates an event-driven examination workflow with
transactional consistency, asynchronous processing, failure recovery
and traceable result revisions.

The implemented scope prioritizes verified correctness over claiming
unsupported production-scale functionality.