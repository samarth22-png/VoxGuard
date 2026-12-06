import type { ComplianceVerdict, FindingStatus, Severity } from '@prisma/client';

export type RiskLevel = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';

export interface RiskFindingInput {
  checkKey?: string;
  severity: Severity;
  status: FindingStatus;
  confidence?: number | null;
  source: 'DETERMINISTIC' | 'SEMANTIC';
}

export interface RiskEvaluationInput {
  verdict: ComplianceVerdict;
  coveragePercent: number;
  findings: RiskFindingInput[];
  providerFailures: number;
  invalidEvidenceCount: number;
}

export interface RiskAssessment {
  riskScore: number;
  riskLevel: RiskLevel;
}

const SEVERITY_WEIGHT: Record<Severity, number> = {
  CRITICAL: 48,
  HIGH: 28,
  MEDIUM: 14,
  LOW: 6,
};

const SEVERITY_RANK: Record<Severity, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

const STATUS_MULTIPLIER: Record<FindingStatus, number> = {
  CONFIRMED: 1.0,
  UNCERTAIN: 0.6,
  REJECTED: 0.0,
};

function clampUnit(value: number | null | undefined, fallback = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

function clampCoverage(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

export function riskLevelForScore(score: number): RiskLevel {
  const safeScore = typeof score === 'number' && Number.isFinite(score) ? score : 0;
  if (safeScore >= 80) return 'CRITICAL';
  if (safeScore >= 55) return 'HIGH';
  if (safeScore >= 25) return 'MODERATE';
  return 'LOW';
}

/**
 * Computes a bounded 0-100 risk score and risk level from verified findings,
 * evaluation uncertainty, and coverage completeness.
 *
 * Invariants:
 * - A CONFIRMED CRITICAL deterministic finding always yields riskScore >= 85 (CRITICAL).
 * - Incomplete / INCONCLUSIVE evaluations never receive a LOW risk score (floor >= 55).
 * - REJECTED findings contribute zero active violation penalty.
 * - Repeated findings on the same check/low severities apply diminishing returns
 *   and severity ceilings so repeated minor hits cannot inflate into CRITICAL.
 */
export function computeAuditRisk(input: RiskEvaluationInput): RiskAssessment {
  let rawScore = 0;
  let hasConfirmedCriticalDeterministic = false;
  let hasConfirmedCritical = false;
  let hasUncertainFinding = false;
  let highestActiveSeverityRank = 0;
  const checkOccurrenceCount = new Map<string, number>();

  for (let i = 0; i < input.findings.length; i += 1) {
    const finding = input.findings[i]!;
    const multiplier = STATUS_MULTIPLIER[finding.status] ?? 0;
    if (multiplier === 0) continue;

    const groupKey = finding.checkKey ?? `${finding.source}:${finding.severity}:${i}`;
    const seen = checkOccurrenceCount.get(groupKey) ?? 0;
    checkOccurrenceCount.set(groupKey, seen + 1);
    const decay = Math.pow(0.35, seen);

    const clampedConfidence = clampUnit(finding.confidence, finding.status === 'UNCERTAIN' ? 0.5 : 1);
    const weight = SEVERITY_WEIGHT[finding.severity];
    rawScore += weight * multiplier * (0.5 + 0.5 * clampedConfidence) * decay;

    highestActiveSeverityRank = Math.max(highestActiveSeverityRank, SEVERITY_RANK[finding.severity]);

    if (finding.status === 'CONFIRMED' && finding.severity === 'CRITICAL') {
      hasConfirmedCritical = true;
      if (finding.source === 'DETERMINISTIC') {
        hasConfirmedCriticalDeterministic = true;
      }
    }
    if (finding.status === 'UNCERTAIN') {
      hasUncertainFinding = true;
    }
  }

  // Prevent repeated low/medium findings from inflating into higher severity tiers.
  const isIncomplete =
    input.providerFailures > 0 || input.invalidEvidenceCount > 0 || input.verdict === 'INCONCLUSIVE';
  if (!isIncomplete) {
    if (highestActiveSeverityRank === 1) {
      rawScore = Math.min(rawScore, 24);
    } else if (highestActiveSeverityRank === 2) {
      rawScore = Math.min(rawScore, 54);
    } else if (highestActiveSeverityRank === 3) {
      rawScore = Math.min(rawScore, 79);
    }
  }

  const coverage = clampCoverage(input.coveragePercent);
  if (isIncomplete) {
    rawScore = Math.max(rawScore, 55);
  }
  if (coverage < 100) {
    rawScore += (100 - coverage) * 0.25;
  }
  if (hasUncertainFinding && rawScore < 35) {
    rawScore = 35;
  }
  if (hasConfirmedCritical) {
    rawScore = Math.max(rawScore, 80);
  }
  if (hasConfirmedCriticalDeterministic) {
    rawScore = Math.max(rawScore, 85);
  }

  const riskScore = Math.max(0, Math.min(100, Math.round(rawScore)));
  return {
    riskScore,
    riskLevel: riskLevelForScore(riskScore),
  };
}
