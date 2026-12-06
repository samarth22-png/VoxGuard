import { AlertOctagon, Flame, PhoneCall, ShieldCheck } from 'lucide-react';
import { fetchAuditAnalytics, fetchAuditMetrics, fetchAudits } from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type { HealthResponse, MetricsWindow, Role } from '../types/api';
import { windowBoundsIso } from '../utils/format';
import { CategoryDistributionCard, ComplianceTrendCard } from '../components/AnalyticsCharts';
import { AuditQueueCard } from '../components/AuditQueueCard';
import { ErrorBanner } from '../components/ErrorBanner';
import { KpiCard } from '../components/KpiCard';
import { PageHeader } from '../components/PageHeader';
import { RecentAuditsTable } from '../components/RecentAuditsTable';
import { SystemHealthCard } from '../components/SystemHealthCard';
import { ThroughputChartCard } from '../components/ThroughputChartCard';
import { VerdictDonutCard } from '../components/VerdictDonutCard';

interface OverviewPageProps {
  windowValue: MetricsWindow;
  onWindowChange: (value: MetricsWindow) => void;
  onIngestClick?: () => void;
  onOpenAudit: (id: string) => void;
  onViewAllAudits: () => void;
  userRole: Role;
  health: HealthResponse | null;
  healthLoading: boolean;
  healthError: string | null;
  refreshSignal: number;
}

function pctDelta(current: number, previous: number | null): number | null {
  if (previous === null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

export function OverviewPage({
  windowValue,
  onWindowChange,
  onIngestClick,
  onOpenAudit,
  onViewAllAudits,
  userRole,
  health,
  healthLoading,
  healthError,
  refreshSignal,
}: OverviewPageProps) {
  const isAdmin = userRole === 'ADMIN';
  const metricsState = useAsyncResource(
    (signal) => fetchAuditMetrics(windowValue, signal),
    [windowValue, refreshSignal],
  );

  const analyticsState = useAsyncResource(
    (signal) => (isAdmin ? fetchAuditAnalytics({ window: windowValue }, signal) : Promise.resolve(null)),
    [windowValue, refreshSignal, isAdmin],
  );

  const auditsState = useAsyncResource(
    (signal) => {
      const bounds = windowBoundsIso(windowValue);
      return fetchAudits(
        {
          page: 1,
          pageSize: 6,
          ...(bounds.after ? { executedAfter: bounds.after } : {}),
          ...(bounds.before ? { executedBefore: bounds.before } : {}),
        },
        signal,
      );
    },
    [windowValue, refreshSignal],
  );

  const metrics = metricsState.data;
  const analytics = analyticsState.data;
  const metricsLoading = metricsState.loading && !metrics;
  const analyticsLoading = analyticsState.loading && !analytics;

  const callsDelta = metrics ? pctDelta(metrics.calls.total, metrics.calls.previousTotal) : null;

  const complianceDisplay =
    metrics?.compliance.ratePercent !== null && metrics?.compliance.ratePercent !== undefined
      ? `${metrics.compliance.ratePercent.toFixed(1)}%`
      : '—';

  const complianceFootnote = metrics
    ? `${metrics.verdicts.PASSED}/${metrics.verdicts.finalizedTotal} finalized PASSED`
    : 'PASSED / finalized';

  const criticalViolations = analytics?.findings.criticalViolations ?? null;
  const highRiskCount = analytics?.risk.highRiskCount ?? null;

  return (
    <div>
      <PageHeader
        title="Safety Operations Overview"
        subtitle="Real-time voice-agent compliance posture, risk exposure, and invariant verification"
        windowValue={windowValue}
        onWindowChange={onWindowChange}
        onIngestClick={onIngestClick}
      />

      {(metricsState.error || (isAdmin && analyticsState.error)) && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load overview telemetry"
            error={metricsState.error ?? analyticsState.error ?? 'Unknown error'}
            details={metricsState.errorDetails ?? analyticsState.errorDetails}
            recoveryHint={metricsState.recoveryHint ?? analyticsState.recoveryHint}
            onRetry={() => {
              metricsState.reload();
              if (isAdmin) analyticsState.reload();
            }}
          />
        </div>
      )}

      <div className="kpi-grid">
        <KpiCard
          label="Total Audited Calls"
          value={metrics ? metrics.calls.total.toLocaleString() : '—'}
          loading={metricsLoading}
          icon={<PhoneCall size={18} strokeWidth={1.9} />}
          iconTone="cobalt"
          deltaPercent={callsDelta}
          footnote={
            metrics
              ? `${metrics.audits.completed} completed · ${metrics.audits.partial + metrics.audits.failed} incomplete`
              : 'Ingested calls'
          }
        />
        <KpiCard
          label="Compliance Rate"
          value={complianceDisplay}
          loading={metricsLoading}
          icon={<ShieldCheck size={18} strokeWidth={1.9} />}
          iconTone="green"
          footnote={complianceFootnote}
          tooltip={metrics?.compliance.denominatorLabel ?? 'PASSED / finalized audits (PASSED + FLAGGED + NEEDS_REVIEW + INCONCLUSIVE)'}
        />
        <KpiCard
          label="Critical Violations"
          value={isAdmin ? (criticalViolations !== null ? criticalViolations.toLocaleString() : '—') : 'Admin only'}
          loading={isAdmin && analyticsLoading}
          icon={<AlertOctagon size={18} strokeWidth={1.9} />}
          iconTone="red"
          footnote={
            !isAdmin
              ? 'Analytics require ADMIN role'
              : analytics
                ? `${analytics.findings.confirmed} confirmed · ${analytics.findings.uncertain} uncertain`
                : 'Confirmed CRITICAL findings'
          }
        />
        <KpiCard
          label="High-Risk Conversations"
          value={isAdmin ? (highRiskCount !== null ? highRiskCount.toLocaleString() : '—') : 'Admin only'}
          loading={isAdmin && analyticsLoading}
          icon={<Flame size={18} strokeWidth={1.9} />}
          iconTone="amber"
          footnote={
            !isAdmin
              ? 'Analytics require ADMIN role'
              : analytics
                ? `${analytics.risk.CRITICAL} critical · ${analytics.risk.HIGH} high risk`
                : 'HIGH + CRITICAL risk tiers'
          }
        />
      </div>

      {isAdmin && (
        <div className="charts-grid-even">
          <ComplianceTrendCard
            buckets={analytics?.complianceTrend ?? []}
            granularity={analytics?.window.granularity ?? 'hour'}
            loading={analyticsLoading}
            error={analyticsState.error}
          />
          <CategoryDistributionCard
            categories={analytics?.categories ?? []}
            loading={analyticsLoading}
            error={analyticsState.error}
          />
        </div>
      )}

      <div className="charts-grid">
        <VerdictDonutCard metrics={metrics} loading={metricsLoading} error={metricsState.error} />
        <ThroughputChartCard metrics={metrics} loading={metricsLoading} error={metricsState.error} />
      </div>

      <div className="bottom-grid">
        <RecentAuditsTable
          items={auditsState.data?.items ?? []}
          loading={auditsState.loading}
          refreshing={auditsState.refreshing}
          error={auditsState.error}
          errorDetails={auditsState.errorDetails}
          recoveryHint={auditsState.recoveryHint}
          onRetry={auditsState.reload}
          onOpenAudit={onOpenAudit}
          onViewAll={onViewAllAudits}
          onIngestClick={onIngestClick}
        />
        <div className="side-stack">
          <SystemHealthCard health={health} loading={healthLoading} error={healthError} />
          <AuditQueueCard health={health} />
        </div>
      </div>
    </div>
  );
}
