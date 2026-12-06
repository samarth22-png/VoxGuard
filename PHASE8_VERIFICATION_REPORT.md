# Phase 8 — Deep System Verification & Bug Hunt Report (`PHASE8_VERIFICATION_REPORT.md`)

**Platform:** VoxGuard — AI Voice Agent Safety & Invariant Verification Platform  
**Verification Date:** 2026-12-06  
**Scope:** End-to-end correctness, reliability, security, migration, API/UI integration, and benchmark audit across the risk engine, evidence validator, policy simulator, database schema/migrations, worker/queue reliability, and operational dashboard.

---

## 1. Bugs Discovered & Fixed

| ID | Area | Severity | Root Cause | Fix Implemented |
|---|---|---|---|---|
| **BUG-01** | Risk Engine (`src/domain/risk.ts`) | **HIGH** | `Math.max(0, Math.min(1, finding.confidence))` returns `NaN` if `confidence` is `NaN`, `undefined`, or non-finite, poisoning `riskScore` to `NaN` and causing `riskLevelForScore(NaN)` to fall through to `'LOW'` even when a `CRITICAL` violation exists. Similarly, non-finite `coveragePercent` poisoned `rawScore`. | Added `clampUnit()` and `clampCoverage()` finite-number guards in `src/domain/risk.ts` and `clampConfidence()` in `src/domain/safety.ts` + `src/services/audits.service.ts`. |
| **BUG-02** | Risk Engine (`src/domain/risk.ts`) | **HIGH** | Additive summation across multiple findings allowed 15–20 repeated `LOW` findings (e.g., a single `forbidden_phrase` firing multiple times) to inflate `riskScore` into `HIGH` or `CRITICAL` (`15 × 6 = 90`). | Added per-check geometric decay (`0.35^seen`) and severity-tier ceilings (`LOW`-only capped at `24`, `MEDIUM`-only at `54`, `HIGH`-only at `79` unless incomplete/inconclusive), preserving `CRITICAL` (`>= 85`) for confirmed `CRITICAL` deterministic findings. |
| **BUG-03** | Evidence & Normalization (`src/domain/transcript.ts`) | **HIGH** | `normalizeCallPayload` relied solely on `rawTranscriptSchema` and did not reject an empty `turns: []` array when invoked directly; `resolveSemanticEvidence` accepted whitespace-only quotes (`"   "`), and `makeEvidence` sliced without verifying offset bounds. | Added explicit empty-turns guard in `normalizeCallPayload`, whitespace-only rejection (`quote.trim().length === 0`) in `resolveSemanticEvidence`, and integer/bounds validation in `makeEvidence`. |
| **BUG-04** | Policy Simulation Parity (`src/services/policies.service.ts`) | **HIGH** | `simulatePolicyEvaluation` diverged from `processAuditRun`: it did not share `validateSemanticOutput` (silently ignoring unknown/duplicate `checkKey`s instead of failing as `MALFORMED_OUTPUT`), lacked `PROVIDER_TIMEOUT_MS` enforcement, skipped `assertPolicyIntegrity` on `PUBLISHED` versions, and skipped `parseStoredTranscript` / `transcriptHashForTurns` on `callId` lookups. | Exported `validateSemanticOutput` from `src/services/audits.service.ts` and reused it in `simulatePolicyEvaluation`, added `PROVIDER_TIMEOUT_MS` race guard, added `assertPolicyIntegrity`, and enforced `parseStoredTranscript` + hash verification for `callId` simulation. |
| **BUG-05** | Analytics API & Date Filtering (`src/api/routes/audits.ts`, `src/services/analytics.service.ts`, `frontend/src/pages/AnalyticsPage.tsx`) | **MEDIUM** | (a) Reversed date ranges (`from > to`) or multi-year spans were accepted without validation, risking unbounded `generate_series` output; (b) `totals.calls` ignored `policyVersionId`/`riskLevel`/`verdict`/`category` filters; (c) HTML `<input type="date">` `toDate` (`YYYY-MM-DD`) parsed as `00:00:00.000Z`, excluding the entire selected end date. | Enforced `from <= to` and max `366`-day span (`400 VALIDATION_ERROR`) in `analyticsQuerySchema`; aligned `callWhere` with `auditWhere` when audit filters are active; normalized `fromDate` to `T00:00:00.000Z` and `toDate` to `T23:59:59.999Z` in `AnalyticsPage.tsx` with inline validation. |
| **BUG-06** | Worker DLQ & Lease Recovery (`src/worker.ts`, `src/services/outbox.service.ts`) | **MEDIUM** | `createDeadLetterQueue()` in `src/services/queue.ts` was never wired into `src/worker.ts` when BullMQ attempts exhausted. Additionally, `reconcileOutboxAndRuns` only checked `updatedAt` for stuck `RUNNING` runs and omitted clearing `lockToken: null` on recovery. | Wired `createDeadLetterQueue()` into `worker.on('failed')` on exhausted attempts (plus graceful `dlq.close()` on shutdown). Updated `reconcileOutboxAndRuns` to recover stale `lockedAt` or orphaned unlocked `RUNNING` rows and clear `lockToken: null`. |
| **BUG-07** | Database Migration Constraint (`prisma/migrations/20261206100000_safety_findings_and_risk/migration.sql`) | **LOW** | `audit_runs.risk_level` had no DB-level `CHECK` constraint matching the four allowed risk tiers (`LOW`, `MODERATE`, `HIGH`, `CRITICAL`). | Added `CONSTRAINT "audit_runs_risk_level_valid" CHECK ("risk_level" IN ('LOW', 'MODERATE', 'HIGH', 'CRITICAL'))`. |
| **BUG-08** | UI Responsiveness, Pending Risk & Stale Form State (`frontend/src/`) | **LOW** | (a) Inline `gridTemplateColumns` on `OverviewPage` & `AnalyticsPage` bypassed the `1120px` responsive collapse; (b) `RecentAuditsTable` and `AuditsPage` rendered `LOW · 0` for `QUEUED`/`RUNNING` runs (`verdict === null`); (c) `PoliciesPage` kept stale `validationResult` after editing `draftJson` and couldn't simulate unsaved drafts. | Added `.charts-grid-even` responsive CSS class in `tokens.css`; updated `RiskLevelBadge` with `pending={item.verdict === null}`; cleared stale validation state on edit and added `Unsaved Draft JSON` simulation target in `PoliciesPage.tsx`, plus status filter pills on `AuditDetailPage.tsx`. |
| **BUG-09** | API Security Headers (`src/api/app.ts`) | **LOW** | Express API responses lacked defensive browser/MIME security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) when accessed directly without Nginx. | Added `x-content-type-options: nosniff`, `x-frame-options: DENY`, and `referrer-policy: no-referrer` middleware in `src/api/app.ts`. |
| **BUG-10** | Pipeline Benchmark Error Masking (`src/scripts/benchmarkPipeline.ts`) | **LOW** | Initial benchmark draft referenced an out-of-scope variable inside `try/catch`, producing 200 HTTP errors while still exiting 0. | Fixed variable scope in `runHttpSimulationBenchmark` and added `process.exitCode = 1` whenever `errors > 0`. |

---

## 2. Verification Coverage by Audit Area

### 2.1 Risk Engine Audit
- Verified `computeAuditRisk` (`src/domain/risk.ts`) and `aggregateVerdict` (`src/domain/verdict.ts`):
  - `CONFIRMED` `CRITICAL` deterministic findings force `riskScore >= 85` (`CRITICAL`) and `FLAGGED` regardless of semantic output.
  - `REJECTED` findings contribute `0` active violation weight.
  - `UNCERTAIN` findings (`AMBIGUOUS` or semantic `FAIL` with `confidence < 0.75`) enforce `riskScore >= 35` (`>= MODERATE`) and route verdict to `NEEDS_REVIEW` (never `PASSED`).
  - `INCONCLUSIVE`, provider failures, or invalid evidence enforce `riskScore >= 55` (`>= HIGH`).
  - Verified threshold boundaries (`0, 24, 25, 54, 55, 79, 80, 100`) and randomized property-based invariants (`100` `fast-check` runs) in [tests/unit/safety.test.ts](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/tests/unit/safety.test.ts).

### 2.2 Evidence Verification
- Verified `makeEvidence`, `validateEvidence`, `resolveSemanticEvidence`, and `redactForProvider` (`src/domain/transcript.ts`):
  - Tested repeated quotations within a turn, identical quotations across multiple turns, Unicode/emoji UTF-16 code-unit spans, PII-redacted text preservation, whitespace-only quote rejection, similar-but-non-identical quote rejection, out-of-bounds span rejection, and empty transcript rejection in [tests/unit/transcript.test.ts](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/tests/unit/transcript.test.ts).

### 2.3 Policy Simulation & Regression
- Verified in [tests/unit/policySimulation.test.ts](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/tests/unit/policySimulation.test.ts) and [tests/unit/apiContract.test.ts](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/tests/unit/apiContract.test.ts):
  - Simulation executes strictly in memory (`validatePolicyCandidate` / `simulatePolicyEvaluation`) without mutating DB tables.
  - Simulation and production share `validateSemanticOutput`, `aggregateVerdict`, `computeAuditRisk`, `assertPolicyIntegrity`, `parseStoredTranscript`, and `PROVIDER_TIMEOUT_MS` timeout semantics.
  - Regression test verifies that tightening a policy rule detects verdict (`PASSED -> FLAGGED`) and risk-score shifts on a golden transcript.

### 2.4 Database Migration Review & Rollback Strategy
- Reviewed [prisma/schema.prisma](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/prisma/schema.prisma) and [prisma/migrations/20261206100000_safety_findings_and_risk/migration.sql](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/prisma/migrations/20261206100000_safety_findings_and_risk/migration.sql):
  - Additive-only columns with safe defaults (`category = 'POLICY_VIOLATION'`, `confidence = 1`, `recommended_action = 'REVIEW_REQUIRED'`, `risk_score = 0`, `risk_level = 'LOW'`) preserve all existing rows and enum values (`FindingStatus.CONFIRMED`).
  - `ALTER TYPE "FindingStatus" ADD VALUE IF NOT EXISTS` does not reference new enum literals inside DML/constraints in the same transaction block, avoiding PostgreSQL `55P04` errors during `prisma migrate deploy`.
  - New indexes (`audit_runs_completed_at_idx`, `audit_runs_risk_level_idx`, `findings_category_status_idx`) match `analytics.service.ts` and `audits.service.ts` predicates.
  - **Rollback Strategy (Non-Destructive):**
    1. Stop API and worker processes running the new application build.
    2. Drop added indexes (`audit_runs_completed_at_idx`, `audit_runs_risk_level_idx`, `findings_category_status_idx`) and constraints (`audit_runs_risk_score_range`, `audit_runs_risk_level_valid`, `findings_confidence_range`).
    3. Drop added columns (`audit_runs.risk_score`, `audit_runs.risk_level`, `findings.category`, `findings.confidence`, `findings.recommended_action`, `findings.policy_reference`, `policy_checks.category`).
    4. Note: PostgreSQL does not support `DROP VALUE` from an enum directly; leave unused `UNCERTAIN`/`REJECTED` enum values in `FindingStatus` (or recreate the enum after mapping any non-`CONFIRMED` rows) before redeploying the prior binary.
  - *Note:* Live `prisma migrate deploy` on a fresh database could not be executed in this environment because PostgreSQL is unavailable locally.

### 2.5 Worker, Queue & API Integration
- Inspected `src/services/outbox.service.ts`, `src/services/queue.ts`, `src/worker.ts`, and `src/api/routes/*`.
- **Security/Auth Status:** API authentication, RBAC, and HTTP rate limiting remain unimplemented in this codebase (consistent with the baseline architecture); defensive HTTP headers (`nosniff`, `DENY`, `no-referrer`) and strict Zod input/date-range validation were verified via `supertest` in [tests/unit/apiContract.test.ts](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/tests/unit/apiContract.test.ts).

---

## 3. Empirical Test & Benchmark Results (Observed After Final Edit)

### 3.1 Static Checks & Automated Tests
- **Backend TypeScript Check (`npm run typecheck`):** Passed (`0` errors).
- **Backend Build (`npm run build`):** Passed (`tsc -p tsconfig.build.json`).
- **Frontend TypeScript Check (`cd frontend && npm run typecheck`):** Passed (`0` errors).
- **Unit & API Contract Test Suites (`npx jest --runInBand tests/unit --globalSetup=""`):**
  - **9 suites passed, 9 total** (`apiContract.test.ts`, `transcript.test.ts`, `safety.test.ts`, `policySimulation.test.ts`, `policy.test.ts`, `verdict.test.ts`, `stateMachine.test.ts`, `analytics.test.ts`, `deterministic.test.ts`)
  - **50 tests passed, 50 total** in `5.996 s`.

### 3.2 Reproducible Pipeline & Simulation Benchmark (`npm run benchmark:pipeline`)
Measured locally on Windows (`Node.js v24.16.0`) using [src/scripts/benchmarkPipeline.ts](file:///C:/Users/Samarth/Downloads/Modus-main/Modus-main/src/scripts/benchmarkPipeline.ts) with the deterministic + mock semantic evaluator (**excludes PostgreSQL disk I/O, Redis queue transport, and live LLM network latency**):

| Workload | Requests | Concurrency | Errors | Throughput | p50 (ms) | p95 (ms) | p99 (ms) | RSS (MB) | Heap Used (MB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Domain Pipeline | 500 | 1 | 0 | 7,693.33 /s | 0.09 | 0.23 | 0.61 | 95.12 | 21.91 |
| Domain Pipeline | 500 | 10 | 0 | 13,545.55 /s | 0.61 | 1.26 | 2.52 | 96.27 | 21.71 |
| HTTP `POST /policies/simulate` | 200 | 10 | 0 | 338.77 /s | 20.44 | 54.67 | 124.11 | 143.67 | 34.17 |
| HTTP `POST /policies/simulate` | 200 | 25 | 0 | 491.45 /s | 45.80 | 71.26 | 79.27 | 167.78 | 35.41 |

---

## 4. Remaining Limitations (Unverified in This Environment)
1. **PostgreSQL & Redis Unavailable Locally:** Integration tests (`tests/integration/*`), `prisma migrate deploy` against PostgreSQL 16, BullMQ worker/DLQ live execution against Redis 7, and full-stack `npm run benchmark` were **not executed** because PostgreSQL (`localhost:5432`), Redis (`localhost:6379`), and Docker are not running/installed in this environment.
2. **Frontend Vite Bundle:** `frontend` `tsc --noEmit` passed, whereas `vite build` was blocked locally by a Windows Application Control policy (`ERR_DLOPEN_FAILED` on `rollup.win32-x64-msvc.node`).
3. **Authentication & RBAC:** The REST API has no authentication or RBAC middleware yet; do not expose directly on a public network without an authenticating gateway.
4. **Live External LLM Provider:** Benchmarks and unit suites used `MockSemanticEvaluator` / `ScriptedEvaluator`; live `HttpSemanticEvaluator` latency, accuracy, and token-accounting behavior require an external OpenAI-compatible endpoint.
