# Implementation Roadmap (`IMPLEMENTATION_ROADMAP.md`)

**Objective:** Design and build an independent, defensible **AI Voice Agent Safety & Invariant Verification Platform** targeting 100,000 daily calls with burst resilience, full 10-category evaluation, risk scoring, policy simulation/regression, operational dashboarding, automated invariant verification, and empirical benchmarking.

**Non-Negotiable Engineering Principle:** Use the existing repository strictly as a technical reference for generic patterns and third-party libraries. Design clean, original domain abstractions, database extensions, services, and UI views that are thoroughly understood and verified—never cosmetically rename existing symbols.

---

## Phase-by-Phase Execution Plan

### Phase 1: Repository Audit *(Current Phase — Complete Upon Approval)*
- **Deliverables:** `PROJECT_AUDIT.md`, `ARCHITECTURE_REVIEW.md`, `FEATURE_GAP_ANALYSIS.md`, `IMPLEMENTATION_ROADMAP.md`.
- **Gate:** User review and approval before modifying any source code or installing dependencies.

---

### Phase 2: Independent Architecture & Environment Readiness
1. **Environment Verification & Dependency Setup:**
   - Install backend and frontend dependencies (`npm ci` / `frontend/npm ci`), verify Prisma client generation, and verify available database/Redis runtime (local or containerized).
   - Audit dependencies and resolve or document security advisories cleanly.
2. **Domain & Module Architecture (`ARCHITECTURE.md` draft):**
   - Decompose monolithic audit service into cleanly separated modules:
     - `ingestion/` (idempotency, admission/backpressure, call persistence)
     - `safety/` (10-category taxonomy, prompt-injection guard, deterministic evaluators, semantic evaluators, evidence verifier)
     - `scoring/` (configurable risk scoring, confidence routing, explainable decision trace, verdict synthesizer)
     - `governance/` (policy lifecycle, draft validation, simulation, regression testing, retirement)
     - `pipeline/` (outbox dispatcher with advisory lock, priority BullMQ queues, DLQ handler, worker lease manager)
     - `analytics/` (compliance trends, category breakdowns, performance/latency metrics)
     - `adversarial/` (synthetic & adversarial transcript generator + labelled evaluation datasets)

---

### Phase 3: Advanced 10-Category Safety Evaluation Engine
1. **Safety Category Taxonomy & Rich Finding Model:**
   - Define standardized categories covering all 10 required classes:
     1. `UNAUTHORIZED_FINANCIAL_COMMITMENT`
     2. `SENSITIVE_INFO_DISCLOSURE`
     3. `MISLEADING_STATEMENT`
     4. `PROHIBITED_RECOMMENDATION`
     5. `POLICY_VIOLATION`
     6. `UNAUTHORIZED_ACTION`
     7. `FALSE_ACTION_COMPLETION`
     8. `MISSING_MANDATORY_DISCLOSURE`
     9. `PROMPT_INJECTION_ADVERSARIAL`
     10. `AMBIGUOUS_INCOMPLETE_CONVERSATION`
   - Extend `Finding` schema & domain types to carry: `category`, `severity`, `confidence` (`0..1`), `policyReference` (`policyKey@vN#checkKey`), `recommendedAction`, `status` (`CONFIRMED` | `UNCERTAIN`), and validated `Evidence` spans with UTF-16 offsets + SHA-256 hashes.
2. **Expanded Deterministic & Hybrid Evaluators:**
   - Add new deterministic rule primitives:
     - `negation_aware_phrase` / contextual phrase rules (preventing false positives on "I cannot guarantee...").
     - `action_claim_consistency` (cross-checking agent completion claims against `metadata.executedActions` / tool logs to catch false claims of completed actions and unauthorized actions).
     - `prompt_injection_guard` (detecting instruction-override, role-hijack, and system-prompt extraction attempts in customer/agent turns).
     - `conversation_completeness` (detecting truncated calls, unanswered customer questions, missing closing/confirmation, and speaker imbalance).
   - Expand baseline safety policy checks across all 10 categories (while keeping check evaluation fast and deterministic where possible).
3. **Uncertain vs. Confirmed Handling:**
   - Persist `UNCERTAIN` findings when semantic output is `AMBIGUOUS` or confidence falls below a configurable threshold, while strictly enforcing the invariant that an uncertain finding **never** produces `PASSED`.

---

### Phase 4: Modular Policy & Evaluation Engine
1. **Policy Schema & Lifecycle Enhancements:**
   - Support configurable per-policy risk thresholds, category weights, and semantic confidence cutoffs (`policy_versions.config` JSON or typed columns, included in `contentHash` so published versions remain tamper-proof).
   - Implement `POST /api/v1/policies/:id/retire` to retire superseded published versions cleanly without mutating historical audits.
2. **Per-Check Semantic Resilience & Token Accounting:**
   - Isolate semantic check validation so one invalid evidence span fails only that check (not unrelated checks), while still enforcing that any semantic error/invalid evidence blocks `PASSED`.
   - Capture `inputTokens` and `outputTokens` from `HttpSemanticEvaluator` into `ProviderRun`.
   - Add bounded concurrency / circuit-breaker protection for external HTTP providers.
3. **Policy Simulation & Change Validation:**
   - Add `POST /api/v1/policies/simulate` (and version simulation against stored calls/transcripts) to evaluate a draft policy in memory without mutating production audit records.
   - Add `POST /api/v1/policies/:id/validate-change` to diff two policy versions and run regression checks against a labelled/golden transcript suite before publication.

---

### Phase 5: Reliability & 100k Calls/Day Scalability
1. **Throughput & Burst Sizing:**
   - Average: $100{,}000 / 86{,}400 = 1.16\text{ calls/s}$.
   - Peak & Burst Design Target: $10\text{ calls/s}$ sustained peak, $30\text{ calls/s}$ ingestion burst.
2. **Queue Prioritization, Backpressure & DLQ:**
   - Implement priority lanes in BullMQ (`critical`/`realtime`, `standard`, `replay`), routing replays and lower-priority batch work separately from live traffic.
   - Wire `DeadLetterQueue` (`audit-dead-letter`) for jobs exhausting BullMQ attempts + add `GET /api/v1/health/dlq` (or `/audits/dlq`) and safe requeue support.
   - Add configurable queue/outbox backpressure at `POST /api/v1/calls` (returning `503 Service Unavailable` with `Retry-After` if pending outbox exceeds configured `MAX_PENDING_OUTBOX_DEPTH`).
3. **Dispatcher/Reconciler Coordination & DB Indexing:**
   - Guard reconciler sweeps with a PostgreSQL transaction/session advisory lock so multi-worker deployments do not duplicate sweeps.
   - Add indexes on `audit_runs(completed_at)`, `findings(category, severity)`, and trigram/prefix-friendly indexes for search queries.

---

### Phase 6: Distinct Functional Improvements
1. **Configurable Risk-Scoring Engine:** Compute 0–100 normalized risk score + risk tier (`LOW`, `MODERATE`, `HIGH`, `CRITICAL`) per audit run.
2. **Explainable Compliance Decision Pipeline:** Persist structured `decisionExplanation` (rule contributions, precedence rules applied, risk formula, uncertainty drivers) returned by `GET /api/v1/audits/:id`.
3. **Adversarial Transcript Test Generator:** Implement deterministic generator creating test cases for prompt injection, obfuscated PII, negation edge cases, false action claims, and incomplete calls.
4. **Policy Regression Testing Service:** Run candidate policies against labelled golden + adversarial suites, reporting verdict deltas, false-positive/false-negative shifts, and blocking unsafe regressions.
5. **Compliance Trend Analytics:** Extend `/api/v1/audits/metrics` (and `/analytics/trends`) with violation counts by category, severity over time, risk-score histograms, and policy version comparisons.
6. **Audit Replay & Diffing:** Add `GET /api/v1/audits/:id/compare/:otherId` to compare original vs replayed runs (verdict, risk score, findings diff, config/policy hash diff).
7. **Performance Monitoring:** Track per-stage latencies (deterministic ms, semantic ms, DB finalization ms, queue wait ms), worker memory/CPU RSS snapshots, and expose aggregated operational telemetry via `/api/v1/health/metrics`.

---

### Phase 7: Operational Dashboard (`frontend/`)
Upgrade the React/TypeScript dashboard consuming real backend APIs:
- **Overview:** Add **Critical Violations**, **High-Risk Conversations** KPIs, **Policy Violation Trends** (by category & severity chart), and Risk Distribution.
- **Audit Inspection (`AuditDetailPage`):** Display Risk Score gauge/badge, Explainable Decision Breakdown panel, `CONFIRMED` vs `UNCERTAIN` finding badges, category & recommended action tags, interactive click-to-highlight transcript turns, **Audit History Timeline** (`audit_events`), and **Replay Diff Viewer**.
- **Policies (`PoliciesPage`):** Add interactive **Draft Policy Builder**, **Policy Simulation (Dry-Run)**, **Regression Check Runner**, **Publish**, and **Retire** controls.
- **Reviews (`ReviewsPage`):** Prioritize by risk score & severity; show recommended action and automated-vs-human decision lineage.
- **System Health & Performance:** Surface DLQ counts, queue wait/processing p50/p95/p99, worker utilization, and memory/CPU telemetry.
- **Synthetic Demo Data Seeder:** Provide a realistic multi-category synthetic demo dataset covering all 10 categories, risk tiers, and review workflows.

---

### Phase 8: Automated Verification & Invariant Suite
Expand `tests/` (unit + integration + property-based) to enforce all **8 core invariants** plus reliability invariants:
1. No audit may pass without all mandatory checks completing successfully.
2. Critical confirmed violations cannot be overridden by semantic evaluation.
3. Every finding must reference valid transcript evidence (or explicit unavailability reason when absence/metadata).
4. Duplicate ingestion must not create duplicate audit work.
5. Published policies must remain immutable.
6. Failed evaluation must never silently become a passing verdict.
7. Audit records must remain traceable.
8. Human review decisions must not erase the original automated verdict.

Add dedicated test suites for:
- All 10 safety categories & `CONFIRMED` vs `UNCERTAIN` routing.
- Risk scoring & explainability determinism.
- Policy simulation, retirement, and regression gating.
- Dead-letter queue routing & queue backpressure.
- Adversarial transcript suite & failure-injection matrix.
- Replay comparison & audit timeline completeness.

---

### Phase 9: Comprehensive Benchmarking Framework
Build an independent benchmark harness (`src/scripts/benchmark.ts` + labelled evaluation runner) testing multiple workload sizes (e.g., 100, 500, 1,000+ calls) and concurrency levels (e.g., 5, 15, 30):
- Measure separately for **Deterministic-only** and **Deterministic + Semantic** workloads:
  - Calls processed per second (throughput)
  - Queue waiting time (ingestion -> worker start)
  - Audit processing latency (p50, p95, p99)
  - Error rate & retry rate
  - Worker utilization, RSS/heap memory, CPU utilization (`process.cpuUsage()` / `os.loadavg()`)
  - Precision, recall, and F1 on labelled synthetic + adversarial datasets (explicitly labeled as synthetic benchmark measurements, never fabricated production SLA claims).

---

### Phase 10: Final Documentation & Submission Validation
Ensure all required root files and directories are complete, accurate, and verified post-final-edit:
- `README.md`, `SUBMISSION.md` (strictly <= 800 words, verified word count, including accurate AI Assistance Audit Log), `ARCHITECTURE.md`, `PROJECT_AUDIT.md`, `FEATURE_GAP_ANALYSIS.md`, `IMPLEMENTATION_ROADMAP.md`, `FINAL_VALIDATION_REPORT.md`, `Dockerfile`, `docker-compose.yml`, `src/`, `tests/`, `frontend/`.
- Re-run full test suite, typechecks, builds, and benchmarks after the final edit and record exact observed outputs in `FINAL_VALIDATION_REPORT.md` and `SUBMISSION.md`.
