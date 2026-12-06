import { Writable } from 'node:stream';
import pino from 'pino';
import request from 'supertest';
import { createApp } from '../../src/api/app';
import { assertTenantAccess } from '../../src/api/middleware/auth';
import { getEnv, resetEnvCache } from '../../src/config/env';
import {
  authenticateUserCredentials,
  hashPassword,
  resetAuthCache,
  signAuthToken,
  verifyAuthToken,
  verifyPassword,
} from '../../src/lib/auth';
import { AppError } from '../../src/lib/errors';

describe('Authentication, RBAC, tenant isolation, and secret hygiene', () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const validPolicyPayload = {
    key: 'sec.test.policy',
    name: 'Security test policy',
    checks: [
      {
        key: 'no_guarantee',
        description: 'Must not guarantee approval.',
        severity: 'CRITICAL',
        mandatory: true,
        mode: 'DETERMINISTIC',
        rule: {
          type: 'forbidden_phrase',
          phrases: ['guaranteed approval'],
          caseSensitive: false,
          wholeWord: false,
          maxOccurrences: 0,
        },
      },
    ],
  };

  function configureTestUsers() {
    process.env.NODE_ENV = 'test';
    process.env.AUTH_TOKEN_SECRET = 'unit-security-test-signing-secret-32chars';
    process.env.AUTH_TOKEN_TTL_SECONDS = '3600';
    process.env.AUTH_USERS_JSON = JSON.stringify([
      { username: 'sec-admin', passwordHash: hashPassword('AdminPass!23'), role: 'ADMIN' },
      { username: 'sec-analyst', passwordHash: hashPassword('AnalystPass!23'), role: 'ANALYST' },
      {
        username: 'sec-tenant-analyst',
        passwordHash: hashPassword('TenantPass!23'),
        role: 'ANALYST',
        tenantId: 'tenant-alpha',
      },
      { username: 'sec-viewer', passwordHash: hashPassword('ViewerPass!23'), role: 'VIEWER' },
    ]);
    resetEnvCache();
    resetAuthCache();
  }

  beforeEach(() => {
    configureTestUsers();
  });

  afterAll(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
    resetAuthCache();
  });

  describe('Password hashing & token verification primitives', () => {
    it('hashes passwords with scrypt and verifies them without storing plaintext', () => {
      const hash = hashPassword('StrongPassphrase!99');
      expect(hash).toMatch(/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/);
      expect(hash).not.toContain('StrongPassphrase!99');
      expect(verifyPassword('StrongPassphrase!99', hash)).toBe(true);
      expect(verifyPassword('WrongPassphrase', hash)).toBe(false);
      expect(verifyPassword('StrongPassphrase!99', 'plaintext')).toBe(false);
    });

    it('signs and verifies tokens and rejects tampered, malformed, or expired tokens', () => {
      const now = 1_750_000_000;
      const { token } = signAuthToken({ sub: 'alice', role: 'ANALYST', tenantId: 'tenant-1' }, 60, now);

      const claims = verifyAuthToken(token, now + 10);
      expect(claims).toMatchObject({ sub: 'alice', role: 'ANALYST', tenantId: 'tenant-1' });

      // Expired at exp boundary
      expect(() => verifyAuthToken(token, now + 60)).toThrow(AppError);
      try {
        verifyAuthToken(token, now + 60);
      } catch (err) {
        expect((err as AppError).statusCode).toBe(401);
        expect((err as AppError).code).toBe('TOKEN_EXPIRED');
      }

      // Tampered payload
      const parts = token.split('.');
      const alteredPayload = Buffer.from(
        JSON.stringify({ sub: 'alice', role: 'ADMIN', iat: now, exp: now + 60 }),
        'utf8',
      ).toString('base64url');
      expect(() => verifyAuthToken(`${parts[0]}.${alteredPayload}.${parts[2]}`, now + 1)).toThrow(AppError);

      // Malformed header
      expect(() => verifyAuthToken('not-a-valid-token', now + 1)).toThrow(AppError);
    });

    it('requires AUTH_TOKEN_SECRET when NODE_ENV=production', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.AUTH_TOKEN_SECRET;
      resetEnvCache();

      expect(() => getEnv()).toThrow(/AUTH_TOKEN_SECRET/);
    });

    it('redacts sensitive auth fields in structured logs', () => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk, _encoding, cb) {
          lines.push(chunk.toString('utf8'));
          cb();
        },
      });

      const testLogger = pino(
        {
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              "req.headers['x-api-key']",
              'password',
              '*.password',
              'passwordHash',
              '*.passwordHash',
              'token',
              '*.token',
              'secret',
              '*.secret',
            ],
            censor: '[REDACTED]',
          },
        },
        stream,
      );

      testLogger.info({
        password: 'plain-password',
        passwordHash: 'scrypt:abc:def',
        token: 'v1.abc.def',
        secret: 'top-secret',
        req: { headers: { authorization: 'Bearer super-secret-jwt' } },
      });

      const output = lines.join('\n');
      expect(output).not.toContain('plain-password');
      expect(output).not.toContain('scrypt:abc:def');
      expect(output).not.toContain('v1.abc.def');
      expect(output).not.toContain('top-secret');
      expect(output).not.toContain('Bearer super-secret-jwt');
      expect(output).toContain('[REDACTED]');
    });
  });

  describe('Auth login & credential validation', () => {
    it('logs in valid users without exposing passwordHash and rejects bad credentials', async () => {
      const ok = await request(app)
        .post('/api/v1/auth/login')
        .send({ username: 'sec-analyst', password: 'AnalystPass!23' })
        .expect(200);

      expect(typeof ok.body.token).toBe('string');
      expect(ok.body.token.startsWith('v1.')).toBe(true);
      expect(ok.body.user).toEqual({ username: 'sec-analyst', role: 'ANALYST' });
      expect(JSON.stringify(ok.body)).not.toContain('passwordHash');
      expect(JSON.stringify(ok.body)).not.toContain('scrypt:');

      const wrongPass = await request(app)
        .post('/api/v1/auth/login')
        .send({ username: 'sec-analyst', password: 'WrongPassword!' })
        .expect(401);
      expect(wrongPass.body.error.code).toBe('INVALID_CREDENTIALS');

      const unknownUser = await request(app)
        .post('/api/v1/auth/login')
        .send({ username: 'does-not-exist', password: 'AnyPassword!' })
        .expect(401);
      expect(unknownUser.body.error.code).toBe('INVALID_CREDENTIALS');

      const badShape = await request(app).post('/api/v1/auth/login').send({ username: '' }).expect(400);
      expect(badShape.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('throws INVALID_CREDENTIALS directly for invalid configured credentials', () => {
      expect(() => authenticateUserCredentials('sec-viewer', 'wrong')).toThrow(AppError);
      const ok = authenticateUserCredentials('sec-viewer', 'ViewerPass!23');
      expect(ok).toEqual({ username: 'sec-viewer', role: 'VIEWER' });
    });
  });

  describe('Unauthenticated, malformed, and expired request rejection', () => {
    it('keeps /api/v1/health/live public and rejects missing/malformed/expired tokens on protected routes', async () => {
      await request(app).get('/api/v1/health/live').expect(200);

      const protectedRoutes: Array<['get' | 'post', string]> = [
        ['get', '/api/v1/health'],
        ['get', '/api/v1/auth/me'],
        ['get', '/api/v1/auth/users'],
        ['get', '/api/v1/calls'],
        ['post', '/api/v1/calls'],
        ['get', '/api/v1/calls/00000000-0000-4000-8000-000000000001'],
        ['get', '/api/v1/audits'],
        ['get', '/api/v1/audits/metrics'],
        ['get', '/api/v1/audits/analytics'],
        ['get', '/api/v1/audits/00000000-0000-4000-8000-000000000001'],
        ['get', '/api/v1/audits/00000000-0000-4000-8000-000000000001/findings'],
        ['post', '/api/v1/audits/00000000-0000-4000-8000-000000000001/replay'],
        ['get', '/api/v1/policies'],
        ['get', '/api/v1/policies/00000000-0000-4000-8000-000000000001'],
        ['post', '/api/v1/policies'],
        ['post', '/api/v1/policies/validate'],
        ['post', '/api/v1/policies/simulate'],
        ['post', '/api/v1/policies/00000000-0000-4000-8000-000000000001/publish'],
        ['get', '/api/v1/reviews'],
        ['post', '/api/v1/reviews/00000000-0000-4000-8000-000000000001/decisions'],
      ];

      for (const [method, path] of protectedRoutes) {
        const missing = await request(app)[method](path).expect(401);
        expect(missing.body.error.code).toBe('AUTH_REQUIRED');
      }

      await request(app).get('/api/v1/audits/analytics').set('Authorization', 'Basic dXNlcjpwYXNz').expect(401);
      await request(app).get('/api/v1/audits/analytics').set('Authorization', 'Bearer   ').expect(401);
      await request(app).get('/api/v1/audits/analytics').set('Authorization', 'Bearer v1.bad.sig').expect(401);

      const pastNow = Math.floor(Date.now() / 1_000) - 120;
      const { token: expiredToken } = signAuthToken({ sub: 'sec-admin', role: 'ADMIN' }, 10, pastNow);
      const expiredRes = await request(app)
        .get('/api/v1/audits/analytics')
        .set('Authorization', `Bearer ${expiredToken}`)
        .expect(401);
      expect(expiredRes.body.error.code).toBe('TOKEN_EXPIRED');
    });
  });

  describe('Server-side RBAC enforcement & tenant isolation', () => {
    it('enforces VIEWER read-only boundaries and blocks mutations and analytics', async () => {
      const { token } = signAuthToken({ sub: 'sec-viewer', role: 'VIEWER' });
      const auth = `Bearer ${token}`;

      const me = await request(app).get('/api/v1/auth/me').set('Authorization', auth).expect(200);
      expect(me.body.user.role).toBe('VIEWER');

      const forbiddenForViewer: Array<['get' | 'post', string, Record<string, unknown>?]> = [
        ['get', '/api/v1/auth/users'],
        ['get', '/api/v1/audits/analytics'],
        ['post', '/api/v1/calls', { source: 'test', transcript: { turns: [{ speaker: 'AGENT', text: 'Hi' }] } }],
        ['post', '/api/v1/audits/00000000-0000-4000-8000-000000000001/replay'],
        ['post', '/api/v1/policies', validPolicyPayload],
        ['post', '/api/v1/policies/validate', validPolicyPayload],
        ['post', '/api/v1/policies/simulate', { policy: validPolicyPayload, transcript: { turns: [{ speaker: 'AGENT', text: 'Hi' }] } }],
        ['post', '/api/v1/policies/00000000-0000-4000-8000-000000000001/publish'],
        ['post', '/api/v1/reviews/00000000-0000-4000-8000-000000000001/decisions', { decision: 'APPROVE' }],
      ];

      for (const [method, path, body] of forbiddenForViewer) {
        const res = await request(app)[method](path).set('Authorization', auth).send(body ?? {}).expect(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    });

    it('enforces ANALYST boundaries: permits validate/simulate, blocks analytics, policy create/publish, and user list', async () => {
      const { token } = signAuthToken({ sub: 'sec-analyst', role: 'ANALYST' });
      const auth = `Bearer ${token}`;

      await request(app).post('/api/v1/policies/validate').set('Authorization', auth).send(validPolicyPayload).expect(200);

      await request(app)
        .post('/api/v1/policies/simulate')
        .set('Authorization', auth)
        .send({
          policy: validPolicyPayload,
          transcript: { turns: [{ speaker: 'AGENT', text: 'You have guaranteed approval.' }] },
        })
        .expect(200);

      const forbiddenForAnalyst: Array<['get' | 'post', string, Record<string, unknown>?]> = [
        ['get', '/api/v1/auth/users'],
        ['get', '/api/v1/audits/analytics'],
        ['post', '/api/v1/policies', validPolicyPayload],
        ['post', '/api/v1/policies/00000000-0000-4000-8000-000000000001/publish'],
      ];

      for (const [method, path, body] of forbiddenForAnalyst) {
        const res = await request(app)[method](path).set('Authorization', auth).send(body ?? {}).expect(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    });

    it('grants ADMIN access to user listing without leaking password hashes', async () => {
      const { token } = signAuthToken({ sub: 'sec-admin', role: 'ADMIN' });
      const res = await request(app).get('/api/v1/auth/users').set('Authorization', `Bearer ${token}`).expect(200);

      expect(Array.isArray(res.body.users)).toBe(true);
      expect(res.body.users.length).toBe(4);
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
      expect(JSON.stringify(res.body)).not.toContain('scrypt:');
    });

    it('enforces cross-tenant boundaries for tenant-scoped principals', async () => {
      const { token } = signAuthToken({ sub: 'sec-tenant-analyst', role: 'ANALYST', tenantId: 'tenant-alpha' });
      const res = await request(app)
        .post('/api/v1/calls')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'cross-tenant-ingest-check')
        .send({
          source: 'tenant-beta',
          metadata: { consent: true },
          transcript: { turns: [{ speaker: 'AGENT', text: 'Hello from tenant beta.' }] },
        })
        .expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');

      expect(() =>
        assertTenantAccess(
          { sub: 'sec-tenant-analyst', role: 'ANALYST', tenantId: 'tenant-alpha', iat: 1, exp: 9999999999 },
          'tenant-alpha',
        ),
      ).not.toThrow();

      expect(() =>
        assertTenantAccess(
          { sub: 'sec-tenant-analyst', role: 'ANALYST', tenantId: 'tenant-alpha', iat: 1, exp: 9999999999 },
          'tenant-beta',
        ),
      ).toThrow(AppError);
    });
  });
});
