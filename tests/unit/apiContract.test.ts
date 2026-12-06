import request from 'supertest';
import { createApp } from '../../src/api/app';
import { signAuthToken } from '../../src/lib/auth';

describe('API validation, error handling, and security headers (no DB required)', () => {
  const app = createApp();
  const { token: adminToken } = signAuthToken({ sub: 'contract-admin', role: 'ADMIN' });
  const authHeader = `Bearer ${adminToken}`;

  it('sets defensive security headers and returns liveness status', async () => {
    const res = await request(app).get('/api/v1/health/live').expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('rejects reversed or oversized analytics date ranges with 400 VALIDATION_ERROR', async () => {
    const reversed = await request(app)
      .get('/api/v1/audits/analytics?from=2026-12-10T00:00:00.000Z&to=2026-12-01T00:00:00.000Z')
      .set('Authorization', authHeader)
      .expect(400);
    expect(reversed.body.error.code).toBe('VALIDATION_ERROR');

    const tooWide = await request(app)
      .get('/api/v1/audits/analytics?from=2024-01-01T00:00:00.000Z&to=2026-12-06T00:00:00.000Z')
      .set('Authorization', authHeader)
      .expect(400);
    expect(tooWide.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('validates candidate policies via POST /api/v1/policies/validate and rejects malformed input', async () => {
    const ok = await request(app)
      .post('/api/v1/policies/validate')
      .set('Authorization', authHeader)
      .send({
        key: 'unit.api.policy',
        name: 'API validated policy',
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
      })
      .expect(200);
    expect(ok.body.valid).toBe(true);
    expect(ok.body.summary.mandatoryCount).toBe(1);

    const bad = await request(app)
      .post('/api/v1/policies/validate')
      .set('Authorization', authHeader)
      .send({ key: 'INVALID' })
      .expect(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('runs inline policy simulation via POST /api/v1/policies/simulate without DB', async () => {
    const res = await request(app)
      .post('/api/v1/policies/simulate')
      .set('Authorization', authHeader)
      .send({
        policy: {
          key: 'inline.api.sim',
          name: 'Inline API sim',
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
        },
        transcript: {
          turns: [{ speaker: 'AGENT', text: 'You have guaranteed approval today.' }],
        },
      })
      .expect(200);
    expect(res.body.simulated).toBe(true);
    expect(res.body.verdict).toBe('FLAGGED');
    expect(res.body.riskLevel).toBe('CRITICAL');
  });
});
