import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { unzipSync, strFromU8 } from 'fflate';
import { z } from 'zod';
import { redactSecrets } from '@aaa/schema';

export interface LegacyImportRow {
  slug: string;
  stageCode?: string | undefined;
  maturityStage?: string | undefined;
  overallScore?: number | undefined;
  notes?: string | undefined;
}

export interface LegacyImportDiffItem {
  slug: string;
  matchedRepoId: number | null;
  beforeScore: number | null;
  afterScore: number | null;
  beforeStage: string | null;
  afterStage: string | null;
  action: 'update' | 'skip_unknown';
}

export interface LegacyImportPreview {
  batchId: string;
  filename: string;
  format: 'csv' | 'json' | 'xlsx';
  totalRows: number;
  matchedCount: number;
  skippedCount: number;
  diff: LegacyImportDiffItem[];
}

const LegacyRowSchema = z.object({
  slug: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
  stageCode: z.string().regex(/^S[0-9]$/).optional(),
  maturityStage: z.string().min(2).max(120).optional(),
  overallScore: z.coerce.number().int().min(0).max(100).optional(),
  notes: z.string().max(400).optional(),
});

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 5000;

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function colRefToIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref.toUpperCase())?.[0] ?? 'A';
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseSharedStringsXml(xml: string): string[] {
  const items: string[] = [];
  const siMatches = xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
  for (const si of siMatches) {
    const body = si[1] ?? '';
    const tParts = [...body.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) =>
      decodeXmlEntities(m[1] ?? ''),
    );
    items.push(tParts.join(''));
  }
  return items;
}

export function parseXlsxLiteralRows(buffer: Buffer): LegacyImportRow[] {
  if (buffer.byteLength > MAX_BYTES) {
    throw new Error(`XLSX upload exceeds ${MAX_BYTES} byte limit`);
  }
  if (
    buffer.byteLength < 4 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b ||
    buffer[2] !== 0x03 ||
    buffer[3] !== 0x04
  ) {
    throw new Error('Invalid XLSX archive: missing PKZIP magic header');
  }

  const files = unzipSync(new Uint8Array(buffer));
  const entryNames = Object.keys(files);
  if (entryNames.some((n) => /vbaProject\.bin$/i.test(n))) {
    throw new Error('Macro-enabled spreadsheets (.xlsm / vbaProject.bin) are strictly rejected');
  }
  const sheetKey =
    entryNames.find((n) => n === 'xl/worksheets/sheet1.xml') ??
    entryNames.find((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n));
  if (!sheetKey || !files[sheetKey]) {
    throw new Error('Invalid XLSX archive: missing worksheet XML');
  }

  const sharedStringsRaw = files['xl/sharedStrings.xml'];
  const sharedStrings = sharedStringsRaw ? parseSharedStringsXml(strFromU8(sharedStringsRaw)) : [];
  const sheetXml = strFromU8(files[sheetKey]);

  const tableRows: string[][] = [];
  const rowMatches = sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g);
  for (const rm of rowMatches) {
    if (tableRows.length > MAX_ROWS) {
      throw new Error(`XLSX exceeds maximum ${MAX_ROWS} row limit`);
    }
    const cells: string[] = [];
    const cellMatches = (rm[1] ?? '').matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g);
    for (const cm of cellMatches) {
      const attrs = cm[1] ?? '';
      const inner = cm[2] ?? '';
      const refAttr = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1] ?? 'A1';
      const typeAttr = /\bt="([^"]+)"/i.exec(attrs)?.[1] ?? 'n';
      const colIdx = colRefToIndex(refAttr);

      let value = '';
      if (typeAttr === 'inlineStr') {
        value = decodeXmlEntities(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? '');
      } else {
        const vText = decodeXmlEntities(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '');
        if (typeAttr === 's') {
          const ssIdx = Number(vText);
          value = Number.isInteger(ssIdx) ? (sharedStrings[ssIdx] ?? '') : '';
        } else {
          value = vText;
        }
      }
      // Strip leading spreadsheet formula triggers as defense-in-depth
      if (/^[=+\-@\t\r]/.test(value)) {
        value = value.replace(/^[=+\-@\t\r]+/, '');
      }
      cells[colIdx] = value.trim();
    }
    if (cells.some((c) => Boolean(c))) {
      tableRows.push(cells);
    }
  }

  if (tableRows.length < 2) {
    return [];
  }
  const headers = (tableRows[0] ?? []).map((h) => h.trim().toLowerCase());
  const out: LegacyImportRow[] = [];
  for (let i = 1; i < tableRows.length; i++) {
    const r = tableRows[i] ?? [];
    const obj: Record<string, string | number> = {};
    headers.forEach((h, idx) => {
      const cell = r[idx];
      if (!cell) return;
      if (h === 'slug' || h === 'repo' || h === 'repository') obj['slug'] = cell;
      else if (h === 'stage' || h === 'stagecode' || h === 'stage_code') obj['stageCode'] = cell;
      else if (h === 'maturity' || h === 'maturitystage' || h === 'maturity_stage') obj['maturityStage'] = cell;
      else if (h === 'score' || h === 'overallscore' || h === 'overall_score') obj['overallScore'] = Number(cell);
      else if (h === 'notes' || h === 'comment') obj['notes'] = cell;
    });
    const parsed = LegacyRowSchema.safeParse(obj);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  return out;
}

function parseCsvRows(csvText: string): LegacyImportRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  if (lines.length - 1 > MAX_ROWS) {
    throw new Error(`CSV exceeds maximum ${MAX_ROWS} row limit`);
  }
  const headers = (lines[0] ?? '').split(',').map((h) => h.replace(/^"|"$/g, '').trim().toLowerCase());
  const out: LegacyImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = (lines[i] ?? '').split(',').map((c) => c.replace(/^"|"$/g, '').trim());
    const obj: Record<string, string | number> = {};
    headers.forEach((h, idx) => {
      const v = cols[idx];
      if (!v) return;
      if (h === 'slug' || h === 'repo' || h === 'repository') obj['slug'] = v;
      else if (h === 'stage' || h === 'stagecode' || h === 'stage_code') obj['stageCode'] = v;
      else if (h === 'maturity' || h === 'maturitystage' || h === 'maturity_stage') obj['maturityStage'] = v;
      else if (h === 'score' || h === 'overallscore' || h === 'overall_score') obj['overallScore'] = Number(v);
      else if (h === 'notes') obj['notes'] = v;
    });
    const parsed = LegacyRowSchema.safeParse(obj);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  return out;
}

function parseJsonRows(rawText: string): LegacyImportRow[] {
  const raw = JSON.parse(rawText) as unknown;
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && Array.isArray((raw as { repositories?: unknown[] }).repositories)
      ? (raw as { repositories: unknown[] }).repositories
      : [];
  if (arr.length > MAX_ROWS) {
    throw new Error(`JSON import exceeds maximum ${MAX_ROWS} row limit`);
  }
  const out: LegacyImportRow[] = [];
  for (const item of arr) {
    const parsed = LegacyRowSchema.safeParse(item);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  return out;
}

export function previewLegacyImport(options: {
  db: Database.Database;
  filename: string;
  format: 'csv' | 'json' | 'xlsx';
  content: Buffer;
  actor: string;
}): LegacyImportPreview {
  const { db, filename, format, content, actor } = options;
  if (content.byteLength > MAX_BYTES) {
    throw new Error(`Upload exceeds ${MAX_BYTES} byte limit`);
  }
  const rows =
    format === 'xlsx'
      ? parseXlsxLiteralRows(content)
      : format === 'csv'
        ? parseCsvRows(content.toString('utf8'))
        : parseJsonRows(content.toString('utf8'));

  const findRepo = db.prepare(
    'SELECT id, latest_score, latest_stage_code, latest_maturity_stage FROM repositories WHERE slug = ?',
  );
  const diff: LegacyImportDiffItem[] = [];
  for (const r of rows) {
    const existing = findRepo.get(r.slug) as
      | { id: number; latest_score: number | null; latest_stage_code: string; latest_maturity_stage: string }
      | undefined;
    if (!existing) {
      diff.push({
        slug: r.slug,
        matchedRepoId: null,
        beforeScore: null,
        afterScore: r.overallScore ?? null,
        beforeStage: null,
        afterStage: r.stageCode ?? null,
        action: 'skip_unknown',
      });
    } else {
      diff.push({
        slug: r.slug,
        matchedRepoId: existing.id,
        beforeScore: existing.latest_score,
        afterScore: r.overallScore ?? existing.latest_score,
        beforeStage: existing.latest_stage_code,
        afterStage: r.stageCode ?? existing.latest_stage_code,
        action: 'update',
      });
    }
  }

  const batchId = randomUUID();
  const safeName = redactSecrets(filename).slice(0, 120);
  db.prepare(
    `INSERT INTO import_batches (id, actor, filename, format, status, staged_json)
     VALUES (?, ?, ?, ?, 'preview', ?)`,
  ).run(batchId, actor, safeName, format, JSON.stringify({ rows, diff }));

  return {
    batchId,
    filename: safeName,
    format,
    totalRows: rows.length,
    matchedCount: diff.filter((d) => d.action === 'update').length,
    skippedCount: diff.filter((d) => d.action === 'skip_unknown').length,
    diff,
  };
}

export function commitLegacyImport(
  db: Database.Database,
  batchId: string,
  actor: string,
): { batchId: string; updatedCount: number } {
  const batch = db
    .prepare('SELECT id, status, staged_json FROM import_batches WHERE id = ?')
    .get(batchId) as { id: string; status: string; staged_json: string } | undefined;
  if (!batch) throw new Error(`Import batch ${batchId} not found`);
  if (batch.status !== 'preview') throw new Error(`Import batch ${batchId} is already ${batch.status}`);

  const staged = JSON.parse(batch.staged_json) as { rows: LegacyImportRow[]; diff: LegacyImportDiffItem[] };
  const rollbackSnapshot: Array<{
    id: number;
    latest_score: number | null;
    latest_stage_code: string;
    latest_maturity_stage: string;
  }> = [];

  const getRepo = db.prepare(
    'SELECT id, latest_score, latest_stage_code, latest_maturity_stage FROM repositories WHERE slug = ?',
  );
  const updateRepo = db.prepare(
    `UPDATE repositories
     SET latest_score = COALESCE(?, latest_score),
         latest_stage_code = COALESCE(?, latest_stage_code),
         latest_maturity_stage = COALESCE(?, latest_maturity_stage),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
  );

  let updatedCount = 0;
  const tx = db.transaction(() => {
    for (const row of staged.rows) {
      const prev = getRepo.get(row.slug) as
        | { id: number; latest_score: number | null; latest_stage_code: string; latest_maturity_stage: string }
        | undefined;
      if (!prev) continue;
      rollbackSnapshot.push(prev);
      updateRepo.run(row.overallScore ?? null, row.stageCode ?? null, row.maturityStage ?? null, prev.id);
      updatedCount += 1;
    }

    db.prepare(
      `UPDATE import_batches
       SET status = 'committed', rollback_json = ?, committed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(JSON.stringify(rollbackSnapshot), batchId);

    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES (?, 'legacy_import_commit', NULL, 'ok', ?)`,
    ).run(actor, `batch=${batchId} updated=${updatedCount}`);
  });

  tx();
  return { batchId, updatedCount };
}

export function rollbackLegacyImport(
  db: Database.Database,
  batchId: string,
  actor: string,
): { batchId: string; restoredCount: number } {
  const batch = db
    .prepare('SELECT id, status, rollback_json FROM import_batches WHERE id = ?')
    .get(batchId) as { id: string; status: string; rollback_json: string | null } | undefined;
  if (!batch) throw new Error(`Import batch ${batchId} not found`);
  if (batch.status !== 'committed' || !batch.rollback_json) {
    throw new Error(`Import batch ${batchId} cannot be rolled back (status=${batch.status})`);
  }

  const prevRows = JSON.parse(batch.rollback_json) as Array<{
    id: number;
    latest_score: number | null;
    latest_stage_code: string;
    latest_maturity_stage: string;
  }>;

  const restoreStmt = db.prepare(
    `UPDATE repositories
     SET latest_score = ?, latest_stage_code = ?, latest_maturity_stage = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
  );

  const tx = db.transaction(() => {
    for (const prev of prevRows) {
      restoreStmt.run(prev.latest_score, prev.latest_stage_code, prev.latest_maturity_stage, prev.id);
    }
    db.prepare(`UPDATE import_batches SET status = 'rolled_back' WHERE id = ?`).run(batchId);
    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES (?, 'legacy_import_rollback', NULL, 'ok', ?)`,
    ).run(actor, `batch=${batchId} restored=${prevRows.length}`);
  });

  tx();
  return { batchId, restoredCount: prevRows.length };
}
