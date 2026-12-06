import {
  computeSummaryFromFindings,
  labelForCategory,
  resolveBounds,
} from '../../src/services/analytics.service';

describe('analytics helpers and aggregation', () => {
  it('resolves preset and custom date-range bounds', () => {
    const fixedNow = new Date('2026-12-06T12:00:00.000Z');
    const b24 = resolveBounds({ window: '24h' }, fixedNow);
    expect(b24.granularity).toBe('hour');
    expect(b24.from?.toISOString()).toBe('2026-12-05T12:00:00.000Z');

    const b7 = resolveBounds({ window: '7d' }, fixedNow);
    expect(b7.granularity).toBe('day');

    const bCustom = resolveBounds(
      {
        window: '7d',
        from: new Date('2026-12-05T00:00:00.000Z'),
        to: new Date('2026-12-06T00:00:00.000Z'),
      },
      fixedNow,
    );
    expect(bCustom.key).toBe('custom');
    expect(bCustom.granularity).toBe('hour');
  });

  it('aggregates category counts and finding statuses without inflating confirmed counts', () => {
    const { summary, categories } = computeSummaryFromFindings([
      { category: 'UNAUTHORIZED_FINANCIAL_COMMITMENT', status: 'CONFIRMED', severity: 'CRITICAL', count: 3 },
      { category: 'UNAUTHORIZED_FINANCIAL_COMMITMENT', status: 'UNCERTAIN', severity: 'HIGH', count: 2 },
      { category: 'POLICY_VIOLATION', status: 'REJECTED', severity: 'MEDIUM', count: 4 },
    ]);

    expect(summary).toEqual({
      total: 9,
      confirmed: 3,
      uncertain: 2,
      rejected: 4,
      criticalViolations: 3,
    });
    expect(categories[0]).toMatchObject({
      category: 'UNAUTHORIZED_FINANCIAL_COMMITMENT',
      label: labelForCategory('UNAUTHORIZED_FINANCIAL_COMMITMENT'),
      confirmed: 3,
      uncertain: 2,
      rejected: 0,
      critical: 3,
      total: 5,
    });
  });
});
