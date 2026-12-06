# Problem 4 – AI Voice Agent Safety & Invariant Verification

**Project:** VoxGuard (*Trust Every Voice. Verify Every Action.*) — AI Voice Agent Safety & Invariant Verification Platform  
**Candidate:** Samarth Agarwal  
**Institution & Roll Identifier:** Vellore Institute of Technology, Bhopal | 23BCE11671  
**GitHub Repository Link:** https://github.com/samarth22-png/VoxGuard  
**Target Commit Hash:** Latest commit on `main` (see `GITHUB_RELEASE_REPORT.md`)  

## 1. Problem Definition

Autonomous voice agents in financial and customer workflows risk unauthorized financial commitments, sensitive data leaks, omitted disclosures, and prompt injection. At 100,000 daily calls (~1.16 avg, ~8–15+ peak calls/s), safety auditing must survive duplicate requests, transient queue or LLM failures, hallucinated quotes, and uncertain findings without silently returning `PASSED`.

## 2. Solution Approach with Use Case

1. Clients authenticate (`/api/v1/auth/login`) and submit transcripts with `Idempotency-Key` to `POST /api/v1/calls`.
2. An ACID PostgreSQL transaction normalizes turns, hashes payloads, pins the active `PUBLISHED` policy version, and persists `Call`, `QUEUED` `AuditRun`, `AuditEvent`, and `OutboxEvent`.
3. Workers run deterministic rules (`safe-regex2`) and PII-redacted semantic checks, emitting `CONFIRMED`, `UNCERTAIN`, or `REJECTED` findings across 10 safety categories with confidence `[0, 1]`, recommended actions, and SHA-256 UTF-16 transcript spans.
4. `aggregateVerdict` and `computeAuditRisk` produce verdicts and `0–100` risk scores surfaced in the console.
5. Administrators validate schemas/regexes and run non-mutating simulations before publishing immutable policies.

**Trade-off:** Transactional outbox adds DB write cost over direct BullMQ calls so accepted calls survive Redis outages.

## 3. User Interface Design

An authenticated React 19/TypeScript/Vite console (`voxguard-frontend`) provides Overview KPIs (audited calls, compliance rate, critical violations, high-risk calls), verdict/throughput/category analytics (`ADMIN`), Call and Audit pages with highlighted UTF-16 evidence spans, an append-only Human Review queue (`CONFIRM`, `OVERRIDE_PASS`, `OVERRIDE_FLAG`, `ESCALATE`), Policy Workbench + dry-run Simulator, and System Health. UI controls align with server-side RBAC (`ADMIN`, `ANALYST`, `VIEWER`).

## 4. System Architecture & Technical Approach

VoxGuard runs as a two-process TypeScript monolith (`server.ts`, `worker.ts`) on Node.js (`v24.16.0`), Express 5, PostgreSQL 16 (Prisma 6.19.3, 3 migrations, 12 triggers), Redis 7/BullMQ + `audit:dlq`, Zod, `scrypt` + HMAC-SHA256 Bearer tokens, and Pino secret redaction.

- **Status Separation:** `executionStatus` (`QUEUED`, `RUNNING`, `RETRY_WAIT`, `COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`) is separated from `verdict` (`PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`).
- **Outbox & Leases:** `dispatchOutboxBatch` claims pending rows via `FOR UPDATE SKIP LOCKED`; `claimAuditRun` acquires `FOR UPDATE` locks with per-attempt `lockToken` UUIDs and stale reclamation (`reconcileOutboxAndRuns`); `persistFinalization` re-locks via `FOR UPDATE` and rejects terminal overwrites.
- **Risk Model (`src/domain/risk.ts`):** Active findings sum `SEVERITY_WEIGHT` (`CRITICAL=48`, `HIGH=28`, `MEDIUM=14`, `LOW=6`) × `STATUS_MULTIPLIER` (`CONFIRMED=1`, `UNCERTAIN=0.6`, `REJECTED=0`) × `(0.5+0.5*clampUnit(confidence))` × `0.35^seen` per check. Tier caps (`LOW<=24`, `MEDIUM<=54`, `HIGH<=79`) block low-severity inflation; `UNCERTAIN` floors `35`, incomplete/inconclusive floors `55`, confirmed critical `>=80`, deterministic critical `>=85` (`<25 LOW`, `25–54 MODERATE`, `55–79 HIGH`, `>=80 CRITICAL`).

## 5. Invariants, Concurrency & Edge Conditions

**Unit-verified (`tests/unit/`, 10 suites, 61 tests passed):**
- `CONFIRMED CRITICAL` deterministic findings force `FLAGGED` and `riskScore >= 85`, overriding semantic results (`verdict.test.ts`, `safety.test.ts`, `policySimulation.test.ts`).
- `REJECTED` findings add `0` risk; `UNCERTAIN` findings floor `>=35` and route to `NEEDS_REVIEW`.
- `clampUnit`, `clampCoverage`, and `clampConfidence` prevent `NaN`/missing corruption; 100 `fast-check` runs verify `[0, 100]` risk bounds.
- Evidence logic preserves Unicode offsets, repeated/multi-turn quotes, and PII masking, while rejecting empty transcripts, whitespace/mismatched quotes, and out-of-bounds offsets (`transcript.test.ts`).
- Simulation shares `validateSemanticOutput` and timeouts without DB mutation; auth tests verify `401`/`403` RBAC and tenant isolation (`security.test.ts`).

**DB-level design (`prisma/migrations/`, `tests/integration/`, unexecuted locally):** Partial unique indexes enforce initial-run and review-supersession uniqueness; 12 triggers lock published policies, terminal audits, and evidence presence.

## 6. Empirical Benchmarks & Performance Metrics

Measured locally on Windows (`Node.js v24.16.0`) via `npm run benchmark:pipeline` with `MockSemanticEvaluator` (**excludes Postgres/Redis/LLM I/O**, `0` errors):

|Workload (`benchmarkPipeline.ts`)|Conc|Rate|p50|p95|p99|RSS|
|---|---:|---:|---:|---:|---:|---:|
|Domain in-process (500 calls)|1|7,196.75/s|0.10ms|0.28ms|0.62ms|78.61MB|
|Domain in-process (500 calls)|10|14,260.01/s|0.59ms|1.28ms|1.64ms|79.21MB|
|HTTP `/policies/simulate` (200)|10|341.43/s|20.07ms|47.63ms|123.57ms|126.74MB|
|HTTP `/policies/simulate` (200)|25|489.23/s|42.38ms|91.95ms|101.68ms|145.58MB|

**Verification:** Backend `typecheck`/`build`, frontend `typecheck`/`vite build` (`@rollup/wasm-node`), and 10 unit suites (61 tests) passed. **Limitations:** Docker, PostgreSQL (`5432`), and Redis (`6379`) were unavailable locally; migrations, integration suites (`tests/integration/`), and 100k/day E2E throughput remain unverified.

## 7. Trade-Off Analysis & Scalability Limits

Deterministic rules pair with confidence-calibrated semantic checks; outbox durability trades ingestion latency for reliability; `AUTH_USERS_JSON` avoids user-table migrations. At 10× volume, external LLM latency, PostgreSQL write contention, and worker-local reconcilers (`take: 50`) become bottlenecks. Proposed future work: horizontal workers, partitioned priority queues, LLM semaphores/circuit breakers, DB partitioning with analytics read replicas, Redis `jti` revocation, and HTTP rate limiting.

## 8. AI Assistance Audit Log

Google Antigravity (Gemini) supported architecture audit, security hardening, test synthesis, and docs alongside the inherited `OpenCode` baseline. Genuine AI-introduced defects diagnosed and fixed:
1. **`NaN` & Inflation Risk Bugs (`BUG-01`/`BUG-02`):** Initial risk code propagated `NaN` confidence into `LOW` verdicts and let repeated `LOW` hits reach `CRITICAL`; resolved with finite guards, `0.35^seen` decay, and tier ceilings.
2. **Simulation & Infra Gaps (`BUG-04`):** Simulation skipped `validateSemanticOutput`/timeouts; Docker `worker` missed `AUTH_TOKEN_SECRET`; Vite failed on Rollup's blocked Windows `.node` addon (fixed via `@rollup/wasm-node`).
