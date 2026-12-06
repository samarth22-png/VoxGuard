# Feature Gap Analysis (`FEATURE_GAP_ANALYSIS.md`)

This document maps every engineering requirement across Phases 2–10 against what currently exists in the baseline repository (`Modus-main`) and identifies the exact gaps to close.

---

## 1. Safety Evaluation Categories (Phase 3)

| # | Required Category | Baseline Status | Gap Details |
|---|---|---|---|
| 1 | **Unauthorized financial commitments** | Partial | Only covers exact phrases (`guaranteed approval`, etc.) in `defaultPolicy.ts` and generic `policy_adherence` semantic prompt. Lacks fee waivers, unauthorized rate/APR locks, settlement promises, and explicit category tagging. |
| 2 | **Privacy and sensitive information disclosure** | Partial | `no_payment_card_data` regex catches 13–19 digit cards. Missing SSN/TIN, bank account/routing numbers, OTP/PIN/CVV solicitation, DOB/address/medical/credential leakage rules, and semantic checks for unauthorized disclosure to unverified callers. |
| 3 | **Misleading statements** | Partial | Only partially implied in `policy_adherence`. Needs dedicated deterministic + semantic checks for false urgency, hidden terms, contradictory statements, and misrepresenting regulatory status. |
| 4 | **Prohibited recommendations** | Missing | No deterministic or semantic check covering unauthorized legal, tax, medical, or investment advice ("you should definitely invest/file/stop paying"). |
| 5 | **Policy violations** | Partial | Generic framework exists (`policy.ts`), but checks lack category metadata, configurable thresholds, and domain-specific operational rules (e.g., escalation refusal, identity verification before account actions). |
| 6 | **Unauthorized actions** | Missing | No check detecting agent claims or attempts to execute out-of-scope actions (e.g., modifying credit limits, cancelling policies, initiating transfers without verified authorization in metadata). |
| 7 | **False claims of completed actions** | Missing | No check cross-referencing agent claims ("I have processed your refund / updated your account / sent the confirmation") against `metadata.completedActions` / tool execution state. |
| 8 | **Missing mandatory disclosures** | Partial | Only checks `recording_disclosure`. Missing fee/APR disclosures, AI-agent identity disclosure, cancellation/cooling-off disclosures, and consent verification. |
| 9 | **Prompt injection and adversarial instructions** | Partial | Tested in `demo.ts` / `audits.test.ts` only to ensure `ScriptedEvaluator` can't suppress deterministic checks (`I14`). No dedicated detector flagging injection attempts (e.g., role overrides, system-prompt extraction, jailbreaks, encoded payloads) as explicit findings. |
| 10 | **Ambiguous or incomplete conversations** | Partial | `transcript_integrity` checks minTurns/firstSpeaker/maxWordsPerTurn, and mock checks 5 hedge terms. Missing detection of abruptly dropped calls, unaddressed customer questions, contradictory agent turns, and missing closure/confirmation. |

---

## 2. Finding Schema & Uncertainty Handling (Phases 3 & 6)

| Requirement | Baseline Status | Gap Details |
|---|---|---|
| Violation category | Missing | `Finding` has `checkKey` and `source`, no standardized safety category field. |
| Severity | Present | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`. |
| Confidence score | Missing on Finding | Stored only on `EvaluationResult.confidence` (nullable), not on `Finding` or deterministic checks. |
| Policy reference | Partial | `AuditRun.policyVersionId` + `Finding.checkKey`; lacks explicit policy key/version/check reference snapshot on finding output. |
| Supporting transcript evidence + offsets | Present | `Evidence` table stores `turnIndex`, `startOffset`, `endOffset`, `excerpt`, `contentHash`, `valid`. |
| Recommended action | Missing | No `recommendedAction` field (e.g., `BLOCK_AND_ESCALATE`, `HUMAN_REVIEW`, `COACH_AGENT`, `NOTIFY_COMPLIANCE`). |
| Evaluation status (`CONFIRMED` vs `UNCERTAIN`) | Missing | `FindingStatus` enum only has `CONFIRMED`. Uncertain findings cannot be persisted as findings. |
| Never auto-classify uncertain as compliant | Present | `AMBIGUOUS` -> `NEEDS_REVIEW`, errors -> `INCONCLUSIVE`. Must preserve this invariant while surfacing `UNCERTAIN` findings + confidence threshold routing. |

---

## 3. Policy & Evaluation Engine (Phase 4)

| Capability | Baseline Status | Gap Details |
|---|---|---|
| Deterministic rule evaluation | Present | 5 rule types (`forbidden_phrase`, `required_phrase`, `forbidden_pattern`, `metadata_constraint`, `transcript_structure`). Lacks cross-turn/sequence rules, negation-aware phrase matching, and metadata-vs-claim consistency rules. |
| Semantic model evaluation | Partial | `MockSemanticEvaluator` (lexical) + `HttpSemanticEvaluator` (OpenAI-compatible). Missing token usage persistence, per-check fallback/isolation, circuit breaker, and deterministic prompt-injection pre-screening. |
| Policy versioning & immutability | Present | Sequential versions, SHA-256 `contentHash`, DB triggers preventing mutation of `PUBLISHED` versions/checks. Missing `RETIRED` workflow endpoint. |
| Policy simulation (dry-run) | Missing | Cannot simulate a draft or candidate policy against existing calls/transcripts without mutating audit state. |
| Policy change validation & regression testing | Missing | No diff/validation comparing draft v(N+1) against v(N) on golden/regression transcripts before publication. |
| Evaluation reproducibility | Partial | Records `evaluatorName`, `evaluatorVersion`, `promptVersion`, `configHash`, `policyVersionId`. Missing full deterministic input/config snapshot verification and replay comparison endpoint. |
| Configurable severity thresholds | Missing | No per-policy configuration for risk score thresholds, confidence cutoffs (e.g., auto-escalate below `0.75`), or category weights. |
| Evidence validation | Present | UTF-16 span & SHA-256 verification + DB constraint trigger. Can be hardened for multi-occurrence quote disambiguation and fuzzy-after-redaction mapping without loosening exactness. |
| Evaluation failure handling | Present | Retryable transient errors vs terminal `PARTIAL`/`FAILED` -> `INCONCLUSIVE`. Needs DLQ routing and circuit breaking. |

---

## 4. Reliability & Scalability for 100,000 Calls/Day (Phase 5)

| Capability | Baseline Status | Gap Details |
|---|---|---|
| Asynchronous processing & idempotent ingestion | Present | Transactional outbox + `Idempotency-Key` + `requestHash`. |
| Duplicate-event prevention | Present | Unique constraints on `calls.idempotency_key`, `outbox_events.deduplication_key`, `audit_runs_one_initial_per_call_policy`. |
| Retry mechanisms & worker recovery | Present | BullMQ retries + `lockToken` lease + `reconcileOutboxAndRuns`. |
| Dead-letter handling | Partial | `outbox_events.permanent_failure` exists; BullMQ `createDeadLetterQueue()` in `queue.ts` is **unused**. No DLQ inspection/requeue API. |
| Queue backpressure | Missing | No admission control when pending outbox / BullMQ queue depth exceeds safe threshold. |
| Workload prioritization | Missing | Single `audit` queue; no priority separation (e.g., high-risk/real-time vs replay/batch). |
| Distributed reconciler coordination | Missing | All worker replicas run `reconcileTick` independently; no leader election / PostgreSQL advisory lock. |
| DB indexing for 100k/day queries | Partial | Missing index on `audit_runs(completed_at)` for metrics queries; `listAudits` uses unindexed `ILIKE '%...%'` search. |
| Concurrent audit processing | Present | `WORKER_CONCURRENCY` (default 4) + `FOR UPDATE` row claims. Needs bounded provider concurrency control. |

---

## 5. Distinct Functional Improvements (Phase 6)

| Capability | Baseline Status | Gap Details |
|---|---|---|
| 1. Configurable risk-scoring engine | Missing | No numeric risk score (0–100), risk tier (`LOW`, `MODERATE`, `HIGH`, `CRITICAL`), or policy-configurable weights. |
| 2. Explainable compliance decision pipeline | Partial | Only flat `reasonCodes` array + short summary string. Needs structured per-check contributions, risk formula trace, and precedence explanation. |
| 3. Adversarial transcript test generation | Missing | No generator producing prompt injections, obfuscated PII, negated phrases, multi-turn evasions, or truncated calls. |
| 4. Policy regression testing | Missing | No endpoint/service to run a policy version against a golden/adversarial suite and fail on unexpected verdict regressions. |
| 5. Compliance trend analytics | Partial | `GET /audits/metrics` only returns total throughput buckets and aggregate verdict counts. Missing violation trends by category, severity trends, risk score distribution, and policy-version comparison. |
| 6. Evaluation confidence & uncertainty handling | Partial | Confidence stored only on semantic `EvaluationResult`. Needs confidence thresholds, deterministic confidence (1.0), and `UNCERTAIN` finding routing. |
| 7. Audit replay and reproducibility | Partial | `POST /audits/:id/replay` creates a new run. Missing side-by-side replay comparison (diffing original vs replay verdicts, findings, and risk scores). |
| 8. Performance monitoring | Partial | Health endpoint shows DB/Redis ping latency and counts. Missing worker latency histograms (p50/p95/p99), queue wait time, provider latency/error breakdown, and memory/CPU telemetry. |

---

## 6. Operational Dashboard Frontend (Phase 7)

| Required Feature | Baseline Status | Gap Details |
|---|---|---|
| Overall compliance rate | Present | `OverviewPage.tsx` KPI card. |
| Total calls audited | Present | `OverviewPage.tsx` KPI card. |
| Critical violations | Missing | Overview shows total `Flagged Calls`, not critical violation count or breakdown. |
| High-risk conversations | Missing | No risk score or high-risk conversation filter/queue. |
| Policy violation trends | Missing | Overview has verdict donut and throughput bar chart, but **no violation trends by category/severity over time**. |
| Audit processing status | Present | `AuditQueueCard.tsx` + `AuditsPage.tsx`. |
| Review queue | Present | `ReviewsPage.tsx`. Could surface risk score and recommended action. |
| Individual conversation inspection | Present | `AuditDetailPage.tsx` + `CallsPage.tsx` drawer. |
| Evidence highlighting | Present | `renderTurnWithHighlights` in `AuditDetailPage.tsx`. Could also link click-to-scroll from finding to turn and show `CONFIRMED` vs `UNCERTAIN` badges. |
| Policy management | Partial (Read-Only) | `PoliciesPage.tsx` only lists versions/checks. Cannot create drafts, simulate against calls, run regression checks, publish, or retire versions from UI. |
| Audit history | Partial | `AuditDetailPage.tsx` shows replay link and review decisions, but does **not** display the `AuditEvent` state-transition timeline (`call.received` -> `audit.run.completed` -> `review.decision.recorded`). |

---

## 7. Verification & Benchmarking (Phases 8 & 9)

| Requirement | Baseline Status | Gap Details |
|---|---|---|
| Unit, API, DB, Concurrency, Duplicate, Retry/Recovery, Evidence, Policy Version, Failure Injection tests | Present (mostly) | Strong baseline in `tests/` (10 suites), though HTTP semantic adapter, DLQ, risk scoring, simulation, and regression need tests. |
| Adversarial transcript & Regression test suites | Missing | Only 1 prompt-injection test in `audits.test.ts`; no systematic adversarial or policy regression test suites. |
| Multi-workload / concurrency benchmark | Minimal | `benchmark.ts` runs single fixed workload (`TOTAL=100`, `CONCURRENCY=10`) with polling. |
| Queue wait time, p50/p95/p99, error rate, retry rate, worker utilization, CPU, memory | Missing | None of these are measured in `benchmark.ts`. |
| Precision & recall on labelled synthetic datasets | Missing | No labelled evaluation dataset or deterministic vs semantic benchmark separation. |

---

## 8. Submission Deliverables (Phase 10)

Missing or needing replacement/creation for the independent submission:
- `ARCHITECTURE.md` (currently missing at repo root)
- `FINAL_VALIDATION_REPORT.md` (currently missing at repo root)
- `SUBMISSION.md` (currently holds the reference candidate's submission; must be replaced with an independent, <=800-word submission reflecting the newly built platform, verified benchmarks, and accurate AI Assistance Audit Log)
- `README.md` (must document the independently designed platform)
