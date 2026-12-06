import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import { getAuditById } from '../../services/audits.service';
import { appendReviewDecision, listReviews } from '../../services/reviews.service';
import { assertTenantAccess, authenticateRequest, getPrincipal, requireRole } from '../middleware/auth';

export const reviewsRouter = Router();
reviewsRouter.use(authenticateRequest);

const idSchema = z.string().uuid();

const listReviewsQuerySchema = paginationSchema.extend({
  includeReviewed: z.enum(['true', 'false']).default('false'),
  verdict: z.enum(['PASSED', 'FLAGGED', 'NEEDS_REVIEW', 'INCONCLUSIVE']).optional(),
});

reviewsRouter.get(
  '/',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const query = listReviewsQuerySchema.parse(req.query);
    const pagination = { page: query.page, pageSize: query.pageSize };
    const { skip, take } = skipTake(pagination);
    const { items, total } = await listReviews(
      {
        includeReviewed: query.includeReviewed === 'true',
        ...(principal.tenantId ? { source: principal.tenantId } : {}),
        ...(query.verdict ? { verdict: query.verdict } : {}),
      },
      skip,
      take,
    );
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

const decisionSchema = z
  .object({
    reviewerId: z.string().trim().min(1).max(200),
    decision: z.enum(['CONFIRM', 'OVERRIDE_PASS', 'OVERRIDE_FLAG', 'ESCALATE']),
    rationale: z.string().trim().min(3).max(5_000),
    supersedesDecisionId: z.string().uuid().optional(),
  })
  .strict();

reviewsRouter.post(
  '/:id/decisions',
  requireRole('ADMIN', 'ANALYST'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const id = idSchema.parse(req.params.id);
    if (principal.tenantId) {
      const audit = await getAuditById(id);
      assertTenantAccess(principal, audit.call.source);
    }
    const input = decisionSchema.parse(req.body);
    const decision = await appendReviewDecision(id, input);
    res.status(201).location(`/api/v1/audits/${id}`).json({ decision });
  }),
);
