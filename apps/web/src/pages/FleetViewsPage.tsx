import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import { aaaApi } from '../api/client';
import { useI18n } from '../i18n/useI18n';
import { readArr, readBool, readNum, readObj, readOptStr, readStr, readStrArr } from '../lib/safeRead';

type FleetTab =
  | 'digest'
  | 'reconcile'
  | 'supply'
  | 'ci'
  | 'topology'
  | 'reuse'
  | 'health'
  | 'import'
  | 'alerts';

export function FleetViewsPage(props: { initialTab?: string }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<FleetTab>((props.initialTab as FleetTab | undefined) ?? 'digest');
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [importPreview, setImportPreview] = useState<Record<string, unknown> | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [channelName, setChannelName] = useState('');
  const [channelUrl, setChannelUrl] = useState('');

  const loadTab = useCallback(async () => {
    switch (tab) {
      case 'digest':
        setPayload(await aaaApi.getDigest());
        return;
      case 'reconcile':
        setPayload(await aaaApi.getReconcile());
        return;
      case 'supply':
        setPayload(await aaaApi.getSupplyChain());
        return;
      case 'ci':
        setPayload(await aaaApi.getFleetCi());
        return;
      case 'topology':
        setPayload(await aaaApi.getTopology());
        return;
      case 'reuse':
        setPayload(await aaaApi.getReuse());
        return;
      case 'health': {
        const [runs, sys, audit] = await Promise.all([
          aaaApi.getSyncRuns(),
          aaaApi.getSystemMetrics(),
          aaaApi.getAuditEvents(),
        ]);
        setPayload({ runs, sys, audit: audit.events });
        return;
      }
      case 'alerts':
        setPayload(await aaaApi.getAlerts());
        return;
      case 'import':
        setPayload({});
    }
  }, [tab]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  async function handleFileUpload(file: File | undefined): Promise<void> {
    if (!file) return;
    setImportStatus('Parsing upload...');
    try {
      const res = await aaaApi.previewLegacyImport(file);
      setImportPreview(res);
      setImportStatus(`Preview ready: ${readNum(res, 'matchedCount')} matched rows.`);
    } catch (err) {
      setImportStatus(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleAddChannel(ev: SyntheticEvent<HTMLFormElement>): Promise<void> {
    ev.preventDefault();
    await aaaApi.createAlertChannel({
      name: channelName,
      channelType: 'webhook',
      endpointUrl: channelUrl,
      minSeverity: 'high',
    });
    setChannelName('');
    setChannelUrl('');
    await loadTab();
  }

  const tabs: Array<{ id: FleetTab; label: string }> = [
    { id: 'digest', label: 'Weekly Digest' },
    { id: 'reconcile', label: '3-Way Reconciler' },
    { id: 'supply', label: 'Supply Chain & EOL' },
    { id: 'ci', label: 'Fleet CI' },
    { id: 'topology', label: 'Topology DAG' },
    { id: 'reuse', label: 'Reuse Hub' },
    { id: 'health', label: 'Ingestion & Backup' },
    { id: 'import', label: 'Legacy Import' },
    { id: 'alerts', label: 'Alert Channels' },
  ];

  const currentDigest = readObj(payload, 'current');

  return (
    <>
      <div className="tabs-row" role="tablist" aria-label="Fleet Operation Views">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`btn btn-sm ${tab === item.id ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'digest' && payload ? (
        <section className="card">
          <div className="filter-bar" style={{ justifyContent: 'space-between' }}>
            <div className="kpi-label">Weekly Executive Compliance Digest</div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                void aaaApi.regenerateDigest().then(loadTab);
              }}
            >
              {t.actions.generateDigest}
            </button>
          </div>
          <pre className="code-block" style={{ marginTop: 12 }}>
            {readStr(currentDigest, 'markdownSummary', '')}
          </pre>
        </section>
      ) : null}

      {tab === 'reconcile' && payload ? (
        <section className="card">
          <div className="kpi-label">
            3-Way Reconciler (Aligned: {readNum(payload, 'alignedCount')}, Drift:{' '}
            {readNum(payload, 'driftCount')})
          </div>
          <div className="matrix-scroll" style={{ marginTop: 10 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Repo</th>
                  <th>GitHub Score</th>
                  <th>4-Pillar Ratio</th>
                  <th>Worktree</th>
                  <th>Project v2</th>
                  <th>Drift Flags</th>
                </tr>
              </thead>
              <tbody>
                {readArr(payload, 'repositories').map((r) => (
                  <tr key={readStr(r, 'slug')}>
                    <td className="mono">{readStr(r, 'slug')}</td>
                    <td className="mono">{readNum(r, 'githubScore')}%</td>
                    <td className="mono">{readOptStr(r, 'fourPillarConfirmedRatio') ?? '—'}</td>
                    <td>{readStr(r, 'worktreeState')}</td>
                    <td className="mono">
                      {readNum(r, 'projectItemsDone')}/{readNum(r, 'projectItemsTotal')}
                    </td>
                    <td>{readStrArr(r, 'driftFlags').join(', ') || 'aligned'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'supply' && payload ? (
        <section className="card">
          <div className="kpi-label">Supply Chain, EOL & Apache-2.0 License Ledger</div>
          <div className="matrix-scroll" style={{ marginTop: 10 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Repo</th>
                  <th>SPDX License</th>
                  <th>EOL Gate</th>
                  <th>License Conflicts</th>
                  <th>Critical / High</th>
                </tr>
              </thead>
              <tbody>
                {readArr(payload, 'repositories').map((r) => (
                  <tr key={readStr(r, 'slug')}>
                    <td className="mono">{readStr(r, 'slug')}</td>
                    <td className="mono">{readOptStr(r, 'spdxLicense') ?? 'NONE'}</td>
                    <td>{readStr(r, 'eolStatus')}</td>
                    <td className="mono">{readNum(r, 'licenseConflictCount')}</td>
                    <td className="mono">
                      {readNum(r, 'openCritical')} / {readNum(r, 'openHigh')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'ci' && payload ? (
        <section className="card">
          <div className="kpi-label">Fleet CI Optimizer (Concurrency, Caching, Flake Index)</div>
          <div className="matrix-scroll" style={{ marginTop: 10 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Repo</th>
                  <th>Workflow</th>
                  <th>Concurrency Cancel</th>
                  <th>Dependency Cache</th>
                  <th>Flake Index</th>
                  <th>p95 (ms)</th>
                </tr>
              </thead>
              <tbody>
                {readArr(payload, 'workflows').map((w, idx) => (
                  <tr key={`${readStr(w, 'repoSlug')}-${idx}`}>
                    <td className="mono">{readStr(w, 'repoSlug')}</td>
                    <td className="mono">{readStr(w, 'path')}</td>
                    <td>{readBool(w, 'hasConcurrencyCancel') ? 'YES' : 'MISSING'}</td>
                    <td>{readBool(w, 'hasCache') ? 'YES' : 'MISSING'}</td>
                    <td className="mono">{readNum(w, 'flakeIndex')}%</td>
                    <td className="mono">{readNum(w, 'p95DurationMs')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'topology' && payload ? (
        <section className="card">
          <div className="kpi-label">
            Internal Dependency Topology (Edges: {readArr(payload, 'edges').length}, Cycles:{' '}
            {readArr(payload, 'cycles').length})
          </div>
          <div className="matrix-scroll" style={{ marginTop: 10 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Repo</th>
                  <th>Tier</th>
                  <th>Transitive Downstream Blast Radius</th>
                  <th>Depends On</th>
                </tr>
              </thead>
              <tbody>
                {readArr(payload, 'nodes').map((n) => (
                  <tr key={readStr(n, 'slug')}>
                    <td className="mono">{readStr(n, 'slug')}</td>
                    <td>
                      <span className={`badge badge-${readStr(n, 'tier')}`}>{readStr(n, 'tier')}</span>
                    </td>
                    <td className="mono">{readNum(n, 'downstreamImpactCount')}</td>
                    <td className="mono">{readStrArr(n, 'dependsOn').join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'reuse' && payload ? (
        <section className="card">
          <div className="kpi-label">Cross-Repo Remediation Clusters & Shared Package Drift</div>
          <div className="matrix-scroll" style={{ marginTop: 10 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Rule / Package</th>
                  <th>Affected / Repo Count</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {readArr(payload, 'failingRuleClusters').map((c) => (
                  <tr key={readStr(c, 'ruleId')}>
                    <td className="mono">{readStr(c, 'ruleId')}</td>
                    <td className="mono">{readNum(c, 'affectedCount')} repos</td>
                    <td className="mono">{readStrArr(c, 'affectedRepos').slice(0, 6).join(', ')}</td>
                  </tr>
                ))}
                {readArr(payload, 'sharedPackages').map((p) => (
                  <tr key={readStr(p, 'packageName')}>
                    <td className="mono">pkg:{readStr(p, 'packageName')}</td>
                    <td className="mono">{readNum(p, 'repoCount')} repos</td>
                    <td className="mono">
                      {readStrArr(p, 'versionSpread').join(' | ')} {readBool(p, 'hasDrift') ? '(DRIFT)' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'health' && payload ? (
        <section className="card">
          <div className="kpi-label">Server Self-Telemetry, Backup Status & Sync Runs</div>
          <pre className="code-block" style={{ marginTop: 10 }}>
            {JSON.stringify(readObj(payload, 'sys'), null, 2)}
          </pre>
        </section>
      ) : null}

      {tab === 'import' ? (
        <section className="card">
          <div className="kpi-label">Legacy Tracker Migration Wizard (.xlsx / .csv / .json)</div>
          <p className="kpi-sub">
            Two-phase transactional import: Preview Diff -&gt; Atomic Commit -&gt; One-click Rollback.
          </p>
          <input
            type="file"
            accept=".csv,.json,.xlsx"
            aria-label="Upload tracker file"
            onChange={(e) => {
              void handleFileUpload(e.target.files?.[0]);
            }}
          />
          {importStatus ? <p className="badge badge-amber">{importStatus}</p> : null}
          {importPreview ? (
            <div style={{ marginTop: 10 }}>
              <div className="filter-bar">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    void aaaApi.commitLegacyImport(readStr(importPreview, 'batchId')).then((r) => {
                      setImportStatus(`Committed batch ${readStr(r, 'batchId')}: ${readNum(r, 'updatedCount')} repos updated.`);
                    });
                  }}
                >
                  Commit Import Batch
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    void aaaApi.rollbackLegacyImport(readStr(importPreview, 'batchId')).then((r) => {
                      setImportStatus(`Rolled back batch ${readStr(r, 'batchId')}: ${readNum(r, 'restoredCount')} repos restored.`);
                    });
                  }}
                >
                  Rollback Batch
                </button>
              </div>
              <pre className="code-block" style={{ marginTop: 8 }}>
                {JSON.stringify(readArr(importPreview, 'diff'), null, 2)}
              </pre>
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === 'alerts' && payload ? (
        <section className="card">
          <div className="kpi-label">Webhook / Slack / Teams Alert Channels (with Cooldown Dedupe)</div>
          <form
            className="filter-bar"
            style={{ marginTop: 10 }}
            onSubmit={(e) => {
              void handleAddChannel(e);
            }}
          >
            <input
              type="text"
              className="input"
              required
              placeholder="Channel name..."
              value={channelName}
              onChange={(e) => {
                setChannelName(e.target.value);
              }}
            />
            <input
              type="url"
              className="input"
              required
              placeholder="https://hooks.example.invalid/..."
              value={channelUrl}
              onChange={(e) => {
                setChannelUrl(e.target.value);
              }}
            />
            <button type="submit" className="btn btn-primary btn-sm">
              Add Channel
            </button>
          </form>
          <pre className="code-block" style={{ marginTop: 12 }}>
            {JSON.stringify(payload, null, 2)}
          </pre>
        </section>
      ) : null}
    </>
  );
}
