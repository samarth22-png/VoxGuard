import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { unauthorized } from './errors';

export const ROLES = ['ADMIN', 'ANALYST', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];

export interface AuthPrincipal {
  sub: string;
  role: Role;
  tenantId?: string;
  iat: number;
  exp: number;
}

const configuredUserSchema = z
  .object({
    username: z.string().trim().min(1).max(100),
    passwordHash: z.string().regex(/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/i, 'Invalid scrypt password hash format'),
    role: z.enum(ROLES),
    tenantId: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export type ConfiguredUser = z.infer<typeof configuredUserSchema>;

// Process-local random fallback secret used ONLY in non-production environments
// when AUTH_TOKEN_SECRET is omitted (e.g., isolated unit tests). Never hardcoded.
let ephemeralDevSecret: Buffer | undefined;

function getTokenSigningSecret(): Buffer {
  const env = getEnv();
  if (env.AUTH_TOKEN_SECRET) {
    return Buffer.from(env.AUTH_TOKEN_SECRET, 'utf8');
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('AUTH_TOKEN_SECRET is required in production');
  }
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = randomBytes(32);
  }
  return ephemeralDevSecret;
}

/** Test helper: reset cached ephemeral signing secret when env changes. */
export function resetAuthCache(): void {
  ephemeralDevSecret = undefined;
}

export function hashPassword(password: string, saltHex = randomBytes(16).toString('hex')): string {
  const derived = scryptSync(password, Buffer.from(saltHex, 'hex'), 64).toString('hex');
  return `scrypt:${saltHex}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const saltHex = parts[1]!;
  const expectedHex = parts[2]!;
  if (!/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{128}$/i.test(expectedHex)) {
    return false;
  }
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

// Precomputed dummy scrypt hash so unknown usernames take comparable time to verify.
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(24).toString('hex'));

export function loadConfiguredUsers(): ConfiguredUser[] {
  const env = getEnv();
  if (!env.AUTH_USERS_JSON) {
    return [];
  }
  const parsed = JSON.parse(env.AUTH_USERS_JSON) as unknown;
  return z.array(configuredUserSchema).parse(parsed);
}

export function authenticateUserCredentials(username: string, password: string): Omit<ConfiguredUser, 'passwordHash'> {
  const users = loadConfiguredUsers();
  const normalized = username.trim().toLowerCase();
  const matched = users.find((u) => u.username.toLowerCase() === normalized);

  if (!matched) {
    // Perform constant-work dummy verification to reduce timing differences.
    verifyPassword(password, DUMMY_PASSWORD_HASH);
    throw unauthorized('INVALID_CREDENTIALS', 'Invalid username or password');
  }

  const ok = verifyPassword(password, matched.passwordHash);
  if (!ok) {
    throw unauthorized('INVALID_CREDENTIALS', 'Invalid username or password');
  }

  return {
    username: matched.username,
    role: matched.role,
    ...(matched.tenantId ? { tenantId: matched.tenantId } : {}),
  };
}

const tokenPayloadSchema = z
  .object({
    sub: z.string().min(1).max(200),
    role: z.enum(ROLES),
    tenantId: z.string().min(1).max(100).optional(),
    iat: z.number().int().nonnegative(),
    exp: z.number().int().positive(),
  })
  .strict();

export function signAuthToken(
  input: { sub: string; role: Role; tenantId?: string },
  ttlSeconds?: number,
  nowSeconds = Math.floor(Date.now() / 1_000),
): { token: string; expiresAt: string } {
  const env = getEnv();
  const ttl = ttlSeconds ?? env.AUTH_TOKEN_TTL_SECONDS;
  const payload = {
    sub: input.sub,
    role: input.role,
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    iat: nowSeconds,
    exp: nowSeconds + ttl,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `v1.${encodedPayload}`;
  const sig = createHmac('sha256', getTokenSigningSecret()).update(signingInput).digest('base64url');
  return {
    token: `${signingInput}.${sig}`,
    expiresAt: new Date(payload.exp * 1_000).toISOString(),
  };
}

export function verifyAuthToken(
  token: string,
  nowSeconds = Math.floor(Date.now() / 1_000),
): AuthPrincipal {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) {
    throw unauthorized('INVALID_TOKEN', 'Malformed authentication token');
  }

  const signingInput = `${parts[0]}.${parts[1]}`;
  const expectedSig = createHmac('sha256', getTokenSigningSecret()).update(signingInput).digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(parts[2], 'base64url');
  } catch {
    throw unauthorized('INVALID_TOKEN', 'Malformed authentication token signature');
  }
  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    throw unauthorized('INVALID_TOKEN', 'Invalid authentication token signature');
  }

  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw unauthorized('INVALID_TOKEN', 'Malformed authentication token payload');
  }

  const parsed = tokenPayloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw unauthorized('INVALID_TOKEN', 'Invalid authentication token claims');
  }

  if (parsed.data.exp <= nowSeconds) {
    throw unauthorized('TOKEN_EXPIRED', 'Authentication token has expired');
  }

  return parsed.data;
}
