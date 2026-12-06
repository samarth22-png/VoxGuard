import type { NextFunction, Request, Response } from 'express';
import { forbidden, unauthorized } from '../../lib/errors';
import { verifyAuthToken, type AuthPrincipal, type Role } from '../../lib/auth';

export function getPrincipal(res: Response): AuthPrincipal {
  const principal = res.locals.principal as AuthPrincipal | undefined;
  if (!principal) {
    throw unauthorized('AUTH_REQUIRED', 'Authentication required');
  }
  return principal;
}

export function authenticateRequest(req: Request, res: Response, next: NextFunction): void {
  const header = req.header('authorization');
  if (!header) {
    next(unauthorized('AUTH_REQUIRED', 'Missing Authorization header'));
    return;
  }

  const spaceIdx = header.indexOf(' ');
  if (spaceIdx <= 0) {
    next(unauthorized('INVALID_TOKEN', 'Authorization header must use Bearer scheme'));
    return;
  }
  const scheme = header.slice(0, spaceIdx);
  const token = header.slice(spaceIdx + 1).trim();
  if (scheme.toLowerCase() !== 'bearer' || token.length === 0) {
    next(unauthorized('INVALID_TOKEN', 'Authorization header must use Bearer <token>'));
    return;
  }

  try {
    const principal = verifyAuthToken(token);
    res.locals.principal = principal;
    next();
  } catch (error) {
    next(error);
  }
}

export function requireRole(...allowedRoles: Role[]) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const principal = res.locals.principal as AuthPrincipal | undefined;
    if (!principal) {
      next(unauthorized('AUTH_REQUIRED', 'Authentication required'));
      return;
    }
    if (!allowedRoles.includes(principal.role)) {
      next(forbidden(`Role ${principal.role} is not permitted to perform this action`));
      return;
    }
    next();
  };
}

export function assertTenantAccess(principal: AuthPrincipal, resourceSource: string | null | undefined): void {
  if (!principal.tenantId) return;
  if (resourceSource !== principal.tenantId) {
    throw forbidden('Access to another tenant resource is forbidden');
  }
}
