import type Database from 'better-sqlite3';
import {
  PortfolioSnapshotImportV1Schema,
  WorktreeParityPayloadSchema,
  redactSecrets,
  type PortfolioSnapshotImportV1,
  type WorktreeParityPayload,
} from '@aaa/schema';

export interface SnapshotImportSummary {
  sourceTool: string;
  generatedAt: string;
  accepted: number;
  skippedUnknownRepos: string[];
}

export function ingestPortfolioSnapshot(
  db: Database.Database,
  rawBody: unknown,
  actor: string,
): SnapshotImportSummary {
  const payload: PortfolioSnapshotImportV1 = PortfolioSnapshotImportV1Schema.parse(rawBody);
  const nowIso = new Date().toISOString();
  const skippedUnknownRepos: string[] = [];
  let accepted = 0;

  const findRepo = db.prepare('SELECT id FROM repositories WHERE slug = ?');
  const upsertAudit = db.prepare(
    `INSERT INTO four_pillar_audits (
      repo_id, imported_at, source_tool, source_kind, commit_sha,
      needed_layers, confirmed_layers, na_layers,
      p1_summary, p2_summary, p3_summary, p4_summary, cells_json
    ) VALUES (?, ?, ?, 'snapshot_import', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(repo_id, commit_sha, source_kind) DO UPDATE SET
      imported_at = excluded.imported_at,
      source_tool = excluded.source_tool,
      needed_layers = excluded.needed_layers,
      confirmed_layers = excluded.confirmed_layers,
      na_layers = excluded.na_layers,
      p1_summary = excluded.p1_summary,
      p2_summary = excluded.p2_summary,
      p3_summary = excluded.p3_summary,
      p4_summary = excluded.p4_summary,
      cells_json = excluded.cells_json`,
  );
  const updateRepoWorktree = db.prepare(
    `UPDATE repo_snapshots SET worktree_state = ? WHERE repo_id = ? AND id = (
      SELECT id FROM repo_snapshots WHERE repo_id = ? ORDER BY captured_at DESC, id DESC LIMIT 1
    )`,
  );

  const tx = db.transaction(() => {
    for (const entry of payload.repositories) {
      const repoRow = findRepo.get(entry.slug) as { id: number } | undefined;
      if (!repoRow) {
        skippedUnknownRepos.push(entry.slug);
        continue;
      }
      const fp = entry.four_pillar;
      upsertAudit.run(
        repoRow.id,
        nowIso,
        redactSecrets(payload.source_tool),
        entry.commit_sha ?? 'unknown',
        fp.needed_layers,
        fp.confirmed_layers,
        fp.na_layers,
        redactSecrets(fp.p1_summary),
        redactSecrets(fp.p2_summary),
        redactSecrets(fp.p3_summary),
        redactSecrets(fp.p4_summary),
        JSON.stringify(fp.cells),
      );
      updateRepoWorktree.run(entry.worktree_state, repoRow.id, repoRow.id);
      accepted += 1;
    }

    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES (?, 'portfolio_snapshot_import', NULL, 'ok', ?)`,
    ).run(
      actor,
      `source=${redactSecrets(payload.source_tool)} accepted=${accepted} skipped=${skippedUnknownRepos.length}`,
    );
  });

  tx();
  return {
    sourceTool: payload.source_tool,
    generatedAt: payload.generated_at,
    accepted,
    skippedUnknownRepos,
  };
}

export function ingestWorktreeParity(
  db: Database.Database,
  rawBody: unknown,
  actor: string,
): WorktreeParityPayload {
  const payload = WorktreeParityPayloadSchema.parse(rawBody);
  const repo = db
    .prepare('SELECT id FROM repositories WHERE slug = ?')
    .get(payload.repoSlug) as { id: number } | undefined;
  if (!repo) {
    throw new Error(`Unknown repository slug: ${payload.repoSlug}`);
  }

  const state = payload.dirtyFileCount > 0 ? 'dirty' : 'clean';
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO repo_metadata_artifacts (repo_id, worktree_json, updated_at)
       VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(repo_id) DO UPDATE SET
         worktree_json = excluded.worktree_json,
         updated_at = excluded.updated_at`,
    ).run(repo.id, JSON.stringify(payload));

    db.prepare(
      `UPDATE repo_snapshots SET worktree_state = ? WHERE id = (
        SELECT id FROM repo_snapshots WHERE repo_id = ? ORDER BY captured_at DESC, id DESC LIMIT 1
      )`,
    ).run(state, repo.id);

    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES (?, 'worktree_parity_report', ?, 'ok', ?)`,
    ).run(
      actor,
      payload.repoSlug,
      `branch=${payload.currentBranch} ahead=${payload.aheadCount} behind=${payload.behindCount} dirty=${payload.dirtyFileCount}`,
    );
  });

  tx();
  return payload;
}
