# VoxGuard — Technical Defense & Architecture Preparation

This guide prepares a defendable technical walkthrough grounded strictly in verified code and observed results in VoxGuard (`voxguard`).

---

## 1. Core Architectural Explanations

### 1.1 System Design & Source of Truth
- **Two-process modular monolith (`src/server.ts` + `src/worker.ts`)**: Splits HTTP request handling from asynchronous audit execution while sharing a typed domain layer (`src/domain/`) and PostgreSQL schema (`prisma/schema.prisma`).
- **PostgreSQL as source of truth; Redis/BullMQ as ephemeral transport**: `POST /api/v1/calls` writes `Call`, pinned `AuditRun`, append-only `AuditEvent`, and `OutboxEvent` in one ACID transaction. If Redis drops messages or goes down temporarily, PostgreSQL retains the `OutboxEvent` and reconciles `QUEUED`/`RETRY_WAIT`/`RUNNING` runs back to Redis.
- **Immutability by database triggers**: 12 PostgreSQL triggers enforce append-only `audit_events`/`review_decisions`/`provider_runs`, lock `PUBLISHED` `policy_versions` and their `policy_checks`, freeze terminal `audit_runs`/`findings`/`evidence`, and require every finding to have valid `evidence` or `evidence_unavailable_reason` before commit.

### 1.2 Risk Scoring (`src/domain/risk.ts`)
- Each finding begins with base severity weights (`CRITICAL=48`, `HIGH=28`, `MEDIUM=14`, `LOW=6`), scaled by finding status (`CONFIRMED=1.0`, `UNCERTAIN=0.6`, `REJECTED=0.0`) and bounded confidence `0.5 + 0.5 * clampUnit(confidence)`.
- **Non-finite protection (`BUG-01`)**: `clampUnit` and `clampCoverage` convert `NaN`/`Infinity`/`undefined` to safe fallbacks so malformed values never produce `riskScore = NaN`.
- **Anti-inflation (`BUG-02`)**: Repeated hits on the same `checkKey` decay geometrically (`0.35^seen`), and tier ceilings prevent low-severity repeats from escalating into `HIGH`/`CRITICAL`: `LOW`-only caps at `24`, `MEDIUM`-only at `54`, `HIGH`-only at `79` (unless incomplete/inconclusive).
- **Safety floors**:
  - `CONFIRMED CRITICAL DETERMINISTIC` finding -> `riskScore >= 85` (`CRITICAL`), overriding everything else.
  - Any `UNCERTAIN` finding or `NEEDS_REVIEW` outcome -> floor `35` (`MODERATE`+).
  - `INCONCLUSIVE`, provider failure, invalid evidence, or incomplete coverage -> floor `55` (`HIGH`+).
  - Tier mapping: `< 25 LOW`, `25–54 MODERATE`, `55–79 HIGH`, `>= 80 CRITICAL`.

### 1.3 Evidence Matching (`src/domain/transcript.ts` & `src/services/audits.service.ts`)
- **Offset-preserving normalization**: `normalizeCallPayload` builds indexed turns (`index`, `speaker`, `text`, `startMs`, `endMs`), rejecting empty transcripts (`turns.length === 0`).
- **Offset-preserving PII redaction**: `redactForProvider` replaces SSNs, cards, emails, and phones with equal-length masks (`[*]` matching regex length or same-length char replacements) before calling external semantic evaluators, so UTF-16 character offsets returned by the semantic layer map cleanly back to the canonical transcript.
- **Exact span binding**: `makeEvidence` slices `turn.text.slice(startOffset, endOffset)`, verifies bounds (`startOffset >= 0`, `endOffset > startOffset`, `endOffset <= turn.text.length`), computes SHA-256 `contentHash`, and marks `valid: true`.
- **Semantic quotation verification**: `resolveSemanticEvidence` rejects whitespace-only quotes (`quote.trim().length === 0`) and resolves exact (or PII-redacted-mask-tolerant) occurrences back to `(turnIndex, startOffset, endOffset)`. Unresolvable quotes invalidate evidence so a semantic claim without transcript grounding can never silently `PASS` the audit.

### 1.4 Worker Concurrency, Fenced Leases & Failure Recovery (`src/services/outbox.service.ts`, `src/worker.ts`)
- **Outbox Dispatch**: Claims up to `OUTBOX_BATCH_SIZE` (`20`) pending rows with PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED`, transitions them to `DISPATCHING`, enqueues idempotent BullMQ jobs (`jobId: audit-run-{id}-a{attempts}`), and marks `DISPATCHED`. Transient failures apply exponential backoff with jitter (`min(2^attempts * 1000, 60000)` ms); permanent errors (`PermanentOutboxError`) stop retrying.
- **Fenced Leases**: `processAuditRun` claims an `AuditRun` transactionally, generates a fresh per-attempt `lockToken`, and sets `lockedAt`. Finalization updates rows conditional on `lockToken` still matching—preventing a paused stale worker from overwriting a newer attempt's state.
- **DLQ & Stale Recovery**: Exhausted BullMQ attempts (`worker.on('failed')`) enqueue structured metadata onto `audit:dlq`. Periodically, `reconcileOutboxAndRuns` resets stuck `DISPATCHING` outbox rows (`>60s`), recovers stale `RUNNING` audit runs (`lockedAt` or orphaned unlocked rows past `AUDIT_STALE_RUNNING_MS`, clearing `lockToken: null` and moving to `RETRY_WAIT`), and re-dispatches orphaned `QUEUED`/`RETRY_WAIT` runs. Provider crashes/timeouts yield `PARTIAL` + `INCONCLUSIVE` (unless already `FLAGGED` by a `CRITICAL` deterministic finding), never `PASSED`.

### 1.5 Benchmark Interpretation (`npm run benchmark:pipeline`)
- In-process domain throughput reached **9,506 audits/s (c=1)** and **13,193 audits/s (c=10)**; authenticated HTTP `POST /policies/simulate` reached **310 req/s (c=10)** and **444 req/s (c=25)** with `0` errors.
- **Why this does NOT prove 100k/day end-to-end SLA by itself**: `benchmark:pipeline` skips PostgreSQL disk commits (`calls`, `audit_events`, `findings`, `evidence`), Redis/BullMQ roundtrips, and real LLM HTTP calls (`300–1,500 ms`). At 100,000 calls/day (`~1.16 avg`, `~15 peak calls/s`), Express JSON parsing + deterministic rules are negligible (~0.1–1 ms), whereas PostgreSQL write throughput and external semantic LLM latency/rate limits dominate end-to-end latency.

### 1.6 Trade-Offs, Limitations & Honest Infrastructure Scope
- **Static user store (`AUTH_USERS_JSON`)**: Avoided premature schema migration on user tables; tradeoff is static config reloads require container/process restart and lacks DB audit log of user creation or Redis `jti` logout revocation.
- **Single-database modular monolith**: Strong transactional invariants without distributed consensus, but vertical DB I/O limits scaling past single-digit millions of rows/day without partitioning `calls`/`audit_events`.
- **Unexecuted live DB/Redis verification**: Postgres (`5432`), Redis (`6379`), and Docker were not available on the Windows verification host, so live migration execution, trigger runtime errors, BullMQ retry/DLQ timing under Redis restart, and all 5 `tests/integration/` suites remain unexecuted after Phase 8/8.1 edits. Always state this distinction explicitly rather than extrapolating.

---

## 2. 20 Likely Technical Interview Questions & Crisp Answers

1. **Why use PostgreSQL as the source of truth with an outbox instead of enqueueing directly to BullMQ from Express?**
   If Redis fails or Express crashes between inserting into Postgres and calling `queue.add()`, an accepted call (`201`) would never be audited. Committing `Call` + `AuditRun` + `OutboxEvent` in one ACID transaction ensures either both exist or neither does.
2. **How do you prevent duplicate webhook ingestion while catching conflicting payload reuse?**
   `POST /api/v1/calls` requires an `Idempotency-Key` and stores a canonical SHA-256 hash of the normalized payload (`src/lib/crypto.ts`). Same key + same hash returns `200` with `idempotentReplay: true`; same key + different hash throws `409 IDEMPOTENCY_CONFLICT`.
3. **Why separate `executionStatus` (`COMPLETED`, `PARTIAL`, `FAILED`) from `verdict` (`PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`)?**
   Execution tracks whether infrastructure/providers succeeded; compliance tracks customer/policy safety. A semantic API timeout is `PARTIAL` execution + `INCONCLUSIVE` verdict—never `PASSED`.
4. **Can a semantic LLM finding override or suppress a critical deterministic violation?**
   No. `aggregateVerdict` (`src/domain/verdict.ts`) gives highest precedence to `CONFIRMED` `CRITICAL` deterministic findings (`FLAGGED` + `CRITICAL` risk `>= 85`), even if the semantic model marks all checks `PASS` or fails altogether.
5. **How did you fix confidence `NaN` bugs and low-severity score inflation in risk scoring?**
   Added `clampUnit`/`clampCoverage` guards against non-finite inputs, geometric decay (`0.35^seen`) for repeated findings per check, and severity tier ceilings (`LOW <= 24`, `MEDIUM <= 54`, `HIGH <= 79`) in `src/domain/risk.ts`.
6. **How do you protect deterministic regex rules from ReDoS attacks?**
   Policy draft validation (`validatePolicyCandidate` and creation schema) checks every `forbidden_pattern` regex through `safe-regex2` before storing or running it, rejecting catastrophic backtracking patterns with `400 VALIDATION_ERROR`.
7. **How does PII redaction avoid corrupting UTF-16 transcript character offsets?**
   `redactForProvider` uses equal-length character substitutions so string indices in redacted turns stay aligned 1:1 with the authoritative `calls.transcript` when mapping semantic quotes back via `makeEvidence`.
8. **How do you prevent prompt injection inside voice transcripts from tricking the semantic evaluator?**
   `HttpSemanticEvaluator` frames transcript turns explicitly as untrusted data inside system instructions, validates structured JSON responses against check keys (`validateSemanticOutput`), requires exact transcript evidence quotes, and leaves critical deterministic checks immune to LLM output.
9. **What happens if a worker hangs mid-audit and wakes up after another worker already reclaimed the job?**
   Claiming acquires a unique per-attempt `lockToken`. Every completion/failure update matches `lockToken`, and `reconcileOutboxAndRuns` resets stale `RUNNING` runs past `AUDIT_STALE_RUNNING_MS` (`lockToken: null`, `RETRY_WAIT`), fencing out zombie workers.
10. **How does BullMQ dead-letter handling work on permanent or exhausted failures?**
    In `src/worker.ts`, when `worker.on('failed')` observes `job.attemptsMade >= maxAttempts`, it enqueues job metadata (`auditRunId`, failed reason, attempt count) onto `audit:dlq` (`createDeadLetterQueue`). Permanent outbox dispatch errors also stop retrying via `PermanentOutboxError`.
11. **How is immutability enforced for published policies and terminal audits—only in TypeScript, or in the database too?**
    Both. Application services validate state transitions (`src/domain/stateMachine.ts`), and PostgreSQL triggers reject updates/deletes on `PUBLISHED` policies, terminal `audit_runs`, `findings`, `evidence`, `audit_events`, and `review_decisions`.
12. **Why create separate `AuditRun` rows on replay instead of re-running in place?**
    Compliance audits are legal evidence records. Replaying creates a new `AuditRun` linked by `replayOfRunId`, preserving historical outputs, timestamps, and policy hashes untouched.
13. **How do concurrent human reviewers avoid conflicting supersessions on the same review decision?**
    `review_decisions` has a partial unique index `WHERE supersedes_decision_id IS NOT NULL`, so concurrent requests referencing the same `supersedesDecisionId` yield one `201` winner and `409 REVIEW_SUPERSESSION_CONFLICT` for losers.
14. **How does policy simulation ensure it never mutates production data and matches production verdicts?**
    `simulatePolicyEvaluation` runs strictly in memory (verified in `tests/unit/policySimulation.test.ts`), shares `validateSemanticOutput`, `aggregateVerdict`, `computeAuditRisk`, `assertPolicyIntegrity`, `parseStoredTranscript`, and `PROVIDER_TIMEOUT_MS` with `processAuditRun`, and writes zero DB rows.
15. **How did you design authentication and password storage without adding heavy external dependencies?**
    Built natively on Node `crypto`: `scryptSync` with 16-byte random salts + `timingSafeEqual` for passwords (with dummy hash checks on unknown users), HMAC-SHA256 `v1` signed tokens with Zod claim validation, and `AUTH_TOKEN_SECRET` mandatory in `NODE_ENV=production`.
16. **How is RBAC enforced if someone bypasses the React dashboard and calls the API directly?**
    Every router except `/health/live`, `/health/ready`, and `/auth/login` uses Express `authenticateRequest` + `requireRole(...)` + `assertTenantAccess(...)`. Even `calls.source` mismatch or `callId` cross-tenant simulation returns `403 FORBIDDEN`.
17. **What broke during the frontend production build on Windows, and why didn't you disable security controls?**
    Windows Application Control blocked Rollup's native `.node` addon (`ERR_DLOPEN_FAILED`). Instead of weakening OS policy, we aliased `"rollup": "npm:@rollup/wasm-node@4.70.0"` with `"overrides": { "rollup": "$rollup" }` in `frontend/package.json`, keeping builds deterministic and passing (`tsc --noEmit && vite build`).
18. **Why do you claim 9,506–13,193 req/s locally yet say 100,000 calls/day is still LLM-latency bound?**
    `9,506/s` measures CPU-only deterministic rules + mock evaluator (`benchmarkPipeline.ts`). In production, each call takes PostgreSQL transactions (~5–20 ms) plus an external LLM call (~300–1,500 ms). Meeting `~15 peak calls/s` requires bounded async worker concurrency (`15 calls/s * 1s latency = ~15–20 concurrent LLM slots`) and rate-limit isolation, not more Node CPU cores.
19. **Which parts of the codebase remain unverified on this machine, and how do you avoid overclaiming them?**
    PostgreSQL, Redis, and Docker were absent locally (`5432`/`6379` closed), so `prisma migrate deploy` and all 5 `tests/integration/` suites remain unexecuted after Phase 8/8.1 edits. I explicitly separate our 61 passing unit/contract/security tests from those unexecuted integration tests.
20. **If given one more sprint to harden VoxGuard for production at 10x scale (1M calls/day), what would you build first?**
    (1) Per-provider LLM semaphore + circuit breaker + fallback behavior; (2) DB `users` table + Redis `jti` token revocation + Express/gateway rate limiting on `/auth/login` and `/calls`; (3) Partitioned `calls`/`audit_events` tables and a dedicated outbox-dispatcher leader process separate from workers.
