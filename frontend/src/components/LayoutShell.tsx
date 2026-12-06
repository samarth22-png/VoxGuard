import React, { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  ClipboardCheck,
  FileText,
  LayoutGrid,
  LogOut,
  Menu,
  PhoneCall,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AuthUser, HealthResponse } from '../types/api';

export type NavRoute = 'overview' | 'calls' | 'audits' | 'analytics' | 'reviews' | 'policies' | 'health';

interface LayoutShellProps {
  activeNav: NavRoute;
  onNavigate: (route: NavRoute) => void;
  health: HealthResponse | null;
  healthError?: string | null;
  pendingReviewsCount?: number;
  currentUser?: AuthUser | null;
  onSignOut?: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: NavRoute; label: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'calls', label: 'Calls', icon: PhoneCall },
  { id: 'audits', label: 'Audits', icon: ClipboardCheck },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'reviews', label: 'Reviews', icon: ShieldCheck },
  { id: 'policies', label: 'Policies', icon: FileText },
  { id: 'health', label: 'Health', icon: Activity },
];

export function LayoutShell({
  activeNav,
  onNavigate,
  health,
  healthError,
  pendingReviewsCount,
  currentUser,
  onSignOut,
  children,
}: LayoutShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const systemSummary = (() => {
    if (healthError || !health) {
      return { dotClass: 'unknown', text: healthError ? 'API unreachable' : 'Checking status...' };
    }
    if (!health.checks.database.ok || !health.checks.redis.ok || health.status === 'degraded') {
      return { dotClass: 'err', text: 'Core dependency degraded' };
    }
    if (!health.checks.worker.ok) {
      return { dotClass: 'warn', text: 'Worker heartbeat unavailable' };
    }
    return { dotClass: 'ok', text: 'All systems operational' };
  })();

  const handleNav = (route: NavRoute) => {
    onNavigate(route);
    setMobileOpen(false);
  };

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`} aria-label="Primary navigation">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <a
              href="/"
              className="brand"
              onClick={(e) => {
                e.preventDefault();
                handleNav('overview');
              }}
            >
              <span className="brand-mark" aria-hidden="true">
                <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
                  <path
                    d="M14 2.5L23.5 6.4V13.4C23.5 19.3 19.4 24.4 14 26C8.6 24.4 4.5 19.3 4.5 13.4V6.4L14 2.5Z"
                    fill="url(#voxGuardShield)"
                  />
                  <rect x="9.5" y="11.5" width="2" height="6.5" rx="1" fill="#FFFFFF" />
                  <rect x="13" y="8.5" width="2" height="11" rx="1" fill="#FFFFFF" />
                  <rect x="16.5" y="10.5" width="2" height="7.5" rx="1" fill="#5EEAD4" />
                  <defs>
                    <linearGradient id="voxGuardShield" x1="4.5" y1="2.5" x2="23.5" y2="26" gradientUnits="userSpaceOnUse">
                      <stop stopColor="#0F172A" />
                      <stop offset="0.55" stopColor="#1D4ED8" />
                      <stop offset="1" stopColor="#0F766E" />
                    </linearGradient>
                  </defs>
                </svg>
              </span>
              <span>
                <div className="brand-name">VoxGuard</div>
                <div className="brand-sub">Verify Every Action</div>
              </span>
            </a>
            {mobileOpen && (
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Close navigation"
                onClick={() => setMobileOpen(false)}
                style={{ marginBottom: 16 }}
              >
                <X size={15} />
              </button>
            )}
          </div>

          <nav className="nav-list">
            {NAV_ITEMS.filter((item) => item.id !== 'analytics' || currentUser?.role === 'ADMIN').map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${isActive ? 'active' : ''}`}
                  onClick={() => handleNav(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <span className="nav-item-left">
                    <Icon size={16} strokeWidth={1.8} />
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'reviews' && typeof pendingReviewsCount === 'number' && pendingReviewsCount > 0 && (
                    <span className="nav-badge tabular">{pendingReviewsCount}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {currentUser && (
            <div className="sidebar-status-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {currentUser.username}
                </div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {currentUser.role}{currentUser.tenantId ? ` · ${currentUser.tenantId}` : ''}
                </div>
              </div>
              {onSignOut && (
                <button type="button" className="btn btn-sm" onClick={onSignOut} title="Sign out" aria-label="Sign out">
                  <LogOut size={13} />
                </button>
              )}
            </div>
          )}
          <div className="sidebar-status-card">
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>
              System Status
            </div>
            <div className="sidebar-status-row">
              <span className={`status-dot ${systemSummary.dotClass}`} />
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{systemSummary.text}</span>
            </div>
          </div>
        </div>
      </aside>

      {mobileOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.2)',
            zIndex: 15,
          }}
        />
      )}

      <main className="main-region">
        <div className="main-inner">
          <div className="mobile-topbar">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={16} />
              <span>Menu</span>
            </button>
            <span style={{ fontWeight: 600, fontSize: 14 }}>VoxGuard · Safety &amp; Invariants</span>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
