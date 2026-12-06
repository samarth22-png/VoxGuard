import type { AuditExecutionStatus, ComplianceVerdict, FindingStatus, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { SAFETY_CATEGORIES, SAFETY_CATEGORY_LABELS, type SafetyCategory } from '../domain/safety';
import type { RiskLevel } from '../domain/risk';

export type AnalyticsWindow = '24h' | '7d' | '30d' | 'all' | 'custom';

export interface AnalyticsFilterInput {
  window: '24h' | '7d' | '30d' | 'all';
  from?: Date;
  to?: Date;
  policyVersionId?: string;
  riskLevel?: RiskLevel;
  verdict?: ComplianceVerdict;
  category?: string;
}

export interface CategoryBreakdownItem {
  category: string;
  label: string;
  confirmed: number;
  uncertain: number;
  rejected: number;
  critical: number;
  total: number;
}

export interface ComplianceTrendBucket {
  timestamp: string;
  total: number;
  passed: number;
  flagged: number;
  needsReview: number;
  inconclusive: number;
  complianceRatePercent: number | null;
}

export interface CategoryTrendBucket {
  timestamp: string;
  total: number;
  byCategory: Record<string, number>;
}

export interface RiskDistributionSummary {
  LOW: number;
  MODERATE: number;
  HIGH: number;
  CRITICAL: number;
  highRiskCount: number;
  averageScore: number | null;
}

export interface FindingsSummary {
  total: number;
  confirmed: number;
  uncertain: number;
  rejected: number;
  criticalViolations: number;
}

export interface AuditAnalyticsResponse {
  window: {
    key: AnalyticsWindow;
    from: string | null;
    to: string;
    granularity: 'hour' | 'day';
  };
  totals: {
    calls: number;
    audits: number;
    finalized: number;
    complianceRatePercent: number | null;
    decisiveRatePercent: number | null;
  };
  processingStatus: Record<AuditExecutionStatus, number>;
  verdicts: Record<ComplianceVerdict, number>;
  risk: RiskDistributionSummary;
  findings: FindingsSummary;
  categories: CategoryBreakdownItem[];
  complianceTrend: ComplianceTrendBucket[];
  categoryTrend: CategoryTrendBucket[];
}

export function resolveBounds(input: AnalyticsFilterInput, now: Date = new Date()) {
  if (input.from || input.to) {
    const to = input.to ?? now;
    const from = input.from ?? new Date(to.getTime() - 7 * 24 * 60 * 60 * 1_000);
    const spanMs = Math.max(1_000, to.getTime() - from.getTime());
    const granularity: 'hour' | 'day' = spanMs <= 48 * 60 * 60 * 1_000 ? 'hour' : 'day';
    return { key: 'custom' as const, from, to, granularity };
  }
  if (input.window === 'all') {
    return { key: 'all' as const, from: null, to: now, granularity: 'day' as const };
  }
  const durationMs =
    input.window === '24h'
      ? 24 * 60 * 60 * 1_000
      : input.window === '7d'
        ? 7 * 24 * 60 * 60 * 1_000
        : 30 * 24 * 60 * 60 * 1_000;
  const from = new Date(now.getTime() - durationMs);
  const granularity: 'hour' | 'day' = input.window === '24h' ? 'hour' : 'day';
  return { key: input.window, from, to: now, granularity };
}

export function labelForCategory(category: string): string {
  if ((SAFETY_CATEGORIES as readonly string[]).includes(category)) {
    return SAFETY_CATEGORY_LABELS[category as SafetyCategory];
  }
  return category;
}

export function computeSummaryFromFindings(
  rows: Array<{ category: string; status: FindingStatus; severity: string; count: number }>,
): { summary: FindingsSummary; categories: CategoryBreakdownItem[] } {
  const summary: FindingsSummary = {
    total: 0,
    confirmed: 0,
    uncertain: 0,
    rejected: 0,
    criticalViolations: 0,
  };
  const byCategory = new Map<string, CategoryBreakdownItem>();

  for (const row of rows) {
    const count = Number(row.count);
    summary.total += count;
    if (row.status === 'CONFIRMED') summary.confirmed += count;
    else if (row.status === 'UNCERTAIN') summary.uncertain += count;
    else if (row.status === 'REJECTED') summary.rejected += count;

    if (row.status === 'CONFIRMED' && row.severity === 'CRITICAL') {
      summary.criticalViolations += count;
    }

    let item = byCategory.get(row.category);
    if (!item) {
      item = {
        category: row.category,
        label: labelForCategory(row.category),
        confirmed: 0,
        uncertain: 0,
        rejected: 0,
        critical: 0,
        total: 0,
      };
      byCategory.set(row.category, item);
    }
    if (row.status === 'CONFIRMED') item.confirmed += count;
    else if (row.status === 'UNCERTAIN') item.uncertain += count;
    else if (row.status === 'REJECTED') item.rejected += count;
    if (row.status === 'CONFIRMED' && row.severity === 'CRITICAL') item.critical += count;
    item.total += count;
  }

  const categories = Array.from(byCategory.values()).sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));
  return { summary, categories };
}

export async function getAuditAnalytics(
  input: AnalyticsFilterInput,
  now: Date = new Date(),
): Promise<AuditAnalyticsResponse> {
  const bounds = resolveBounds(input, now);

  const auditWhere: Prisma.AuditRunWhereInput = {
    ...(bounds.from ? { createdAt: { gte: bounds.from, lte: bounds.to } } : {}),
    ...(input.policyVersionId ? { policyVersionId: input.policyVersionId } : {}),
    ...(input.riskLevel ? { riskLevel: input.riskLevel } : {}),
    ...(input.verdict ? { verdict: input.verdict } : {}),
    ...(input.category ? { findings: { some: { category: input.category } } } : {}),
  };

  const findingWhere: Prisma.FindingWhereInput = {
    ...(input.category ? { category: input.category } : {}),
    auditRun: auditWhere,
  };

  const hasAuditFilter = Boolean(input.policyVersionId || input.riskLevel || input.verdict || input.category);
  const callWhere: Prisma.CallWhereInput = {
    ...(bounds.from ? { receivedAt: { gte: bounds.from, lte: bounds.to } } : {}),
    ...(hasAuditFilter ? { auditRuns: { some: auditWhere } } : {}),
  };

  const [callsTotal, statusGroups, verdictGroups, riskGroups, riskAgg, findingGroups] = await Promise.all([
    prisma.call.count({ where: callWhere }),
    prisma.auditRun.groupBy({
      by: ['executionStatus'],
      where: auditWhere,
      _count: { _all: true },
    }),
    prisma.auditRun.groupBy({
      by: ['verdict'],
      where: { ...auditWhere, verdict: { not: null } },
      _count: { _all: true },
    }),
    prisma.auditRun.groupBy({
      by: ['riskLevel'],
      where: auditWhere,
      _count: { _all: true },
    }),
    prisma.auditRun.aggregate({
      where: { ...auditWhere, executionStatus: { in: ['COMPLETED', 'PARTIAL', 'FAILED'] } },
      _avg: { riskScore: true },
    }),
    prisma.finding.groupBy({
      by: ['category', 'status', 'severity'],
      where: findingWhere,
      _count: { _all: true },
    }),
  ]);

  const processingStatus: Record<AuditExecutionStatus, number> = {
    QUEUED: 0,
    RUNNING: 0,
    RETRY_WAIT: 0,
    COMPLETED: 0,
    PARTIAL: 0,
    FAILED: 0,
    CANCELLED: 0,
  };
  let auditsTotal = 0;
  for (const row of statusGroups) {
    processingStatus[row.executionStatus] = row._count._all;
    auditsTotal += row._count._all;
  }

  const verdicts: Record<ComplianceVerdict, number> = {
    PASSED: 0,
    FLAGGED: 0,
    NEEDS_REVIEW: 0,
    INCONCLUSIVE: 0,
  };
  for (const row of verdictGroups) {
    if (row.verdict) verdicts[row.verdict] = row._count._all;
  }

  const finalized = verdicts.PASSED + verdicts.FLAGGED + verdicts.NEEDS_REVIEW + verdicts.INCONCLUSIVE;
  const decisive = verdicts.PASSED + verdicts.FLAGGED;

  const risk: RiskDistributionSummary = {
    LOW: 0,
    MODERATE: 0,
    HIGH: 0,
    CRITICAL: 0,
    highRiskCount: 0,
    averageScore: riskAgg._avg.riskScore !== null ? Math.round(riskAgg._avg.riskScore * 10) / 10 : null,
  };
  for (const row of riskGroups) {
    const level = row.riskLevel as RiskLevel;
    if (level in risk) {
      risk[level] = row._count._all;
    }
  }
  risk.highRiskCount = risk.HIGH + risk.CRITICAL;

  const { summary: findings, categories } = computeSummaryFromFindings(
    findingGroups.map((row) => ({
      category: row.category,
      status: row.status,
      severity: row.severity,
      count: row._count._all,
    })),
  );

  // Build time-series buckets for compliance and category trends from real audit runs & findings.
  const trendStart = bounds.from ?? new Date(bounds.to.getTime() - 30 * 24 * 60 * 60 * 1_000);
  const granularity = bounds.granularity;
  const step = granularity === 'hour' ? '1 hour' : '1 day';

  const [auditRows, findingTrendRows] = await Promise.all([
    prisma.auditRun.findMany({
      where: {
        ...auditWhere,
        createdAt: { gte: trendStart, lte: bounds.to },
        verdict: { not: null },
      },
      select: {
        verdict: true,
        completedAt: true,
        createdAt: true,
      },
    }),
    prisma.finding.findMany({
      where: {
        ...findingWhere,
        status: { in: ['CONFIRMED', 'UNCERTAIN'] },
        auditRun: {
          ...auditWhere,
          createdAt: { gte: trendStart, lte: bounds.to },
        },
      },
      select: {
        category: true,
        createdAt: true,
      },
    }),
  ]);

  const bucketSeries = await prisma.$queryRaw<Array<{ bucket: Date }>>`
    SELECT gs.bucket AS bucket
    FROM generate_series(
      date_trunc(${granularity}, ${trendStart}::timestamptz),
      date_trunc(${granularity}, ${bounds.to}::timestamptz),
      ${step}::interval
    ) AS gs(bucket)
    ORDER BY gs.bucket ASC
  `;

  const bucketKeyFor = (d: Date): string => {
    const copy = new Date(d);
    if (granularity === 'hour') {
      copy.setUTCMinutes(0, 0, 0);
    } else {
      copy.setUTCHours(0, 0, 0, 0);
    }
    return copy.toISOString();
  };

  const complianceMap = new Map<string, ComplianceTrendBucket>();
  const categoryTrendMap = new Map<string, CategoryTrendBucket>();

  for (const row of bucketSeries) {
    const ts = bucketKeyFor(row.bucket);
    complianceMap.set(ts, {
      timestamp: ts,
      total: 0,
      passed: 0,
      flagged: 0,
      needsReview: 0,
      inconclusive: 0,
      complianceRatePercent: null,
    });
    categoryTrendMap.set(ts, {
      timestamp: ts,
      total: 0,
      byCategory: {},
    });
  }

  for (const run of auditRows) {
    const key = bucketKeyFor(run.completedAt ?? run.createdAt);
    const bucket = complianceMap.get(key);
    if (!bucket || !run.verdict) continue;
    bucket.total += 1;
    if (run.verdict === 'PASSED') bucket.passed += 1;
    else if (run.verdict === 'FLAGGED') bucket.flagged += 1;
    else if (run.verdict === 'NEEDS_REVIEW') bucket.needsReview += 1;
    else if (run.verdict === 'INCONCLUSIVE') bucket.inconclusive += 1;
  }

  const complianceTrend = Array.from(complianceMap.values()).map((bucket) => ({
    ...bucket,
    complianceRatePercent:
      bucket.total > 0 ? Math.round((bucket.passed / bucket.total) * 1000) / 10 : null,
  }));

  for (const finding of findingTrendRows) {
    const key = bucketKeyFor(finding.createdAt);
    const bucket = categoryTrendMap.get(key);
    if (!bucket) continue;
    bucket.total += 1;
    bucket.byCategory[finding.category] = (bucket.byCategory[finding.category] ?? 0) + 1;
  }

  const categoryTrend = Array.from(categoryTrendMap.values());

  return {
    window: {
      key: bounds.key,
      from: bounds.from ? bounds.from.toISOString() : null,
      to: bounds.to.toISOString(),
      granularity,
    },
    totals: {
      calls: callsTotal,
      audits: auditsTotal,
      finalized,
      complianceRatePercent: finalized > 0 ? Math.round((verdicts.PASSED / finalized) * 1000) / 10 : null,
      decisiveRatePercent: decisive > 0 ? Math.round((verdicts.PASSED / decisive) * 1000) / 10 : null,
    },
    processingStatus,
    verdicts,
    risk,
    findings,
    categories,
    complianceTrend,
    categoryTrend,
  };
}
