import { useEffect, useState } from 'react';
import type { ActiveRoute } from './AppShell';

export function CommandPalette(props: {
  open: boolean;
  repoSlugs: string[];
  onClose: () => void;
  onNavigate: (route: ActiveRoute) => void;
}) {
  const [query, setQuery] = useState('');

  const { open, onClose } = props;

  useEffect(() => {
    if (!open) return;
    const handler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
    };
  }, [open, onClose]);

  if (!props.open) return null;

  const q = query.trim().toLowerCase();
  const staticCommands: Array<{ label: string; route: ActiveRoute }> = [
    { label: 'View: Portfolio & Heatmap Matrix', route: { kind: 'portfolio' } },
    { label: 'View: Standards & YAML Policy Editor', route: { kind: 'standards' } },
    { label: 'View: Fleet Operations & 3-Way Reconciler', route: { kind: 'fleet', tab: 'reconcile' } },
    { label: 'View: Weekly Executive Digest', route: { kind: 'fleet', tab: 'digest' } },
    { label: 'View: Supply Chain EOL & License Ledger', route: { kind: 'fleet', tab: 'supply' } },
    { label: 'View: Legacy XLSX/CSV Import Wizard', route: { kind: 'fleet', tab: 'import' } },
    { label: 'View: Executive Print Brief', route: { kind: 'print' } },
  ];

  const matchingRepos = props.repoSlugs
    .filter((slug) => !q || slug.toLowerCase().includes(q))
    .slice(0, 8)
    .map((slug) => {
      const [owner = '', repo = ''] = slug.split('/');
      return {
        label: `Repo: ${slug}`,
        route: { kind: 'repo', owner, repo } as ActiveRoute,
      };
    });

  const matchingStatic = staticCommands.filter((c) => !q || c.label.toLowerCase().includes(q));
  const combined = [...matchingStatic, ...matchingRepos];

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Command Palette">
      <div className="modal-card">
        <div className="filter-bar" style={{ justifyContent: 'space-between' }}>
          <strong>Command Palette</strong>
          <button type="button" className="btn btn-sm" onClick={props.onClose}>
            Esc / Close
          </button>
        </div>

        <input
          type="search"
          className="input"
          aria-label="Filter repositories and views"
          placeholder="Search repository slug or view..."
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />

        <ul className="nav-list">
          {combined.map((item) => (
            <li key={item.label}>
              <button
                type="button"
                className="nav-btn"
                onClick={() => {
                  props.onNavigate(item.route);
                  props.onClose();
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
