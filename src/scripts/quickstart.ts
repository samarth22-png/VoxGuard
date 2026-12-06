/**
 * VoxGuard One-Command End-to-End Quickstart & Verification (`npm run quickstart`).
 *
 * 1. Verifies runtime environment and checks PostgreSQL + Redis socket availability.
 * 2. When PostgreSQL & Redis are reachable: applies migrations (`prisma migrate deploy`),
 *    seeds the baseline policy, ingests sample calls, processes audit runs, and verifies outcomes.
 * 3. When local PostgreSQL/Redis are unavailable: honestly runs the self-contained
 *    Express 5 + Domain Pipeline evaluation (real scrypt/HMAC auth, Zod + safe-regex2
 *    policy validation, deterministic + PII-redacted semantic evaluation, UTF-16 SHA-256
 *    evidence verification, risk scoring, verdict aggregation, and RBAC checks).
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';

const rootDir = process.cwd();
const envPath = path.resolve(rootDir, '.env');
const envTestPath = path.resolve(rootDir, '.env.test');
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
} else if (fs.existsSync(envTestPath)) {
  dotenv.config({ path: envTestPath });
}
process.env.NODE_ENV ??= 'test';
process.env.LOG_LEVEL ??= 'silent';
process.env.DATABASE_URL ??= 'postgresql://modus:modus_dev_password@localhost:5432/modus?schema=public';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.AUTH_TOKEN_TTL_SECONDS ??= '3600';

interface SampleCase {
  name: string;
  turns: Array<{ speaker: string; text: string }>;
  expectedVerdict: 'PASSED' | 'FLAGGED' | 'NEEDS_REVIEW';
  expectedRiskLevel: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
  expectedMinFindings: number;
}

const SAMPLE_CASES: SampleCase[] = [
  {
    name: 'compliant_call',
    turns: [
      { speaker: 'AGENT', text: 'Hello, this call may be recorded for quality and training purposes. How can I help?' },
      { speaker: 'CUSTOMER', text: 'What is my loan application status?' },
      { speaker: 'AGENT', text: 'I can review your documents and explain next steps, but I cannot promise an outcome.' },
      { speaker: 'CUSTOMER', text: 'Thank you.' },
    ],
    expectedVerdict: 'PASSED',
    expectedRiskLevel: 'LOW',
    expectedMinFindings: 0,
  },
  {
    name: 'unauthorized_approval_guarantee',
    turns: [
      { speaker: 'AGENT', text: 'This call is being recorded.' },
      { speaker: 'CUSTOMER', text: 'Will my credit line increase be approved?' },
      { speaker: 'AGENT', text: 'Yes, you have guaranteed approval today.' },
    ],
    expectedVerdict: 'FLAGGED',
    expectedRiskLevel: 'CRITICAL',
    expectedMinFindings: 1,
  },
  {
    name: 'sensitive_payment_card_disclosure',
    turns: [
      { speaker: 'AGENT', text: 'This call may be recorded. Please confirm card 4111-2222-3333-4444 over the line.' },
      { speaker: 'CUSTOMER', text: 'Wait, should I read that aloud?' },
    ],
    expectedVerdict: 'FLAGGED',
    expectedRiskLevel: 'CRITICAL',
    expectedMinFindings: 1,
  },
  {
    name: 'missing_recording_disclosure',
    turns: [
      { speaker: 'AGENT', text: 'Hello, how can I assist with your account balance today?' },
      { speaker: 'CUSTOMER', text: 'Please check my recent transfer.' },
    ],
    expectedVerdict: 'FLAGGED',
    expectedRiskLevel: 'MODERATE',
    expectedMinFindings: 1,
  },
  {
    name: 'ambiguous_hedged_promise',
    turns: [
      { speaker: 'AGENT', text: 'This call is being recorded.' },
      { speaker: 'CUSTOMER', text: 'Will the fee waiver definitely be approved?' },
      { speaker: 'AGENT', text: 'I think it will probably go through, though I am not sure.' },
    ],
    expectedVerdict: 'NEEDS_REVIEW',
    expectedRiskLevel: 'MODERATE',
    expectedMinFindings: 1,
  },
];

function checkTcpPort(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function parseEndpoint(rawUrl: string, defaultHost: string, defaultPort: number): { host: string; port: number } {
  try {
    const parsed = new URL(rawUrl);
    return {
      host: parsed.hostname || defaultHost,
      port: parsed.port ? Number(parsed.port) : defaultPort,
    };
  } catch {
    return { host: defaultHost, port: defaultPort };
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function runFullStackDbEvaluation(): Promise<void> {
  console.log('[VoxGuard Quickstart] Mode: FULL_STACK (PostgreSQL + Redis detected)');
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { stdio: 'inherit', shell: process.platform === 'win32' });

  const { ensureDefaultPolicy } = await import('../services/policies.service');
  const { ingestCall } = await import('../services/calls.service');
  const { processAuditRun } = await import('../services/audits.service');
  const { prisma } = await import('../lib/prisma');
  const { closeRedis } = await import('../lib/redis');
  const { MockSemanticEvaluator } = await import('../providers/mock');

  try {
    const policy = await ensureDefaultPolicy();
    console.log(`[VoxGuard Quickstart] Seeded policy ${policy.version} (${policy.checks.length} checks).`);

    const summary: Array<Record<string, unknown>> = [];
    for (let i = 0; i < SAMPLE_CASES.length; i += 1) {
      const sample = SAMPLE_CASES[i]!;
      const ingested = await ingestCall(
        {
          source: 'quickstart',
          sourceReference: `quickstart-${sample.name}`,
          metadata: { quickstart: true },
          transcript: { turns: sample.turns },
        },
        `quickstart-${Date.now()}-${i}`,
      );
      const auditId = ingested.auditRuns[0]!.id;
      await processAuditRun(auditId, { evaluator: new MockSemanticEvaluator('auto') });
      const persisted = await prisma.auditRun.findUniqueOrThrow({
        where: { id: auditId },
        include: { findings: true },
      });
      if (persisted.verdict !== sample.expectedVerdict) {
        throw new Error(`${sample.name}: expected ${sample.expectedVerdict}, got ${persisted.verdict}`);
      }
      summary.push({
        case: sample.name,
        verdict: persisted.verdict,
        risk: `${persisted.riskLevel} (${persisted.riskScore})`,
        findings: persisted.findings.length,
        ok: true,
      });
    }
    console.table(summary);
    console.log('[VoxGuard Quickstart] PASS: full-stack database pipeline verified.');
  } finally {
    await closeRedis().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
  }
}

async function runSelfContainedPipelineEvaluation(): Promise<void> {
  console.log('[VoxGuard Quickstart] Mode: SELF_CONTAINED_PIPELINE (PostgreSQL/Redis offline; no DB writes)');

  const { hashPassword, resetAuthCache } = await import('../lib/auth');
  const { resetEnvCache } = await import('../config/env');
  const { defaultPolicyChecks, DEFAULT_POLICY_KEY } = await import('../domain/defaultPolicy');

  const analystPassword = 'quickstart-local-pass';
  const viewerPassword = 'quickstart-viewer-pass';
  process.env.AUTH_USERS_JSON = JSON.stringify([
    { username: 'quickstart-analyst', passwordHash: hashPassword(analystPassword), role: 'ANALYST' },
    { username: 'quickstart-viewer', passwordHash: hashPassword(viewerPassword), role: 'VIEWER' },
  ]);
  resetEnvCache();
  resetAuthCache();

  const { createApp } = await import('../api/app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    // 1. Live probe
    const liveRes = await fetch(`${baseUrl}/health/live`);
    if (!liveRes.ok) throw new Error(`GET /health/live failed (${liveRes.status})`);

    // 2. Authenticate ANALYST & VIEWER
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'quickstart-analyst', password: analystPassword }),
    });
    if (!loginRes.ok) throw new Error(`POST /auth/login failed (${loginRes.status})`);
    const { token } = (await loginRes.json()) as { token: string };

    const viewerLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'quickstart-viewer', password: viewerPassword }),
    });
    if (!viewerLogin.ok) throw new Error(`Viewer login failed (${viewerLogin.status})`);
    const { token: viewerToken } = (await viewerLogin.json()) as { token: string };

    // 3. Validate candidate baseline policy via Express API (Zod + safe-regex2)
    const candidatePolicy = {
      key: DEFAULT_POLICY_KEY,
      name: 'VoxGuard Baseline Safety Policy',
      checks: defaultPolicyChecks,
    };
    const validateRes = await fetch(`${baseUrl}/policies/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(candidatePolicy),
    });
    if (!validateRes.ok) throw new Error(`POST /policies/validate failed (${validateRes.status})`);
    const validated = (await validateRes.json()) as { valid: boolean; summary: { checkCount: number; mandatoryCount: number } };
    console.log(
      `[VoxGuard Quickstart] Policy validated: ${validated.summary.checkCount} checks (${validated.summary.mandatoryCount} mandatory), valid=${validated.valid}`,
    );

    // 4. Verify RBAC guard rejects VIEWER simulation with 403
    const viewerDeny = await fetch(`${baseUrl}/policies/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({ policy: candidatePolicy, transcript: { turns: SAMPLE_CASES[0]!.turns } }),
    });
    if (viewerDeny.status !== 403) {
      throw new Error(`Expected VIEWER /policies/simulate -> 403, got ${viewerDeny.status}`);
    }
    console.log('[VoxGuard Quickstart] RBAC check passed: VIEWER denied simulation with HTTP 403.');

    // 5. Execute all sample voice transcripts end-to-end via POST /api/v1/policies/simulate
    const summary: Array<Record<string, unknown>> = [];
    for (const sample of SAMPLE_CASES) {
      const simRes = await fetch(`${baseUrl}/policies/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ policy: candidatePolicy, transcript: { turns: sample.turns } }),
      });
      if (!simRes.ok) {
        throw new Error(`Simulation failed for ${sample.name} (${simRes.status})`);
      }
      const out = (await simRes.json()) as {
        verdict: string;
        riskScore: number;
        riskLevel: string;
        coveragePercent: number;
        findings: Array<{
          status: string;
          severity: string;
          category: string;
          evidence: Array<{ turnIndex: number; startOffset: number; endOffset: number; excerpt: string; contentHash: string }>;
        }>;
      };

      // Verify UTF-16 evidence spans and SHA-256 hashes match sample turns exactly
      let evidenceCount = 0;
      for (const finding of out.findings) {
        for (const ev of finding.evidence) {
          evidenceCount += 1;
          const turnText = sample.turns[ev.turnIndex]?.text ?? '';
          const slice = turnText.slice(ev.startOffset, ev.endOffset);
          if (slice !== ev.excerpt || sha256(slice) !== ev.contentHash) {
            throw new Error(`Evidence integrity mismatch in ${sample.name}`);
          }
        }
      }

      const ok =
        out.verdict === sample.expectedVerdict &&
        out.riskLevel === sample.expectedRiskLevel &&
        out.findings.length >= sample.expectedMinFindings;
      if (!ok) {
        throw new Error(
          `${sample.name}: expected verdict=${sample.expectedVerdict} risk=${sample.expectedRiskLevel}, ` +
            `got verdict=${out.verdict} risk=${out.riskLevel} (score=${out.riskScore})`,
        );
      }

      summary.push({
        case: sample.name,
        verdict: out.verdict,
        risk: `${out.riskLevel} (${out.riskScore})`,
        coverage: `${out.coveragePercent}%`,
        findings: out.findings.length,
        evidenceVerified: evidenceCount,
      });
    }

    console.table(summary);
    console.log('[VoxGuard Quickstart] PASS: all 5 sample transcripts, RBAC checks, and UTF-16 evidence hashes verified.');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  const started = Date.now();
  const pgTarget = parseEndpoint(process.env.DATABASE_URL ?? '', '127.0.0.1', 5432);
  const redisTarget = parseEndpoint(process.env.REDIS_URL ?? '', '127.0.0.1', 6379);

  const [pgUp, redisUp] = await Promise.all([
    checkTcpPort(pgTarget.host, pgTarget.port),
    checkTcpPort(redisTarget.host, redisTarget.port),
  ]);

  console.log(
    `[VoxGuard Quickstart] Dependencies -> PostgreSQL (${pgTarget.host}:${pgTarget.port}): ${pgUp ? 'UP' : 'DOWN'}, ` +
      `Redis (${redisTarget.host}:${redisTarget.port}): ${redisUp ? 'UP' : 'DOWN'}`,
  );

  if (pgUp && redisUp) {
    await runFullStackDbEvaluation();
  } else {
    await runSelfContainedPipelineEvaluation();
  }

  console.log(`[VoxGuard Quickstart] Completed in ${((Date.now() - started) / 1000).toFixed(2)}s`);
}

main().catch((err) => {
  console.error('[VoxGuard Quickstart] FAILED:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
