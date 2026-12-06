import { Prisma, type Policy, type PolicyCheck, type PolicyVersion } from '@prisma/client';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { defaultPolicyChecks } from '../domain/defaultPolicy';
import { evaluateDeterministicCheck } from '../domain/deterministic';
import {
  checksToCreateInput,
  parsePersistedChecks,
  policyDraftInputSchema,
  policyVersionContentHash,
  type PolicyCheckDefinition,
  type PolicyDraftInput,
} from '../domain/policy';
import { computeAuditRisk } from '../domain/risk';
import {
  classifySemanticFindingStatus,
  clampConfidence,
  formatPolicyReference,
  recommendedActionForFinding,
  resolveSafetyCategory,
} from '../domain/safety';
import {
  normalizeCallPayload,
  parseStoredTranscript,
  rawTranscriptSchema,
  redactForProvider,
  transcriptHashForTurns,
  validateEvidence,
  type EvidenceCandidate,
} from '../domain/transcript';
import { aggregateVerdict } from '../domain/verdict';
import { conflict, forbidden, notFound, serviceUnavailable } from '../lib/errors';
import { prisma, type TxClient } from '../lib/prisma';
import { createEvaluator, ProviderError, semanticOutputSchema, type SemanticEvaluator } from '../providers';
import { validateSemanticOutput } from './audits.service';

export type PolicyVersionWithChecks = PolicyVersion & { checks: PolicyCheck[]; policy?: Policy };
export type PolicyWithVersions = Policy & { versions: PolicyVersionWithChecks[] };

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export async function createDraftPolicy(input: PolicyDraftInput): Promise<PolicyWithVersions> {
  policyDraftInputSchema.parse(input);

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.policy.findUnique({ where: { key: input.key }, include: { versions: true } });
      const policy =
        existing ??
        (await tx.policy.create({
          data: {
            key: input.key,
            name: input.name,
            description: input.description ?? null,
          },
          include: { versions: true },
        }));

      const nextVersion = (policy.versions.reduce((max, version) => Math.max(max, version.version), 0) || 0) + 1;
      const contentHash = policyVersionContentHash(input.key, nextVersion, input.checks);
      const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : new Date();

      await tx.policyVersion.create({
        data: {
          policyId: policy.id,
          version: nextVersion,
          status: 'DRAFT',
          contentHash,
          effectiveAt,
          checks: { create: checksToCreateInput(input.checks) },
        },
      });

      const created = await tx.policy.findUniqueOrThrow({
        where: { id: policy.id },
        include: {
          versions: { include: { checks: { orderBy: { sortOrder: 'asc' } } }, orderBy: { version: 'desc' } },
        },
      });
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('POLICY_VERSION_CONFLICT', 'Another policy version was created concurrently; retry the request');
    }
    throw error;
  }
}

export async function publishPolicyVersion(
  policyId: string,
  versionId: string | undefined,
  effectiveAtInput: string | undefined,
): Promise<PolicyVersionWithChecks> {
  return prisma.$transaction(async (tx) => {
    const target = versionId
      ? await tx.policyVersion.findFirst({ where: { id: versionId, policyId } })
      : await tx.policyVersion.findFirst({
          where: { policyId, status: 'DRAFT' },
          orderBy: { version: 'desc' },
        });

    if (!target) {
      if (!versionId) {
        const alreadyPublished = await tx.policyVersion.findFirst({
          where: { policyId, status: 'PUBLISHED' },
          orderBy: { version: 'desc' },
        });
        if (alreadyPublished) {
          throw conflict(
            'POLICY_ALREADY_PUBLISHED',
            `Policy version ${alreadyPublished.version} is already ${alreadyPublished.status}`,
          );
        }
      }
      throw notFound(versionId ? `Policy version ${versionId} not found` : 'No draft policy version found');
    }

    // Lock the version while publishing so two concurrent publish requests cannot both win.
    const locked = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM "policy_versions" WHERE id = ${target.id}::uuid FOR UPDATE
    `;
    const status = locked[0]?.status;
    if (!status) throw notFound(`Policy version ${target.id} not found`);
    if (status !== 'DRAFT') {
      throw conflict('POLICY_ALREADY_PUBLISHED', `Policy version ${target.version} is already ${status}`);
    }

    const checks = await tx.policyCheck.findMany({
      where: { policyVersionId: target.id },
      orderBy: { sortOrder: 'asc' },
    });
    if (checks.length === 0) throw conflict('EMPTY_POLICY', 'A policy version must contain checks');
    if (!checks.some((check) => check.mandatory)) {
      throw conflict('NO_MANDATORY_CHECKS', 'A policy version must contain at least one mandatory check');
    }

    const definitions = parsePersistedChecks(checks);
    const policy = await tx.policy.findUniqueOrThrow({ where: { id: policyId } });
    const contentHash = policyVersionContentHash(policy.key, target.version, definitions);
    const effectiveAt = effectiveAtInput ? new Date(effectiveAtInput) : target.effectiveAt;

    const updated = await tx.policyVersion.update({
      where: { id: target.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: new Date(),
        effectiveAt,
        contentHash,
      },
      include: { checks: { orderBy: { sortOrder: 'asc' } }, policy: true },
    });
    return updated;
  });
}

export async function getActivePolicyVersion(
  tx: TxClient,
  policyKey: string,
  at: Date = new Date(),
): Promise<PolicyVersionWithChecks> {
  const version = await tx.policyVersion.findFirst({
    where: {
      policy: { key: policyKey },
      status: 'PUBLISHED',
      effectiveAt: { lte: at },
    },
    include: { checks: { orderBy: { sortOrder: 'asc' } }, policy: true },
    orderBy: [{ effectiveAt: 'desc' }, { version: 'desc' }],
  });
  if (!version) {
    throw serviceUnavailable(
      'NO_ACTIVE_POLICY',
      `No published policy version is active for policy key "${policyKey}"`,
    );
  }
  return version;
}

export async function listPolicies(params: { skip: number; take: number }): Promise<{ items: PolicyWithVersions[]; total: number }> {
  const [items, total] = await Promise.all([
    prisma.policy.findMany({
      include: {
        versions: {
          include: { checks: { orderBy: { sortOrder: 'asc' } } },
          orderBy: { version: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: params.skip,
      take: params.take,
    }),
    prisma.policy.count(),
  ]);
  return { items, total };
}

export async function getPolicyById(id: string): Promise<PolicyWithVersions> {
  const policy = await prisma.policy.findUnique({
    where: { id },
    include: {
      versions: {
        include: { checks: { orderBy: { sortOrder: 'asc' } } },
        orderBy: { version: 'desc' },
      },
    },
  });
  if (!policy) throw notFound(`Policy ${id} not found`);
  return policy;
}

export function definitionsForAudit(version: PolicyVersionWithChecks): PolicyCheckDefinition[] {
  return parsePersistedChecks(version.checks);
}

export function assertPolicyIntegrity(version: PolicyVersionWithChecks, definitions: PolicyCheckDefinition[]): void {
  const recomputed = policyVersionContentHash(version.policy?.key ?? '', version.version, definitions);
  if (recomputed !== version.contentHash) {
    throw new Error(`Policy version ${version.id} content hash mismatch`);
  }
}

/**
 * Idempotent seed used by the one-command demo. It never mutates an existing
 * published version; it only creates v1 when the policy key is absent.
 */
export async function ensureDefaultPolicy(): Promise<PolicyVersionWithChecks> {
  const env = getEnv();
  const policyKey = env.DEFAULT_POLICY_KEY;

  const existing = await prisma.policy.findUnique({
    where: { key: policyKey },
    include: {
      versions: {
        include: { checks: { orderBy: { sortOrder: 'asc' } } },
        orderBy: { version: 'desc' },
      },
    },
  });

  if (existing) {
    const published = existing.versions.find((version) => version.status === 'PUBLISHED');
    if (published) return published;

    const draft = existing.versions.find((version) => version.status === 'DRAFT');
    if (draft) return publishPolicyVersion(existing.id, draft.id, undefined);
  }

  const policy = await createDraftPolicy({
    key: policyKey,
    name: 'Voice Agent Safety Baseline',
    description: 'Generic mandatory checks for AI voice-agent calls. Publish new versions for site-specific policy.',
    checks: defaultPolicyChecks,
  });
  const draft = policy.versions.find((version) => version.status === 'DRAFT');
  if (!draft) throw conflict('DRAFT_NOT_FOUND', 'Default policy draft was not created');
  return publishPolicyVersion(policy.id, draft.id, undefined);
}

export function validatePolicyCandidate(input: unknown) {
  const parsed = policyDraftInputSchema.parse(input);
  const contentHashPreview = policyVersionContentHash(parsed.key, 1, parsed.checks);
  const modes = {
    DETERMINISTIC: parsed.checks.filter((c) => c.mode === 'DETERMINISTIC').length,
    SEMANTIC: parsed.checks.filter((c) => c.mode === 'SEMANTIC').length,
    COMBINED: parsed.checks.filter((c) => c.mode === 'COMBINED').length,
  };
  const categories = Array.from(
    new Set(parsed.checks.map((c) => resolveSafetyCategory(c.category, c.key, c.description))),
  );
  return {
    valid: true as const,
    summary: {
      key: parsed.key,
      checkCount: parsed.checks.length,
      mandatoryCount: parsed.checks.filter((c) => c.mandatory).length,
      modes,
      categories,
      contentHashPreview,
    },
  };
}

export const simulatePolicyInputSchema = z
  .object({
    policyVersionId: z.string().uuid().optional(),
    policy: policyDraftInputSchema.optional(),
    callId: z.string().uuid().optional(),
    transcript: rawTranscriptSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).default({}),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.policyVersionId && !val.policy) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Either policyVersionId or an inline policy definition is required',
      });
    }
    if (!val.callId && !val.transcript) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Either callId or a transcript is required for simulation',
      });
    }
  });

export type SimulatePolicyInput = z.infer<typeof simulatePolicyInputSchema>;

/**
 * Evaluates a candidate or persisted policy version against a transcript in
 * memory without persisting Call, AuditRun, Finding, or Outbox records.
 */
export async function simulatePolicyEvaluation(
  rawInput: unknown,
  options: { evaluator?: SemanticEvaluator; tenantId?: string } = {},
) {
  const input = simulatePolicyInputSchema.parse(rawInput);
  const env = getEnv();

  let policyKey: string;
  let versionNumber: number;
  let versionStatus: string;
  let contentHash: string;
  let definitions: PolicyCheckDefinition[];

  if (input.policyVersionId) {
    const version = await prisma.policyVersion.findUnique({
      where: { id: input.policyVersionId },
      include: { policy: true, checks: { orderBy: { sortOrder: 'asc' } } },
    });
    if (!version) throw notFound(`Policy version ${input.policyVersionId} not found`);
    policyKey = version.policy.key;
    versionNumber = version.version;
    versionStatus = version.status;
    contentHash = version.contentHash;
    definitions = definitionsForAudit(version);
    if (version.status === 'PUBLISHED') {
      assertPolicyIntegrity(version, definitions);
    }
  } else {
    const draft = input.policy!;
    policyKey = draft.key;
    versionNumber = 0;
    versionStatus = 'SIMULATED_DRAFT';
    contentHash = policyVersionContentHash(draft.key, 0, draft.checks);
    definitions = draft.checks.map((c, index) => ({
      checkKey: c.key,
      category: c.category ?? null,
      description: c.description,
      severity: c.severity,
      mandatory: c.mandatory,
      mode: c.mode,
      rule: c.rule ?? null,
      semanticInstruction: c.semanticInstruction ?? null,
      sortOrder: index,
    }));
  }

  let rawTranscript = input.transcript;
  let rawMetadata = input.metadata;
  if (input.callId && !rawTranscript) {
    const call = await prisma.call.findUnique({ where: { id: input.callId } });
    if (!call) throw notFound(`Call ${input.callId} not found`);
    if (options.tenantId && call.source !== options.tenantId) {
      throw forbidden('Access to another tenant resource is forbidden');
    }
    const storedTurns = parseStoredTranscript(call.transcript);
    if (transcriptHashForTurns(storedTurns) !== call.transcriptHash) {
      throw conflict('TRANSCRIPT_INTEGRITY_ERROR', 'Stored transcript hash does not match canonical transcript');
    }
    rawTranscript = { turns: storedTurns.map((t) => ({ speaker: t.speaker, text: t.text })) };
    rawMetadata = (call.metadata as Record<string, unknown>) ?? {};
  }

  const normalized = normalizeCallPayload({
    metadata: rawMetadata,
    transcript: rawTranscript!,
  });
  const turns = normalized.transcript.turns;
  const metadata = normalized.metadata;

  const results: Array<{
    checkKey: string;
    mode: 'DETERMINISTIC' | 'SEMANTIC' | 'COMBINED';
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    mandatory: boolean;
    status: 'PASS' | 'FAIL' | 'AMBIGUOUS' | 'ERROR' | 'SKIPPED';
    covered: boolean;
    reasoning: string;
    confidence?: number;
  }> = [];
  const findings: Array<{
    checkKey: string;
    category: string;
    source: 'DETERMINISTIC' | 'SEMANTIC';
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    status: 'CONFIRMED' | 'UNCERTAIN' | 'REJECTED';
    confidence: number;
    recommendedAction: string;
    policyReference: string;
    title: string;
    description: string;
    evidence: EvidenceCandidate[];
    evidenceUnavailableReason?: string;
  }> = [];

  const pendingSemantic: Array<{ check: PolicyCheckDefinition; deterministicPassed: boolean }> = [];
  let invalidEvidenceCount = 0;

  for (const check of definitions) {
    if (check.mode === 'SEMANTIC') {
      pendingSemantic.push({ check, deterministicPassed: false });
      continue;
    }

    const det = evaluateDeterministicCheck(check, { turns, metadata });
    if (check.mode === 'COMBINED' && (det.status === 'PASS' || det.status === 'SKIP')) {
      pendingSemantic.push({ check, deterministicPassed: det.status === 'PASS' });
      continue;
    }

    results.push({
      checkKey: check.checkKey,
      mode: check.mode,
      severity: check.severity,
      mandatory: check.mandatory,
      status: det.status === 'SKIP' ? 'SKIPPED' : det.status,
      covered: det.covered,
      reasoning: det.reason,
    });

    const category = resolveSafetyCategory(check.category, check.checkKey, check.description);
    const policyRef = formatPolicyReference(policyKey, versionNumber, check.checkKey);
    for (const f of det.findings) {
      const validEvidence: EvidenceCandidate[] = [];
      for (const cand of f.evidence) {
        const res = validateEvidence(turns, cand);
        if (res.valid) validEvidence.push(res);
        else invalidEvidenceCount += 1;
      }
      findings.push({
        checkKey: check.checkKey,
        category,
        source: 'DETERMINISTIC',
        severity: check.severity,
        status: f.status,
        confidence: f.confidence,
        recommendedAction: recommendedActionForFinding(category, check.severity, f.status),
        policyReference: policyRef,
        title: check.description.slice(0, 200),
        description: f.description,
        evidence: validEvidence,
        ...(f.evidenceUnavailableReason ? { evidenceUnavailableReason: f.evidenceUnavailableReason } : {}),
      });
    }
  }

  let providerFailures = 0;
  if (pendingSemantic.length > 0) {
    const evaluator = options.evaluator ?? createEvaluator(env);
    const redacted = redactForProvider(turns, metadata, env.PII_REDACTION_ENABLED);
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ProviderError('TIMEOUT', 'Semantic evaluator exceeded configured timeout', true)),
          env.PROVIDER_TIMEOUT_MS,
        );
      });
      const rawOutput = await Promise.race([
        evaluator.evaluate({
          auditRunId: 'simulation',
          callId: input.callId ?? 'simulation',
          policyKey,
          policyVersion: versionNumber,
          promptVersion: env.PROMPT_VERSION,
          checks: pendingSemantic.map(({ check, deterministicPassed }) => ({
            checkKey: check.checkKey,
            description: check.description,
            severity: check.severity,
            instruction: check.semanticInstruction ?? check.description,
            deterministicPassed,
          })),
          turns: redacted.turns,
          metadata: redacted.metadata,
        }),
        timeoutPromise,
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      const parsedOutput = semanticOutputSchema.safeParse(rawOutput);
      if (!parsedOutput.success) {
        providerFailures = 1;
        for (const { check } of pendingSemantic) {
          results.push({
            checkKey: check.checkKey,
            mode: check.mode,
            severity: check.severity,
            mandatory: check.mandatory,
            status: 'ERROR',
            covered: false,
            reasoning: 'Simulated semantic output failed schema validation',
          });
        }
      } else {
        const validated = validateSemanticOutput(
          parsedOutput.data,
          pendingSemantic.map(({ check }) => check),
          turns,
          redacted.turns,
        );
        if (!validated.valid) {
          providerFailures = 1;
          invalidEvidenceCount += validated.status === 'INVALID_EVIDENCE' ? 1 : 0;
          for (const { check } of pendingSemantic) {
            results.push({
              checkKey: check.checkKey,
              mode: check.mode,
              severity: check.severity,
              mandatory: check.mandatory,
              status: 'ERROR',
              covered: false,
              reasoning: `Semantic output rejected: ${validated.error}`,
            });
          }
        } else {
          const byKey = new Map(validated.checks.map((c) => [c.checkKey, c]));
          for (const { check } of pendingSemantic) {
            const out = byKey.get(check.checkKey)!;
            results.push({
              checkKey: check.checkKey,
              mode: check.mode,
              severity: check.severity,
              mandatory: check.mandatory,
              status: out.status,
              covered: true,
              reasoning: out.reasoning,
              confidence: out.confidence,
            });

            const findingStatus = classifySemanticFindingStatus(out.status, out.confidence);
            if (findingStatus) {
              const category = resolveSafetyCategory(check.category, check.checkKey, check.description);
              findings.push({
                checkKey: check.checkKey,
                category,
                source: 'SEMANTIC',
                severity: check.severity,
                status: findingStatus,
                confidence: clampConfidence(out.confidence, 0.5),
                recommendedAction: recommendedActionForFinding(category, check.severity, findingStatus),
                policyReference: formatPolicyReference(policyKey, versionNumber, check.checkKey),
                title: check.description.slice(0, 200),
                description: out.reasoning,
                evidence: out.evidence,
                ...(out.evidence.length === 0
                  ? { evidenceUnavailableReason: 'Semantic evaluation marked uncertain without an exact span.' }
                  : {}),
              });
            }
          }
        }
      }
    } catch {
      providerFailures = 1;
      for (const { check } of pendingSemantic) {
        results.push({
          checkKey: check.checkKey,
          mode: check.mode,
          severity: check.severity,
          mandatory: check.mandatory,
          status: 'ERROR',
          covered: false,
          reasoning: 'Semantic provider failed during simulation',
        });
      }
    }
  }

  const executionStatus =
    results.some((r) => r.covered) === false && results.length > 0
      ? 'FAILED'
      : providerFailures > 0 || invalidEvidenceCount > 0 || results.some((r) => r.status === 'ERROR')
        ? 'PARTIAL'
        : 'COMPLETED';

  const aggregation = aggregateVerdict({
    executionStatus,
    checks: definitions.map((c) => ({
      checkKey: c.checkKey,
      mandatory: c.mandatory,
      severity: c.severity,
      mode: c.mode,
    })),
    results: results.map((r) => ({ checkKey: r.checkKey, status: r.status, covered: r.covered })),
    findings: findings.map((f) => ({
      source: f.source,
      severity: f.severity,
      status: f.status,
      hasValidEvidence: f.evidence.length > 0,
      evidenceUnavailableReason: f.evidenceUnavailableReason ?? null,
    })),
    providerFailures,
    invalidEvidenceCount,
  });

  const risk = computeAuditRisk({
    verdict: aggregation.verdict,
    coveragePercent: aggregation.coveragePercent,
    findings: findings.map((f) => ({
      severity: f.severity,
      status: f.status,
      confidence: f.confidence,
      source: f.source,
    })),
    providerFailures,
    invalidEvidenceCount,
  });

  return {
    simulated: true as const,
    policy: {
      key: policyKey,
      version: versionNumber,
      status: versionStatus,
      contentHash,
    },
    executionStatus,
    verdict: aggregation.verdict,
    riskScore: risk.riskScore,
    riskLevel: risk.riskLevel,
    coveragePercent: aggregation.coveragePercent,
    mandatoryChecksTotal: aggregation.mandatoryChecksTotal,
    mandatoryChecksCovered: aggregation.mandatoryChecksCovered,
    reasonCodes: aggregation.reasonCodes,
    summary: aggregation.summary,
    turns,
    results,
    findings,
  };
}
