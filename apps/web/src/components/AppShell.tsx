import type { ReactNode } from 'react';
import type { OperatorSessionInfo } from '../api/client';
import { useI18n } from '../i18n/useI18n';

export type ActiveRoute =
  | { kind: 'portfolio' }
  | { kind: 'repo'; owner: string; repo: string }
  | { kind: 'standards' }
  | { kind: 'fleet'; tab?: string }
  | { kind: 'print' };

export function AppShell(props: {
  route: ActiveRoute;
  session: OperatorSessionInfo;
  syncing: boolean;
  sseConnected: boolean;
  onNavigate: (route: ActiveRoute) => void;
  onSyncNow: () => void;
  onOpenPalette: () => void;
  onLogout: () => void;
  children: ReactNode;
}) {
  const { locale, setLocale, t } = useI18n();

  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <div className="shell">
        <aside className="sidebar" aria-label="Primary Navigation">
          <div className="brand-mark">
            <span className="brand-code">AAA / EU-READONLY</span>
            <span className="brand-title">{t.appTitle}</span>
          </div>

          <nav>
            <ul className="nav-list">
              <li>
                <button
                  type="button"
                  className={`nav-btn ${props.route.kind === 'portfolio' || props.route.kind === 'repo' ? 'active' : ''}`}
                  onClick={() => {
                    props.onNavigate({ kind: 'portfolio' });
                  }}
                >
                  {t.nav.portfolio}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className={`nav-btn ${props.route.kind === 'standards' ? 'active' : ''}`}
                  onClick={() => {
                    props.onNavigate({ kind: 'standards' });
                  }}
                >
                  {t.nav.standards}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className={`nav-btn ${props.route.kind === 'fleet' ? 'active' : ''}`}
                  onClick={() => {
                    props.onNavigate({ kind: 'fleet' });
                  }}
                >
                  {t.nav.fleet}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className={`nav-btn ${props.route.kind === 'print' ? 'active' : ''}`}
                  onClick={() => {
                    props.onNavigate({ kind: 'print' });
                  }}
                >
                  {t.nav.print}
                </button>
              </li>
            </ul>
          </nav>

          <div className="kpi-sub">
            <div>Operator: <strong>{props.session.operatorId}</strong></div>
            <div>Stream: <span>{props.sseConnected ? 'SSE Live' : 'Polling'}</span></div>
          </div>
        </aside>

        <div className="main-area">
          <header className="topbar">
            <div className="topbar-meta">
              <span className="badge badge-unknown">Hetzner EU / Passive Only</span>
              {props.session.demoMode ? (
                <span className="badge badge-sandbox">{t.sandboxBadge}</span>
              ) : null}
            </div>

            <div className="topbar-actions">
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Switch Language"
                onClick={() => {
                  setLocale(locale === 'en' ? 'nl' : 'en');
                }}
              >
                {locale.toUpperCase()} | {locale === 'en' ? 'NL' : 'EN'}
              </button>

              <button type="button" className="btn btn-sm" onClick={props.onOpenPalette}>
                {t.actions.commandPalette}
              </button>

              <a className="btn btn-sm" href="/api/v1/export.csv" download>
                {t.actions.exportCsv}
              </a>
              <a className="btn btn-sm" href="/api/v1/export.json" download>
                {t.actions.exportJson}
              </a>

              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={props.syncing}
                onClick={props.onSyncNow}
              >
                {props.syncing ? t.actions.syncing : t.actions.syncNow}
              </button>

              <button type="button" className="btn btn-sm" onClick={props.onLogout}>
                {t.actions.logout}
              </button>
            </div>
          </header>

          <main id="main-content" className="content">
            {props.children}
          </main>
        </div>
      </div>
    </>
  );
}
