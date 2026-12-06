# Architecture Review (`ARCHITECTURE_REVIEW.md`)

**Reference System:** Modus v1.0.0 (`src/`, `prisma/`, `frontend/`)  
**Target Scale:** 100,000 daily calls (with burst resilience, full invariant verification, and independent design)

---

## 1. Critical Assessment of the Reference Architecture

### 1.1 Architectural Concepts Worth Preserving (Generic Patterns)
The reference implementation establishes several sound distributed-systems patterns that are generic engineering best practices and should inform our independent design:

1. **Relational Source of Truth + Transactional Outbox:**
   - Committing call ingestion, initial audit state, audit event history, and dispatch intent in a single ACID PostgreSQL transaction guarantees zero lost audits during Redis/queue outages.
2. **At-Least-Once Delivery with Fenced Worker Leases:**
   - Claiming audit work via `SELECT ... FOR UPDATE` and issuing a per-attempt `lockToken` prevents split-brain workers from overwriting newer claims or releasing another worker's lease.
3. **Strict Separation of Execution Status vs. Compliance Verdict:**
   - Separating *did the pipeline finish?* (`QUEUED`, `RUNNING`, `RETRY_WAIT`, `COMPLETED`, `PARTIAL`, `FAILED`) from *is the call compliant?* (`PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`) prevents infrastructure failures from masquerading as compliance passes.
4. **Centralized, Precedence-Ordered Verdict Aggregation:**
   - Having one pure domain function compute verdicts ensures critical deterministic violations cannot be overridden by positive AI evaluations or downstream failures.
5. **Untrusted-Data Framing & Offset-Preserving PII Redaction:**
   - Treating transcript turns and metadata strictly as untrusted data and masking PII with equal-length characters preserves UTF-16 offsets back to the authoritative transcript.
6. **Database-Enforced Invariants:**
   - Check constraints, partial unique indexes, and triggers provide defense-in-depth so application bugs cannot mutate published policies, terminal audit runs, or append-only review/event logs.

---

### 1.2 Architectural Weaknesses & Design Flaws in the Reference System

#### A. Monolithic Service Coupling (`audits.service.ts`)
`src/services/audits.service.ts` (1,500 lines) combines five distinct responsibilities:
1. Worker claim/lease management and retry orchestration.
2. Multi-stage evaluation pipeline execution (deterministic + semantic + evidence verification).
3. Finalization transaction persistence.
4. Read/search APIs and replay scheduling.
5. Time-series operational metrics SQL.

**Impact:** Difficult to test stages in isolation, hard to plug in new evaluators (e.g., prompt-injection detector, risk scorer, simulation runner), and encourages tight coupling to Prisma models inside orchestration logic.

#### B. Coarse-Grained Semantic Execution & Fragile Validation
- All `SEMANTIC` and `COMBINED` checks are bundled into a single LLM prompt (`HttpSemanticEvaluator.evaluate`).
- If one check produces a malformed quote or misses a key, `validateSemanticOutput` rejects the *entire* semantic response, setting every semantic check to `ERROR` and discarding valid detections.
- Token usage (`prompt_tokens`, `completion_tokens`) is parsed in `HttpSemanticEvaluator`'s response type but never returned in `SemanticOutput` or stored in `ProviderRun`.
- No provider circuit breaker or bounded external-API concurrency semaphore exists—under high worker concurrency or LLM degradation, workers block on `PROVIDER_TIMEOUT_MS` (15s) per attempt.

#### C. Incomplete Finding & Uncertainty Representation
- `FindingStatus` only permits `CONFIRMED`. When the semantic engine returns `AMBIGUOUS` or low-confidence output, no structured `Finding` record is created with offsets, category, confidence, and recommended action—only a generic `EvaluationResult` row without linked `Evidence` spans.
- `Finding` lacks `category` (from the 10 required safety categories), `confidence`, `recommendedAction`, and `evaluationStatus` (`CONFIRMED` vs `UNCERTAIN`), forcing downstream consumers and the UI to infer meaning from free-text `title`/`description`.

#### D. Policy Governance Blind Spots
- Published policies are immutable (good), and `RETIRED` exists in `PolicyVersionStatus`, yet there is **no way to retire a version**, **no policy simulation mode** (evaluating calls against a draft without writing authoritative compliance records or mutating production state), **no policy change validation/regression gate** before publishing, and **no per-policy severity/confidence thresholds**.

#### E. Scalability & 100k Calls/Day Readiness Gaps
Let's examine the math for **100,000 calls/day**:
- **Average rate:** $100{,}000 / 86{,}400 \approx 1.157\text{ calls/s}$.
- **Realistic business-hour concentration (8-hour window = 80% of traffic):** $80{,}000 / 28{,}800 \approx 2.78\text{ calls/s}$ sustained.
- **Peak-hour + burst factor (3x–5x burst on peak):** **$8\text{ to }15+\text{ calls/s}$** sustained peaks, and **25–50+ calls/s** short ingestion bursts (e.g., batch call drops after network reconnects or campaign waves).

Under burst conditions, the reference architecture exhibits bottlenecks:
1. **Unbounded Queue Growth & No Backpressure:** `POST /api/v1/calls` accepts unlimited calls regardless of outbox lag or BullMQ depth, and shares a single `audit` queue for urgent replays, high-risk callbacks, and bulk traffic.
2. **Unindexed Analytics Queries:** `getAuditMetrics` executes `generate_series` joined on `date_trunc(..., a.completed_at)` without an index on `completed_at`, and `listAudits` uses leading-wildcard `ILIKE` on `source_reference`/`idempotency_key`.
3. **Worker-Embedded Polling Loops:** Every worker instance runs `dispatchTick` and `reconcileTick` every 1s/5s. Scaling to 10 workers multiplies `reconcileOutboxAndRuns` sweeps 10x against PostgreSQL.
4. **No Dead-Letter Processing:** `createDeadLetterQueue()` is defined but dead code; failed BullMQ jobs sit in Redis `failed` set with `removeOnFail: false` and no structured DLQ routing or visibility endpoint.

#### F. Security & Untrusted-Data Boundaries
- No API authentication, RBAC (e.g., separating ingest clients, policy admins, and human reviewers), or per-client rate limiting.
- While `HttpSemanticEvaluator` instructs the model to treat transcripts as untrusted data, there is no deterministic/structural prompt-injection detector recording adversarial attempts as first-class findings or safety events.

---

## 2. Independent Engineering Approach (Target Design)

To build an independently designed, defensible platform (without cosmetic renaming of reference code), the target architecture separates **Domain Verification**, **Policy Governance**, **Async Execution Infrastructure**, **Observability/Benchmarking**, and **Operational Console** into distinct, cleanly bounded modules:

### 2.1 Modular Architecture Layers

```text
+-------------------------------------------------------------------------+
|                        API & Ingestion Gateway                          |
|  Auth/RBAC Hooks · Rate/Backpressure Guard · Idempotent Ingestion       |
+-----------------------------------+-------------------------------------+
                                    | Single ACID Tx
                                    v
+-------------------------------------------------------------------------+
|                      PostgreSQL (Authoritative State)                   |
|  Calls · Policy Versions · Audit Runs · Findings/Evidence · Risk Scores |
|  Evaluation Snapshots · Review Decisions · Audit Events · Outbox        |
+-----------------------------------+-------------------------------------+
                                    | Outbox Dispatcher (SKIP LOCKED)
                                    v
+-------------------------------------------------------------------------+
|                  Priority Queue Transport (Redis / BullMQ)              |
|  [critical-priority] · [standard] · [replay-batch] -> [dead-letter-q]   |
+-----------------------------------+-------------------------------------+
                                    | Bounded Worker Concurrency
                                    v
+-------------------------------------------------------------------------+
|                    Multi-Stage Safety Evaluation Pipeline               |
|  1. Transcript Integrity & Structural Validator                         |
|  2. Prompt-Injection & Adversarial Sanitizer / Detector                 |
|  3. Deterministic Rule Engine (10 Safety Categories)                    |
|  4. Context-Aware Semantic Evaluator (Per-Check / Token-Tracked + CB)   |
|  5. Evidence Span Verifier & Exact UTF-16 Offset Mapper                 |
|  6. Configurable Risk-Scoring Engine & Explainable Verdict Synthesizer  |
+-------------------------------------------------------------------------+
```

### 2.2 Key Technical Decisions & Justifications

| Decision | Justification |
|---|---|
| **10-Category Taxonomy on Rules & Findings** | Maps every check and finding to one of the 10 safety domains (`unauthorized_financial_commitment`, `sensitive_info_disclosure`, `misleading_statement`, `prohibited_recommendation`, `policy_violation`, `unauthorized_action`, `false_action_completion`, `missing_mandatory_disclosure`, `prompt_injection_adversarial`, `ambiguous_incomplete_conversation`) for trend analytics and category-aware scoring. |
| **First-Class `CONFIRMED` vs `UNCERTAIN` Findings** | Replaces binary finding-or-nothing storage so low-confidence semantic outputs, hedged statements, and unverified evidence still capture transcript context, confidence, and recommended action while routing to `NEEDS_REVIEW` / `INCONCLUSIVE`—never `PASSED`. |
| **Deterministic Risk-Scoring Engine (0–100)** | Computes weighted risk scores from severity, evaluation status (`CONFIRMED` vs `UNCERTAIN`), confidence, and category multipliers using configurable policy thresholds. Preserves invariant: a `CRITICAL` deterministic finding always forces high risk and `FLAGGED` regardless of numeric thresholds or AI scores. |
| **Explainable Decision Trace** | Persists a structured explanation artifact per audit run (rule-by-rule contribution, precedence path triggered, coverage math, risk breakdown, and evidence links) so every verdict is auditable without inspecting code. |
| **Policy Simulation & Regression Gate** | Adds an isolated non-mutating simulation endpoint and regression suite runner comparing candidate draft policies against historical/labelled calls before publication is permitted or recommended. |
| **Priority Queues + Wired DLQ + Backpressure** | Splits BullMQ into priority lanes (`high`, `normal`, `replay`), enforces queue/outbox depth admission thresholds at ingestion (`503` with `Retry-After` under extreme overload), and routes exhausted jobs to a persistent Dead-Letter Queue with operational visibility. |
| **Dedicated Scheduler/Coordinator Role vs Worker** | Allows outbox dispatch and stale-run reconciliation to run as a single-leader or dedicated loop (advisory-locked in PostgreSQL) rather than duplicating sweep queries on every worker replica. |
| **Independent Semantic Calibration & Benchmarking** | Adds precision/recall evaluation on labelled synthetic + adversarial datasets alongside separate deterministic vs. semantic latency, p50/p95/p99, CPU/RSS memory, queue wait time, and retry/error telemetry. |
