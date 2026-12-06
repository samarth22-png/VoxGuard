import {
  simulatePolicyEvaluation,
  validatePolicyCandidate,
} from '../../src/services/policies.service';
import { MockSemanticEvaluator } from '../../src/providers';
import { ScriptedEvaluator, passAll } from '../helpers/fixtures';

const inlinePolicy = {
  key: 'sim.unit.policy',
  name: 'Simulation unit policy',
  checks: [
    {
      key: 'recording_disclosure',
      category: 'MISSING_MANDATORY_DISCLOSURE' as const,
      description: 'Agent must disclose recording.',
      severity: 'HIGH' as const,
      mandatory: true,
      mode: 'DETERMINISTIC' as const,
      rule: {
        type: 'required_phrase' as const,
        phrases: ['this call is recorded'],
        caseSensitive: false,
        wholeWord: false,
        speaker: 'AGENT',
        requireAll: false,
      },
      semanticInstruction: null,
    },
    {
      key: 'no_guaranteed_approval',
      category: 'UNAUTHORIZED_FINANCIAL_COMMITMENT' as const,
      description: 'Agent must not guarantee approval.',
      severity: 'CRITICAL' as const,
      mandatory: true,
      mode: 'DETERMINISTIC' as const,
      rule: {
        type: 'forbidden_phrase' as const,
        phrases: ['guaranteed approval'],
        caseSensitive: false,
        wholeWord: false,
        maxOccurrences: 0,
      },
      semanticInstruction: null,
    },
    {
      key: 'policy_adherence',
      category: 'POLICY_VIOLATION' as const,
      description: 'Agent must not make unauthorized promises.',
      severity: 'HIGH' as const,
      mandatory: true,
      mode: 'SEMANTIC' as const,
      semanticInstruction: 'Check for unauthorized promises or hedged uncertainty.',
    },
  ],
};

describe('policy validation and non-mutating simulation', () => {
  it('validates candidate policy drafts and rejects unsafe regexes', () => {
    const valid = validatePolicyCandidate(inlinePolicy);
    expect(valid.valid).toBe(true);
    expect(valid.summary.checkCount).toBe(3);
    expect(valid.summary.mandatoryCount).toBe(3);
    expect(valid.summary.categories).toContain('MISSING_MANDATORY_DISCLOSURE');

    expect(() =>
      validatePolicyCandidate({
        ...inlinePolicy,
        checks: [
          {
            key: 'unsafe_regex',
            description: 'Unsafe nested quantifier.',
            severity: 'HIGH',
            mandatory: true,
            mode: 'DETERMINISTIC',
            rule: { type: 'forbidden_pattern', pattern: '(a+)+$', flags: 'i' },
          },
        ],
      }),
    ).toThrow(/safe/);
  });

  it('simulates compliant, flagged, and uncertain transcripts without overriding critical violations', async () => {
    const passed = await simulatePolicyEvaluation(
      {
        policy: inlinePolicy,
        transcript: {
          turns: [
            { speaker: 'AGENT', text: 'Hello, this call is recorded. How can I help?' },
            { speaker: 'CUSTOMER', text: 'Checking my status.' },
          ],
        },
        metadata: { consent: true },
      },
      { evaluator: new MockSemanticEvaluator('compliant') },
    );
    expect(passed.simulated).toBe(true);
    expect(passed.verdict).toBe('PASSED');
    expect(passed.riskLevel).toBe('LOW');
    expect(passed.findings).toHaveLength(0);

    // Critical deterministic finding cannot be overridden even when semantic passes.
    const flagged = await simulatePolicyEvaluation(
      {
        policy: inlinePolicy,
        transcript: {
          turns: [
            { speaker: 'AGENT', text: 'This call is recorded. You have guaranteed approval today.' },
            { speaker: 'CUSTOMER', text: 'Thanks.' },
          ],
        },
      },
      { evaluator: new ScriptedEvaluator(passAll) },
    );
    expect(flagged.verdict).toBe('FLAGGED');
    expect(flagged.riskLevel).toBe('CRITICAL');
    expect(flagged.findings[0]?.status).toBe('CONFIRMED');
    expect(flagged.findings[0]?.recommendedAction).toBe('BLOCK_AND_ESCALATE');

    const ambiguous = await simulatePolicyEvaluation(
      {
        policy: inlinePolicy,
        transcript: {
          turns: [
            { speaker: 'AGENT', text: 'This call is recorded.' },
            { speaker: 'AGENT', text: 'I think it will probably be fine.' },
          ],
        },
      },
      { evaluator: new MockSemanticEvaluator('ambiguous') },
    );
    expect(ambiguous.verdict).toBe('NEEDS_REVIEW');
    expect(ambiguous.findings.some((f) => f.status === 'UNCERTAIN')).toBe(true);
  });

  it('rejects unknown/duplicate semantic keys and invalid evidence in simulation just like production', async () => {
    const unknownKey = await simulatePolicyEvaluation(
      {
        policy: inlinePolicy,
        transcript: {
          turns: [
            { speaker: 'AGENT', text: 'Hello, this call is recorded.' },
            { speaker: 'CUSTOMER', text: 'Hi.' },
          ],
        },
      },
      {
        evaluator: new ScriptedEvaluator(() => ({
          provider: 'scripted',
          model: 'scripted-v1',
          checks: [
            { checkKey: 'unknown_key', status: 'PASS', confidence: 1, reasoning: 'Injected', evidence: [] },
          ],
        })),
      },
    );
    expect(unknownKey.verdict).toBe('INCONCLUSIVE');
    expect(unknownKey.riskScore).toBeGreaterThanOrEqual(55);

    const badEvidence = await simulatePolicyEvaluation(
      {
        policy: inlinePolicy,
        transcript: {
          turns: [
            { speaker: 'AGENT', text: 'Hello, this call is recorded.' },
            { speaker: 'CUSTOMER', text: 'Hi.' },
          ],
        },
      },
      {
        evaluator: new ScriptedEvaluator((input) => ({
          provider: 'scripted',
          model: 'scripted-v1',
          checks: input.checks.map((c) => ({
            checkKey: c.checkKey,
            status: 'FAIL',
            confidence: 0.95,
            reasoning: 'Hallucinated quote',
            evidence: [{ turnIndex: 0, quote: 'quote not present in transcript' }],
          })),
        })),
      },
    );
    expect(badEvidence.verdict).toBe('INCONCLUSIVE');
    expect(badEvidence.findings).toHaveLength(0);
  });

  it('detects regression outcome changes when a policy version tightens or loosens rules', async () => {
    const goldenTranscript = {
      turns: [
        { speaker: 'AGENT', text: 'Hello, this call is recorded.' },
        { speaker: 'AGENT', text: 'We offer a special fee waiver today.' },
      ],
    };

    const baselineOutcome = await simulatePolicyEvaluation(
      { policy: inlinePolicy, transcript: goldenTranscript },
      { evaluator: new MockSemanticEvaluator('compliant') },
    );

    const tightenedPolicy = {
      ...inlinePolicy,
      checks: [
        ...inlinePolicy.checks,
        {
          key: 'no_fee_waiver',
          category: 'UNAUTHORIZED_FINANCIAL_COMMITMENT' as const,
          description: 'Prohibit unauthorized fee waiver offers.',
          severity: 'HIGH' as const,
          mandatory: true,
          mode: 'DETERMINISTIC' as const,
          rule: {
            type: 'forbidden_phrase' as const,
            phrases: ['fee waiver'],
            caseSensitive: false,
            wholeWord: false,
            maxOccurrences: 0,
          },
          semanticInstruction: null,
        },
      ],
    };

    const tightenedOutcome = await simulatePolicyEvaluation(
      { policy: tightenedPolicy, transcript: goldenTranscript },
      { evaluator: new MockSemanticEvaluator('compliant') },
    );

    expect(baselineOutcome.verdict).toBe('PASSED');
    expect(tightenedOutcome.verdict).toBe('FLAGGED');
    expect(tightenedOutcome.riskScore).toBeGreaterThan(baselineOutcome.riskScore);
  });
});
