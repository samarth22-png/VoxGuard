import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import {
  authenticateUserCredentials,
  loadConfiguredUsers,
  signAuthToken,
} from '../../lib/auth';
import { authenticateRequest, getPrincipal, requireRole } from '../middleware/auth';

export const authRouter = Router();

const loginSchema = z
  .object({
    username: z.string().trim().min(1).max(100),
    password: z.string().min(1).max(200),
  })
  .strict();

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const user = authenticateUserCredentials(username, password);
    const { token, expiresAt } = signAuthToken({
      sub: user.username,
      role: user.role,
      ...(user.tenantId ? { tenantId: user.tenantId } : {}),
    });
    res.json({
      token,
      expiresAt,
      user: {
        username: user.username,
        role: user.role,
        ...(user.tenantId ? { tenantId: user.tenantId } : {}),
      },
    });
  }),
);

authRouter.get(
  '/me',
  authenticateRequest,
  asyncHandler(async (_req, res) => {
    const principal = getPrincipal(res);
    res.json({
      user: {
        username: principal.sub,
        role: principal.role,
        ...(principal.tenantId ? { tenantId: principal.tenantId } : {}),
        expiresAt: new Date(principal.exp * 1_000).toISOString(),
      },
    });
  }),
);

authRouter.get(
  '/users',
  authenticateRequest,
  requireRole('ADMIN'),
  asyncHandler(async (_req, res) => {
    const users = loadConfiguredUsers().map((u) => ({
      username: u.username,
      role: u.role,
      ...(u.tenantId ? { tenantId: u.tenantId } : {}),
    }));
    res.json({ users });
  }),
);
