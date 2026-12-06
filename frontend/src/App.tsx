import { useCallback, useEffect, useState } from 'react';
import { getAuthToken, registerUnauthorizedHandler, setAuthToken } from './api/client';
import { fetchCurrentUser, fetchHealth, fetchReviews } from './api/endpoints';
import { IngestCallModal } from './components/IngestCallModal';
import { LayoutShell, type NavRoute } from './components/LayoutShell';
import { LoginScreen } from './components/LoginScreen';
import { useAsyncResource } from './hooks/useAsyncResource';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AuditDetailPage } from './pages/AuditDetailPage';
import { AuditsPage } from './pages/AuditsPage';
import { CallsPage } from './pages/CallsPage';
import { HealthPage } from './pages/HealthPage';
import { OverviewPage } from './pages/OverviewPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ReviewsPage } from './pages/ReviewsPage';
import type { AuthUser, LoginResponse, MetricsWindow } from './types/api';

interface ParsedPath {
  nav: NavRoute;
  auditId?: string;
}

function parsePathname(pathname: string): ParsedPath {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { nav: 'overview' };
  if (clean === '/calls') return { nav: 'calls' };
  if (clean === '/audits') return { nav: 'audits' };
  if (clean.startsWith('/audits/')) {
    const id = decodeURIComponent(clean.slice('/audits/'.length));
    return { nav: 'audits', auditId: id };
  }
  if (clean === '/analytics') return { nav: 'analytics' };
  if (clean === '/reviews') return { nav: 'reviews' };
  if (clean === '/policies') return { nav: 'policies' };
  if (clean === '/health') return { nav: 'health' };
  return { nav: 'overview' };
}

function pathForRoute(nav: NavRoute, auditId?: string): string {
  if (nav === 'overview') return '/';
  if (nav === 'audits' && auditId) return `/audits/${encodeURIComponent(auditId)}`;
  return `/${nav}`;
}

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(() => Boolean(getAuthToken()));
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [route, setRoute] = useState<ParsedPath>(() => parsePathname(window.location.pathname));
  const [windowValue, setWindowValue] = useState<MetricsWindow>('24h');
  const [ingestOpen, setIngestOpen] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setUser(null);
      setIngestOpen(false);
      setSessionNotice('Your session expired or was rejected. Sign in again.');
    });
    return () => registerUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }
    const controller = new AbortController();
    fetchCurrentUser(controller.signal)
      .then((res) => {
        setUser(res.user);
        setSessionNotice(null);
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setAuthToken(null);
        setUser(null);
      })
      .finally(() => {
        setAuthChecking(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onPopState = () => setRoute(parsePathname(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nav: NavRoute, auditId?: string) => {
    const nextPath = pathForRoute(nav, auditId);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setRoute({ nav, ...(auditId ? { auditId } : {}) });
  }, []);

  const isAuthenticated = user !== null;
  const healthState = useAsyncResource(
    (signal) => (isAuthenticated ? fetchHealth(signal) : Promise.resolve(null)),
    [refreshSignal, isAuthenticated],
  );
  const reviewsCountState = useAsyncResource(
    (signal) =>
      isAuthenticated
        ? fetchReviews({ page: 1, pageSize: 1, includeReviewed: false }, signal)
        : Promise.resolve(null),
    [refreshSignal, isAuthenticated],
  );

  // Periodic background poll for live health status every 15s while signed in.
  useEffect(() => {
    if (!isAuthenticated) return;
    const timer = window.setInterval(() => {
      healthState.reload();
    }, 15_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const bumpRefresh = useCallback(() => {
    setRefreshSignal((s) => s + 1);
  }, []);

  const handleAuthenticated = useCallback((login: LoginResponse) => {
    setAuthToken(login.token);
    setUser(login.user);
    setSessionNotice(null);
    setRefreshSignal((s) => s + 1);
  }, []);

  const handleSignOut = useCallback(() => {
    setAuthToken(null);
    setUser(null);
    setIngestOpen(false);
    setSessionNotice(null);
  }, []);

  if (authChecking) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', fontSize: 14 }}>
        Verifying session…
      </div>
    );
  }

  if (!user) {
    return <LoginScreen sessionExpiredNotice={sessionNotice} onAuthenticated={handleAuthenticated} />;
  }

  const canOperate = user.role === 'ADMIN' || user.role === 'ANALYST';
  const isAdmin = user.role === 'ADMIN';
  const onIngestClick = canOperate ? () => setIngestOpen(true) : undefined;

  return (
    <LayoutShell
      activeNav={route.nav}
      onNavigate={(nav) => navigate(nav)}
      health={healthState.data}
      healthError={healthState.error}
      pendingReviewsCount={reviewsCountState.data?.pagination.total}
      currentUser={user}
      onSignOut={handleSignOut}
    >
      {route.nav === 'overview' && (
        <OverviewPage
          windowValue={windowValue}
          onWindowChange={setWindowValue}
          onIngestClick={onIngestClick}
          onOpenAudit={(id) => navigate('audits', id)}
          onViewAllAudits={() => navigate('audits')}
          userRole={user.role}
          health={healthState.data}
          healthLoading={healthState.loading}
          healthError={healthState.error}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'calls' && (
        <CallsPage
          windowValue={windowValue}
          onWindowChange={setWindowValue}
          onIngestClick={onIngestClick}
          onOpenAudit={(id) => navigate('audits', id)}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'audits' && !route.auditId && (
        <AuditsPage
          windowValue={windowValue}
          onWindowChange={setWindowValue}
          onIngestClick={onIngestClick}
          onOpenAudit={(id) => navigate('audits', id)}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'audits' && route.auditId && (
        <AuditDetailPage
          auditId={route.auditId}
          onBack={() => navigate('audits')}
          onOpenAudit={(id) => navigate('audits', id)}
          canReplay={canOperate}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'analytics' && (
        isAdmin ? (
          <AnalyticsPage
            windowValue={windowValue}
            onWindowChange={setWindowValue}
            refreshSignal={refreshSignal}
          />
        ) : (
          <div className="card panel-body" style={{ paddingTop: 22 }}>
            <h2 className="panel-title" style={{ marginBottom: 6 }}>Analytics access restricted</h2>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
              Organization-wide risk and compliance analytics require the <code className="mono">ADMIN</code> role. Your current role is <code className="mono">{user.role}</code>.
            </p>
          </div>
        )
      )}

      {route.nav === 'reviews' && (
        <ReviewsPage
          onOpenAudit={(id) => navigate('audits', id)}
          onDecisionRecorded={bumpRefresh}
          canSubmitReview={canOperate}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'policies' && <PoliciesPage refreshSignal={refreshSignal} userRole={user.role} />}

      {route.nav === 'health' && (
        <HealthPage
          health={healthState.data}
          loading={healthState.loading}
          refreshing={healthState.refreshing}
          error={healthState.error}
          onRefresh={bumpRefresh}
        />
      )}

      {canOperate && (
        <IngestCallModal
          open={ingestOpen}
          onClose={() => setIngestOpen(false)}
          onIngested={bumpRefresh}
          onOpenAudit={(id) => navigate('audits', id)}
        />
      )}
    </LayoutShell>
  );
}
