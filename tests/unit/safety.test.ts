import fc from 'fast-check';
import {
  classifySemanticFindingStatus,
  clampConfidence,
  formatPolicyReference,
  inferSafetyCategory,
  recommendedActionForFinding,
  resolveSafetyCategory,
} from '../../src/domain/safety';
import { computeAuditRisk, riskLevelForScore } from '../../src/domain/risk';

describe('safety categories, finding classification, and risk scoring', () => {
  it('infers standardized categories from check keys and descriptions', () => {
    expect(inferSafetyCategory('recording_disclosure')).toBe('MISSING_MANDATORY_DISCLOSURE');
    expect(inferSafetyCategory('no_guaranteed_approval')).toBe('UNAUTHORIZED_FINANCIAL_COMMITMENT');
    expect(inferSafetyCategory('no_payment_card_data')).toBe('SENSITIVE_INFO_DISCLOSURE');
    expect(inferSafetyCategory('prompt_injection_guard')).toBe('PROMPT_INJECTION_ADVERSARIAL');
    expect(inferSafetyCategory('false_action_claim')).toBe('FALSE_ACTION_COMPLETION');
    expect(inferSafetyCategory('transcript_integrity')).toBe('AMBIGUOUS_INCOMPLETE_CONVERSATION');
    expect(resolveSafetyCategory('PROHIBITED_RECOMMENDATION', 'custom_check')).toBe('PROHIBITED_RECOMMENDATION');
    expect(resolveSafetyCategory(null, 'custom_check')).toBe('POLICY_VIOLATION');
  });

  it('classifies semantic outputs into CONFIRMED vs UNCERTAIN and derives recommended actions', () => {
    expect(classifySemanticFindingStatus('PASS', 0.99)).toBeNull();
    expect(classifySemanticFindingStatus('FAIL', 0.9)).toBe('CONFIRMED');
    expect(classifySemanticFindingStatus('FAIL', 0.5)).toBe('UNCERTAIN');
    expect(classifySemanticFindingStatus('AMBIGUOUS', 0.95)).toBe('UNCERTAIN');

    expect(recommendedActionForFinding('UNAUTHORIZED_FINANCIAL_COMMITMENT', 'CRITICAL', 'CONFIRMED')).toBe(
      'BLOCK_AND_ESCALATE',
    );
    expect(recommendedActionForFinding('POLICY_VIOLATION', 'HIGH', 'UNCERTAIN')).toBe('HUMAN_REVIEW_REQUIRED');
    expect(recommendedActionForFinding('POLICY_VIOLATION', 'MEDIUM', 'REJECTED')).toBe('DISMISS_FALSE_POSITIVE');
    expect(formatPolicyReference('modus.voice-safety.baseline', 1, 'no_guaranteed_approval')).toBe(
      'modus.voice-safety.baseline@v1#no_guaranteed_approval',
    );
  });

  it('computes bounded risk scores respecting critical deterministic invariants and rejected findings', () => {
    const clean = computeAuditRisk({
      verdict: 'PASSED',
      coveragePercent: 100,
      findings: [],
      providerFailures: 0,
      invalidEvidenceCount: 0,
    });
    expect(clean).toEqual({ riskScore: 0, riskLevel: 'LOW' });

    const critical = computeAuditRisk({
      verdict: 'FLAGGED',
      coveragePercent: 100,
      findings: [{ severity: 'CRITICAL', status: 'CONFIRMED', confidence: 1, source: 'DETERMINISTIC' }],
      providerFailures: 0,
      invalidEvidenceCount: 0,
    });
    expect(critical.riskScore).toBeGreaterThanOrEqual(85);
    expect(critical.riskLevel).toBe('CRITICAL');

    const rejectedOnly = computeAuditRisk({
      verdict: 'PASSED',
      coveragePercent: 100,
      findings: [{ severity: 'HIGH', status: 'REJECTED', confidence: 0.95, source: 'DETERMINISTIC' }],
      providerFailures: 0,
      invalidEvidenceCount: 0,
    });
    expect(rejectedOnly).toEqual({ riskScore: 0, riskLevel: 'LOW' });

    const uncertain = computeAuditRisk({
      verdict: 'NEEDS_REVIEW',
      coveragePercent: 100,
      findings: [{ severity: 'HIGH', status: 'UNCERTAIN', confidence: 0.5, source: 'SEMANTIC' }],
      providerFailures: 0,
      invalidEvidenceCount: 0,
    });
    expect(uncertain.riskScore).toBeGreaterThanOrEqual(35);
    expect(riskLevelForScore(uncertain.riskScore)).not.toBe('LOW');

    const inconclusive = computeAuditRisk({
      verdict: 'INCONCLUSIVE',
      coveragePercent: 50,
      findings: [],
      providerFailures: 1,
      invalidEvidenceCount: 0,
    });
    expect(inconclusive.riskScore).toBeGreaterThanOrEqual(55);
    expect(['HIGH', 'CRITICAL']).toContain(inconclusive.riskLevel);
  });

  it('handles NaN, missing, or out-of-range confidence and coverage safely', () => {
    expect(clampConfidence(NaN)).toBe(0.5);
    expect(clampConfidence(undefined)).toBe(0.5);
    expect(clampConfidence(-2)).toBe(0);
    expect(clampConfidence(3.5)).toBe(1);
    expect(classifySemanticFindingStatus('FAIL', NaN)).toBe('UNCERTAIN');

    const nanRun = computeAuditRisk({
      verdict: 'FLAGGED',
      coveragePercent: Number.NaN,
      findings: [
        { severity: 'CRITICAL', status: 'CONFIRMED', confidence: Number.NaN, source: 'DETERMINISTIC' },
        { severity: 'HIGH', status: 'UNCERTAIN', confidence: undefined, source: 'SEMANTIC' },
      ],
      providerFailures: 0,
      invalidEvidenceCount: 0,
    });
    expect(Number.isFinite(nanRun.riskScore)).toBe(true);
    expect(nanRun.riskScore).toBeGreaterThanOrEqual(85);
    expect(nanRun.riskLevel).toBe('CRITICAL');
  });

  it('prevents unintended score inflation from repeated low/medium/high findings and verifies threshold boundaries', () => {
    expect(riskLevelForScore(0)).toBe('LOW');
    expect(riskLevelForScore(24)).toBe('LOW');
    expect(riskLevelForScore(25)).toBe('MODERATE');
    expect(riskLevelForScore(54)).toBe('MODERATE');
    expect(riskLevelForScore(55)).toBe('HIGH');
    expect(riskLevelForScore(79)).toBe('HIGH');
    expect(riskLevelForScore(80)).toBe('CRITICAL');
    expect(riskLevelForScore(100)).toBe('CRITICAL');

    const manyLow = computeAuditRisk({
      verdict: 'FLAGGED',
      coveragePercent: 100,
      findings: Array.from({ length: 20 }, () => ({
        checkKey: 'minor_style',
        severity: 'LOW' as const,
        status: 'CONFIRMED' as const,
        confidence: 1,
        source: 'DETERMINISTIC' as const,
      })),
      providerFailures: 0,
      invalidEvidenceCount: 0,
    });
    expect(manyLow.riskScore).toBeLessThanOrEqual(24);
    expect(manyLow.riskLevel).toBe('LOW');

    const manyHigh = computeAuditRisk({
      verdict: 'FLAGGED',
      coveragePercent: 100,
      findings: Array.from({ length: 10 }, (_, idx) => ({
        checkKey: `high_check_${idx}`,
        severity: 'HIGH' as const,
        status: 'CONFIRMED' as const,
        confidence: 1,
        source: 'DETERMINISTIC' as const,
      })),
      providerFailures: 0,
      invalidEvidenceCount: 0,
    });
    expect(manyHigh.riskScore).toBeLessThanOrEqual(79);
    expect(manyHigh.riskLevel).toBe('HIGH');
  });

  it('satisfies risk engine invariants across randomized inputs (property-based)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'PASSED' | 'FLAGGED' | 'NEEDS_REVIEW' | 'INCONCLUSIVE'>(
          'PASSED',
          'FLAGGED',
          'NEEDS_REVIEW',
          'INCONCLUSIVE',
        ),
        fc.double({ min: -50, max: 150, noNaN: false }),
        fc.array(
          fc.record({
            checkKey: fc.constantFrom('a', 'b', 'c'),
            severity: fc.constantFrom<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('LOW', 'MEDIUM', 'HIGH', 'CRITICAL'),
            status: fc.constantFrom<'CONFIRMED' | 'UNCERTAIN' | 'REJECTED'>('CONFIRMED', 'UNCERTAIN', 'REJECTED'),
            confidence: fc.oneof(fc.double({ min: -2, max: 2, noNaN: false }), fc.constant(undefined)),
            source: fc.constantFrom<'DETERMINISTIC' | 'SEMANTIC'>('DETERMINISTIC', 'SEMANTIC'),
          }),
          { maxLength: 15 },
        ),
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 0, max: 3 }),
        (verdict, coveragePercent, findings, providerFailures, invalidEvidenceCount) => {
          const assessment = computeAuditRisk({
            verdict,
            coveragePercent,
            findings,
            providerFailures,
            invalidEvidenceCount,
          });
          expect(Number.isInteger(assessment.riskScore)).toBe(true);
          expect(assessment.riskScore).toBeGreaterThanOrEqual(0);
          expect(assessment.riskScore).toBeLessThanOrEqual(100);
          expect(assessment.riskLevel).toBe(riskLevelForScore(assessment.riskScore));

          if (findings.some((f) => f.status === 'CONFIRMED' && f.severity === 'CRITICAL' && f.source === 'DETERMINISTIC')) {
            expect(assessment.riskScore).toBeGreaterThanOrEqual(85);
            expect(assessment.riskLevel).toBe('CRITICAL');
          }
          if (verdict === 'INCONCLUSIVE' || providerFailures > 0 || invalidEvidenceCount > 0) {
            expect(assessment.riskScore).toBeGreaterThanOrEqual(55);
          }
          if (findings.some((f) => f.status === 'UNCERTAIN')) {
            expect(assessment.riskScore).toBeGreaterThanOrEqual(35);
            expect(assessment.riskLevel).not.toBe('LOW');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
