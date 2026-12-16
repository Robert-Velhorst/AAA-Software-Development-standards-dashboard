import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { aaaApi, setApiCsrfToken, type OperatorSessionInfo } from './api/client';
import { AppShell, type ActiveRoute } from './components/AppShell';
import { CommandPalette } from './components/CommandPalette';
import { useSyncEvents } from './hooks/useSyncEvents';
import { DashboardPage } from './pages/DashboardPage';
import { LoginPage } from './pages/LoginPage';
import { RepoDetailPage } from './pages/RepoDetailPage';

const StandardsPage = lazy(() =>
  import('./pages/StandardsPage').then((m) => ({ default: m.StandardsPage })),
);
const FleetViewsPage = lazy(() =>
  import('./pages/FleetViewsPage').then((m) => ({ default: m.FleetViewsPage })),
);
const PrintViewPage = lazy(() =>
  import('./pages/PrintViewPage').then((m) => ({ default: m.PrintViewPage })),
);

export function App() {
  const [session, setSession] = useState<OperatorSessionInfo | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [route, setRoute] = useState<ActiveRoute>({ kind: 'portfolio' });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [repoSlugs, setRepoSlugs] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const bumpRefresh = useCallback(() => {
    setRefreshNonce((n) => n + 1);
  }, []);

  const sseStatus = useSyncEvents(Boolean(session?.authenticated), bumpRefresh);

  useEffect(() => {
    aaaApi
      .getSession()
      .then((s) => {
        setApiCsrfToken(s.csrfToken);
        setSession(s);
      })
      .catch(() => {
        setSession(null);
      })
      .finally(() => {
        setAuthChecked(true);
      });
  }, []);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  if (!authChecked) {
    return <main className="login-shell">Checking session...</main>;
  }

  if (!session) {
    return (
      <LoginPage
        onAuthenticated={(s) => {
          setApiCsrfToken(s.csrfToken);
          setSession(s);
        }}
      />
    );
  }

  async function handleSyncNow(): Promise<void> {
    setSyncing(true);
    try {
      await aaaApi.triggerSync();
      bumpRefresh();
    } finally {
      setSyncing(false);
    }
  }

  async function handleLogout(): Promise<void> {
    await aaaApi.logout();
    setSession(null);
  }

  return (
    <AppShell
      route={route}
      session={session}
      syncing={syncing}
      sseConnected={sseStatus.connected}
      onNavigate={setRoute}
      onSyncNow={() => {
        void handleSyncNow();
      }}
      onOpenPalette={() => {
        setPaletteOpen(true);
      }}
      onLogout={() => {
        void handleLogout();
      }}
    >
      {route.kind === 'portfolio' ? (
        <DashboardPage
          refreshNonce={refreshNonce}
          onNavigate={setRoute}
          onReposLoaded={setRepoSlugs}
        />
      ) : null}

      {route.kind === 'repo' ? (
        <RepoDetailPage owner={route.owner} repo={route.repo} onNavigate={setRoute} />
      ) : null}

      <Suspense fallback={<div className="card">Loading view...</div>}>
        {route.kind === 'standards' ? <StandardsPage /> : null}
        {route.kind === 'fleet' ? (
          <FleetViewsPage {...(route.tab ? { initialTab: route.tab } : {})} />
        ) : null}
        {route.kind === 'print' ? <PrintViewPage /> : null}
      </Suspense>

      <CommandPalette
        open={paletteOpen}
        repoSlugs={repoSlugs}
        onClose={() => {
          setPaletteOpen(false);
        }}
        onNavigate={setRoute}
      />
    </AppShell>
  );
}
