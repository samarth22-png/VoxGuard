import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import {
  getAuditById,
  getAuditFindings,
  getAuditMetrics,
  listAudits,
  replayAuditRun,
  type AuditListFilters,
  type FindingFilters,
} from '../../services/audits.service';
import { getAuditAnalytics, type AnalyticsFilterInput } from '../../services/analytics.service';
import { assertTenantAccess, authenticateRequest, getPrincipal, requireRole } from '../middleware/auth';

export const auditsRouter = Router();
auditsRouter.use(authenticateRequest);

const idSchema = z.string().uuid();

const listAuditsQuerySchema = paginationSchema.extend({
  verdict: z.enum(['PASSED', 'FLAGGED', 'NEEDS_REVIEW', 'INCONCLUSIVE']).optional(),
  executionStatus: z
    .enum(['QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'])
    .optional(),
  riskLevel: z.enum(['LOW', 'MODERATE', 'HIGH', 'CRITICAL']).optional(),
  policyVersionId: z.string().uuid().optional(),
  search: z.string().trim().min(1).max(200).optional(),
  executedAfter: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'executedAfter must be an ISO-8601 timestamp')
    .optional(),
  executedBefore: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'executedBefore must be an ISO-8601 timestamp')
    .optional(),
});

const metricsQuerySchema = z.object({
  window: z.enum(['24h', '7d', '30d', 'all']).default('24h'),
});

const MAX_ANALYTICS_RANGE_MS = 366 * 24 * 60 * 60 * 1_000;

const analyticsQuerySchema = z
  .object({
    window: z.enum(['24h', '7d', '30d', 'all']).default('7d'),
    from: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), 'from must be an ISO-8601 timestamp')
      .optional(),
    to: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), 'to must be an ISO-8601 timestamp')
      .optional(),
    policyVersionId: z.string().uuid().optional(),
    riskLevel: z.enum(['LOW', 'MODERATE', 'HIGH', 'CRITICAL']).optional(),
    verdict: z.enum(['PASSED', 'FLAGGED', 'NEEDS_REVIEW', 'INCONCLUSIVE']).optional(),
    category: z.string().trim().min(1).max(80).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.from && val.to) {
      const fromMs = Date.parse(val.from);
      const toMs = Date.parse(val.to);
      if (fromMs > toMs) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['from'], message: 'from must be less than or equal to to' });
      } else if (toMs - fromMs > MAX_ANALYTICS_RANGE_MS) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'custom date range cannot exceed 366 days' });
      }
    }
  });

auditsRouter.get(
  '/',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const query = listAuditsQuerySchema.parse(req.query);
    const pagination = { page: query.page, pageSize: query.pageSize };
    const filters: AuditListFilters = {
      ...(principal.tenantId ? { source: principal.tenantId } : {}),
      ...(query.verdict ? { verdict: query.verdict } : {}),
      ...(query.executionStatus ? { executionStatus: query.executionStatus } : {}),
      ...(query.riskLevel ? { riskLevel: query.riskLevel } : {}),
      ...(query.policyVersionId ? { policyVersionId: query.policyVersionId } : {}),
      ...(query.search ? { search: query.search } : {}),
      ...(query.executedAfter ? { executedAfter: new Date(query.executedAfter) } : {}),
      ...(query.executedBefore ? { executedBefore: new Date(query.executedBefore) } : {}),
    };
    const { skip, take } = skipTake(pagination);
    const { items, total } = await listAudits(filters, skip, take);
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

// Registered before /:id so "metrics" and "analytics" are never treated as UUID parameters.
auditsRouter.get(
  '/metrics',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const query = metricsQuerySchema.parse(req.query);
    const metrics = await getAuditMetrics(query.window, new Date(), principal.tenantId);
    res.json(metrics);
  }),
);

auditsRouter.get(
  '/analytics',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const query = analyticsQuerySchema.parse(req.query);
    const filters: AnalyticsFilterInput = {
      window: query.window,
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      ...(query.policyVersionId ? { policyVersionId: query.policyVersionId } : {}),
      ...(query.riskLevel ? { riskLevel: query.riskLevel } : {}),
      ...(query.verdict ? { verdict: query.verdict } : {}),
      ...(query.category ? { category: query.category } : {}),
    };
    const analytics = await getAuditAnalytics(filters);
    res.json(analytics);
  }),
);

auditsRouter.get(
  '/:id',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const id = idSchema.parse(req.params.id);
    const audit = await getAuditById(id);
    assertTenantAccess(principal, audit.call.source);
    const summary =
      audit.executionStatus === 'COMPLETED' || audit.executionStatus === 'PARTIAL' || audit.executionStatus === 'FAILED'
        ? `${audit.verdict ?? 'NO_VERDICT'}: mandatory coverage ${audit.mandatoryChecksCovered}/${audit.mandatoryChecksTotal}.`
        : `Audit is ${audit.executionStatus}; verdict is not final.`;
    res.json({ audit, summary });
  }),
);

const findingsQuerySchema = paginationSchema.extend({
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  source: z.enum(['DETERMINISTIC', 'SEMANTIC']).optional(),
  status: z.enum(['CONFIRMED', 'UNCERTAIN', 'REJECTED']).optional(),
  category: z.string().trim().min(1).max(80).optional(),
});

auditsRouter.get(
  '/:id/findings',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const id = idSchema.parse(req.params.id);
    if (principal.tenantId) {
      const audit = await getAuditById(id);
      assertTenantAccess(principal, audit.call.source);
    }
    const query = findingsQuerySchema.parse(req.query);
    const pagination = { page: query.page, pageSize: query.pageSize };
    const filters: FindingFilters = {
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
    };
    const { skip, take } = skipTake(pagination);
    const { items, total } = await getAuditFindings(id, filters, skip, take);
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

auditsRouter.post(
  '/:id/replay',
  requireRole('ADMIN', 'ANALYST'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const id = idSchema.parse(req.params.id);
    if (principal.tenantId) {
      const existing = await getAuditById(id);
      assertTenantAccess(principal, existing.call.source);
    }
    const replay = await replayAuditRun(id);
    res.status(202).location(`/api/v1/audits/${replay.id}`).json({ replay });
  }),
);
