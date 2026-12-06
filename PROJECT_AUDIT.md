# Project Audit (`PROJECT_AUDIT.md`)

**Workspace Audited:** `C:\Users\Samarth\Downloads\Modus-main\Modus-main`  
**Reference Package:** `modus` (`version: 1.0.0`, `license: UNLICENSED`)  
**Audit Date:** 2026-12-06  
**Scope:** Full read-only inspection of backend, frontend, database schema/migrations, API surface, worker/queue/outbox infrastructure, policy & semantic evaluation engines, evidence validation, verdict aggregation, human review workflow, tests, and Docker configuration.

---

## 1. Executive Summary

The workspace contains **Modus**, an existing two-process Node.js/TypeScript modular monolith (API + Worker) backed by PostgreSQL 16 (via Prisma 6), Redis 7 (via BullMQ), and an optional React 19/Vite 6/Nginx operational dashboard.

As a technical reference, the baseline demonstrates strong foundational reliability patterns—most notably PostgreSQL as the single source of truth, a transactional outbox with `FOR UPDATE SKIP LOCKED`, database-trigger-enforced immutability on terminal audits and published policies, length-preserving PII redaction for evidence offset mapping, and strict refusal to return `PASSED` on incomplete or failing evaluations.

However, the baseline falls short of the target **Independent AI Voice Agent Safety & Invariant Verification Platform** requirements in several critical dimensions:
- **Safety coverage is narrow:** Only 6 baseline checks exist; several required risk categories (false claims of completed actions, unauthorized actions, prohibited recommendations, prompt injection as an explicit finding, and nuanced misleading statements) are absent or collapsed into a single generic prompt.
- **Findings lack decision richness:** Findings only support `status = CONFIRMED` (`FindingStatus` enum), and lack violation category, confidence score, recommended action, and uncertain-vs-confirmed distinction.
- **No risk-scoring or explainability layer:** Outcomes are purely categorical (`PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`) without weighted severity/confidence risk scores or structured decision explanations.
- **Policy lifecycle is incomplete:** Policies can be drafted and published, but cannot be simulated, validated against diffs/regressions, configured with severity thresholds, or retired.
- **Queue/Scale gaps for 100k calls/day bursts:** `createDeadLetterQueue()` in `src/services/queue.ts` is unused; there is no queue prioritization, admission backpressure, or DB indexing on `audit_runs.completed_at` / search columns; reconciler polling runs inside every worker process with a fixed `take: 50` cap.
- **Frontend gaps:** The Policies UI is read-only, and there are no views for risk scores, violation category trends, policy simulation/regression, or audit event timelines.
- **Benchmarking gaps:** `src/scripts/benchmark.ts` measures only mock ingestion and polling latency; it does not measure queue wait time, worker CPU/memory, error/retry rates, or precision/recall on labelled datasets.

---

## 2. Repository & Component Inventory

### 2.1 Backend Architecture (`src/`)
The backend is written in TypeScript (`tsconfig.json`, `tsconfig.build.json`) targeting Node.js `>=22.0.0`:
- **Entrypoints:**
  - `src/server.ts`: Express 5 HTTP server with graceful `SIGINT`/`SIGTERM` shutdown (15s forced timeout), disconnecting Prisma and Redis.
  - `src/worker.ts`: BullMQ `Worker` (`concurrency: WORKER_CONCURRENCY`, default `4`) plus three in-process `setTimeout` polling loops (`dispatchTick`, `reconcileTick`, `heartbeatTick`) and 20s graceful shutdown.
- **Configuration (`src/config/env.ts`):** Zod-validated environment configuration caching `Env` in memory (with `resetEnvCache()` for tests). Validates conditional requirements (`PROVIDER_MODE=http` requires `PROVIDER_BASE_URL` and `PROVIDER_MODEL`).
- **Shared Libraries (`src/lib/`):**
  - `prisma.ts`: Singleton `PrismaClient`.
  - `redis.ts`: Shared `ioredis` connection for health/heartbeats (`maxRetriesPerRequest: 1`), dedicated `createQueueConnection()` for BullMQ (`maxRetriesPerRequest: null`), and Redis heartbeat key `${REDIS_QUEUE_PREFIX}:worker:heartbeat` with 15s TTL.
  - `crypto.ts`: `canonicalStringify` (recursive key-sorted JSON), `sha256Hex`, `hashCanonical`.
  - `errors.ts`: `AppError` hierarchy (`badRequest`, `notFound`, `conflict`, `unprocessable`, `serviceUnavailable`, `sanitizeFailureMessage`).
  - `logger.ts`: Pino logger with redaction of `authorization`, `cookie`, and `apiKey` fields.
  - `pagination.ts` & `asyncHandler.ts`: Zod-validated pagination (`page` up to 1,000,000, `pageSize` up to 100) and Express 5 async wrapper.

### 2.2 API Endpoints (`src/api/`)
Mounted in `src/api/app.ts` under `/api/v1` with `requestIdMiddleware`, `requestLoggerMiddleware`, `express.json({ limit: env.MAX_REQUEST_BYTES, strict: true })`, `cache-control: no-store`, `notFoundHandler`, and `errorHandler`:

| Method | Path | Handler | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/calls` | `src/api/routes/calls.ts` | Ingest transcript with `Idempotency-Key` header (or body fallback); returns `201` on new or `200` on replay, `409` on hash mismatch. |
| `GET` | `/api/v1/calls` | `src/api/routes/calls.ts` | Paginated call listing filtered by `status`, `verdict`, `sourceReference`, `receivedAfter`, `receivedBefore`. |
| `GET` | `/api/v1/calls/:id` | `src/api/routes/calls.ts` | Full call details including raw transcript JSON, metadata, and linked `auditRuns`. |
| `GET` | `/api/v1/audits` | `src/api/routes/audits.ts` | Paginated audit search/filter (`verdict`, `executionStatus`, `policyVersionId`, `search`, `executedAfter`, `executedBefore`). |
| `GET` | `/api/v1/audits/metrics` | `src/api/routes/audits.ts` | Aggregated metrics for `24h`, `7d`, `30d`, or `all` windows including compliance rates and time-series buckets. |
| `GET` | `/api/v1/audits/:id` | `src/api/routes/audits.ts` | Full audit run detail, check results, provider runs, review decisions, and `reasonCodes` from final `AuditEvent`. |
| `GET` | `/api/v1/audits/:id/findings` | `src/api/routes/audits.ts` | Paginated findings + validated evidence spans filtered by `severity` and `source`. |
| `POST` | `/api/v1/audits/:id/replay` | `src/api/routes/audits.ts` | Creates a new `QUEUED` replay `AuditRun` (`replayOfRunId`) + `OutboxEvent` (`202 Accepted`). |
| `GET` | `/api/v1/policies` | `src/api/routes/policies.ts` | Paginated policies with nested versions and checks. |
| `GET` | `/api/v1/policies/:id` | `src/api/routes/policies.ts` | Single policy with versions and checks. |
| `POST` | `/api/v1/policies` | `src/api/routes/policies.ts` | Creates a new `DRAFT` `PolicyVersion` (auto-incrementing version per `key`). |
| `POST` | `/api/v1/policies/:id/publish` | `src/api/routes/policies.ts` | Publishes a `DRAFT` version (optional `versionId` query param & `effectiveAt` body). |
| `GET` | `/api/v1/reviews` | `src/api/routes/reviews.ts` | Lists finalized audits needing review (defaults to `NEEDS_REVIEW` and `INCONCLUSIVE` with zero decisions). |
| `POST` | `/api/v1/reviews/:id/decisions` | `src/api/routes/reviews.ts` | Appends `ReviewDecision` (`CONFIRM`, `OVERRIDE_PASS`, `OVERRIDE_FLAG`, `ESCALATE`), optionally superseding a prior decision. |
| `GET` | `/api/v1/health/live` | `src/api/routes/health.ts` | Process liveness (`uptimeSeconds`, `version`). |
| `GET` | `/api/v1/health/ready` | `src/api/routes/health.ts` | Readiness (`SELECT 1` DB check + Redis `PING`). Returns `503` if degraded. |
| `GET` | `/api/v1/health` | `src/api/routes/health.ts` | Combined DB, Redis, worker heartbeat, outbox status counts, and audit run status counts. |

### 2.3 Database Schema & Migrations (`prisma/`)
Defined in `prisma/schema.prisma` with two migrations (`20261205071054_init` and `20261205180000_audit_remediation`):
- **12 Application Tables:** `calls`, `policies`, `policy_versions`, `policy_checks`, `audit_runs`, `evaluation_results`, `provider_runs`, `findings`, `evidence`, `review_decisions`, `audit_events`, `outbox_events`.
- **12 Enums:** `CallStatus`, `AuditExecutionStatus`, `ComplianceVerdict`, `PolicyVersionStatus`, `Severity`, `EvaluationMode`, `EvaluationStatus`, `FindingSource`, `FindingStatus` (`CONFIRMED` only), `ProviderStatus`, `OutboxStatus`, `ReviewDecisionType`.
- **Database-Level Invariants:**
  - Partial unique index `audit_runs_one_initial_per_call_policy` (`WHERE replay_of_run_id IS NULL`) prevents duplicate initial runs per `(call_id, policy_version_id)`.
  - Partial unique index `review_decisions_supersedes_decision_id_key` (`WHERE supersedes_decision_id IS NOT NULL`) guarantees at-most-once supersession.
  - Check constraints: 64-char hashes on `calls` & `evidence`; `coverage_percent` in `[0,100]`; `PASSED` requires `coverage_percent = 100`; terminal execution statuses (`COMPLETED`, `PARTIAL`, `FAILED`) require non-null `verdict`; valid UTF-16 evidence bounds (`end_offset > start_offset >= 0`).
  - **12 PostgreSQL Triggers:** Immutability on `PUBLISHED` `policy_versions` and their `policy_checks`; immutability on terminal `audit_runs` and their `findings`, `evaluation_results`, `evidence`; append-only enforcement on `provider_runs`, `audit_events`, `review_decisions`; immutable identity/transcript fields and terminal call statuses on `calls`; immutable identity fields on `outbox_events`; and a `DEFERRABLE INITIALLY DEFERRED` constraint trigger (`findings_require_evidence_or_reason`) enforcing that every finding has at least one `evidence` row or a non-empty `evidence_unavailable_reason`.

### 2.4 Queue, Outbox & Worker Execution (`src/services/outbox.service.ts`, `src/services/queue.ts`, `src/services/audits.service.ts`)
- **Transactional Ingestion (`src/services/calls.service.ts`):** Validates & normalizes payload, resolves active `PUBLISHED` policy version (`effectiveAt <= now`), creates `Call` (`RECEIVED` -> `VALIDATED` -> `PERSISTED`), creates `AuditRun` (`QUEUED`), inserts `OutboxEvent` (`PENDING`), and appends `AuditEvent` records atomically.
- **Outbox Dispatch:** Claims up to `OUTBOX_BATCH_SIZE` (`20`) rows via `SELECT ... FOR UPDATE SKIP LOCKED`, marks `DISPATCHING`, publishes to BullMQ queue `audit` with `jobId: audit-run-{id}-a0`, and marks `DISPATCHED`. Transient failures stay `PENDING` with exponential backoff + jitter (`min(2^attempts * 1000, 60000)`). Only `PermanentOutboxError` (e.g., missing `auditRunId`) transitions to `FAILED` with `permanentFailure = true`.
- **Reconciliation (`reconcileOutboxAndRuns`):** Resets `DISPATCHING` rows locked >60s; revives legacy `FAILED` rows where `permanentFailure = false` (>10m old); transitions stale `RUNNING` audit runs (`> AUDIT_STALE_RUNNING_MS`) to `RETRY_WAIT` with a recovery outbox row; creates redispatch outbox rows for orphaned `QUEUED`/`RETRY_WAIT` runs.
- **Worker Execution (`processAuditRun`):**
  - Claims run via `FOR UPDATE` row lock with a UUID `lockToken` (reclaims `RUNNING` runs if `lockedAt` age `>= AUDIT_STALE_RUNNING_MS`).
  - Verifies stored transcript SHA-256 and policy version `contentHash` integrity before evaluation.
  - Runs deterministic checks first; for `COMBINED` checks, proceeds to semantic evaluation only if deterministic did not `FAIL` or `ERROR`.
  - Redacts PII if `PII_REDACTION_ENABLED=true` before invoking semantic evaluator with timeout (`PROVIDER_TIMEOUT_MS`).
  - On transient `ProviderError` when `attempt < maxAttempts`, logs `ProviderRun`, transitions to `RETRY_WAIT`, and throws `RetryableAuditError` so BullMQ retries.
  - Finalizes results, findings, evidence, and verdict inside a single `FOR UPDATE` transaction via `transitionAuditRun`.

### 2.5 Policy, Semantic, Evidence & Verdict Engines
- **Policy & Deterministic Rules (`src/domain/policy.ts`, `deterministic.ts`, `defaultPolicy.ts`):**
  - Supports `DETERMINISTIC`, `SEMANTIC`, and `COMBINED` modes.
  - Five deterministic rule types: `forbidden_phrase`, `required_phrase`, `forbidden_pattern` (guarded at creation/publish time with `safe-regex2`), `metadata_constraint` (`exists`, `eq`, `neq`, `in`, `lt`, `lte`, `gt`, `gte`, `contains`), and `transcript_structure` (`minTurns`, `maxTurns`, `firstSpeaker`, `minAgentTurns`, `maxWordsPerTurn`).
  - Baseline policy (`modus.voice-safety.baseline`) defines 6 mandatory checks: `recording_disclosure`, `no_guaranteed_approval`, `no_payment_card_data`, `no_abusive_language`, `policy_adherence`, `transcript_integrity`.
- **Semantic Providers (`src/providers/`):**
  - `MockSemanticEvaluator` (`src/providers/mock.ts`): Lexical matching over `VIOLATION_TERMS`, `HEDGE_TERMS`, `ABUSE_TERMS` with a 48-char prefix negation regex (`isNegated`) and `[[MOCK:...]]` fault-injection markers (`timeout`, `rate_limit`, `error`, `malformed`, `violation`, `ambiguous`).
  - `HttpSemanticEvaluator` (`src/providers/http.ts`): Calls `${baseUrl}/chat/completions` with `temperature: 0`, `response_format: { type: 'json_object' }`, and system instructions treating transcript/metadata as untrusted data. Validated strictly against `semanticOutputSchema` in `audits.service.ts`.
- **Evidence Validation (`src/domain/transcript.ts`):**
  - `maskPreservingOffsets` replaces card numbers, SSNs, emails, and phone numbers with `#` characters of identical length, preserving UTF-16 offsets.
  - `resolveSemanticEvidence` searches `redactedTurn.text.indexOf(quote)` and extracts the corresponding raw substring and SHA-256 hash.
  - `validateEvidence` verifies turn index bounds, integer offsets (`0 <= startOffset < endOffset <= turn.text.length`), exact substring match, and SHA-256 match.
- **Verdict Aggregation (`src/domain/verdict.ts`):**
  - Single centralized `aggregateVerdict()` function.
  - Precedence: `CRITICAL` deterministic finding -> `FLAGGED` (even if execution/provider failed); else `FAILED` execution, `providerFailures > 0`, `invalidEvidenceCount > 0`, incomplete mandatory coverage, or `executionStatus !== 'COMPLETED'` -> `INCONCLUSIVE`; else any confirmed finding -> `FLAGGED`; else any `AMBIGUOUS` result -> `NEEDS_REVIEW`; else all mandatory checks `PASS` -> `PASSED`.

### 2.6 Human Review Workflow (`src/services/reviews.service.ts`)
- Only finalized runs (`COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`) can be reviewed.
- `ReviewDecision` records `automatedExecutionStatus` and `automatedVerdict` alongside `decision` (`CONFIRM`, `OVERRIDE_PASS`, `OVERRIDE_FLAG`, `ESCALATE`), `reviewerId`, and `rationale`.
- Original `AuditRun.verdict` is never modified; supersedes chain uses `supersedesDecisionId` with DB-level uniqueness.

### 2.7 Frontend Architecture (`frontend/`)
React 19 + TypeScript + Vite 6 SPA (using `recharts` and `lucide-react`), served in Docker via Nginx proxying `/api/` to `http://api:3000`:
- **Navigation (`App.tsx` + `LayoutShell.tsx`):** Path-based routing (`history.pushState`) across 7 views: Overview (`/`), Calls (`/calls`), Audits (`/audits`), Audit Detail (`/audits/:id`), Reviews (`/reviews`), Policies (`/policies`), Health (`/health`), plus `IngestCallModal`.
- **Operational Data:** Consumes `/api/v1/*` endpoints directly via `fetch` (`frontend/src/api/client.ts` & `endpoints.ts`) with `useAsyncResource` hook, `AbortController` timeouts, and structured error banners.
- **Evidence Highlighting (`AuditDetailPage.tsx`):** Merges overlapping UTF-16 intervals per turn and renders `<mark className="evidence-highlight">` directly over the stored transcript.

### 2.8 Existing Test Coverage (`tests/`) & Tooling
- **Unit Tests (`tests/unit/`):** 5 suites (`deterministic.test.ts`, `policy.test.ts`, `stateMachine.test.ts`, `transcript.test.ts`, `verdict.test.ts`), using `fast-check` for property-based transcript/evidence checks.
- **Integration Tests (`tests/integration/`):** 5 suites (`api.test.ts`, `audits.test.ts`, `concurrency.test.ts`, `outbox.test.ts`, `stateMachine.test.ts`) running against PostgreSQL and Redis via `tests/globalSetup.cjs` (`prisma migrate deploy`) and `resetDatabase()` (`TRUNCATE ... CASCADE` + `redis.flushdb()`).
- **Scripts (`src/scripts/`):** `seed.ts`, `demo.ts` (5 end-to-end API cases + evidence/idempotency assertions), `benchmark.ts` (concurrent HTTP ingestion + polling).
- **Docker (`Dockerfile`, `docker-compose.yml`):** Multi-stage Node `22.15.0-bookworm-slim` build (`deps`, `build`, `migrator`, non-root `runtime`) and Compose services (`postgres:16.4-alpine`, `redis:7.2.5-alpine`, `migrate`, `seed`, `api`, `worker`, `demo`, optional `web` profile).

---

## 3. Weaknesses, Technical Debt & Observed Gaps

### 3.1 Code & Operational Defects Observed in the Reference Baseline
1. **Unused Dead-Letter Queue (`src/services/queue.ts:34-40`):** `createDeadLetterQueue()` and `AUDIT_DEAD_LETTER_QUEUE_NAME` are exported but never instantiated or written to when BullMQ jobs exhaust retries or hit permanent failures.
2. **Dropped LLM Token Usage Accounting (`src/providers/http.ts:11`, `src/services/audits.service.ts:604-610`):** `ChatCompletionResponse` declares `usage?: { prompt_tokens?: number; completion_tokens?: number }`, and `provider_runs` has `input_tokens` / `output_tokens` columns, yet `HttpSemanticEvaluator.evaluate()` discards `body.usage` and `audits.service.ts` never populates token counts.
3. **Missing Database Indexes for Scale Queries:**
   - `getAuditMetrics` (`src/services/audits.service.ts:1350-1399`) filters and `date_trunc`s on `audit_runs.completed_at`, which has **no index** in `prisma/schema.prisma`.
   - `listAudits` (`src/services/audits.service.ts:1141-1142`) performs case-insensitive `contains` (`ILIKE '%...%'`) across `calls.source_reference` and `calls.idempotency_key`, causing full table scans as call volume grows.
4. **Reconciler & Dispatcher Coupled to Every Worker Replica (`src/worker.ts:57-85`):** Every worker process starts its own `dispatchTick` and `reconcileTick` timers. While `dispatchOutboxBatch` uses `SKIP LOCKED`, `reconcileOutboxAndRuns` executes unguarded `findMany` + `updateMany` sweeps (capped at `take: 50`) across all replicas simultaneously.
5. **All-or-Nothing Semantic Batch Failure (`src/services/audits.service.ts:321-337, 612-649`):** `validateSemanticOutput` evaluates all semantic checks in one provider call; if *any* single check has an invalid quote or missing check key, *all* semantic checks in the run are discarded and recorded as `ERROR`, losing valid semantic findings from other checks.
6. **Ambiguous Substring Matching in Evidence Resolution (`src/domain/transcript.ts:363`):** `redactedTurn.text.indexOf(quote)` always resolves to the first occurrence of `quote` in a turn even if the violation occurred later in the same turn, and fails entirely if redaction altered characters inside the provider's quoted text.
7. **Inconsistent `idempotencyKey` Exposure (`src/services/calls.service.ts:273` vs `243`):** `listCalls` omits `idempotencyKey`, whereas `getCallById` returns the full `Call` record including `idempotencyKey` and unredacted transcript PII to the unauthenticated API and `CallsPage` drawer.
8. **Missing Test Coverage for `HttpSemanticEvaluator` & Environment Blockers:** `src/providers/http.ts` has minimal automated test coverage (noted in reference `SUBMISSION.md` as 6.45%). Additionally, in the current local workspace, `node_modules` are not installed and `docker`, `psql`, and `redis-server` are not available on `PATH`, meaning baseline tests have not yet been executed in this environment.
9. **Monolithic Service File (`src/services/audits.service.ts`):** At 1,500 lines, `audits.service.ts` mixes worker locking, deterministic/semantic orchestration, persistence, query filtering, replay creation, and time-series metrics SQL.

### 3.2 Structural Gaps Against Target Requirements
- **Safety Categories & Findings Model:** Cannot store `UNCERTAIN` findings (`FindingStatus` has only `CONFIRMED`), lacks violation categories, confidence scores on findings, and recommended actions.
- **No Risk Scoring or Explainable Decision Pipeline:** No numeric risk score (0–100), severity weighting, or structured rule/evidence contribution breakdown.
- **Policy Management Limitations:** No policy simulation/dry-run, no change validation/diffing, no regression suite runner, no configurable severity thresholds, and no `RETIRED` transition endpoint. Frontend `PoliciesPage` is read-only.
- **Reliability & Backpressure:** No ingestion rate/queue-depth backpressure, no priority queues (e.g., critical/replay vs bulk), and no worker pool/provider concurrency cap.
- **No Adversarial Generator or Precision/Recall Benchmarking:** No synthetic adversarial transcript generator or labelled dataset precision/recall evaluation harness.
- **Security Posture:** No API authentication, RBAC, or HTTP rate limiting.
