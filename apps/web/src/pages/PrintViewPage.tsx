import { useEffect, useState } from 'react';
import { aaaApi } from '../api/client';

export function PrintViewPage() {
  const [portfolio, setPortfolio] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    void aaaApi.getPortfolio().then(setPortfolio);
  }, []);

  if (!portfolio) {
    return <div className="card">Preparing printable compliance brief...</div>;
  }

  const kpis = (portfolio['kpis'] as Record<string, unknown> | undefined) ?? {};
  const items = (portfolio['items'] as Array<Record<string, unknown>> | undefined) ?? [];

  return (
    <section className="card">
      <div className="filter-bar" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1 style={{ margin: 0 }}>AAA Executive Compliance Print Brief</h1>
          <div className="kpi-sub">Generated {new Date().toISOString()}</div>
        </div>
        <button
          type="button"
          className="btn btn-primary no-print"
          onClick={() => {
            window.print();
          }}
        >
          Print / Save PDF
        </button>
      </div>

      <p>
        <strong>Portfolio Mean Score:</strong> {String(kpis['meanScore'] ?? 0)}% |{' '}
        <strong>Green:</strong> {String(kpis['greenCount'] ?? 0)} |{' '}
        <strong>Amber:</strong> {String(kpis['amberCount'] ?? 0)} |{' '}
        <strong>Red:</strong> {String(kpis['redCount'] ?? 0)}
      </p>

      <table className="data-table">
        <thead>
          <tr>
            <th>Repository</th>
            <th>Score</th>
            <th>Tier</th>
            <th>Stage</th>
            <th>SPDX</th>
            <th>Critical Adv</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={String(r['slug'])}>
              <td className="mono">{String(r['slug'])}</td>
              <td className="mono">{String(r['latestScore'])}%</td>
              <td>{String(r['latestTier']).toUpperCase()}</td>
              <td className="mono">{String(r['stageCode'])}</td>
              <td className="mono">{String(r['spdxLicense'] ?? 'NONE')}</td>
              <td className="mono">{String(r['openAdvisoriesCritical'])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
