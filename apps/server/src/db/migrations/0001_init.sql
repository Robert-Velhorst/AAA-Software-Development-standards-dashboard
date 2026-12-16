CREATE TABLE IF NOT EXISTS repositories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private', 'internal')),
  repo_category TEXT NOT NULL DEFAULT 'service' CHECK (repo_category IN ('service', 'library', 'cli', 'spec')),
  default_branch TEXT NOT NULL DEFAULT 'main',
  expected_hosting TEXT NOT NULL DEFAULT 'hetzner' CHECK (expected_hosting IN ('hetzner', 'local', 'na')),
  archived INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  etag_repo TEXT,
  etag_issues TEXT,
  etag_actions TEXT,
  last_synced_at TEXT,
  last_sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (last_sync_status IN ('ok', 'error', 'rate_limited', 'pending')),
  last_sync_error TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  latest_score INTEGER CHECK (latest_score BETWEEN 0 AND 100),
  raw_score INTEGER CHECK (raw_score BETWEEN 0 AND 100),
  latest_tier TEXT NOT NULL DEFAULT 'unknown' CHECK (latest_tier IN ('green', 'amber', 'red', 'unknown')),
  latest_stage_code TEXT NOT NULL DEFAULT 'S0',
  latest_maturity_stage TEXT NOT NULL DEFAULT '01 - Empty Skeleton (0%)',
  branches_count INTEGER NOT NULL DEFAULT 1,
  open_prs_count INTEGER NOT NULL DEFAULT 0,
  has_semver_release INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_repositories_tier_score
  ON repositories(latest_tier, latest_score DESC, slug ASC);

CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual', 'cli', 'webhook')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'partial', 'failed', 'paused')),
  repos_targeted INTEGER NOT NULL DEFAULT 0,
  repos_succeeded INTEGER NOT NULL DEFAULT 0,
  repos_failed INTEGER NOT NULL DEFAULT 0,
  rate_limit_remaining INTEGER,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS github_etag_cache (
  cache_key TEXT PRIMARY KEY,
  repo_id INTEGER REFERENCES repositories(id) ON DELETE CASCADE,
  etag TEXT,
  last_modified TEXT,
  payload_json TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_github_etag_repo
  ON github_etag_cache(repo_id);

CREATE TABLE IF NOT EXISTS repo_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  sync_run_id INTEGER REFERENCES sync_runs(id) ON DELETE SET NULL,
  captured_at TEXT NOT NULL,
  bucket_iso TEXT NOT NULL,
  rollup_tier TEXT NOT NULL DEFAULT 'raw_12h' CHECK (rollup_tier IN ('raw_12h', 'daily')),
  overall_score INTEGER NOT NULL CHECK (overall_score BETWEEN 0 AND 100),
  raw_score INTEGER NOT NULL DEFAULT 0 CHECK (raw_score BETWEEN 0 AND 100),
  ci_score INTEGER NOT NULL CHECK (ci_score BETWEEN 0 AND 100),
  security_score INTEGER NOT NULL CHECK (security_score BETWEEN 0 AND 100),
  docs_license_score INTEGER NOT NULL CHECK (docs_license_score BETWEEN 0 AND 100),
  deployment_score INTEGER NOT NULL CHECK (deployment_score BETWEEN 0 AND 100),
  ci_pass_rate_20 REAL,
  open_advisories_critical INTEGER NOT NULL DEFAULT 0,
  open_advisories_high INTEGER NOT NULL DEFAULT 0,
  open_advisories_medium INTEGER NOT NULL DEFAULT 0,
  open_advisories_low INTEGER NOT NULL DEFAULT 0,
  spdx_license TEXT,
  branch_protected TEXT NOT NULL DEFAULT 'unknown',
  unlabeled_roadmap_issues INTEGER NOT NULL DEFAULT 0,
  has_vercel_drift INTEGER NOT NULL DEFAULT 0,
  worktree_state TEXT NOT NULL DEFAULT 'unknown' CHECK (worktree_state IN ('clean', 'dirty', 'unknown')),
  stage_code TEXT NOT NULL DEFAULT 'S0',
  feature_completeness_pct INTEGER NOT NULL DEFAULT 0,
  UNIQUE(repo_id, bucket_iso)
);

CREATE INDEX IF NOT EXISTS idx_repo_snapshots_repo_captured
  ON repo_snapshots(repo_id, captured_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_repo_snapshots_bucket
  ON repo_snapshots(rollup_tier, captured_at);

CREATE TABLE IF NOT EXISTS rule_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id INTEGER NOT NULL REFERENCES repo_snapshots(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  pillar TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  status TEXT NOT NULL CHECK (status IN ('pass', 'warn', 'fail', 'na', 'insufficient_scope', 'waived')),
  raw_status TEXT NOT NULL CHECK (raw_status IN ('pass', 'warn', 'fail', 'na', 'insufficient_scope', 'waived')),
  weight INTEGER NOT NULL,
  message TEXT NOT NULL,
  remediation_hint TEXT,
  remediation_command TEXT
);

CREATE INDEX IF NOT EXISTS idx_rule_evaluations_snapshot
  ON rule_evaluations(snapshot_id, status, pillar);

CREATE TABLE IF NOT EXISTS ci_workflow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  github_run_id INTEGER NOT NULL,
  workflow_name TEXT NOT NULL,
  head_branch TEXT NOT NULL,
  conclusion TEXT,
  run_attempt INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  run_started_at TEXT NOT NULL,
  html_url TEXT NOT NULL,
  UNIQUE(repo_id, github_run_id)
);

CREATE INDEX IF NOT EXISTS idx_ci_workflow_runs_repo_started
  ON ci_workflow_runs(repo_id, run_started_at DESC);

CREATE TABLE IF NOT EXISTS security_advisories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  alert_number INTEGER NOT NULL,
  source_tool TEXT NOT NULL DEFAULT 'dependabot',
  package_name TEXT NOT NULL,
  ecosystem TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  state TEXT NOT NULL CHECK (state IN ('open', 'fixed', 'dismissed')),
  cve_id TEXT,
  installed_version TEXT,
  fixed_version TEXT,
  first_seen_at TEXT NOT NULL,
  html_url TEXT NOT NULL,
  UNIQUE(repo_id, alert_number)
);

CREATE INDEX IF NOT EXISTS idx_security_advisories_repo_state
  ON security_advisories(repo_id, state, severity);

CREATE INDEX IF NOT EXISTS idx_security_advisories_cve
  ON security_advisories(cve_id, package_name);

CREATE TABLE IF NOT EXISTS four_pillar_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  imported_at TEXT NOT NULL,
  source_tool TEXT NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'snapshot_import',
  commit_sha TEXT NOT NULL DEFAULT 'unknown',
  needed_layers INTEGER NOT NULL,
  confirmed_layers INTEGER NOT NULL,
  na_layers INTEGER NOT NULL DEFAULT 0,
  p1_summary TEXT NOT NULL,
  p2_summary TEXT NOT NULL,
  p3_summary TEXT NOT NULL,
  p4_summary TEXT NOT NULL,
  cells_json TEXT NOT NULL,
  UNIQUE(repo_id, commit_sha, source_kind)
);

CREATE INDEX IF NOT EXISTS idx_four_pillar_repo_imported
  ON four_pillar_audits(repo_id, imported_at DESC);

CREATE TABLE IF NOT EXISTS project_v2_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  project_title TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_title TEXT NOT NULL,
  status_field TEXT,
  priority_field TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(repo_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_project_v2_repo
  ON project_v2_items(repo_id);

CREATE TABLE IF NOT EXISTS waivers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  finding_fingerprint TEXT,
  exception_type TEXT NOT NULL CHECK (exception_type IN ('risk_accepted', 'compensating_control', 'false_positive', 'deferred_prototype')),
  justification TEXT NOT NULL,
  compensating_control TEXT,
  tracking_issue_url TEXT,
  approver TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired_reopened')),
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_waivers_repo_status
  ON waivers(repo_id, rule_id, status);

CREATE TABLE IF NOT EXISTS saved_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operator_id TEXT NOT NULL,
  name TEXT NOT NULL,
  query_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(operator_id, name)
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  repo_slug TEXT,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  status TEXT NOT NULL DEFAULT 'processed'
);

CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  filename TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('csv', 'json', 'xlsx')),
  status TEXT NOT NULL CHECK (status IN ('preview', 'committed', 'rolled_back')),
  staged_json TEXT NOT NULL,
  rollback_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  committed_at TEXT
);

CREATE TABLE IF NOT EXISTS policy_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_label TEXT NOT NULL,
  rules_yaml TEXT NOT NULL,
  published_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS alert_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  channel_type TEXT NOT NULL CHECK (channel_type IN ('slack', 'teams', 'webhook', 'email')),
  endpoint_url_masked TEXT NOT NULL,
  min_severity TEXT NOT NULL CHECK (min_severity IN ('critical', 'high', 'medium', 'low')),
  cooldown_minutes INTEGER NOT NULL DEFAULT 60,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS alert_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL REFERENCES alert_channels(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  severity TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'suppressed', 'failed')),
  delivered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_alert_deliveries_channel_dedupe
  ON alert_deliveries(channel_id, dedupe_key, delivered_at DESC);

CREATE TABLE IF NOT EXISTS weekly_digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_id TEXT NOT NULL UNIQUE,
  generated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repo_metadata_artifacts (
  repo_id INTEGER PRIMARY KEY REFERENCES repositories(id) ON DELETE CASCADE,
  dependencies_json TEXT NOT NULL DEFAULT '{}',
  workflows_json TEXT NOT NULL DEFAULT '[]',
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  worktree_json TEXT,
  agent_findings_json TEXT NOT NULL DEFAULT '[]',
  eol_status TEXT NOT NULL DEFAULT 'pass',
  license_conflict_count INTEGER NOT NULL DEFAULT 0,
  features_evidence_json TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS operator_sessions (
  id TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_operator_sessions_expires
  ON operator_sessions(expires_at);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_slug TEXT,
  outcome TEXT NOT NULL,
  details TEXT,
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_events_occurred
  ON audit_events(occurred_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only');
END;
