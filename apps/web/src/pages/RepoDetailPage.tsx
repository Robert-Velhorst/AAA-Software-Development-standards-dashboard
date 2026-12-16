import { useCallback, useEffect, useState } from 'react';
import { aaaApi } from '../api/client';
import type { ActiveRoute } from '../components/AppShell';
import { TrendSparkline } from '../components/TrendSparkline';
import { useI18n } from '../i18n/useI18n';
import { readArr, readNum, readObj, readOptStr, readStr } from '../lib/safeRead';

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

  const repo = readObj(detail, 'repo');
  const snap = readObj(detail, 'latestSnapshot');
  const evals = readArr(detail, 'evaluations');
  const trendRaw = readArr(detail, 'trend180d');
  const trend = trendRaw.map((pt) => ({
    capturedAt: readStr(pt, 'capturedAt'),
    overallScore: readNum(pt, 'overallScore'),
  }));
  const advisories = readArr(detail, 'advisories');
  const waivers = readArr(detail, 'waivers');
  const fourPillar = readObj(detail, 'fourPillar');
  const reg = readObj(detail, 'regressionDiff');

  const slug = readStr(repo, 'slug');
  const tier = readStr(repo, 'latestTier', 'unknown');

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
            {slug}
          </h1>
          <div className="kpi-sub">
            {readStr(repo, 'maturityStage')} | Host: {readStr(repo, 'expectedHosting')} | Category:{' '}
            {readStr(repo, 'repoCategory')}
          </div>
        </div>
        <div className="filter-bar">
          <span className={`badge badge-${tier}`}>
            Score: {readNum(repo, 'latestScore')}% ({tier.toUpperCase()})
          </span>
        </div>
      </div>

      <section className="kpi-grid">
        <div className="card">
          <div className="kpi-label">CI Pillar</div>
          <div className="kpi-value">{readNum(snap, 'ciScore')}%</div>
        </div>
        <div className="card">
          <div className="kpi-label">Security Pillar</div>
          <div className="kpi-value">{readNum(snap, 'securityScore')}%</div>
        </div>
        <div className="card">
          <div className="kpi-label">Docs &amp; License</div>
          <div className="kpi-value">{readNum(snap, 'docsLicenseScore')}%</div>
        </div>
        <div className="card">
          <div className="kpi-label">Deployment</div>
          <div className="kpi-value">{readNum(snap, 'deploymentScore')}%</div>
        </div>
      </section>

      <section className="card">
        <div className="kpi-label">180-Day Compliance Trend &amp; Regression Diff</div>
        <p className="kpi-sub">{readStr(reg, 'regressionSummary', '')}</p>
        <TrendSparkline points={trend} label={`Trend for ${slug}`} />
      </section>

      {fourPillar ? (
        <section className="card">
          <div className="kpi-label">
            4-Pillar Audit ({readNum(fourPillar, 'confirmedLayers')}/{readNum(fourPillar, 'neededLayers')}{' '}
            confirmed, {readNum(fourPillar, 'naLayers')} N/A)
          </div>
          <div className="kpi-grid" style={{ marginTop: 10 }}>
            <div className="card"><strong>P1:</strong> {readStr(fourPillar, 'p1Summary')}</div>
            <div className="card"><strong>P2:</strong> {readStr(fourPillar, 'p2Summary')}</div>
            <div className="card"><strong>P3:</strong> {readStr(fourPillar, 'p3Summary')}</div>
            <div className="card"><strong>P4:</strong> {readStr(fourPillar, 'p4Summary')}</div>
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="kpi-label">Rule Evaluations &amp; Copyable Fix Hints</div>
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
                const ruleId = readStr(ev, 'ruleId');
                const status = readStr(ev, 'status');
                const cmd = readOptStr(ev, 'remediationCommand');
                return (
                  <tr key={ruleId}>
                    <td className="mono">{ruleId}</td>
                    <td>{readStr(ev, 'severity')}</td>
                    <td>
                      <span className={`badge badge-${status.replace(/_/g, '-')}`}>{status.toUpperCase()}</span>
                    </td>
                    <td>{readStr(ev, 'message')}</td>
                    <td>
                      {cmd ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            if (typeof navigator !== 'undefined') {
                              void navigator.clipboard.writeText(cmd);
                              setCopiedRule(ruleId);
                            }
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
        <div className="kpi-label">Waivers ({waivers.length}) &amp; Advisories ({advisories.length})</div>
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
                <tr key={readStr(w, 'id')}>
                  <td className="mono">{readStr(w, 'ruleId')}</td>
                  <td>{readStr(w, 'exceptionType')}</td>
                  <td>{readStr(w, 'justification')}</td>
                  <td>{readStr(w, 'status')}</td>
                  <td>
                    {readStr(w, 'status') === 'active' ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          void aaaApi.revokeWaiver(readNum(w, 'id')).then(load);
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
