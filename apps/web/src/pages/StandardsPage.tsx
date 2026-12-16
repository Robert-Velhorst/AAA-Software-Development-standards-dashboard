import { useCallback, useEffect, useState } from 'react';
import { aaaApi } from '../api/client';
import { useI18n } from '../i18n/useI18n';
import { readArr, readNum, readStr } from '../lib/safeRead';

export function StandardsPage() {
  const { t } = useI18n();
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [yamlDraft, setYamlDraft] = useState('');
  const [versionLabel, setVersionLabel] = useState('v1.1-custom');
  const [dryRunDiff, setDryRunDiff] = useState<Array<Record<string, unknown>>>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await aaaApi.getStandards();
    setData(res);
    if (!yamlDraft && typeof res['rulesYaml'] === 'string') {
      setYamlDraft(res['rulesYaml']);
    }
  }, [yamlDraft]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) {
    return <div className="card">Loading active standards catalog...</div>;
  }

  const catalog = data['catalog'] as {
    name: string;
    description: string;
    rules: Array<Record<string, unknown>>;
  };

  async function handleDryRun(): Promise<void> {
    if (!yamlDraft.trim()) return;
    setStatusMsg(null);
    try {
      const res = await aaaApi.dryRunPolicy(yamlDraft, versionLabel);
      setDryRunDiff(readArr(res, 'whatIfDiff'));
      setStatusMsg('Dry-run completed across tracked portfolio.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePublish(): Promise<void> {
    if (!yamlDraft.trim()) return;
    setStatusMsg(null);
    try {
      const res = await aaaApi.publishPolicy(yamlDraft, versionLabel);
      setStatusMsg(`Published policy revision: ${String(res['versionLabel'])}`);
      await load();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <section className="card">
        <div className="kpi-label">Active Compliance Standards Catalog</div>
        <h1 style={{ margin: '6px 0' }}>{catalog.name}</h1>
        <p className="kpi-sub">{catalog.description}</p>

        <div className="matrix-scroll" style={{ marginTop: 12 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Rule ID</th>
                <th>Pillar</th>
                <th>Layer</th>
                <th>Severity</th>
                <th>Weight</th>
                <th>Title & Description</th>
              </tr>
            </thead>
            <tbody>
              {catalog.rules.map((r) => (
                <tr key={readStr(r, 'rule_id')}>
                  <td className="mono">{readStr(r, 'rule_id')}</td>
                  <td>{readStr(r, 'pillar')}</td>
                  <td className="mono">{readStr(r, 'layer')}</td>
                  <td>{readStr(r, 'severity')}</td>
                  <td className="mono">{readNum(r, 'weight')}</td>
                  <td>
                    <strong>{readStr(r, 'title')}</strong>
                    <div className="kpi-sub">{readStr(r, 'description')}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="kpi-label">Versioned Standards Policy Editor (Dry-Run & Publish)</div>
        {statusMsg ? <p className="badge badge-amber">{statusMsg}</p> : null}

        <div className="filter-bar" style={{ marginTop: 8, marginBottom: 8 }}>
          <input
            type="text"
            className="input"
            aria-label="Policy revision version label"
            value={versionLabel}
            onChange={(e) => {
              setVersionLabel(e.target.value);
            }}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              void handleDryRun();
            }}
          >
            {t.actions.dryRun}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              void handlePublish();
            }}
          >
            {t.actions.publishPolicy}
          </button>
        </div>

        <textarea
          className="textarea"
          aria-label="Standards YAML editor"
          placeholder="Paste schema_version: '1.0' YAML rules catalog to dry-run..."
          value={yamlDraft}
          onChange={(e) => {
            setYamlDraft(e.target.value);
          }}
        />

        {dryRunDiff.length > 0 ? (
          <table className="data-table" style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Repo</th>
                <th>Current</th>
                <th>Projected</th>
                <th>Delta</th>
              </tr>
            </thead>
            <tbody>
              {dryRunDiff.slice(0, 10).map((d) => (
                <tr key={readStr(d, 'slug')}>
                  <td className="mono">{readStr(d, 'slug')}</td>
                  <td className="mono">{readNum(d, 'currentScore')}%</td>
                  <td className="mono">{readNum(d, 'projectedScore')}%</td>
                  <td className="mono">{readNum(d, 'scoreDelta')}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </>
  );
}
