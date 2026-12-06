import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { ApiClientError } from '../api/client';
import { loginUser } from '../api/endpoints';
import type { LoginResponse } from '../types/api';

interface LoginScreenProps {
  sessionExpiredNotice?: string | null;
  onAuthenticated: (result: LoginResponse) => void;
}

export function LoginScreen({ sessionExpiredNotice, onAuthenticated }: LoginScreenProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (username.trim().length === 0 || password.length === 0) {
      setError('Enter both username and password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await loginUser(username.trim(), password);
      onAuthenticated(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        background: 'var(--bg-page)',
      }}
    >
      <div className="card" style={{ width: '100%', maxWidth: 420, padding: '28px 28px 24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
          <span
            aria-hidden="true"
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              background: 'var(--accent-tint)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <svg width="26" height="26" viewBox="0 0 28 28" fill="none">
              <path
                d="M14 2.5L23.5 6.4V13.4C23.5 19.3 19.4 24.4 14 26C8.6 24.4 4.5 19.3 4.5 13.4V6.4L14 2.5Z"
                fill="url(#voxGuardLoginShield)"
              />
              <rect x="9.5" y="11.5" width="2" height="6.5" rx="1" fill="#FFFFFF" />
              <rect x="13" y="8.5" width="2" height="11" rx="1" fill="#FFFFFF" />
              <rect x="16.5" y="10.5" width="2" height="7.5" rx="1" fill="#5EEAD4" />
              <defs>
                <linearGradient id="voxGuardLoginShield" x1="4.5" y1="2.5" x2="23.5" y2="26" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#0F172A" />
                  <stop offset="0.55" stopColor="#1D4ED8" />
                  <stop offset="1" stopColor="#0F766E" />
                </linearGradient>
              </defs>
            </svg>
          </span>
          <div>
            <div className="brand-name" style={{ fontSize: 18 }}>VoxGuard</div>
            <div className="brand-sub">Trust Every Voice. Verify Every Action.</div>
          </div>
        </div>

        <h1 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 6px', color: 'var(--text-primary)' }}>
          Sign in to continue
        </h1>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          Access is enforced server-side with role-based permissions (<code className="mono">ADMIN</code>, <code className="mono">ANALYST</code>, <code className="mono">VIEWER</code>).
        </p>

        {sessionExpiredNotice && !error && (
          <div className="alert-box alert-error" style={{ marginBottom: 14 }} role="status">
            {sessionExpiredNotice}
          </div>
        )}

        {error && (
          <div className="alert-box alert-error" style={{ marginBottom: 14 }} role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
            Username
            <input
              className="input-control"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => {
                setError(null);
                setUsername(e.target.value);
              }}
              placeholder="Enter username"
              required
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
            Password
            <input
              className="input-control"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setError(null);
                setPassword(e.target.value);
              }}
              placeholder="Enter password"
              required
            />
          </label>

          <button type="submit" className="btn btn-primary" disabled={submitting} style={{ marginTop: 4, justifyContent: 'center' }}>
            <Lock size={14} />
            <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
