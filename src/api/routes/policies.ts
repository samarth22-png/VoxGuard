import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import { publishPolicyInputSchema } from '../../domain/policy';
import {
  createDraftPolicy,
  getPolicyById,
  listPolicies,
  publishPolicyVersion,
  simulatePolicyEvaluation,
  validatePolicyCandidate,
} from '../../services/policies.service';
import { authenticateRequest, getPrincipal, requireRole } from '../middleware/auth';

export const policiesRouter = Router();
policiesRouter.use(authenticateRequest);

const idSchema = z.string().uuid();

policiesRouter.get(
  '/',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const pagination = paginationSchema.parse(req.query);
    const { skip, take } = skipTake(pagination);
    const { items, total } = await listPolicies({ skip, take });
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

// Registered before /:id so "validate" and "simulate" are never parsed as UUIDs.
policiesRouter.post(
  '/validate',
  requireRole('ADMIN', 'ANALYST'),
  asyncHandler(async (req, res) => {
    const result = validatePolicyCandidate(req.body);
    res.json(result);
  }),
);

policiesRouter.post(
  '/simulate',
  requireRole('ADMIN', 'ANALYST'),
  asyncHandler(async (req, res) => {
    const principal = getPrincipal(res);
    const result = await simulatePolicyEvaluation(req.body, { tenantId: principal.tenantId });
    res.json(result);
  }),
);

policiesRouter.get(
  '/:id',
  requireRole('ADMIN', 'ANALYST', 'VIEWER'),
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const policy = await getPolicyById(id);
    res.json({ policy });
  }),
);

policiesRouter.post(
  '/',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = req.body;
    const policy = await createDraftPolicy(input);
    res.status(201).location(`/api/v1/policies/${policy.id}`).json({ policy });
  }),
);

policiesRouter.post(
  '/:id/publish',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const body = publishPolicyInputSchema.parse(req.body ?? {});
    const versionId = typeof req.query.versionId === 'string' ? idSchema.parse(req.query.versionId) : undefined;
    const version = await publishPolicyVersion(id, versionId, body.effectiveAt);
    res.json({ version });
  }),
);
