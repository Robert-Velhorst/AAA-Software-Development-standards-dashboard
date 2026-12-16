import type Database from 'better-sqlite3';

export interface ThreeWayReconciliationRow {
  slug: string;
  githubScore: number;
  githubStage: string;
  fourPillarConfirmedRatio: number | null;
  worktreeState: string;
  projectItemsTotal: number;
  projectItemsDone: number;
  driftFlags: string[];
  reconciledStatus: 'aligned' | 'drift_detected' | 'partial_evidence';
}

export function computeThreeWayReconciliation(db: Database.Database): ThreeWayReconciliationRow[] {
  const rows = db
    .prepare(
      `SELECT r.id, r.slug, r.latest_score, r.latest_stage_code,
              (SELECT rs.worktree_state FROM repo_snapshots rs WHERE rs.repo_id = r.id ORDER BY rs.captured_at DESC, rs.id DESC LIMIT 1) AS worktree_state,
              (SELECT fp.needed_layers FROM four_pillar_audits fp WHERE fp.repo_id = r.id ORDER BY fp.imported_at DESC, fp.id DESC LIMIT 1) AS needed_layers,
              (SELECT fp.confirmed_layers FROM four_pillar_audits fp WHERE fp.repo_id = r.id ORDER BY fp.imported_at DESC, fp.id DESC LIMIT 1) AS confirmed_layers,
              (SELECT COUNT(*) FROM project_v2_items pv WHERE pv.repo_id = r.id) AS proj_total,
              (SELECT COUNT(*) FROM project_v2_items pv WHERE pv.repo_id = r.id AND LOWER(COALESCE(pv.status_field, '')) = 'done') AS proj_done,
              (SELECT ma.features_evidence_json FROM repo_metadata_artifacts ma WHERE ma.repo_id = r.id) AS features_json
       FROM repositories r
       WHERE r.enabled = 1
       ORDER BY r.slug ASC`,
    )
    .all() as Array<{
    id: number;
    slug: string;
    latest_score: number | null;
    latest_stage_code: string;
    worktree_state: string | null;
    needed_layers: number | null;
    confirmed_layers: number | null;
    proj_total: number;
    proj_done: number;
    features_json: string | null;
  }>;

  return rows.map((row) => {
    const githubScore = row.latest_score ?? 0;
    const worktreeState = row.worktree_state ?? 'unknown';
    const ratio =
      row.needed_layers && row.needed_layers > 0 && row.confirmed_layers !== null
        ? Math.round((row.confirmed_layers / row.needed_layers) * 100) / 100
        : null;

    const driftFlags: string[] = [];
    if (worktreeState === 'dirty') {
      driftFlags.push('local_worktree_dirty');
    }
    if (ratio !== null && githubScore >= 85 && ratio < 0.7) {
      driftFlags.push('score_exceeds_4pillar_evidence');
    }
    if (row.proj_total > 0 && row.proj_done === row.proj_total && githubScore < 75) {
      driftFlags.push('project_v2_done_vs_red_compliance');
    }
    if (row.features_json) {
      try {
        const parsed = JSON.parse(row.features_json) as { evidenceFreshness?: string };
        if (parsed.evidenceFreshness === 'behind_head') {
          driftFlags.push('test_results_stale_behind_head');
        }
      } catch {
        // Ignore malformed metadata JSON
      }
    }

    const reconciledStatus: ThreeWayReconciliationRow['reconciledStatus'] =
      driftFlags.length > 0 ? 'drift_detected' : ratio === null ? 'partial_evidence' : 'aligned';

    return {
      slug: row.slug,
      githubScore,
      githubStage: row.latest_stage_code,
      fourPillarConfirmedRatio: ratio,
      worktreeState,
      projectItemsTotal: row.proj_total,
      projectItemsDone: row.proj_done,
      driftFlags,
      reconciledStatus,
    };
  });
}
