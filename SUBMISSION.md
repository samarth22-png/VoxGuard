# Problem 4 — AI Voice Agent Safety & Invariant Verification Platform

**Platform:** VoxGuard (*Trust Every Voice. Verify Every Action.*)  
**Candidate:** Samarth Agarwal  
**Target Scale:** 100,000 calls/day (~1.16 calls/s avg, ~8–15+ calls/s peak)

## 1. Problem Definition

Autonomous voice agents risk unauthorized approval promises, sensitive data exposure, missing disclosures, and prompt injection. Auditing them reliably requires guarantees beyond keyword matching or unverified LLM scores: duplicate requests, Redis outages, malformed AI outputs, and partial evaluations must never silently yield a `PASSED` compliance verdict.

## 2. Solution Approach

1. `POST /api/v1/calls` authenticates callers (`ADMIN`/`ANALYST`) and atomically inserts the normalized transcript, payload hashes, pinned `PUBLISHED` policy version, `QUEUED` `AuditRun`, `AuditEvent`, and `OutboxEvent` inside one PostgreSQL transaction.
2. Outbox dispatchers claim pending rows (`FOR UPDATE SKIP LOCKED`) and enqueue BullMQ jobs (`audit` queue; exhausted jobs route to `audit:dlq`).
3. Workers acquire fenced `lockToken` leases, evaluate deterministic rules (`safe-regex2`) and PII-redacted semantic checks, verify UTF-16 transcript offsets + SHA-256 hashes, compute bounded risk (`0–100`) and verdict, and finalize state via guarded transitions.
4. Reviewers append decisions without altering automated verdicts; replay spawns an isolated run (`replayOfRunId`).

## 3. User Interface Design

An authenticated React 19 + TypeScript + Vite console (`frontend/`) provides login (`POST /api/v1/auth/login`), `sessionStorage` Bearer auth, `401` expiry reset, and role-scoped navigation (`ADMIN`, `ANALYST`, `VIEWER`). Views cover Overview KPIs, Analytics trends (`ADMIN`), Call/Audit inspection with highlighted UTF-16 evidence spans, Human Review Queue, Policy Workbench + non-mutating Simulator, and System Health.

## 4. System Architecture & Technical Approach

- **Stack:** Node.js (`v24.16.0` verified), TypeScript, Express 5, PostgreSQL 16 (Prisma 6.19.3, 3 migrations, triggers/constraints), Redis 7 / BullMQ, Zod, Pino log redaction, Jest, Supertest, `fast-check`.
- **Auth & RBAC:** Salted `scrypt` password hashes (`timingSafeEqual`), HMAC-SHA256 `v1` tokens, required production `AUTH_TOKEN_SECRET`, server-side role guards, and `tenantId` scoping against `calls.source`.
- **Finding Model:** `CONFIRMED`, `UNCERTAIN`, and `REJECTED` statuses, category tags, bounded confidence `[0, 1]`, geometric decay (`0.35^seen`), and tier ceilings.

## 5. Invariants, Concurrency & Edge Conditions

- Confirmed `CRITICAL` deterministic findings force `FLAGGED` and `riskScore >= 85` (`CRITICAL`) regardless of semantic output.
- `UNCERTAIN` findings floor `riskScore >= 35` and route to `NEEDS_REVIEW`; incomplete/inconclusive runs floor `riskScore >= 55`.
- `REJECTED` findings contribute zero risk weight.
- `PASSED` requires 100% mandatory coverage, zero active/uncertain findings, valid evidence, and `COMPLETED` execution.
- DB constraints, partial unique indexes, and 12 triggers protect terminal audits, published policies, evidence existence, and single-winner review supersession.

## 6. Empirical Benchmarks & Performance Metrics

**Measured locally on Windows (`Node.js v24.16.0`)** after all Phase 8.1 edits:
- **Checks & Builds:** Backend `typecheck` + `build` passed; Frontend `typecheck` + Vite build (`@rollup/wasm-node@4.70.0`, 2,070 modules, 12.81 s) passed.
- **Automated Tests:** **10 Jest suites, 61 tests passed** (domain, `fast-check` risk properties, UTF-16 evidence, simulation, API contracts, auth/RBAC/tenant isolation).
- **Pipeline Benchmark (`npm run benchmark:pipeline`, mock evaluator; excludes Postgres/Redis/LLM I/O):**
  - Domain in-process (500 runs, c=1): **9,506.08/s**, p50 `0.09 ms`, p99 `0.31 ms`
  - Domain in-process (500 runs, c=10): **13,193.20/s**, p50 `0.65 ms`, p99 `1.50 ms`
  - HTTP `POST /policies/simulate` (200 req, c=10): **310.12/s**, p50 `23.86 ms`, p99 `125.30 ms`, `0` errors
  - HTTP `POST /policies/simulate` (200 req, c=25): **444.36/s**, p50 `54.25 ms`, p99 `96.74 ms`, `0` errors

**Measured vs. Projected:** Above numbers measure local CPU/Express evaluation only. Production 100k/day workloads with PostgreSQL I/O and 300–1,500 ms LLM calls are **projected** to be LLM-latency bound, requiring bounded provider concurrency rather than API CPU scaling.

**Unexecuted Integration Disclosure:** PostgreSQL, Redis, and Docker were unavailable locally (`ports 5432/6379 closed`). `prisma migrate deploy` and all 5 `tests/integration/` suites (`api`, `audits`, `concurrency`, `outbox`, `stateMachine`) remain **unexecuted** after Phase 8/8.1 edits.

## 7. Trade-Off Analysis & Scalability Limits

A two-process modular monolith avoids distributed 2PC via ACID PostgreSQL transactions, coupling single-DB write throughput (`calls`, `audit_events`, `outbox_events`) and worker reconciler polling (`take: 50`). Auth uses static `AUTH_USERS_JSON` without Redis `jti` token revocation or HTTP rate limiting. Scaling 10× requires LLM concurrency semaphores/circuit breakers, PostgreSQL partitioning, analytics read replicas, and gateway rate limiting.

## 8. AI Assistance Audit Log

AI assistants supported repository auditing, Phase 8 bug fixes, Phase 8.1 auth/RBAC hardening, and tests; all changes were inspected and compiled. Key fixes verified:
1. **Risk Score Bounds (`BUG-01`/`BUG-02`):** Guarded non-finite confidence (`NaN`), added `0.35^seen` decay and tier ceilings.
2. **Simulation Parity (`BUG-04`):** Unified `validateSemanticOutput`, timeout guards, and integrity checks across production and simulation.
3. **Infra Fixes:** Resolved Windows Rollup `ERR_DLOPEN_FAILED` via `@rollup/wasm-node@4.70.0` and fixed `docker-compose.yml` worker `AUTH_TOKEN_SECRET` / `AUTH_USERS_JSON` quoting.
