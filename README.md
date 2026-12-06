# VoxGuard — AI Voice Agent Safety & Invariant Verification Platform

> **Trust Every Voice. Verify Every Action.**

VoxGuard is an independent AI Voice Agent Safety & Invariant Verification Platform built to continuously evaluate autonomous voice-agent conversations against versioned safety policies at an operational target of 100,000 calls/day. Evolved incrementally from an inherited reference baseline (`UNLICENSED`), VoxGuard enforces a core guarantee: **an audit must never report `PASSED` without complete mandatory coverage and transcript-verified evidence.**

---

## 1. Problem Statement

Autonomous voice agents operate in regulated, high-stakes conversations (lending, payments, support) where failures such as unauthorized approval promises, sensitive data disclosures (e.g., PAN/payment card numbers), missing call-recording disclosures, misleading statements, or prompt injection create immediate regulatory and financial exposure.

At 100,000 calls/day (~1.16 calls/s average, ~8–15 calls/s business-hour peaks, and higher burst waves), a safety verifier must stay reliable under:
- Duplicate webhook deliveries and retries
- Transient queue/provider outages and worker crashes
- Prompt injection and untrusted transcript inputs
- Uncertain or failing semantic LLM evaluators

---

## 2. System Architecture

VoxGuard is a two-process TypeScript/Node.js modular monolith (`api` + `worker`) backed by PostgreSQL as the authoritative source of truth and Redis/BullMQ for job transport:

```mermaid
flowchart TD
    UI["VoxGuard Console (React / Nginx)"] -->|Bearer Token + REST| API["Express 5 API (Auth + RBAC + Zod)"]
    API -->|Single ACID Transaction| PG[(PostgreSQL 16)]
    PG -->|FOR UPDATE SKIP LOCKED| OUTBOX["Outbox Dispatcher"]
    OUTBOX -->|enqueue| REDIS["Redis 7 / BullMQ + DLQ"]
    REDIS --> WORKER["Audit Worker (Fenced Leases)"]
    WORKER --> DET["Deterministic Rules + safe-regex2"]
    WORKER --> SEM["Semantic Evaluator (PII-Redacted)"]
    DET --> EV["UTF-16 Evidence Span Validator"]
    SEM --> EV
    EV --> RISK["Risk Scorer & Verdict Aggregator"]
    RISK -->|Guarded State Transition| PG
    PG --> UI
```

### Architectural Separation of Concerns
- **Relational Source of Truth:** `calls`, `audit_runs`, `outbox_events`, `findings`, `evidence`, `review_decisions`, and immutable `policy_versions` live in PostgreSQL with check constraints, partial unique indexes, and 12 database triggers.
- **Transactional Outbox & Stale-Worker Recovery:** Accepted calls persist `Call` + `AuditRun` + `OutboxEvent` atomically. Outbox dispatchers use `FOR UPDATE SKIP LOCKED`; exhausted BullMQ jobs route to a Dead Letter Queue (`audit:dlq`), and reconcilers recover stale worker leases (`RETRY_WAIT` + clear `lockToken`) without ever silently passing failed runs.
- **Execution Status vs. Compliance Verdict:**
  - `executionStatus`: `QUEUED`, `RUNNING`, `RETRY_WAIT`, `COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`
  - `verdict`: `PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`

---

## 3. Key Features & Safety Invariants

1. **Multi-Stage Safety Pipeline (`src/domain/`, `src/services/audits.service.ts`):**
   - Evaluates deterministic rules (`forbidden_phrase`, `required_phrase`, `forbidden_pattern` validated by `safe-regex2`, `metadata_constraint`, `transcript_structure`) alongside semantic or combined checks.
   - Treats transcript text strictly as untrusted data and applies equal-length PII redaction (`redactForProvider`) before external semantic evaluation so UTF-16 character offsets remain exact.
2. **Finding Statuses, Confidence & Risk Scoring (`src/domain/risk.ts`, `src/domain/verdict.ts`):**
   - Findings carry `CONFIRMED`, `UNCERTAIN`, or `REJECTED` statuses, category tags, bounded confidence (`[0, 1]`), and recommended actions.
   - **Critical Invariant:** Confirmed `CRITICAL` deterministic findings always force verdict `FLAGGED` and `riskScore >= 85` (`CRITICAL`) regardless of semantic evaluation output.
   - `UNCERTAIN` findings floor `riskScore >= 35` (`>= MODERATE`) and require `NEEDS_REVIEW`; `REJECTED` findings contribute `0` risk weight; repeated low-severity findings use geometric decay (`0.35^seen`) and severity ceilings to prevent false score inflation.
3. **Strict Transcript Evidence Verification (`src/domain/transcript.ts`):**
   - Every finding requires exact UTF-16 transcript offsets (`turn.text.slice(start, end) === excerpt`) and SHA-256 hashes or an explicit `evidenceUnavailableReason` (enforced in DB via a deferrable constraint trigger).
4. **Immutable Versioned Policies & Dry-Run Simulation (`src/services/policies.service.ts`):**
   - Published policy versions are SHA-256 content-hashed and locked against mutation in PostgreSQL.
   - `POST /api/v1/policies/validate` and `POST /api/v1/policies/simulate` evaluate saved or unsaved drafts strictly in memory using the same evaluator/risk/verdict logic as production runs.
5. **Append-Only Human Review & Non-Destructive Replay (`src/services/reviews.service.ts`):**
   - Human decisions (`CONFIRM`, `OVERRIDE_PASS`, `OVERRIDE_FLAG`, `ESCALATE`) are appended separately without altering the automated verdict; concurrent supersessions allow at most one winner (`409`).
   - Audit replay queues a fresh `AuditRun` (`replayOfRunId`) while leaving the historical run intact.
6. **Authentication, RBAC & Tenant Scoping (`src/lib/auth.ts`, `src/api/middleware/auth.ts`):**
   - `scrypt` password verification (`crypto.timingSafeEqual`) + signed HMAC-SHA256 Bearer tokens + server-side `ADMIN`, `ANALYST`, and `VIEWER` role enforcement + optional `tenantId` scoping mapped to `calls.source`.
   - Pino redacts authorization headers, cookies, API keys, passwords, hashes, tokens, and secrets.
7. **Operational Console (`frontend/`):**
   - Authenticated React/TypeScript dashboard featuring Overview KPIs, Verdict/Throughput/Compliance/Category Analytics, Call Transcript Inspector, Audit Detail with highlighted UTF-16 evidence spans, Human Review Queue, Policy Workbench & Dry-Run Simulator, and System Health.

---

## 4. Technology Stack

| Layer | Technology |
|---|---|
| Backend Runtime & Language | Node.js >=22.0.0 (verified on `v24.16.0`), TypeScript 5.9 |
| HTTP API & Validation | Express 5.3, Zod 3.25, Pino 9.14, `safe-regex2` 5.1 |
| Database & Migrations | PostgreSQL 16 (3 SQL migrations, triggers & constraints), Prisma 6.19.3 |
| Async Queue & Cache | Redis 7, BullMQ 5.81, `ioredis` 5.11 |
| Frontend Console | React 19, Vite 6.3 (`@rollup/wasm-node@4.70.0`), Recharts 2.15, Lucide, Nginx |
| Testing & Verification | Jest 29.7, `ts-jest`, Supertest 7.3, `fast-check` 4.11 |

---

## 5. Installation & Execution

### Option A: One-Command Docker Stack (Requires Docker Compose v2)
```bash
docker compose up --build
```
Starts PostgreSQL 16, Redis 7, runs Prisma migrations, seeds the baseline policy (`modus.voice-safety.baseline`), boots `api` + `worker`, and executes the 5-case `demo` verification script.

Include the React/Nginx web dashboard:
```bash
docker compose --profile web up --build -d
docker compose wait demo
```
- **Dashboard:** `http://localhost:5173`
- **API:** `http://localhost:3000`
- **Public Health Probes:** `GET /api/v1/health/live`, `GET /api/v1/health/ready`

### Option B: Local Development
```bash
# 1. Backend setup
npm ci
cp .env.example .env
npx prisma generate
npx prisma migrate deploy
npm run db:seed

# 2. Run API & Worker in separate terminals
npm run dev:api
npm run dev:worker

# 3. Frontend console (Windows & Linux compatible via @rollup/wasm-node)
cd frontend
npm ci
npm run dev
```

**Local development accounts (defined as scrypt hashes in `.env.example` / `docker-compose.yml` only — replace `AUTH_TOKEN_SECRET` and `AUTH_USERS_JSON` in production):**
- `admin` / `verivoice-dev-admin` (`ADMIN`)
- `analyst` / `verivoice-dev-analyst` (`ANALYST`)
- `viewer` / `verivoice-dev-viewer` (`VIEWER`)

> **Production Note:** `NODE_ENV=production` requires `AUTH_TOKEN_SECRET` (>= 32 characters) in both API and worker environments; startup fails closed if omitted.

---

## 6. API Documentation (`/api/v1`)

All routes except `/health/live`, `/health/ready`, and `/auth/login` require `Authorization: Bearer <token>`.

| Method | Endpoint | Allowed Roles | Description |
|---|---|---|---|
| `GET` | `/health/live` | Public | Process liveness probe (`uptimeSeconds`, `version`) |
| `GET` | `/health/ready` | Public | DB + Redis readiness check (`200` / `503`) |
| `POST` | `/auth/login` | Public | Authenticate username/password and issue signed Bearer token |
| `GET` | `/auth/me` | `ADMIN`, `ANALYST`, `VIEWER` | Return current authenticated principal claims |
| `GET` | `/auth/users` | `ADMIN` | List configured usernames/roles/tenants (omits password hashes) |
| `GET` | `/health` | `ADMIN`, `ANALYST`, `VIEWER` | Full DB, Redis, worker heartbeat, outbox, and audit queue counts |
| `POST` | `/calls` | `ADMIN`, `ANALYST` | Ingest transcript + `Idempotency-Key` (`201` new, `200` replay, `409` conflict) |
| `GET` | `/calls` | `ADMIN`, `ANALYST`, `VIEWER` | Paginated call list (`status`, `verdict`, `sourceReference`, date bounds) |
| `GET` | `/calls/:id` | `ADMIN`, `ANALYST`, `VIEWER` | Call metadata, normalized transcript, and linked audits |
| `GET` | `/audits` | `ADMIN`, `ANALYST`, `VIEWER` | Search & filter audit runs (`verdict`, `executionStatus`, `riskLevel`, policy) |
| `GET` | `/audits/metrics` | `ADMIN`, `ANALYST`, `VIEWER` | Compliance KPIs & time-series buckets (`24h`, `7d`, `30d`, `all`) |
| `GET` | `/audits/analytics` | `ADMIN` | Violation category trends, risk tiers, finding statuses, custom ranges |
| `GET` | `/audits/:id` | `ADMIN`, `ANALYST`, `VIEWER` | Audit detail, check results, provider runs, review decisions, reason codes |
| `GET` | `/audits/:id/findings` | `ADMIN`, `ANALYST`, `VIEWER` | Findings (`CONFIRMED`/`UNCERTAIN`/`REJECTED`) + UTF-16 evidence spans |
| `POST` | `/audits/:id/replay` | `ADMIN`, `ANALYST` | Queue new immutable replay `AuditRun` (`202 Accepted`) |
| `GET` | `/policies`, `GET /policies/:id` | `ADMIN`, `ANALYST`, `VIEWER` | List or inspect policies and immutable versions |
| `POST` | `/policies/validate` | `ADMIN`, `ANALYST` | Schema + `safe-regex2` validation + preview hash without DB writes |
| `POST` | `/policies/simulate` | `ADMIN`, `ANALYST` | In-memory policy simulation against inline transcript or stored `callId` |
| `POST` | `/policies` | `ADMIN` | Create new draft `PolicyVersion` |
| `POST` | `/policies/:id/publish` | `ADMIN` | Publish immutable SHA-256-locked policy version |
| `GET` | `/reviews` | `ADMIN`, `ANALYST`, `VIEWER` | List audits pending or completed human review |
| `POST` | `/reviews/:id/decisions` | `ADMIN`, `ANALYST` | Append review decision (`CONFIRM`, `OVERRIDE_PASS`, `OVERRIDE_FLAG`, `ESCALATE`) |

---

## 7. Testing Instructions & Verified Status

### Run Locally (No PostgreSQL / Redis Required)
```bash
npm run typecheck
npm run build
node ./node_modules/jest/bin/jest.js --runInBand tests/unit --globalSetup=""
cd frontend && npm run typecheck && npm run build
```

**Observed results on this host:**
- Backend `typecheck` (`tsc --noEmit`) & `build`: **Passed** (`0` errors)
- Backend unit, contract & security suites (`tests/unit/`): **10 suites passed, 61 tests passed** (`security.test.ts`, `apiContract.test.ts`, `safety.test.ts`, `transcript.test.ts`, `policySimulation.test.ts`, `verdict.test.ts`, `policy.test.ts`, `analytics.test.ts`, `deterministic.test.ts`, `stateMachine.test.ts`)
- Frontend `typecheck` & production Vite build (`@rollup/wasm-node@4.70.0`): **Passed** (`2070` modules transformed, built in `12.81s`)

### Full PostgreSQL / Redis Integration Suite (Requires Running DB + Redis)
```bash
npx prisma migrate deploy
npm test
```
> **Disclosure:** PostgreSQL, Redis, and Docker were not available on the local Windows validation host (`port 5432` and `port 6379` closed), so the 5 integration test suites in `tests/integration/` (`api.test.ts`, `audits.test.ts`, `concurrency.test.ts`, `outbox.test.ts`, `stateMachine.test.ts`) and `npm run demo` remain **unexecuted** after Phase 8/8.1 edits.

---

## 8. Benchmark Methodology & Actual Results

`npm run benchmark:pipeline` (`src/scripts/benchmarkPipeline.ts`) measures reproducible **in-process domain verification** and **authenticated Express HTTP simulation (`POST /api/v1/policies/simulate`)** using `MockSemanticEvaluator` on Windows (`Node.js v24.16.0`). It **excludes** PostgreSQL disk I/O, Redis queue transport, and external LLM network latency:

| Workload | Total | Concurrency | Errors | Throughput | p50 (ms) | p95 (ms) | p99 (ms) | RSS (MB) | Heap Used (MB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Domain Pipeline (in-process) | 500 | 1 | 0 | 9,506.08 /s | 0.09 | 0.19 | 0.31 | 97.06 | 17.45 |
| Domain Pipeline (in-process) | 500 | 10 | 0 | 13,193.20 /s | 0.65 | 1.27 | 1.50 | 97.46 | 17.24 |
| HTTP `POST /policies/simulate` | 200 | 10 | 0 | 310.12 /s | 23.86 | 46.42 | 125.30 | 140.49 | 37.14 |
| HTTP `POST /policies/simulate` | 200 | 25 | 0 | 444.36 /s | 54.25 | 88.15 | 96.74 | 179.79 | 39.22 |

Full-stack DB+Redis throughput can also be benchmarked against live Postgres/Redis via `npm run benchmark` (`src/scripts/benchmark.ts`).

---

## 9. Known Limitations

1. **PostgreSQL & Redis Integration Verification Pending:** DB migrations (`prisma migrate deploy`), BullMQ worker/DLQ execution, transactional outbox recovery, and concurrency integration tests have not been executed locally because Docker/PostgreSQL/Redis are not installed on this host.
2. **Mock Default Evaluator:** Unit tests and benchmarks run `MockSemanticEvaluator`. `HttpSemanticEvaluator` behavior under live OpenAI-compatible endpoints (latency, rate limits, output drift) requires live provider credentials to validate.
3. **Static Environment User Store & Stateless Tokens:** Users are configured via `AUTH_USERS_JSON` rather than a dynamic user management table, and HMAC tokens remain valid until expiry (`exp`) unless `AUTH_TOKEN_SECRET` is rotated or a Redis revocation check is added.
4. **Gateway Controls & Long-Term Storage:** Per-IP/per-user HTTP rate limiting, TLS termination, time-partitioned retention/archival on `calls`/`audit_events`, and telephony/ASR ingestion are outside current scope.
