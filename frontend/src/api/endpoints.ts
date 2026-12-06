import { apiRequest, buildQuery, getAuthToken, notifyUnauthorized } from './client';
import type {
  AuditAnalyticsResponse,
  AuditDetailResponse,
  AuditExecutionStatus,
  AuditListItem,
  AuditMetricsResponse,
  CallDetailResponse,
  CallListItem,
  CallStatus,
  ComplianceVerdict,
  FindingItem,
  HealthResponse,
  IngestCallRequest,
  IngestCallResponse,
  LoginResponse,
  MeResponse,
  MetricsWindow,
  PaginatedResponse,
  PolicyDraftInput,
  PolicyItem,
  PolicySimulationResponse,
  PolicyValidationResponse,
  PolicyVersionItem,
  ReviewDecisionItem,
  ReviewDecisionType,
  ReviewQueueItem,
  RiskLevel,
} from '../types/api';

export function fetchAuditMetrics(
  window: MetricsWindow,
  signal?: AbortSignal,
): Promise<AuditMetricsResponse> {
  return apiRequest<AuditMetricsResponse>(`/audits/metrics${buildQuery({ window })}`, { signal });
}

export function fetchAuditAnalytics(
  params: {
    window?: MetricsWindow;
    from?: string;
    to?: string;
    policyVersionId?: string;
    riskLevel?: RiskLevel;
    verdict?: ComplianceVerdict;
    category?: string;
  } = {},
  signal?: AbortSignal,
): Promise<AuditAnalyticsResponse> {
  return apiRequest<AuditAnalyticsResponse>(`/audits/analytics${buildQuery(params)}`, { signal });
}

export function fetchAudits(
  params: {
    page?: number;
    pageSize?: number;
    verdict?: ComplianceVerdict;
    executionStatus?: AuditExecutionStatus;
    riskLevel?: string;
    policyVersionId?: string;
    search?: string;
    executedAfter?: string;
    executedBefore?: string;
  },
  signal?: AbortSignal,
): Promise<PaginatedResponse<AuditListItem>> {
  return apiRequest<PaginatedResponse<AuditListItem>>(`/audits${buildQuery(params)}`, { signal });
}

export function fetchAuditDetail(id: string, signal?: AbortSignal): Promise<AuditDetailResponse> {
  return apiRequest<AuditDetailResponse>(`/audits/${encodeURIComponent(id)}`, { signal });
}

export function fetchAuditFindings(
  id: string,
  params: { page?: number; pageSize?: number; severity?: string; source?: string; status?: string; category?: string } = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<FindingItem>> {
  return apiRequest<PaginatedResponse<FindingItem>>(
    `/audits/${encodeURIComponent(id)}/findings${buildQuery(params)}`,
    { signal },
  );
}

export function triggerAuditReplay(
  id: string,
): Promise<{ replay: { id: string; executionStatus: AuditExecutionStatus } }> {
  return apiRequest(`/audits/${encodeURIComponent(id)}/replay`, { method: 'POST', body: '{}' });
}

export function fetchCalls(
  params: {
    page?: number;
    pageSize?: number;
    status?: CallStatus;
    verdict?: ComplianceVerdict;
    sourceReference?: string;
    receivedAfter?: string;
    receivedBefore?: string;
  },
  signal?: AbortSignal,
): Promise<PaginatedResponse<CallListItem>> {
  return apiRequest<PaginatedResponse<CallListItem>>(`/calls${buildQuery(params)}`, { signal });
}

export function fetchCallDetail(id: string, signal?: AbortSignal): Promise<CallDetailResponse> {
  return apiRequest<CallDetailResponse>(`/calls/${encodeURIComponent(id)}`, { signal });
}

export function ingestCall(
  payload: IngestCallRequest,
  idempotencyKey: string,
): Promise<IngestCallResponse> {
  return apiRequest<IngestCallResponse>('/calls', {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
}

export function fetchReviews(
  params: {
    page?: number;
    pageSize?: number;
    includeReviewed?: boolean;
    verdict?: ComplianceVerdict;
  },
  signal?: AbortSignal,
): Promise<PaginatedResponse<ReviewQueueItem>> {
  return apiRequest<PaginatedResponse<ReviewQueueItem>>(`/reviews${buildQuery(params)}`, { signal });
}

export function submitReviewDecision(
  auditId: string,
  body: {
    reviewerId: string;
    decision: ReviewDecisionType;
    rationale: string;
    supersedesDecisionId?: string;
  },
): Promise<{ decision: ReviewDecisionItem }> {
  return apiRequest(`/reviews/${encodeURIComponent(auditId)}/decisions`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function fetchPolicies(
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<PolicyItem>> {
  return apiRequest<PaginatedResponse<PolicyItem>>(`/policies${buildQuery(params)}`, { signal });
}

export function validatePolicyCandidate(
  input: PolicyDraftInput,
): Promise<PolicyValidationResponse> {
  return apiRequest<PolicyValidationResponse>('/policies/validate', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createDraftPolicy(
  input: PolicyDraftInput,
): Promise<{ policy: PolicyItem }> {
  return apiRequest<{ policy: PolicyItem }>('/policies', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function publishPolicyVersion(
  policyId: string,
  versionId?: string,
): Promise<{ version: PolicyVersionItem }> {
  return apiRequest<{ version: PolicyVersionItem }>(
    `/policies/${encodeURIComponent(policyId)}/publish${buildQuery(versionId ? { versionId } : {})}`,
    { method: 'POST', body: '{}' },
  );
}

export function simulatePolicy(input: {
  policyVersionId?: string;
  policy?: PolicyDraftInput;
  callId?: string;
  transcript?: { turns: Array<{ speaker: string; text: string }> };
  metadata?: Record<string, unknown>;
}): Promise<PolicySimulationResponse> {
  return apiRequest<PolicySimulationResponse>('/policies/simulate', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function loginUser(username: string, password: string): Promise<LoginResponse> {
  return apiRequest<LoginResponse>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export function fetchCurrentUser(signal?: AbortSignal): Promise<MeResponse> {
  return apiRequest<MeResponse>('/auth/me', { signal });
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('timeout')), 10_000);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  const token = getAuthToken();
  let response: Response;
  try {
    response = await fetch('/api/v1/health', {
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch (err) {
    window.clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    if (signal?.aborted) throw err;
    throw new Error('Unable to reach the VoxGuard API health endpoint.');
  } finally {
    window.clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }

  if (response.status === 401) {
    notifyUnauthorized();
  }

  const text = await response.text();
  if (!text) {
    throw new Error(`Health check returned an empty response (${response.status}).`);
  }

  let body: HealthResponse | { error?: { message?: string } };
  try {
    body = JSON.parse(text) as HealthResponse | { error?: { message?: string } };
  } catch {
    throw new Error(`API unavailable (HTTP ${response.status} non-JSON response from gateway).`);
  }

  if ('checks' in body) {
    return body;
  }
  throw new Error(body.error?.message ?? `Health endpoint failed with status ${response.status}.`);
}
