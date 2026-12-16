import { useCallback, useEffect, useState } from 'react';
import { aaaApi } from '../api/client';
import type { ActiveRoute } from '../components/AppShell';
import { TrendSparkline } from '../components/TrendSparkline';
import { useI18n } from '../i18n/useI18n';

export function RepoDetailPage(props: {
  owner: string;
  repo: string;
  onNavigate: (route: ActiveRoute) => void;
}) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedRule, setCopiedRule] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const data = await aaaApi.getRepoDetail(props.owner, props.repo);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [props.owner, props.repo]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <div className="alert-banner" role="alert">
        {error}
      </div>
    );
  }
  if (!detail) {
    return <div className="card">Loading repository telemetry...</div>;
  }

  const repo = detail['repo'] as Record<string, unknown>;
  const snap = (detail['latestSnapshot'] as Record<string, unknown> | null) ?? {};
  const evals = (detail['evaluations'] as Array<Record<string, unknown>>) ?? [];
  const trend = (detail['trend180d'] as Array<{ capturedAt: string; overallScore: number }>) ?? [];
  const advisories = (detail['advisories'] as Array<Record<string, unknown>>) ?? [];
  const waivers = (detail['waivers'] as Array<Record<string, unknown>>) ?? [];
  const fourPillar = detail['fourPillar'] as Record<string, unknown> | null;
  const reg = (detail['regressionDiff'] as Record<string, unknown> | undefined) ?? {};

  return (
    <>
      <div className="filter-bar" style={{ justifyContent: 'space-between' }}>
        <div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              props.onNavigate({ kind: 'portfolio' });
            }}
          >
            Back to Matrix
          </button>
          <h1 style={{ margin: '8px 0 4px' }} className="mono">
            {String(repo['slug'])}
          </h1>
          <div className="kpi-sub">
            {String(repo['maturityStage'])} | Host: {String(repo['expectedHosting'])} | Category:{' '}
            {String(repo['repoCategory'])}
          </div>
        </div>
        <div className="filter-bar">
          <span className={`badge badge-${String(repo['latestTier'])}`}>
            Score: {String(repo['latestScore'])}% ({String(repo['latestTier']).toUpperCase()})
          </span>
        </div>
      </div>

      <section className="kpi-grid">
        <div className="card">
          <div className="kpi-label">CI Pillar</div>
          <div className="kpi-value">{String(snap['ciScore'] ?? 0)}%</div>
        </div>
        <div className="card">
          <div className="kpi-label">Security Pillar</div>
          <div className="kpi-value">{String(snap['securityScore'] ?? 0)}%</div>
        </div>
        <div className="card">
          <div className="kpi-label">Docs & License</div>
          <div className="kpi-value">{String(snap['docsLicenseScore'] ?? 0)}%</div>
        </div>
        <div className="card">
          <div className="kpi-label">Deployment</div>
          <div className="kpi-value">{String(snap['deploymentScore'] ?? 0)}%</div>
        </div>
      </section>

      <section className="card">
        <div className="kpi-label">180-Day Compliance Trend & Regression Diff</div>
        <p className="kpi-sub">{String(reg['regressionSummary'] ?? '')}</p>
        <TrendSparkline points={trend} label={`Trend for ${String(repo['slug'])}`} />
      </section>

      {fourPillar ? (
        <section className="card">
          <div className="kpi-label">
            4-Pillar Audit ({String(fourPillar['confirmedLayers'])}/{String(fourPillar['neededLayers'])}{' '}
            confirmed, {String(fourPillar['naLayers'])} N/A)
          </div>
          <div className="kpi-grid" style={{ marginTop: 10 }}>
            <div className="card"><strong>P1:</strong> {String(fourPillar['p1Summary'])}</div>
            <div className="card"><strong>P2:</strong> {String(fourPillar['p2Summary'])}</div>
            <div className="card"><strong>P3:</strong> {String(fourPillar['p3Summary'])}</div>
            <div className="card"><strong>P4:</strong> {String(fourPillar['p4Summary'])}</div>
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="kpi-label">Rule Evaluations & Copyable Fix Hints</div>
        <div className="matrix-scroll" style={{ marginTop: 10 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Rule</th>
                <th>Severity</th>
                <th>Status</th>
                <th>Message</th>
                <th>Fix Command</th>
              </tr>
            </thead>
            <tbody>
              {evals.map((ev) => {
                const ruleId = String(ev['ruleId']);
                const status = String(ev['status']);
                const cmd = ev['remediationCommand'] ? String(ev['remediationCommand']) : null;
                return (
                  <tr key={ruleId}>
                    <td className="mono">{ruleId}</td>
                    <td>{String(ev['severity'])}</td>
                    <td>
                      <span className={`badge badge-${status.replace(/_/g, '-')}`}>{status.toUpperCase()}</span>
                    </td>
                    <td>{String(ev['message'])}</td>
                    <td>
                      {cmd ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void navigator.clipboard?.writeText(cmd);
                            setCopiedRule(ruleId);
                          }}
                        >
                          {copiedRule === ruleId ? t.actions.copied : cmd}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="kpi-label">Waivers ({waivers.length}) & Advisories ({advisories.length})</div>
        {waivers.length > 0 ? (
          <table className="data-table" style={{ marginTop: 10 }}>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Type</th>
                <th>Justification</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {waivers.map((w) => (
                <tr key={String(w['id'])}>
                  <td className="mono">{String(w['ruleId'])}</td>
                  <td>{String(w['exceptionType'])}</td>
                  <td>{String(w['justification'])}</td>
                  <td>{String(w['status'])}</td>
                  <td>
                    {w['status'] === 'active' ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          void aaaApi.revokeWaiver(Number(w['id'])).then(load);
                        }}
                      >
                        {t.actions.revoke}
                      </button>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="kpi-sub">No waivers recorded for this repository.</p>
        )}
      </section>
    </>
  );
}
