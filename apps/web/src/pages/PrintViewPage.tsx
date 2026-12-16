import { useEffect, useState } from 'react';
import { aaaApi } from '../api/client';
import { readArr, readNum, readObj, readOptStr, readStr } from '../lib/safeRead';

export function PrintViewPage() {
  const [portfolio, setPortfolio] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    void aaaApi.getPortfolio().then(setPortfolio);
  }, []);

  if (!portfolio) {
    return <div className="card">Preparing printable compliance brief...</div>;
  }

  const kpis = readObj(portfolio, 'kpis');
  const items = readArr(portfolio, 'items');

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
        <strong>Portfolio Mean Score:</strong> {readNum(kpis, 'meanScore')}% |{' '}
        <strong>Green:</strong> {readNum(kpis, 'greenCount')} |{' '}
        <strong>Amber:</strong> {readNum(kpis, 'amberCount')} |{' '}
        <strong>Red:</strong> {readNum(kpis, 'redCount')}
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
            <tr key={readStr(r, 'slug')}>
              <td className="mono">{readStr(r, 'slug')}</td>
              <td className="mono">{readNum(r, 'latestScore')}%</td>
              <td>{readStr(r, 'latestTier').toUpperCase()}</td>
              <td className="mono">{readStr(r, 'stageCode')}</td>
              <td className="mono">{readOptStr(r, 'spdxLicense') ?? 'NONE'}</td>
              <td className="mono">{readNum(r, 'openAdvisoriesCritical')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
