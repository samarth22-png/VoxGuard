import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import { getCallById, ingestCall, listCalls, type CallListFilters } from '../../services/calls.service';
import { idempotencyKeySchema, ingestCallSchema } from '../../domain/transcript';
import { assertTenantAccess, authenticateRequest, getPrincipal, requireRole } from '../middleware/auth';

export const callsRouter = Router();
callsRouter.use(authenticateRequest);

const idSchema = z.string().uuid();

const listCallsQuerySchema = paginationSchema.extend({
  status: z.enum(['RECEIVED', 'VALIDATED', 'PERSISTED', 'REJECTED']).optional(),
  verdict: z.enum(['PASSED', 'FLAGGED', 'NEEDS_REVIEW', 'INCONCLUSIVE']).optional(),
  sourceReference: z.string().trim().min(1).max(500).optional(),
  receivedAfter: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'receivedAfter must be an ISO-8601 timestamp')
    .optional(),
  receivedBefore: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'receivedBefore must be an ISO-8601 timestamp')
    .optional(),
});

callsRouter.post(
  '/',
  requireRole('ADMIN', 'ANALYST'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const body = ingestCallSchema.parse(req.body);
    const headerKey = req.header('idempotency-key');
    const rawKey = headerKey ?? body.idempotencyKey;
    if (!rawKey) {
      throw badRequest('An idempotency key is required via the Idempotency-Key header or the idempotencyKey body field');
    }
    const idempotencyKey = idempotencyKeySchema.parse(rawKey);

    // Strip the transport-only idempotency key before normalizing the call payload.
    const { idempotencyKey: _ignored, ...payload } = body;
    if (principal.tenantId) {
      if (payload.source && payload.source !== principal.tenantId) {
        throw forbidden('Cannot ingest calls for a different tenant source');
      }
      payload.source = principal.tenantId;
    }
    const result = await ingestCall(payload, idempotencyKey);

    res
      .status(result.idempotentReplay ? 200 : 201)
      .location(`/api/v1/calls/${result.call.id}`)
      .json({
        idempotentReplay: result.idempotentReplay,
        call: result.call,
        auditRuns: result.auditRuns,
        policyVersion: result.policyVersion ?? null,
      });
  }),
);

callsRouter.get(
  '/',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const query = listCallsQuerySchema.parse(req.query);
    const pagination = { page: query.page, pageSize: query.pageSize };
    const filters: CallListFilters = {
      ...(principal.tenantId ? { source: principal.tenantId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.verdict ? { verdict: query.verdict } : {}),
      ...(query.sourceReference ? { sourceReference: query.sourceReference } : {}),
      ...(query.receivedAfter ? { receivedAfter: new Date(query.receivedAfter) } : {}),
      ...(query.receivedBefore ? { receivedBefore: new Date(query.receivedBefore) } : {}),
    };
    const { skip, take } = skipTake(pagination);
    const { items, total } = await listCalls(filters, skip, take);
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

callsRouter.get(
  '/:id',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const id = idSchema.parse(req.params.id);
    const call = await getCallById(id);
    if (!call) {
      throw notFound(`Call ${id} not found`);
    }
    assertTenantAccess(principal, call.source);
    res.json({ call });
  }),
);
