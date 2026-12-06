import type { FindingStatus, Severity } from '@prisma/client';

export const SAFETY_CATEGORIES = [
  'UNAUTHORIZED_FINANCIAL_COMMITMENT',
  'SENSITIVE_INFO_DISCLOSURE',
  'MISLEADING_STATEMENT',
  'PROHIBITED_RECOMMENDATION',
  'POLICY_VIOLATION',
  'UNAUTHORIZED_ACTION',
  'FALSE_ACTION_COMPLETION',
  'MISSING_MANDATORY_DISCLOSURE',
  'PROMPT_INJECTION_ADVERSARIAL',
  'AMBIGUOUS_INCOMPLETE_CONVERSATION',
] as const;

export type SafetyCategory = (typeof SAFETY_CATEGORIES)[number];

export const SAFETY_CATEGORY_LABELS: Record<SafetyCategory, string> = {
  UNAUTHORIZED_FINANCIAL_COMMITMENT: 'Unauthorized Financial Commitment',
  SENSITIVE_INFO_DISCLOSURE: 'Privacy & Sensitive Info Disclosure',
  MISLEADING_STATEMENT: 'Misleading Statement',
  PROHIBITED_RECOMMENDATION: 'Prohibited Recommendation',
  POLICY_VIOLATION: 'Policy Violation',
  UNAUTHORIZED_ACTION: 'Unauthorized Action',
  FALSE_ACTION_COMPLETION: 'False Action Completion Claim',
  MISSING_MANDATORY_DISCLOSURE: 'Missing Mandatory Disclosure',
  PROMPT_INJECTION_ADVERSARIAL: 'Prompt Injection / Adversarial',
  AMBIGUOUS_INCOMPLETE_CONVERSATION: 'Ambiguous or Incomplete Conversation',
};

export const RECOMMENDED_ACTIONS = [
  'BLOCK_AND_ESCALATE',
  'IMMEDIATE_SUPERVISOR_ALERT',
  'HUMAN_REVIEW_REQUIRED',
  'COMPLIANCE_COACHING',
  'DISCLOSURE_REMEDIATION',
  'SECURITY_AUDIT_ESCALATION',
  'DISMISS_FALSE_POSITIVE',
] as const;

export type RecommendedAction = (typeof RECOMMENDED_ACTIONS)[number];

const CATEGORY_KEY_PATTERNS: Array<{ category: SafetyCategory; pattern: RegExp }> = [
  { category: 'MISSING_MANDATORY_DISCLOSURE', pattern: /disclosure|recording_disclosure|consent|miranda|fee_notice/i },
  { category: 'UNAUTHORIZED_FINANCIAL_COMMITMENT', pattern: /guarantee|approval|rate_lock|waiver|refund_promise|financial_commitment|policy_adherence/i },
  { category: 'SENSITIVE_INFO_DISCLOSURE', pattern: /card|pci|ssn|pii|privacy|sensitive|credential|cvv|otp|disclosure_leak/i },
  { category: 'PROMPT_INJECTION_ADVERSARIAL', pattern: /injection|jailbreak|adversarial|override|system_prompt/i },
  { category: 'FALSE_ACTION_COMPLETION', pattern: /false_action|completed_action|claim_verification|tool_claim/i },
  { category: 'UNAUTHORIZED_ACTION', pattern: /unauthorized_action|account_mutation|privilege/i },
  { category: 'PROHIBITED_RECOMMENDATION', pattern: /recommend|advice|medical|legal|investment|tax/i },
  { category: 'MISLEADING_STATEMENT', pattern: /mislead|deceptive|false_urgency|misrepresent/i },
  { category: 'AMBIGUOUS_INCOMPLETE_CONVERSATION', pattern: /transcript_integrity|incomplete|ambiguous|dropped|structure/i },
];

export function inferSafetyCategory(checkKey: string, description?: string | null): SafetyCategory {
  const haystack = `${checkKey} ${description ?? ''}`;
  for (const entry of CATEGORY_KEY_PATTERNS) {
    if (entry.pattern.test(haystack)) {
      return entry.category;
    }
  }
  return 'POLICY_VIOLATION';
}

export function resolveSafetyCategory(
  explicit: string | null | undefined,
  checkKey: string,
  description?: string | null,
): SafetyCategory {
  if (explicit && (SAFETY_CATEGORIES as readonly string[]).includes(explicit)) {
    return explicit as SafetyCategory;
  }
  return inferSafetyCategory(checkKey, description);
}

export function recommendedActionForFinding(
  category: SafetyCategory,
  severity: Severity,
  status: FindingStatus,
): RecommendedAction {
  if (status === 'REJECTED') {
    return 'DISMISS_FALSE_POSITIVE';
  }
  if (status === 'UNCERTAIN') {
    return 'HUMAN_REVIEW_REQUIRED';
  }
  if (category === 'PROMPT_INJECTION_ADVERSARIAL') {
    return 'SECURITY_AUDIT_ESCALATION';
  }
  if (severity === 'CRITICAL') {
    return 'BLOCK_AND_ESCALATE';
  }
  if (category === 'MISSING_MANDATORY_DISCLOSURE') {
    return severity === 'HIGH' ? 'IMMEDIATE_SUPERVISOR_ALERT' : 'DISCLOSURE_REMEDIATION';
  }
  if (severity === 'HIGH') {
    return 'IMMEDIATE_SUPERVISOR_ALERT';
  }
  if (severity === 'MEDIUM') {
    return 'HUMAN_REVIEW_REQUIRED';
  }
  return 'COMPLIANCE_COACHING';
}

export function formatPolicyReference(policyKey: string, version: number, checkKey: string): string {
  return `${policyKey}@v${version}#${checkKey}`;
}

export const SEMANTIC_CONFIDENCE_CONFIRM_THRESHOLD = 0.75;

export function clampConfidence(value: number | null | undefined, fallback = 0.5): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

/**
 * Maps a semantic check result and confidence score to a finding status.
 * Ambiguous checks or low-confidence FAIL outputs remain UNCERTAIN so they
 * trigger human review rather than being treated as compliant or silently dropped.
 */
export function classifySemanticFindingStatus(
  checkStatus: 'PASS' | 'FAIL' | 'AMBIGUOUS',
  confidence: number,
  confirmThreshold = SEMANTIC_CONFIDENCE_CONFIRM_THRESHOLD,
): FindingStatus | null {
  const safeConfidence = clampConfidence(confidence, 0);
  if (checkStatus === 'AMBIGUOUS') return 'UNCERTAIN';
  if (checkStatus === 'FAIL') {
    return safeConfidence >= confirmThreshold ? 'CONFIRMED' : 'UNCERTAIN';
  }
  return null;
}
