import { useCallback, useEffect, useState } from 'react';
import { aaaApi } from '../api/client';
import { readStr } from '../lib/safeRead';
import type { ActiveRoute } from '../components/AppShell';
import { CellEvidenceDrawer, type MatrixCellPayload } from '../components/CellEvidenceDrawer';
import { PortfolioMatrix, type MatrixRuleHeader } from '../components/PortfolioMatrix';
import { RepoComparisonDrawer, type PortfolioRepoItem } from '../components/RepoComparisonDrawer';
import { useI18n } from '../i18n/useI18n';

interface PortfolioKpis {
  totalRepos?: number;
  meanScore?: number;
  greenCount?: number;
  amberCount?: number;
  redCount?: number;
  criticalAdvisories?: number;
  activeWaiversTotal?: number;
  unlabeledRoadmapIssues?: number;
  vercelDriftCount?: number;
}

export function DashboardPage(props: {
  refreshNonce: number;
  onNavigate: (route: ActiveRoute) => void;
  onReposLoaded: (slugs: string[]) => void;
}) {
  const { t } = useI18n();
  const [repos, setRepos] = useState<PortfolioRepoItem[]>([]);
  const [kpis, setKpis] = useState<PortfolioKpis>({});
  const [matrixRules, setMatrixRules] = useState<MatrixRuleHeader[]>([]);
  const [matrixCells, setMatrixCells] = useState<Record<string, Record<string, MatrixCellPayload>>>({});
  const [savedViews, setSavedViews] = useState<Array<{ id: number; name: string; query: Record<string, unknown> }>>([]);
  const [newViewName, setNewViewName] = useState('');

  const [tierFilter, setTierFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [hostingFilter, setHostingFilter] = useState('all');
  const [searchQ, setSearchQ] = useState('');
  const [displayMode, setDisplayMode] = useState<'matrix' | 'table'>('matrix');

  const [selectedCell, setSelectedCell] = useState<MatrixCellPayload | null>(null);
  const [compareSlugs, setCompareSlugs] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);

  const { onReposLoaded, onNavigate, refreshNonce } = props;

  const loadData = useCallback(async () => {
    const params = new URLSearchParams();
    if (tierFilter !== 'all') params.set('tier', tierFilter);
    if (categoryFilter !== 'all') params.set('category', categoryFilter);
    if (hostingFilter !== 'all') params.set('hosting', hostingFilter);
    if (searchQ.trim()) params.set('q', searchQ.trim());
    const qs = params.toString() ? `?${params.toString()}` : '';

    const [portRes, matRes, viewRes] = await Promise.all([
      aaaApi.getPortfolio(qs),
      aaaApi.getMatrix(),
      aaaApi.getViews(),
    ]);

    const items = (portRes['items'] as PortfolioRepoItem[] | undefined) ?? [];
    setRepos(items);
    setKpis((portRes['kpis'] as PortfolioKpis | undefined) ?? {});
    setMatrixRules((matRes['rules'] as MatrixRuleHeader[] | undefined) ?? []);
    setMatrixCells((matRes['cells'] as Record<string, Record<string, MatrixCellPayload>> | undefined) ?? {});
    setSavedViews(viewRes.views);
    onReposLoaded(items.map((r) => r.slug));
  }, [tierFilter, categoryFilter, hostingFilter, searchQ, onReposLoaded]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshNonce]);

  function toggleCompareSlug(slug: string): void {
    setCompareSlugs((prev) => {
      if (prev.includes(slug)) return prev.filter((s) => s !== slug);
      if (prev.length >= 2) return [prev[1] ?? slug, slug];
      return [...prev, slug];
    });
  }

  async function handleSaveView(): Promise<void> {
    if (!newViewName.trim()) return;
    await aaaApi.saveView(newViewName.trim(), {
      tier: tierFilter,
      category: categoryFilter,
      hosting: hostingFilter,
      q: searchQ,
    });
    setNewViewName('');
    await loadData();
  }

  const comparedRepos = repos.filter((r) => compareSlugs.includes(r.slug)).slice(0, 2);

  return (
    <>
      <section className="kpi-grid" aria-label="Portfolio KPI Summary">
        <div className="card">
          <div className="kpi-label">{t.kpi.meanScore}</div>
          <div className="kpi-value">{kpis.meanScore ?? 0}%</div>
          <div className="kpi-sub">{kpis.totalRepos ?? 0} tracked repositories</div>
        </div>
        <div className="card">
          <div className="kpi-label">{t.kpi.tiers}</div>
          <div className="kpi-value">
            <span className="badge badge-green">{kpis.greenCount ?? 0}G</span>{' '}
            <span className="badge badge-amber">{kpis.amberCount ?? 0}A</span>{' '}
            <span className="badge badge-red">{kpis.redCount ?? 0}R</span>
          </div>
          <div className="kpi-sub">Deterministic S0–S9 stage tracking</div>
        </div>
        <div className="card">
          <div className="kpi-label">{t.kpi.criticalAdvisories}</div>
          <div className="kpi-value">{kpis.criticalAdvisories ?? 0}</div>
          <div className="kpi-sub">Active waivers: {kpis.activeWaiversTotal ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">{t.kpi.unlabeledRoadmap}</div>
          <div className="kpi-value">{kpis.unlabeledRoadmapIssues ?? 0}</div>
          <div className="kpi-sub">Vercel drift flags: {kpis.vercelDriftCount ?? 0}</div>
        </div>
      </section>

      <section className="card" aria-label="Filters and Saved Views">
        <div className="filter-bar" style={{ marginBottom: 12 }}>
          <span className="kpi-label">Saved Presets:</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setTierFilter('all');
              setCategoryFilter('all');
              setHostingFilter('all');
              setSearchQ('');
            }}
          >
            All Repositories
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setTierFilter('red');
            }}
          >
            Red Attention Queue
          </button>
          {savedViews.map((v) => (
            <button
              key={v.id}
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setTierFilter(readStr(v.query, 'tier', 'all'));
                setCategoryFilter(readStr(v.query, 'category', 'all'));
                setHostingFilter(readStr(v.query, 'hosting', 'all'));
                setSearchQ(readStr(v.query, 'q', ''));
              }}
            >
              {v.name}
            </button>
          ))}
        </div>

        <div className="filter-bar">
          <input
            type="search"
            className="input"
            aria-label="Filter repository by slug or name"
            placeholder="Filter slug (e.g. example-org)..."
            value={searchQ}
            onChange={(e) => {
              setSearchQ(e.target.value);
            }}
          />

          <select
            className="select"
            aria-label="Filter by compliance tier"
            value={tierFilter}
            onChange={(e) => {
              setTierFilter(e.target.value);
            }}
          >
            <option value="all">All Tiers</option>
            <option value="green">Green</option>
            <option value="amber">Amber</option>
            <option value="red">Red</option>
          </select>

          <select
            className="select"
            aria-label="Filter by repository category"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
            }}
          >
            <option value="all">All Categories</option>
            <option value="service">Service</option>
            <option value="library">Library</option>
            <option value="cli">CLI</option>
            <option value="spec">Spec</option>
          </select>

          <select
            className="select"
            aria-label="Filter by expected hosting"
            value={hostingFilter}
            onChange={(e) => {
              setHostingFilter(e.target.value);
            }}
          >
            <option value="all">All Hosting</option>
            <option value="hetzner">Hetzner EU</option>
            <option value="local">Local</option>
            <option value="na">N/A</option>
          </select>

          <button
            type="button"
            className={`btn btn-sm ${displayMode === 'matrix' ? 'btn-primary' : ''}`}
            onClick={() => {
              setDisplayMode('matrix');
            }}
          >
            {t.views.matrix}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${displayMode === 'table' ? 'btn-primary' : ''}`}
            onClick={() => {
              setDisplayMode('table');
            }}
          >
            {t.views.table}
          </button>

          {comparedRepos.length === 2 ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setCompareOpen(true);
              }}
            >
              {t.actions.compareSelected}
            </button>
          ) : null}
        </div>

        <div className="filter-bar" style={{ marginTop: 10 }}>
          <input
            type="text"
            className="input"
            aria-label="New saved view name"
            placeholder="Preset name..."
            value={newViewName}
            onChange={(e) => {
              setNewViewName(e.target.value);
            }}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              void handleSaveView();
            }}
          >
            {t.actions.saveView}
          </button>
        </div>
      </section>

      {displayMode === 'matrix' ? (
        <PortfolioMatrix
          rules={matrixRules}
          repos={repos.map((r) => ({
            slug: r.slug,
            latestScore: r.latestScore,
            latestTier: r.latestTier,
            stageCode: r.stageCode,
          }))}
          cells={matrixCells}
          onSelectCell={(c) => {
            setSelectedCell(c);
          }}
          onOpenRepo={(slug) => {
            const [owner = '', repo = ''] = slug.split('/');
            onNavigate({ kind: 'repo', owner, repo });
          }}
        />
      ) : (
        <div className="matrix-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Compare</th>
                <th>Repository</th>
                <th>Category</th>
                <th>Score (Raw)</th>
                <th>Tier</th>
                <th>Stage</th>
                <th>CI / Sec / Docs / Dep</th>
                <th>4-Pillar Layers</th>
                <th>Advisories</th>
                <th>Waivers</th>
              </tr>
            </thead>
            <tbody>
              {repos.map((r) => (
                <tr key={r.slug}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.slug} for comparison`}
                      checked={compareSlugs.includes(r.slug)}
                      onChange={() => {
                        toggleCompareSlug(r.slug);
                      }}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const [owner = '', repo = ''] = r.slug.split('/');
                        onNavigate({ kind: 'repo', owner, repo });
                      }}
                    >
                      <span className="mono">{r.slug}</span>
                    </button>
                  </td>
                  <td>{r.repoCategory}</td>
                  <td className="mono">
                    {r.latestScore}% ({r.rawScore}%)
                  </td>
                  <td>
                    <span className={`badge badge-${r.latestTier}`}>{r.latestTier.toUpperCase()}</span>
                  </td>
                  <td className="mono">{r.stageCode}</td>
                  <td className="mono">
                    {r.ciScore}/{r.securityScore}/{r.docsLicenseScore}/{r.deploymentScore}
                  </td>
                  <td className="mono">
                    {r.fpConfirmed ?? '—'}/{r.fpNeeded ?? '—'}
                  </td>
                  <td className="mono">
                    C:{r.openAdvisoriesCritical} H:{r.openAdvisoriesHigh}
                  </td>
                  <td className="mono">{r.activeWaivers}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <CellEvidenceDrawer
        cell={selectedCell}
        onClose={() => {
          setSelectedCell(null);
        }}
        onWaiverCreated={() => {
          void loadData();
        }}
      />

      {compareOpen && comparedRepos.length === 2 ? (
        <RepoComparisonDrawer
          repos={comparedRepos}
          onClose={() => {
            setCompareOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
