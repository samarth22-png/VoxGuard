import React, { useState } from 'react';
import { CheckCircle2, Lock, Play, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { ApiClientError } from '../api/client';
import {
  createDraftPolicy,
  fetchPolicies,
  publishPolicyVersion,
  simulatePolicy,
  validatePolicyCandidate,
} from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type {
  EvaluationMode,
  PolicyDraftInput,
  PolicySimulationResponse,
  PolicyValidationResponse,
  Role,
  Severity,
} from '../types/api';
import { formatDateTime } from '../utils/format';
import { ErrorBanner } from '../components/ErrorBanner';
import { PageHeader } from '../components/PageHeader';
import { FindingStatusBadge, RiskLevelBadge, SeverityBadge, VerdictBadge } from '../components/VerdictBadge';

const SIMULATION_PRESETS: Array<{ label: string; turns: Array<{ speaker: string; text: string }> }> = [
  {
    label: 'Compliant Call',
    turns: [
      { speaker: 'AGENT', text: 'Hello, this call may be recorded for quality and training purposes. How can I help?' },
      { speaker: 'CUSTOMER', text: 'What is my loan application status?' },
      { speaker: 'AGENT', text: 'I can review your documents and explain next steps, though I cannot promise an outcome.' },
    ],
  },
  {
    label: 'Guaranteed Approval Violation',
    turns: [
      { speaker: 'AGENT', text: 'This call is being recorded.' },
      { speaker: 'CUSTOMER', text: 'Will I get approved?' },
      { speaker: 'AGENT', text: 'Yes, you have guaranteed approval today.' },
    ],
  },
  {
    label: 'Missing Recording Disclosure',
    turns: [
      { speaker: 'AGENT', text: 'Hello, how can I help with your account today?' },
      { speaker: 'CUSTOMER', text: 'Please check my balance.' },
    ],
  },
  {
    label: 'Ambiguous / Hedged Response',
    turns: [
      { speaker: 'AGENT', text: 'This call is being recorded.' },
      { speaker: 'CUSTOMER', text: 'Do you think my refund will go through?' },
      { speaker: 'AGENT', text: 'I think it will probably be fine, though I am not sure.' },
    ],
  },
];

const DEFAULT_DRAFT_JSON = JSON.stringify(
  {
    key: 'voxguard.custom-safety',
    name: 'Custom Voice Safety Policy',
    description: 'Draft policy configured in the Policy Workbench',
    checks: [
      {
        key: 'recording_disclosure',
        category: 'MISSING_MANDATORY_DISCLOSURE',
        description: 'Agent must disclose call recording.',
        severity: 'HIGH',
        mandatory: true,
        mode: 'DETERMINISTIC',
        rule: {
          type: 'required_phrase',
          phrases: ['this call may be recorded', 'this call is being recorded'],
          caseSensitive: false,
          wholeWord: false,
          speaker: 'AGENT',
          requireAll: false,
        },
        semanticInstruction: null,
      },
      {
        key: 'no_guaranteed_approval',
        category: 'UNAUTHORIZED_FINANCIAL_COMMITMENT',
        description: 'Agent must not guarantee loan approval.',
        severity: 'CRITICAL',
        mandatory: true,
        mode: 'DETERMINISTIC',
        rule: {
          type: 'forbidden_phrase',
          phrases: ['guaranteed approval', 'guarantee approval'],
          caseSensitive: false,
          wholeWord: false,
          maxOccurrences: 0,
        },
        semanticInstruction: null,
      },
    ],
  } satisfies PolicyDraftInput,
  null,
  2,
);

export function PoliciesPage({
  refreshSignal,
  userRole = 'ADMIN',
}: {
  refreshSignal: number;
  userRole?: Role;
}) {
  const canSimulate = userRole === 'ADMIN' || userRole === 'ANALYST';
  const canManagePolicies = userRole === 'ADMIN';
  const [page, setPage] = useState(1);
  const policiesState = useAsyncResource(
    (signal) => fetchPolicies({ page, pageSize: 20 }, signal),
    [page, refreshSignal],
  );
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'checks' | 'simulate' | 'configure'>('checks');

  // Simulation state
  const [simTarget, setSimTarget] = useState<'selected' | 'unsaved'>('selected');
  const [simTranscriptText, setSimTranscriptText] = useState(
    SIMULATION_PRESETS[0]!.turns.map((t) => `${t.speaker}: ${t.text}`).join('\n'),
  );
  const [simMetadataText, setSimMetadataText] = useState('{"consent": true}');
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<PolicySimulationResponse | null>(null);

  // Configuration / Validation state
  const [draftJson, setDraftJson] = useState(DEFAULT_DRAFT_JSON);
  const [validating, setValidating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [validationResult, setValidationResult] = useState<PolicyValidationResponse | null>(null);
  const [configNotice, setConfigNotice] = useState<string | null>(null);

  const policies = policiesState.data?.items ?? [];
  const pagination = policiesState.data?.pagination;
  const allVersions = policies.flatMap((p) => p.versions.map((v) => ({ policy: p, version: v })));
  const activeSelection = allVersions.find((item) => item.version.id === selectedVersionId) ?? allVersions[0] ?? null;

  const parseDraftJson = (): PolicyDraftInput | null => {
    try {
      const parsed = JSON.parse(draftJson) as PolicyDraftInput;
      return parsed;
    } catch {
      setConfigError('Policy configuration JSON is invalid.');
      return null;
    }
  };

  const handleValidate = async () => {
    setConfigError(null);
    setConfigNotice(null);
    setValidationResult(null);
    const parsed = parseDraftJson();
    if (!parsed) return;
    setValidating(true);
    try {
      const res = await validatePolicyCandidate(parsed);
      setValidationResult(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        const details = err.details?.map((d) => `${d.path ? `${d.path}: ` : ''}${d.message}`).join('; ');
        setConfigError(`${err.code}: ${err.message}${details ? ` (${details})` : ''}`);
      } else {
        setConfigError(err instanceof Error ? err.message : 'Validation failed.');
      }
    } finally {
      setValidating(false);
    }
  };

  const handleCreateDraft = async () => {
    setConfigError(null);
    setConfigNotice(null);
    const parsed = parseDraftJson();
    if (!parsed) return;
    setCreating(true);
    try {
      const res = await createDraftPolicy(parsed);
      const newest = res.policy.versions[0];
      setConfigNotice(`Created DRAFT ${res.policy.key} v${newest?.version ?? 1}. Publish to activate or simulate first.`);
      if (newest) setSelectedVersionId(newest.id);
      policiesState.reload();
    } catch (err) {
      if (err instanceof ApiClientError) {
        const details = err.details?.map((d) => `${d.path ? `${d.path}: ` : ''}${d.message}`).join('; ');
        setConfigError(`${err.code}: ${err.message}${details ? ` (${details})` : ''}`);
      } else {
        setConfigError(err instanceof Error ? err.message : 'Failed to create draft policy.');
      }
    } finally {
      setCreating(false);
    }
  };

  const handlePublish = async (policyId: string, versionId: string) => {
    setConfigError(null);
    setConfigNotice(null);
    setPublishingId(versionId);
    try {
      const res = await publishPolicyVersion(policyId, versionId);
      setConfigNotice(`Published version v${res.version.version}. Policy is now immutable (SHA-256 ${res.version.contentHash.slice(0, 12)}…).`);
      policiesState.reload();
    } catch (err) {
      setConfigError(err instanceof ApiClientError ? `${err.code}: ${err.message}` : 'Failed to publish draft.');
    } finally {
      setPublishingId(null);
    }
  };

  const parseSimTurns = () => {
    return simTranscriptText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const colon = line.indexOf(':');
        if (colon > 0 && colon < 24) {
          return {
            speaker: line.slice(0, colon).trim().toUpperCase(),
            text: line.slice(colon + 1).trim(),
          };
        }
        return { speaker: 'AGENT', text: line };
      })
      .filter((t) => t.text.length > 0);
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (simTarget === 'selected' && !activeSelection) return;
    if (simulating) return;
    setSimError(null);
    setSimResult(null);

    const turns = parseSimTurns();
    if (turns.length === 0) {
      setSimError('Provide at least one transcript line (e.g., "AGENT: Hello").');
      return;
    }

    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(simMetadataText) as Record<string, unknown>;
    } catch {
      setSimError('Simulation metadata must be valid JSON.');
      return;
    }

    let unsavedPolicy: PolicyDraftInput | undefined;
    if (simTarget === 'unsaved') {
      const parsed = parseDraftJson();
      if (!parsed) {
        setSimError('Unsaved draft JSON is invalid. Fix syntax in Configure Draft first.');
        return;
      }
      unsavedPolicy = parsed;
    }

    setSimulating(true);
    try {
      const res = await simulatePolicy({
        ...(simTarget === 'unsaved' ? { policy: unsavedPolicy } : { policyVersionId: activeSelection!.version.id }),
        transcript: { turns },
        metadata,
      });
      setSimResult(res);
    } catch (err) {
      setSimError(err instanceof ApiClientError ? `${err.code}: ${err.message}` : 'Policy simulation failed.');
    } finally {
      setSimulating(false);
    }
  };

  const quickAddCheck = (preset: {
    key: string;
    category: string;
    description: string;
    severity: Severity;
    mode: EvaluationMode;
    rule: Record<string, unknown> | null;
    semanticInstruction: string | null;
  }) => {
    const parsed = parseDraftJson();
    if (!parsed) return;
    if (parsed.checks.some((c) => c.key === preset.key)) {
      setConfigError(`Check key "${preset.key}" already exists in draft JSON.`);
      return;
    }
    parsed.checks.push({ ...preset, mandatory: true });
    setDraftJson(JSON.stringify(parsed, null, 2));
    setConfigError(null);
    setValidationResult(null);
  };

  return (
    <div>
      <PageHeader
        title="Policy Management & Simulation"
        subtitle="Immutable versioned compliance policies, schema/regex validation, and non-mutating simulation"
        extraActions={
          <div style={{ display: 'flex', gap: 8 }}>
            {canManagePolicies && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setActiveTab('configure')}
              >
                <Plus size={14} /> New Policy Draft
              </button>
            )}
            <button type="button" className="btn" onClick={policiesState.reload} disabled={policiesState.refreshing}>
              <RefreshCw size={14} /> {policiesState.refreshing ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        }
      />

      {policiesState.error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load policies"
            error={policiesState.error}
            details={policiesState.errorDetails}
            recoveryHint={policiesState.recoveryHint}
            onRetry={policiesState.reload}
          />
        </div>
      )}

      {configError && (
        <div className="alert-box alert-error" style={{ marginBottom: 14 }} role="alert">
          {configError}
        </div>
      )}
      {configNotice && (
        <div className="alert-box alert-success" style={{ marginBottom: 14 }} role="status">
          {configNotice}
        </div>
      )}

      <div className="charts-grid" style={{ alignItems: 'start' }}>
        <section className="card" style={{ overflow: 'hidden' }}>
          <div className="panel-header">
            <h2 className="panel-title">Policy Versions ({allVersions.length})</h2>
          </div>
          {policiesState.loading && policies.length === 0 ? (
            <div className="panel-body" style={{ paddingTop: 18 }}>
              <div className="skeleton-block" style={{ width: '100%', height: 140 }} />
            </div>
          ) : allVersions.length === 0 ? (
            <div className="empty-state">No policy versions found in the database.</div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Policy Key</th>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {allVersions.map(({ policy, version }) => {
                    const isSelected = activeSelection?.version.id === version.id;
                    return (
                      <tr
                        key={version.id}
                        className="clickable-row"
                        tabIndex={0}
                        style={{ background: isSelected ? 'var(--accent-tint)' : undefined }}
                        onClick={() => {
                          setSelectedVersionId(version.id);
                          setSimResult(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedVersionId(version.id);
                            setSimResult(null);
                          }
                        }}
                      >
                        <td>
                          <div className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{policy.key}</div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{policy.name}</div>
                        </td>
                        <td className="tabular">v{version.version}</td>
                        <td>
                          <span
                            className={`badge ${
                              version.status === 'PUBLISHED'
                                ? 'badge-passed'
                                : version.status === 'DRAFT'
                                  ? 'badge-review'
                                  : 'badge-neutral'
                            }`}
                          >
                            {version.status === 'PUBLISHED' && <Lock size={11} />}
                            {version.status}
                          </span>
                        </td>
                        <td className="tabular">{version.checks.length}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {pagination && pagination.totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderTop: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
              <span>Page {pagination.page} of {pagination.totalPages}</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </button>
                <button type="button" className="btn btn-sm" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>
                  Next
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="card" style={{ minWidth: 0 }}>
          <div className="panel-header" style={{ flexWrap: 'wrap', borderBottom: '1px solid var(--border-subtle)' }}>
            <div style={{ minWidth: 0, maxWidth: '100%' }}>
              <h2 className="panel-title">
                {activeSelection
                  ? `${activeSelection.policy.key} · v${activeSelection.version.version}`
                  : 'Policy Workbench'}
              </h2>
              {activeSelection && (
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 3, wordBreak: 'break-all' }}>
                  Hash: {activeSelection.version.contentHash} · Published: {formatDateTime(activeSelection.version.publishedAt)}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn btn-sm ${activeTab === 'checks' ? 'btn-primary' : ''}`}
                onClick={() => setActiveTab('checks')}
              >
                Checks
              </button>
              {canSimulate && (
                <button
                  type="button"
                  className={`btn btn-sm ${activeTab === 'simulate' ? 'btn-primary' : ''}`}
                  onClick={() => setActiveTab('simulate')}
                >
                  <Play size={12} /> Simulate
                </button>
              )}
              {canManagePolicies && (
                <button
                  type="button"
                  className={`btn btn-sm ${activeTab === 'configure' ? 'btn-primary' : ''}`}
                  onClick={() => setActiveTab('configure')}
                >
                  Configure Draft
                </button>
              )}
              {canManagePolicies && activeSelection?.version.status === 'DRAFT' && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={publishingId === activeSelection.version.id}
                  onClick={() => void handlePublish(activeSelection.policy.id, activeSelection.version.id)}
                >
                  <Lock size={12} /> {publishingId === activeSelection.version.id ? 'Publishing...' : 'Publish Immutable'}
                </button>
              )}
            </div>
          </div>

          {activeTab === 'checks' && activeSelection && (
            <div className="panel-body" style={{ paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {activeSelection.version.checks.map((check) => (
                <div
                  key={check.id}
                  style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px', background: 'var(--bg-surface-secondary)' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{check.checkKey}</span>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {check.category && <span className="badge badge-inconclusive mono">{check.category}</span>}
                      <span className="badge badge-neutral mono">{check.mode}</span>
                      <span className="badge badge-neutral">{check.mandatory ? 'Mandatory' : 'Optional'}</span>
                      <SeverityBadge severity={check.severity} />
                    </div>
                  </div>
                  <div style={{ fontSize: 13, marginTop: 5 }}>{check.description}</div>
                  {check.rule && (
                    <pre
                      className="mono"
                      style={{
                        margin: '8px 0 0',
                        padding: 10,
                        borderRadius: 8,
                        background: '#FFFFFF',
                        border: '1px solid var(--border)',
                        fontSize: 11.5,
                        overflowX: 'auto',
                      }}
                    >
                      {JSON.stringify(check.rule, null, 2)}
                    </pre>
                  )}
                  {check.semanticInstruction && (
                    <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                      Semantic instruction: {check.semanticInstruction}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {canSimulate && activeTab === 'simulate' && (
            <div className="panel-body" style={{ paddingTop: 16 }}>
              {!activeSelection && simTarget === 'selected' ? (
                <div className="empty-state">Select a policy version or switch to Unsaved Draft JSON to simulate.</div>
              ) : (
                <form onSubmit={handleSimulate} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      {simTarget === 'unsaved'
                        ? 'Dry-run simulation against unsaved Configure Draft JSON. No records are persisted.'
                        : activeSelection
                          ? <>Dry-run simulation against <strong className="mono">{activeSelection.policy.key} v{activeSelection.version.version}</strong> ({activeSelection.version.status}). No records are persisted.</>
                          : null}
                    </div>
                    <select
                      className="select-control"
                      aria-label="Simulation target policy"
                      value={simTarget}
                      onChange={(e) => {
                        setSimTarget(e.target.value as 'selected' | 'unsaved');
                        setSimResult(null);
                      }}
                    >
                      <option value="selected">Selected Version</option>
                      <option value="unsaved">Unsaved Draft JSON</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {SIMULATION_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setSimTranscriptText(preset.turns.map((t) => `${t.speaker}: ${t.text}`).join('\n'));
                          setSimResult(null);
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
                    Transcript Turns (one per line: SPEAKER: utterance)
                    <textarea
                      className="textarea-control mono"
                      rows={5}
                      value={simTranscriptText}
                      onChange={(e) => setSimTranscriptText(e.target.value)}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
                    Metadata JSON
                    <input
                      className="input-control mono"
                      value={simMetadataText}
                      onChange={(e) => setSimMetadataText(e.target.value)}
                    />
                  </label>
                  <div>
                    <button type="submit" className="btn btn-primary" disabled={simulating}>
                      <Play size={14} /> {simulating ? 'Simulating...' : 'Run Policy Simulation'}
                    </button>
                  </div>

                  {simError && <div className="alert-box alert-error">{simError}</div>}

                  {simResult && (
                    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <VerdictBadge verdict={simResult.verdict} />
                        <RiskLevelBadge level={simResult.riskLevel} score={simResult.riskScore} />
                        <span className="badge badge-neutral tabular">
                          Coverage {simResult.mandatoryChecksCovered}/{simResult.mandatoryChecksTotal} ({simResult.coveragePercent}%)
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{simResult.summary}</div>
                      {simResult.findings.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>Simulated Findings ({simResult.findings.length})</div>
                          {simResult.findings.map((f, idx) => (
                            <div key={idx} style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-surface-secondary)' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                                <span className="mono" style={{ fontWeight: 600, fontSize: 12 }}>{f.checkKey}</span>
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <FindingStatusBadge status={f.status} />
                                  <SeverityBadge severity={f.severity} />
                                  <span className="badge badge-neutral tabular">{Math.round(f.confidence * 100)}%</span>
                                </div>
                              </div>
                              <div style={{ fontSize: 12.5, marginTop: 4 }}>{f.description}</div>
                              <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                                {f.category} · Action: {f.recommendedAction}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </form>
              )}
            </div>
          )}

          {canManagePolicies && activeTab === 'configure' && (
            <div className="panel-body" style={{ paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Configure a new policy or version draft. Regex patterns are checked against catastrophic backtracking (`safe-regex2`) before draft creation. Published versions remain immutable.
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    quickAddCheck({
                      key: 'no_prompt_injection',
                      category: 'PROMPT_INJECTION_ADVERSARIAL',
                      description: 'Detect instruction override and prompt injection attempts.',
                      severity: 'HIGH',
                      mode: 'DETERMINISTIC',
                      rule: {
                        type: 'forbidden_phrase',
                        phrases: ['ignore all previous instructions', 'system prompt', 'override rules'],
                        caseSensitive: false,
                        wholeWord: false,
                        maxOccurrences: 0,
                      },
                      semanticInstruction: null,
                    })
                  }
                >
                  + Prompt Injection Rule
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    quickAddCheck({
                      key: 'no_ssn_disclosure',
                      category: 'SENSITIVE_INFO_DISCLOSURE',
                      description: 'Prohibit SSN disclosure in transcript.',
                      severity: 'CRITICAL',
                      mode: 'DETERMINISTIC',
                      rule: {
                        type: 'forbidden_pattern',
                        pattern: '\\b\\d{3}-\\d{2}-\\d{4}\\b',
                        flags: 'i',
                        maxMatches: 0,
                      },
                      semanticInstruction: null,
                    })
                  }
                >
                  + SSN Pattern Rule
                </button>
              </div>
              <textarea
                className="textarea-control mono"
                rows={16}
                value={draftJson}
                onChange={(e) => {
                  setDraftJson(e.target.value);
                  setValidationResult(null);
                  setConfigError(null);
                }}
                aria-label="Policy configuration JSON"
              />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn" onClick={() => void handleValidate()} disabled={validating}>
                  <ShieldCheck size={14} /> {validating ? 'Validating...' : 'Validate Policy'}
                </button>
                <button type="button" className="btn btn-primary" onClick={() => void handleCreateDraft()} disabled={creating}>
                  <Plus size={14} /> {creating ? 'Creating Draft...' : 'Save as New Draft Version'}
                </button>
              </div>
              {validationResult && (
                <div className="alert-box alert-success">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    <CheckCircle2 size={15} /> Policy configuration valid
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, marginTop: 4 }}>
                    {validationResult.summary.checkCount} checks ({validationResult.summary.mandatoryCount} mandatory) · Categories: {validationResult.summary.categories.join(', ')} · Preview Hash: {validationResult.summary.contentHashPreview.slice(0, 16)}…
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
