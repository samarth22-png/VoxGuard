# Phase 8.1 — Security Hardening & Integration Validation Report

**Project:** VoxGuard — AI Voice Agent Safety & Invariant Verification Platform  
**Scope:** Authentication, server-side RBAC, tenant scoping, log hygiene, API security tests, DB/Redis integration validation status, and frontend production build resolution.

---

## 1. Security Issues Identified Before Hardening

Prior to Phase 8.1, VoxGuard enforced structural validation (`zod`, `safe-regex2`), evidence integrity checks, and immutable policy governance, but lacked transport authentication and authorization controls:

1. **Unauthenticated Endpoints:** All routes under `/api/v1/calls`, `/api/v1/audits`, `/api/v1/policies`, `/api/v1/reviews`, and `/api/v1/health` accepted anonymous requests.
2. **No Server-Side RBAC:** Any caller could create draft policies, publish immutable policy versions, access organization-wide risk/compliance analytics, ingest calls, submit review decisions, or replay audits.
3. **No Cross-Tenant Scoping:** Principals had no `tenantId` claim binding access to `calls.source`.
4. **Incomplete Secret Redaction Paths:** Pino redacted authorization headers and API keys, but did not explicitly redact `req.headers['x-api-key']`, `password`, `passwordHash`, `token`, or `secret`.
5. **Docker Health Probe Coupling:** `docker-compose.yml` probed `/api/v1/health`, which once authenticated would return `401` to unauthenticated container liveness/readiness probes.
6. **Frontend Production Build Blocked on Windows Application Control:** `vite build` failed with `ERR_DLOPEN_FAILED` loading the native `rollup.win32-x64-msvc.node` addon.

---

## 2. Authentication & Secret Management Architecture

Implemented in [`src/lib/auth.ts`](src/lib/auth.ts), [`src/api/middleware/auth.ts`](src/api/middleware/auth.ts), [`src/api/routes/auth.ts`](src/api/routes/auth.ts), [`src/config/env.ts`](src/config/env.ts), and [`src/lib/logger.ts`](src/lib/logger.ts):

### 2.1 Credential Verification (`scrypt`)
- Passwords in `AUTH_USERS_JSON` are stored exclusively as salted `scrypt` hashes (`scrypt:<16-byte-hex-salt>:<64-byte-hex-derived-key>`), never plaintext.
- `verifyPassword()` validates hash format and compares derived keys using `crypto.timingSafeEqual`.
- `authenticateUserCredentials()` executes a constant-work `scrypt` comparison against a random dummy hash when the username is unknown, reducing username-enumeration timing differences.
- No production credentials are hardcoded in `src/`.

### 2.2 Stateless Signed Tokens (HMAC-SHA256)
- `POST /api/v1/auth/login` verifies credentials and returns a compact signed Bearer token (`v1.<base64url-payload>.<base64url-hmac-sha256>`) with claims `{ sub, role, tenantId?, iat, exp }`.
- `verifyAuthToken()` validates token structure, checks signature via `crypto.timingSafeEqual`, parses payload claims via strict `zod` schema, and enforces expiration (`TOKEN_EXPIRED`, HTTP `401`).
- `AUTH_TOKEN_TTL_SECONDS` defaults to `3600` seconds.

### 2.3 Secret Handling & Log Redaction
- `AUTH_TOKEN_SECRET` must be at least 32 characters (`getEnv()` throws at startup if `NODE_ENV=production` and `AUTH_TOKEN_SECRET` is omitted). Non-production unit runs fall back to a process-local `crypto.randomBytes(32)` ephemeral key.
- Local development and test user configs live in environment configuration (`.env.example`, `.env.test`, `docker-compose.yml`).
- [`src/lib/logger.ts`](src/lib/logger.ts) redacts `req.headers.authorization`, `req.headers.cookie`, `req.headers['x-api-key']`, `password`, `*.password`, `passwordHash`, `*.passwordHash`, `token`, `*.token`, `secret`, `*.secret`, `apiKey`, `*.apiKey`, `providerApiKey`, and `*.providerApiKey`.

---

## 3. Server-Side RBAC & Tenant Isolation Matrix

Authentication (`authenticateRequest`) and authorization (`requireRole(...)`, `assertTenantAccess(...)`) are enforced on every Express router before business logic or database queries run:

| Endpoint | Public | `VIEWER` | `ANALYST` | `ADMIN` | Tenant Scoping (`tenantId` -> `calls.source`) |
| --- | :---: | :---: | :---: | :---: | --- |
| `GET /api/v1/health/live` | Allow | Allow | Allow | Allow | N/A |
| `GET /api/v1/health/ready` | Allow | Allow | Allow | Allow | N/A |
| `POST /api/v1/auth/login` | Allow | Allow | Allow | Allow | Claims issued from configured user record |
| `GET /api/v1/auth/me` | `401` | Allow | Allow | Allow | Returns caller principal |
| `GET /api/v1/auth/users` | `401` | `403` | `403` | Allow | Omits `passwordHash` |
| `GET /api/v1/health` | `401` | Allow | Allow | Allow | N/A |
| `GET /api/v1/calls`, `GET /api/v1/calls/:id` | `401` | Allow | Allow | Allow | List filtered; detail `403` on mismatch |
| `POST /api/v1/calls` | `401` | `403` | Allow | Allow | Defaults `source` or `403` on mismatch |
| `GET /api/v1/audits`, `/metrics`, `/:id`, `/:id/findings` | `401` | Allow | Allow | Allow | List/metrics filtered; detail/findings `403` on mismatch |
| `GET /api/v1/audits/analytics` | `401` | `403` | `403` | Allow | Admin-only |
| `POST /api/v1/audits/:id/replay` | `401` | `403` | Allow | Allow | `403` if audit belongs to another tenant |
| `GET /api/v1/policies`, `GET /api/v1/policies/:id` | `401` | Allow | Allow | Allow | Shared global policies |
| `POST /api/v1/policies/validate`, `POST /api/v1/policies/simulate` | `401` | `403` | Allow | Allow | `callId` simulation `403` on cross-tenant call |
| `POST /api/v1/policies`, `POST /api/v1/policies/:id/publish` | `401` | `403` | `403` | Allow | Admin-only |
| `GET /api/v1/reviews` | `401` | Allow | Allow | Allow | Queue filtered by `calls.source` |
| `POST /api/v1/reviews/:id/decisions` | `401` | `403` | Allow | Allow | `403` if audit belongs to another tenant |

**Security guarantee:** Even if a client modifies frontend JavaScript or replays HTTP requests directly with `curl`, `requireRole` and `assertTenantAccess` reject unauthorized actions with HTTP `401`/`403` on the server.

---

## 4. Frontend Authentication, RBAC UX, and Production Build

### 4.1 Auth Flow & Role-Gated UI
- [`frontend/src/components/LoginScreen.tsx`](frontend/src/components/LoginScreen.tsx): Added sign-in UI calling `POST /api/v1/auth/login` with zero prefilled or hardcoded credentials.
- [`frontend/src/api/client.ts`](frontend/src/api/client.ts) & [`frontend/src/api/endpoints.ts`](frontend/src/api/endpoints.ts): Stores session token in `sessionStorage`, sends `Authorization: Bearer <token>` on API and `/health` requests, and invokes an unauthorized callback on HTTP `401` to clear expired/rejected sessions.
- [`frontend/src/App.tsx`](frontend/src/App.tsx) & [`frontend/src/components/LayoutShell.tsx`](frontend/src/components/LayoutShell.tsx): Validates active session tokens via `GET /api/v1/auth/me` on mount, displays signed-in username/role/tenant badge and Sign Out action, restricts the `Analytics` view to `ADMIN`, hides mutation controls (`Ingest Call`, `Replay Audit`, `Submit Review Decision`) for `VIEWER`, and limits policy draft creation/publishing to `ADMIN` while preserving dry-run simulation for `ANALYST`.
- [`frontend/src/pages/OverviewPage.tsx`](frontend/src/pages/OverviewPage.tsx): Avoids issuing `GET /api/v1/audits/analytics` requests when signed in as `ANALYST` or `VIEWER`.

### 4.2 Rollup Native Binary Investigation & Production Build Resolution
- **Root Cause:** Running `vite build` under Windows Application Control failed with `ERR_DLOPEN_FAILED` when Node loaded `frontend/node_modules/@rollup/rollup-win32-x64-msvc/rollup.win32-x64-msvc.node`, while `esbuild` executed normally.
- **Resolution (no OS security controls modified or weakened):** Configured [`frontend/package.json`](frontend/package.json) with `"rollup": "npm:@rollup/wasm-node@4.70.0"` and `"overrides": { "rollup": "$rollup" }`, and updated `frontend/node_modules` / `package-lock.json` so Vite resolves `rollup` cleanly to the official WebAssembly package `@rollup/wasm-node@4.70.0`.
- **Verification:** `tsc --noEmit && vite build` transformed `2070` modules and exited with code `0` in `12.81s`, emitting `frontend/dist/index.html`, `frontend/dist/assets/index-NFlKv2aD.css`, and `frontend/dist/assets/index-CNfJLJR7.js`.

---

## 5. Files Created or Modified in Phase 8.1

- **Auth & Security Core:** [`src/lib/auth.ts`](src/lib/auth.ts), [`src/api/middleware/auth.ts`](src/api/middleware/auth.ts), [`src/api/routes/auth.ts`](src/api/routes/auth.ts), [`src/api/app.ts`](src/api/app.ts), [`src/config/env.ts`](src/config/env.ts), [`src/lib/errors.ts`](src/lib/errors.ts), [`src/lib/logger.ts`](src/lib/logger.ts)
- **Route & Service Enforcement:** [`src/api/routes/health.ts`](src/api/routes/health.ts), [`src/api/routes/calls.ts`](src/api/routes/calls.ts), [`src/api/routes/audits.ts`](src/api/routes/audits.ts), [`src/api/routes/policies.ts`](src/api/routes/policies.ts), [`src/api/routes/reviews.ts`](src/api/routes/reviews.ts), [`src/services/calls.service.ts`](src/services/calls.service.ts), [`src/services/audits.service.ts`](src/services/audits.service.ts), [`src/services/policies.service.ts`](src/services/policies.service.ts), [`src/services/reviews.service.ts`](src/services/reviews.service.ts)
- **Env, Containers & CLI Scripts:** [`.env.example`](.env.example), [`.env.test`](.env.test), [`docker-compose.yml`](docker-compose.yml), [`src/scripts/demo.ts`](src/scripts/demo.ts), [`src/scripts/benchmark.ts`](src/scripts/benchmark.ts), [`src/scripts/benchmarkPipeline.ts`](src/scripts/benchmarkPipeline.ts)
- **Frontend Auth, RBAC UX & Build Fix:** [`frontend/package.json`](frontend/package.json), [`frontend/package-lock.json`](frontend/package-lock.json), [`frontend/src/types/api.ts`](frontend/src/types/api.ts), [`frontend/src/api/client.ts`](frontend/src/api/client.ts), [`frontend/src/api/endpoints.ts`](frontend/src/api/endpoints.ts), [`frontend/src/components/LoginScreen.tsx`](frontend/src/components/LoginScreen.tsx), [`frontend/src/components/LayoutShell.tsx`](frontend/src/components/LayoutShell.tsx), [`frontend/src/App.tsx`](frontend/src/App.tsx), [`frontend/src/pages/OverviewPage.tsx`](frontend/src/pages/OverviewPage.tsx), [`frontend/src/pages/CallsPage.tsx`](frontend/src/pages/CallsPage.tsx), [`frontend/src/pages/AuditsPage.tsx`](frontend/src/pages/AuditsPage.tsx), [`frontend/src/pages/AuditDetailPage.tsx`](frontend/src/pages/AuditDetailPage.tsx), [`frontend/src/pages/ReviewsPage.tsx`](frontend/src/pages/ReviewsPage.tsx), [`frontend/src/pages/PoliciesPage.tsx`](frontend/src/pages/PoliciesPage.tsx)
- **Tests:** [`tests/unit/security.test.ts`](tests/unit/security.test.ts), [`tests/unit/apiContract.test.ts`](tests/unit/apiContract.test.ts), [`tests/integration/api.test.ts`](tests/integration/api.test.ts)

---

## 6. Executed Checks & Exact Environment Limitations

### 6.1 Checks Executed and Observed Passing
| Check | Scope | Result |
| --- | --- | --- |
| `npm run typecheck` (backend) | `tsc --noEmit -p tsconfig.json` | Passed (exit code `0`) |
| `npm run build` (backend) | `rimraf dist && tsc -p tsconfig.build.json` | Passed (exit code `0`) |
| `node ./node_modules/jest/bin/jest.js --runInBand tests/unit --globalSetup=""` | All 10 unit suites (`security.test.ts`, `apiContract.test.ts`, `transcript.test.ts`, `policySimulation.test.ts`, `safety.test.ts`, `verdict.test.ts`, `policy.test.ts`, `analytics.test.ts`, `deterministic.test.ts`, `stateMachine.test.ts`) | **10 suites passed, 61 tests passed** |
| `npm run benchmark:pipeline` | In-process domain pipeline (`500` runs @ c=1: `9506.08/s`; c=10: `13193.2/s`) + authenticated Supertest `POST /api/v1/policies/simulate` (`200` runs @ c=10: `310.12/s`, `0` errors; c=25: `444.36/s`, `0` errors) | Passed (exit code `0`) |
| `npm run typecheck` (`frontend`) | `tsc --noEmit` | Passed (exit code `0`) |
| `npm run build` (`frontend`) | `tsc --noEmit && vite build` with `@rollup/wasm-node@4.70.0` | Passed (`2070` modules transformed, built in `12.81s`) |

### 6.2 Infrastructure Availability & Unexecuted Integration Tests
Local environment inspection confirmed the following infrastructure services were unavailable during this run:
- `docker`: not installed (`False`)
- `psql`: not installed (`False`)
- `redis-server`: not installed (`False`)
- TCP `127.0.0.1:5432` (PostgreSQL): `closed`
- TCP `127.0.0.1:6379` (Redis): `closed`

Consequently, database migrations and all PostgreSQL/Redis-backed integration suites remain **unexecuted** on this host:
- [`tests/integration/api.test.ts`](tests/integration/api.test.ts) (updated with `Bearer` auth helpers and `integration RBAC and tenant isolation` tests)
- [`tests/integration/audits.test.ts`](tests/integration/audits.test.ts)
- [`tests/integration/concurrency.test.ts`](tests/integration/concurrency.test.ts)
- [`tests/integration/outbox.test.ts`](tests/integration/outbox.test.ts)
- [`tests/integration/stateMachine.test.ts`](tests/integration/stateMachine.test.ts)

Once PostgreSQL and Redis are started (e.g., via `docker compose up -d postgres redis`), run:
```bash
npx prisma migrate deploy
npm test
```

### 6.3 Known Design Boundaries (Honest Scope)
1. **Static User Store (`AUTH_USERS_JSON`):** User accounts and scrypt hashes are loaded from environment configuration rather than a database `users` table with self-service rotation or revocation lists.
2. **Stateless Token Revocation:** HMAC tokens remain valid until `exp` (1h default) unless `AUTH_TOKEN_SECRET` is rotated; adding a `jti` revocation check in Redis is the natural next step for immediate logout revocation.
3. **Rate Limiting & TLS Termination:** Login brute-force rate limiting and HTTPS termination are expected at the reverse proxy/API gateway in production.
