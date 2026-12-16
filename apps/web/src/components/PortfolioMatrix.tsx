import { useRef, type KeyboardEvent } from 'react';
import type { MatrixCellPayload } from './CellEvidenceDrawer';

export interface MatrixRuleHeader {
  ruleId: string;
  pillar: string;
  title: string;
  severity: string;
}

export interface MatrixRepoRow {
  slug: string;
  latestScore: number;
  latestTier: string;
  stageCode: string;
}

export function PortfolioMatrix(props: {
  rules: MatrixRuleHeader[];
  repos: MatrixRepoRow[];
  cells: Record<string, Record<string, MatrixCellPayload>>;
  onSelectCell: (cell: MatrixCellPayload) => void;
  onOpenRepo: (slug: string) => void;
}) {
  const tableRef = useRef<HTMLTableElement | null>(null);

  function handleCellKeyDown(ev: KeyboardEvent<HTMLButtonElement>, rowIdx: number, colIdx: number): void {
    let nextRow = rowIdx;
    let nextCol = colIdx;
    if (ev.key === 'ArrowRight') nextCol += 1;
    else if (ev.key === 'ArrowLeft') nextCol -= 1;
    else if (ev.key === 'ArrowDown') nextRow += 1;
    else if (ev.key === 'ArrowUp') nextRow -= 1;
    else return;

    ev.preventDefault();
    const selector = `button[data-rc="${nextRow}:${nextCol}"]`;
    const target = tableRef.current?.querySelector<HTMLButtonElement>(selector);
    target?.focus();
  }

  return (
    <div className="matrix-scroll" role="region" aria-label="Compliance Heatmap Matrix">
      <table className="data-table" ref={tableRef}>
        <thead>
          <tr>
            <th>Repository</th>
            <th>Score</th>
            <th>Stage</th>
            {props.rules.map((r) => (
              <th key={r.ruleId} title={`${r.title} (${r.pillar})`}>
                <span className="mono">{r.ruleId}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.repos.map((repo, rIdx) => (
            <tr key={repo.slug}>
              <td>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    props.onOpenRepo(repo.slug);
                  }}
                >
                  <span className="mono">{repo.slug}</span>
                </button>
              </td>
              <td className="mono">
                <span className={`badge badge-${repo.latestTier}`}>{repo.latestScore}%</span>
              </td>
              <td className="mono">{repo.stageCode}</td>
              {props.rules.map((rule, cIdx) => {
                const cell = props.cells[repo.slug]?.[rule.ruleId];
                if (!cell) {
                  return (
                    <td key={rule.ruleId}>
                      <span className="badge badge-na">—</span>
                    </td>
                  );
                }
                const cls = `matrix-cell-btn cell-${cell.status.replace(/_/g, '-')}`;
                return (
                  <td key={rule.ruleId}>
                    <button
                      type="button"
                      className={cls}
                      data-rc={`${rIdx}:${cIdx}`}
                      aria-label={`${repo.slug} ${rule.ruleId}: ${cell.status}`}
                      onKeyDown={(ev) => {
                        handleCellKeyDown(ev, rIdx, cIdx);
                      }}
                      onClick={() => {
                        props.onSelectCell(cell);
                      }}
                    >
                      {cell.status === 'insufficient_scope' ? 'SCOPE' : cell.status}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
