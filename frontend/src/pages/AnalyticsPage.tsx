import { useState } from 'react';
import { AlertOctagon, Flame, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { fetchAuditAnalytics, fetchPolicies } from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type { ComplianceVerdict, MetricsWindow, RiskLevel } from '../types/api';
import {
  CategoryDistributionCard,
  CategoryTrendCard,
  ComplianceTrendCard,
  RiskDistributionCard,
} from '../components/AnalyticsCharts';
import { ErrorBanner } from '../components/ErrorBanner';
import { KpiCard } from '../components/KpiCard';
import { PageHeader } from '../components/PageHeader';

interface AnalyticsPageProps {
  windowValue: MetricsWindow;
  onWindowChange: (value: MetricsWindow) => void;
  refreshSignal: number;
}

export function AnalyticsPage({ windowValue, onWindowChange, refreshSignal }: AnalyticsPageProps) {
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [riskLevel, setRiskLevel] = useState<RiskLevel | ''>('');
  const [verdict, setVerdict] = useState<ComplianceVerdict | ''>('');
  const [policyVersionId, setPolicyVersionId] = useState('');
  const [category, setCategory] = useState('');

  const policiesState = useAsyncResource((signal) => fetchPolicies({ page: 1, pageSize: 50 }, signal), [refreshSignal]);
  const policyVersionOptions = (policiesState.data?.items ?? []).flatMap((p) =>
    p.versions.map((v) => ({ id: v.id, label: `${p.key} · v${v.version}` })),
  );

  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate);

  const analyticsState = useAsyncResource(
    (signal) => {
      if (invalidDateRange) {
        return Promise.reject(new Error('Start date ("From") must be on or before end date ("To").'));
      }
      return fetchAuditAnalytics(
        {
          window: windowValue,
          ...(fromDate ? { from: new Date(`${fromDate}T00:00:00.000Z`).toISOString() } : {}),
          ...(toDate ? { to: new Date(`${toDate}T23:59:59.999Z`).toISOString() } : {}),
          ...(riskLevel ? { riskLevel } : {}),
          ...(verdict ? { verdict } : {}),
          ...(policyVersionId ? { policyVersionId } : {}),
          ...(category ? { category } : {}),
        },
        signal,
      );
    },
    [windowValue, fromDate, toDate, invalidDateRange, riskLevel, verdict, policyVersionId, category, refreshSignal],
  );

  const data = analyticsState.data;
  const loading = analyticsState.loading && !data;

  const clearFilters = () => {
    setFromDate('');
    setToDate('');
    setRiskLevel('');
    setVerdict('');
    setPolicyVersionId('');
    setCategory('');
  };

  const hasFilters = Boolean(fromDate || toDate || riskLevel || verdict || policyVersionId || category);

  return (
    <div>
      <PageHeader
        title="Risk & Safety Analytics"
        subtitle="Risk-level breakdown, violation category trends, and audit processing telemetry"
        windowValue={windowValue}
        onWindowChange={(w) => {
          setFromDate('');
          setToDate('');
          onWindowChange(w);
        }}
        extraActions={
          <button type="button" className="btn" onClick={analyticsState.reload} disabled={analyticsState.refreshing}>
            <RefreshCw size={14} /> {analyticsState.refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      <div className="card" style={{ padding: '14px 16px', marginBottom: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}>
          From
          <input
            type="date"
            className="input-control"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            aria-label="Filter from date"
          />
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}>
          To
          <input
            type="date"
            className="input-control"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            aria-label="Filter to date"
          />
        </label>
        <select
          className="select-control"
          value={riskLevel}
          onChange={(e) => setRiskLevel(e.target.value as RiskLevel | '')}
          aria-label="Filter by risk level"
        >
          <option value="">All Risk Levels</option>
          <option value="CRITICAL">CRITICAL</option>
          <option value="HIGH">HIGH</option>
          <option value="MODERATE">MODERATE</option>
          <option value="LOW">LOW</option>
        </select>
        <select
          className="select-control"
          value={verdict}
          onChange={(e) => setVerdict(e.target.value as ComplianceVerdict | '')}
          aria-label="Filter by verdict"
        >
          <option value="">All Verdicts</option>
          <option value="PASSED">PASSED</option>
          <option value="FLAGGED">FLAGGED</option>
          <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
          <option value="INCONCLUSIVE">INCONCLUSIVE</option>
        </select>
        <select
          className="select-control"
          value={policyVersionId}
          onChange={(e) => setPolicyVersionId(e.target.value)}
          aria-label="Filter by policy version"
        >
          <option value="">All Policy Versions</option>
          {policyVersionOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          className="select-control"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Filter by violation category"
        >
          <option value="">All Violation Categories</option>
          {(data?.categories ?? []).map((cat) => (
            <option key={cat.category} value={cat.category}>
              {cat.label}
            </option>
          ))}
        </select>
        {hasFilters && (
          <button type="button" className="btn btn-sm" onClick={clearFilters}>
            Reset
          </button>
        )}
      </div>

      {analyticsState.error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load analytics"
            error={analyticsState.error}
            details={analyticsState.errorDetails}
            recoveryHint={analyticsState.recoveryHint}
            onRetry={analyticsState.reload}
          />
        </div>
      )}

      <div className="kpi-grid">
        <KpiCard
          label="High-Risk Conversations"
          value={data ? data.risk.highRiskCount.toLocaleString() : '—'}
          loading={loading}
          icon={<Flame size={18} strokeWidth={1.9} />}
          iconTone="amber"
          footnote={data ? `${data.risk.CRITICAL} critical · ${data.risk.HIGH} high` : 'HIGH + CRITICAL risk'}
        />
        <KpiCard
          label="Critical Violations"
          value={data ? data.findings.criticalViolations.toLocaleString() : '—'}
          loading={loading}
          icon={<AlertOctagon size={18} strokeWidth={1.9} />}
          iconTone="red"
          footnote={data ? `${data.findings.confirmed} confirmed · ${data.findings.uncertain} uncertain` : 'Confirmed CRITICAL findings'}
        />
        <KpiCard
          label="Compliance Rate"
          value={
            data?.totals.complianceRatePercent !== null && data?.totals.complianceRatePercent !== undefined
              ? `${data.totals.complianceRatePercent.toFixed(1)}%`
              : '—'
          }
          loading={loading}
          icon={<ShieldCheck size={18} strokeWidth={1.9} />}
          iconTone="green"
          footnote={data ? `${data.verdicts.PASSED}/${data.totals.finalized} finalized PASSED` : 'PASSED / finalized'}
        />
        <KpiCard
          label="Uncertain Findings"
          value={data ? data.findings.uncertain.toLocaleString() : '—'}
          loading={loading}
          icon={<ShieldAlert size={18} strokeWidth={1.9} />}
          iconTone="cobalt"
          footnote={data ? `${data.findings.rejected} rejected candidates` : 'Routed to human review'}
        />
      </div>

      <div className="charts-grid-even">
        <RiskDistributionCard risk={data?.risk ?? null} loading={loading} />
        <CategoryTrendCard
          buckets={data?.categoryTrend ?? []}
          categories={data?.categories ?? []}
          granularity={data?.window.granularity ?? 'day'}
          loading={loading}
        />
      </div>

      <div className="charts-grid-even">
        <CategoryDistributionCard categories={data?.categories ?? []} loading={loading} error={analyticsState.error} />
        <ComplianceTrendCard
          buckets={data?.complianceTrend ?? []}
          granularity={data?.window.granularity ?? 'day'}
          loading={loading}
          error={analyticsState.error}
        />
      </div>

      <section className="card" style={{ overflow: 'hidden' }}>
        <div className="panel-header">
          <h2 className="panel-title">Audit Processing Status Breakdown</h2>
          <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Total audits: {data?.totals.audits.toLocaleString() ?? '—'}
          </span>
        </div>
        <div className="panel-body">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12 }}>
            {(
              [
                ['COMPLETED', data?.processingStatus.COMPLETED],
                ['QUEUED', data?.processingStatus.QUEUED],
                ['RUNNING', data?.processingStatus.RUNNING],
                ['RETRY_WAIT', data?.processingStatus.RETRY_WAIT],
                ['PARTIAL', data?.processingStatus.PARTIAL],
                ['FAILED', data?.processingStatus.FAILED],
                ['CANCELLED', data?.processingStatus.CANCELLED],
              ] as const
            ).map(([label, val]) => (
              <div
                key={label}
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-surface-secondary)',
                }}
              >
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{label}</div>
                <div className="tabular" style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>
                  {val !== undefined ? val.toLocaleString() : '—'}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
