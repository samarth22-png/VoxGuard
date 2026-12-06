import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AuditAnalyticsResponse,
  CategoryBreakdownItem,
  CategoryTrendBucket,
  ComplianceTrendBucket,
} from '../types/api';
import { formatBucketLabel, formatDateTime } from '../utils/format';

const RISK_META = [
  { key: 'LOW', label: 'Low', color: '#0F766E' },
  { key: 'MODERATE', label: 'Moderate', color: '#1D4ED8' },
  { key: 'HIGH', label: 'High', color: '#B45309' },
  { key: 'CRITICAL', label: 'Critical', color: '#B91C1C' },
] as const;

const CATEGORY_COLORS = ['#1D4ED8', '#B91C1C', '#B45309', '#0F766E', '#4F46E5', '#0369A1'];

export function CategoryDistributionCard({
  categories,
  loading = false,
  error = null,
}: {
  categories: CategoryBreakdownItem[];
  loading?: boolean;
  error?: string | null;
}) {
  const data = categories.slice(0, 6).map((item) => ({
    name: item.label.length > 24 ? `${item.label.slice(0, 22)}…` : item.label,
    fullName: item.label,
    confirmed: item.confirmed,
    uncertain: item.uncertain,
    rejected: item.rejected,
    total: item.total,
  }));

  return (
    <section className="card">
      <div className="panel-header">
        <h2 className="panel-title">Violation Category Distribution</h2>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {categories.length > 0 ? `${categories.length} active categories` : 'No findings'}
        </span>
      </div>
      <div className="panel-body" style={{ height: 220 }}>
        {error ? (
          <div className="empty-state" style={{ padding: '64px 16px' }}>
            Category breakdown unavailable.
          </div>
        ) : loading ? (
          <div className="skeleton-block" style={{ width: '100%', height: 170, borderRadius: 10 }} />
        ) : data.length === 0 ? (
          <div className="empty-state" style={{ padding: '64px 16px' }}>
            No policy violations or uncertain findings recorded in this period.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, left: 10, bottom: 0 }}>
              <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" allowDecimals={false} tick={{ fill: '#64748B', fontSize: 11 }} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="name" width={150} tick={{ fill: '#334155', fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip
                contentStyle={{
                  borderRadius: 10,
                  border: '1px solid #E2E8F0',
                  fontSize: 12,
                  boxShadow: '0 8px 20px rgba(15,23,42,0.08)',
                }}
              />
              <Bar dataKey="confirmed" stackId="a" name="Confirmed" fill="#B91C1C" radius={[0, 0, 0, 0]} />
              <Bar dataKey="uncertain" stackId="a" name="Uncertain" fill="#B45309" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}

export function ComplianceTrendCard({
  buckets,
  granularity,
  loading = false,
  error = null,
}: {
  buckets: ComplianceTrendBucket[];
  granularity: 'hour' | 'day';
  loading?: boolean;
  error?: string | null;
}) {
  const chartData = buckets.map((b) => ({
    timestamp: b.timestamp,
    label: formatBucketLabel(b.timestamp, granularity),
    rate: b.complianceRatePercent,
    passed: b.passed,
    flagged: b.flagged,
    needsReview: b.needsReview,
    total: b.total,
  }));

  const hasPoints = chartData.some((d) => d.total > 0);

  return (
    <section className="card">
      <div className="panel-header">
        <h2 className="panel-title">Compliance Trends Over Time</h2>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {granularity === 'hour' ? 'Hourly compliance %' : 'Daily compliance %'}
        </span>
      </div>
      <div className="panel-body" style={{ height: 220 }}>
        {error ? (
          <div className="empty-state" style={{ padding: '64px 16px' }}>
            Compliance trend data unavailable.
          </div>
        ) : loading ? (
          <div className="skeleton-block" style={{ width: '100%', height: 170, borderRadius: 10 }} />
        ) : !hasPoints ? (
          <div className="empty-state" style={{ padding: '64px 16px' }}>
            No finalized audit compliance trends in this date range yet.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
              <defs>
                <linearGradient id="complianceRateFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0F766E" stopOpacity={0.24} />
                  <stop offset="100%" stopColor="#0F766E" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: '#64748B', fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={22} />
              <YAxis domain={[0, 100]} tick={{ fill: '#64748B', fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip
                formatter={(value, name) => [
                  value === null || value === undefined ? '—' : name === 'Compliance %' ? `${value}%` : String(value),
                  String(name ?? ''),
                ]}
                labelFormatter={(_label: string, payload) => {
                  const rawTs = payload?.[0]?.payload?.timestamp as string | undefined;
                  return rawTs ? formatDateTime(rawTs) : _label;
                }}
                contentStyle={{
                  borderRadius: 10,
                  border: '1px solid #E2E8F0',
                  fontSize: 12,
                  boxShadow: '0 8px 20px rgba(15,23,42,0.08)',
                }}
              />
              <Area
                type="monotone"
                dataKey="rate"
                name="Compliance %"
                stroke="#0F766E"
                strokeWidth={2}
                connectNulls
                fill="url(#complianceRateFill)"
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}

export function RiskDistributionCard({
  risk,
  loading = false,
}: {
  risk: AuditAnalyticsResponse['risk'] | null;
  loading?: boolean;
}) {
  const data = RISK_META.map((item) => ({
    level: item.label,
    count: risk ? risk[item.key] : 0,
    color: item.color,
  }));

  return (
    <section className="card">
      <div className="panel-header">
        <h2 className="panel-title">Risk Level Distribution</h2>
        <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {risk?.averageScore !== null && risk?.averageScore !== undefined ? `Avg score: ${risk.averageScore}` : 'Avg score: —'}
        </span>
      </div>
      <div className="panel-body" style={{ height: 220 }}>
        {loading && !risk ? (
          <div className="skeleton-block" style={{ width: '100%', height: 170, borderRadius: 10 }} />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
              <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="level" tick={{ fill: '#475569', fontSize: 11.5 }} axisLine={false} tickLine={false} />
              <YAxis allowDecimals={false} tick={{ fill: '#64748B', fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip
                contentStyle={{
                  borderRadius: 10,
                  border: '1px solid #E2E8F0',
                  fontSize: 12,
                  boxShadow: '0 8px 20px rgba(15,23,42,0.08)',
                }}
              />
              <Bar dataKey="count" name="Audits" radius={[6, 6, 0, 0]}>
                {data.map((entry) => (
                  <Cell key={entry.level} fill={entry.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}

export function CategoryTrendCard({
  buckets,
  categories,
  granularity,
  loading = false,
}: {
  buckets: CategoryTrendBucket[];
  categories: CategoryBreakdownItem[];
  granularity: 'hour' | 'day';
  loading?: boolean;
}) {
  const topCategories = categories.slice(0, 4);
  const chartData = buckets.map((b) => {
    const row: Record<string, string | number> = {
      timestamp: b.timestamp,
      label: formatBucketLabel(b.timestamp, granularity),
    };
    for (const cat of topCategories) {
      row[cat.category] = b.byCategory[cat.category] ?? 0;
    }
    return row;
  });

  const hasFindings = buckets.some((b) => b.total > 0);

  return (
    <section className="card">
      <div className="panel-header">
        <h2 className="panel-title">Violation Category Trends</h2>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Top active categories</span>
      </div>
      <div className="panel-body" style={{ height: 220 }}>
        {loading ? (
          <div className="skeleton-block" style={{ width: '100%', height: 170, borderRadius: 10 }} />
        ) : !hasFindings || topCategories.length === 0 ? (
          <div className="empty-state" style={{ padding: '64px 16px' }}>
            No violation category trend data recorded in this range.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
              <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: '#64748B', fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={22} />
              <YAxis allowDecimals={false} tick={{ fill: '#64748B', fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip
                labelFormatter={(_label: string, payload) => {
                  const rawTs = payload?.[0]?.payload?.timestamp as string | undefined;
                  return rawTs ? formatDateTime(rawTs) : _label;
                }}
                contentStyle={{
                  borderRadius: 10,
                  border: '1px solid #E2E8F0',
                  fontSize: 12,
                  boxShadow: '0 8px 20px rgba(15,23,42,0.08)',
                }}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              {topCategories.map((cat, idx) => (
                <Line
                  key={cat.category}
                  type="monotone"
                  dataKey={cat.category}
                  name={cat.label}
                  stroke={CATEGORY_COLORS[idx % CATEGORY_COLORS.length]}
                  strokeWidth={2}
                  dot={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}
