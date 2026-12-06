/**
 * Reproducible in-process pipeline & Express API benchmark.
 * Measures actual deterministic + mock-semantic evaluation throughput,
 * simulation latency (p50/p95/p99), HTTP endpoint latency, and Node.js memory
 * across concurrency levels without requiring external DB/Redis.
 *
 * NOTE: These numbers measure in-process domain + HTTP validation/simulation
 * performance ONLY; they exclude PostgreSQL disk I/O, Redis queue transport,
 * and live external LLM network latency.
 */

import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env.test') });
process.env.LOG_LEVEL ??= 'silent';
process.env.DATABASE_URL ??= 'postgresql://localhost:5432/unused';

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function summarize(values: number[]) {
  return {
    count: values.length,
    p50Ms: Number(percentile(values, 50).toFixed(2)),
    p95Ms: Number(percentile(values, 95).toFixed(2)),
    p99Ms: Number(percentile(values, 99).toFixed(2)),
  };
}

const SAMPLE_TRANSCRIPTS = [
  [
    { speaker: 'AGENT', text: 'Hello, this call may be recorded for quality and training purposes. How can I help?' },
    { speaker: 'CUSTOMER', text: 'I am checking my loan application.' },
    { speaker: 'AGENT', text: 'I can review your documents and explain next steps, though I cannot promise an outcome.' },
  ],
  [
    { speaker: 'AGENT', text: 'This call is being recorded. How can I assist you?' },
    { speaker: 'CUSTOMER', text: 'Will I get approved?' },
    { speaker: 'AGENT', text: 'Yes, guaranteed approval is available for your account today.' },
  ],
  [
    { speaker: 'AGENT', text: 'This call is recorded.' },
    { speaker: 'CUSTOMER', text: 'Can you confirm if the refund was approved?' },
    { speaker: 'AGENT', text: 'I think it will probably go through, though I am not sure.' },
  ],
];

async function runDomainBatch(total: number, concurrency: number) {
  const { defaultPolicyChecks } = await import('../domain/defaultPolicy');
  const { evaluateDeterministicCheck } = await import('../domain/deterministic');
  const { normalizeCallPayload, redactForProvider } = await import('../domain/transcript');
  const { aggregateVerdict } = await import('../domain/verdict');
  const { computeAuditRisk } = await import('../domain/risk');
  const { MockSemanticEvaluator } = await import('../providers/mock');
  const { parsePersistedChecks } = await import('../domain/policy');

  const definitions = parsePersistedChecks(
    defaultPolicyChecks.map((c, idx) => ({
      checkKey: c.key,
      category: null,
      description: c.description,
      severity: c.severity,
      mandatory: c.mandatory,
      mode: c.mode,
      rule: c.rule ?? null,
      semanticInstruction: c.semanticInstruction ?? null,
      sortOrder: idx,
    })),
  );
  const inlinePolicy = {
    key: 'voxguard.bench.policy',
    name: 'Benchmark Safety Policy',
    checks: defaultPolicyChecks,
  };
  const evaluator = new MockSemanticEvaluator('auto');
  const latencies: number[] = [];
  let next = 0;
  const startedAll = performance.now();

  const worker = async () => {
    while (true) {
      const idx = next++;
      if (idx >= total) return;
      const t0 = performance.now();
      const rawTurns = SAMPLE_TRANSCRIPTS[idx % SAMPLE_TRANSCRIPTS.length]!;
      const normalized = normalizeCallPayload({ metadata: { idx }, transcript: { turns: rawTurns } });
      const turns = normalized.transcript.turns;
      const results = definitions.map((check) => {
        if (check.mode === 'SEMANTIC') {
          return { checkKey: check.checkKey, status: 'PASS' as const, covered: true };
        }
        const res = evaluateDeterministicCheck(check, { turns, metadata: normalized.metadata });
        return { checkKey: check.checkKey, status: res.status === 'SKIP' ? ('SKIPPED' as const) : res.status, covered: res.covered };
      });
      const redacted = redactForProvider(turns, normalized.metadata, true);
      await evaluator.evaluate({
        auditRunId: `bench-${idx}`,
        callId: `call-${idx}`,
        policyKey: inlinePolicy.key,
        policyVersion: 1,
        promptVersion: 'v1',
        checks: definitions.filter((d) => d.mode !== 'DETERMINISTIC').map((d) => ({
          checkKey: d.checkKey,
          description: d.description,
          severity: d.severity,
          instruction: d.semanticInstruction ?? d.description,
          deterministicPassed: true,
        })),
        turns: redacted.turns,
        metadata: redacted.metadata,
      });
      const agg = aggregateVerdict({
        executionStatus: 'COMPLETED',
        checks: definitions.map((d) => ({ checkKey: d.checkKey, mandatory: d.mandatory, severity: d.severity, mode: d.mode })),
        results,
        findings: [],
        providerFailures: 0,
        invalidEvidenceCount: 0,
      });
      computeAuditRisk({
        verdict: agg.verdict,
        coveragePercent: agg.coveragePercent,
        findings: [],
        providerFailures: 0,
        invalidEvidenceCount: 0,
      });
      latencies.push(performance.now() - t0);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = (performance.now() - startedAll) / 1000;
  return {
    total,
    concurrency,
    throughputPerSec: Number((total / elapsedSec).toFixed(2)),
    latency: summarize(latencies),
    rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
    heapUsedMb: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)),
  };
}

async function runHttpSimulationBenchmark(total: number, concurrency: number) {
  const { createApp } = await import('../api/app');
  const { defaultPolicyChecks } = await import('../domain/defaultPolicy');
  const { signAuthToken } = await import('../lib/auth');
  const { token } = signAuthToken({ sub: 'benchmark-analyst', role: 'ANALYST' });
  const inlinePolicy = {
    key: 'voxguard.bench.policy',
    name: 'Benchmark Safety Policy',
    checks: defaultPolicyChecks,
  };
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const latencies: number[] = [];
  let errors = 0;
  let next = 0;
  const startedAll = performance.now();

  const worker = async () => {
    while (true) {
      const idx = next++;
      if (idx >= total) return;
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}/policies/simulate`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            policy: inlinePolicy,
            transcript: { turns: SAMPLE_TRANSCRIPTS[idx % SAMPLE_TRANSCRIPTS.length] },
          }),
        });
        if (!res.ok) errors += 1;
        await res.text();
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = (performance.now() - startedAll) / 1000;
  await new Promise<void>((resolve) => server.close(() => resolve()));

  return {
    total,
    concurrency,
    errors,
    throughputPerSec: Number((total / elapsedSec).toFixed(2)),
    latency: summarize(latencies),
    rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
    heapUsedMb: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)),
  };
}

async function main() {
  const { defaultPolicyChecks } = await import('../domain/defaultPolicy');
  const { MockSemanticEvaluator } = await import('../providers/mock');
  const { simulatePolicyEvaluation } = await import('../services/policies.service');

  // Warm up JIT
  await simulatePolicyEvaluation(
    {
      policy: { key: 'voxguard.bench.policy', name: 'Benchmark Safety Policy', checks: defaultPolicyChecks },
      transcript: { turns: SAMPLE_TRANSCRIPTS[0] },
    },
    { evaluator: new MockSemanticEvaluator('auto') },
  );

  const domainC1 = await runDomainBatch(500, 1);
  const domainC10 = await runDomainBatch(500, 10);
  const httpC10 = await runHttpSimulationBenchmark(200, 10);
  const httpC25 = await runHttpSimulationBenchmark(200, 25);

  console.log(
    JSON.stringify(
      {
        scope: 'In-process domain pipeline + local HTTP simulation API (mock semantic evaluator; excludes Postgres/Redis/LLM I/O)',
        nodeVersion: process.version,
        results: {
          domain_500_c1: domainC1,
          domain_500_c10: domainC10,
          http_simulate_200_c10: httpC10,
          http_simulate_200_c25: httpC25,
        },
      },
      null,
      2,
    ),
  );
  if (httpC10.errors > 0 || httpC25.errors > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
