import { useEffect } from 'react';
import { useI18n } from '../i18n/useI18n';

export interface PortfolioRepoItem {
  id: number;
  slug: string;
  displayName: string;
  visibility: string;
  repoCategory: string;
  expectedHosting: string;
  latestScore: number;
  rawScore: number;
  latestTier: string;
  ciScore: number;
  securityScore: number;
  docsLicenseScore: number;
  deploymentScore: number;
  stageCode: string;
  maturityStage: string;
  openAdvisoriesCritical: number;
  openAdvisoriesHigh: number;
  activeWaivers: number;
  hasVercelDrift: boolean;
  isStale: boolean;
  fpConfirmed?: number | null;
  fpNeeded?: number | null;
}

export function RepoComparisonDrawer(props: {
  repos: PortfolioRepoItem[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { repos, onClose } = props;
  const [a, b] = repos;

  useEffect(() => {
    if (!a || !b) return;
    const handler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
    };
  }, [a, b, onClose]);

  if (!a || !b) return null;

  const metrics: Array<{ label: string; left: string; right: string }> = [
    { label: 'Compliance Score', left: `${a.latestScore}%`, right: `${b.latestScore}%` },
    { label: 'Raw Score', left: `${a.rawScore}%`, right: `${b.rawScore}%` },
    { label: 'Tier', left: a.latestTier.toUpperCase(), right: b.latestTier.toUpperCase() },
    { label: 'Stage', left: a.stageCode, right: b.stageCode },
    { label: 'CI Score', left: `${a.ciScore}%`, right: `${b.ciScore}%` },
    { label: 'Security Score', left: `${a.securityScore}%`, right: `${b.securityScore}%` },
    { label: 'Docs & License Score', left: `${a.docsLicenseScore}%`, right: `${b.docsLicenseScore}%` },
    { label: 'Deployment Score', left: `${a.deploymentScore}%`, right: `${b.deploymentScore}%` },
    { label: 'Critical Advisories', left: String(a.openAdvisoriesCritical), right: String(b.openAdvisoriesCritical) },
    { label: 'Active Waivers', left: String(a.activeWaivers), right: String(b.activeWaivers) },
  ];

  return (
    <div className="drawer-backdrop" role="dialog" aria-modal="true" aria-labelledby="compare-title">
      <div className="drawer-panel">
        <div className="filter-bar" style={{ justifyContent: 'space-between' }}>
          <h2 id="compare-title" style={{ margin: 0 }}>Side-by-Side Comparison</h2>
          <button type="button" className="btn btn-sm" onClick={props.onClose}>
            {t.actions.close}
          </button>
        </div>

        <table className="data-table">
          <thead>
            <tr>
              <th>Metric</th>
              <th>{a.slug}</th>
              <th>{b.slug}</th>
            </tr>
          </thead>
          <tbody>
            {metrics.map((m) => (
              <tr key={m.label}>
                <td><strong>{m.label}</strong></td>
                <td className="mono">{m.left}</td>
                <td className="mono">{m.right}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
