import { parse as parseYaml } from 'yaml';
import type { GithubReadOnlyClient } from '../client.js';

export interface CiWorkflowRunRecord {
  githubRunId: number;
  workflowName: string;
  headBranch: string;
  conclusion: string | null;
  runAttempt: number;
  durationMs: number;
  runStartedAt: string;
  htmlUrl: string;
}

export interface WorkflowHygieneAudit {
  path: string;
  hasConcurrencyCancel: boolean;
  hasCache: boolean;
  hasDuplicateTriggers: boolean;
  avgDurationMs: number;
  p95DurationMs: number;
  flakeIndex: number;
  monthlyMinutes: number;
}

export interface CiCollectedResult {
  hasWorkflows: boolean;
  workflowCount: number;
  ciPassRate20: number | null;
  ciFailureStreak: number;
  runs: CiWorkflowRunRecord[];
  workflowAudits: WorkflowHygieneAudit[];
}

export function auditWorkflowYamlContent(path: string, yamlContent: string): {
  hasConcurrencyCancel: boolean;
  hasCache: boolean;
  hasDuplicateTriggers: boolean;
} {
  let parsed: Record<string, unknown> = {};
  try {
    const raw = parseYaml(yamlContent) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    return {
      hasConcurrencyCancel: false,
      hasCache: false,
      hasDuplicateTriggers: false,
    };
  }

  const conc = parsed['concurrency'] as Record<string, unknown> | undefined;
  const hasConcurrencyCancel = Boolean(conc && conc['cancel-in-progress'] === true);
  const lower = yamlContent.toLowerCase();
  const hasCache =
    lower.includes('actions/cache') ||
    /cache:\s*['"]?(npm|pnpm|yarn|pip)['"]?/i.test(yamlContent);

  const onObj = (parsed['on'] ?? parsed['true']) as Record<string, unknown> | string[] | undefined;
  let hasDuplicateTriggers = false;
  if (Array.isArray(onObj)) {
    hasDuplicateTriggers = onObj.includes('push') && onObj.includes('pull_request');
  } else if (onObj && typeof onObj === 'object') {
    const pushCfg = onObj['push'] as Record<string, unknown> | null | undefined;
    const prCfg = onObj['pull_request'] as Record<string, unknown> | null | undefined;
    if ('push' in onObj && 'pull_request' in onObj) {
      const pushNarrowed = Boolean(pushCfg && (pushCfg['branches'] || pushCfg['paths']));
      const prNarrowed = Boolean(prCfg && (prCfg['branches'] || prCfg['paths']));
      hasDuplicateTriggers = !pushNarrowed || !prNarrowed;
    }
  }

  return { hasConcurrencyCancel, hasCache, hasDuplicateTriggers };
}

export function computeFlakeAndDurationStats(runs: ReadonlyArray<CiWorkflowRunRecord>): {
  passRate20: number | null;
  failureStreak: number;
  flakeIndex: number;
  avgDurationMs: number;
  p95DurationMs: number;
  monthlyMinutes: number;
} {
  const completed = runs.filter(
    (r) => r.conclusion !== null && r.conclusion !== 'skipped',
  );
  if (completed.length === 0) {
    return {
      passRate20: null,
      failureStreak: 0,
      flakeIndex: 0,
      avgDurationMs: 0,
      p95DurationMs: 0,
      monthlyMinutes: 0,
    };
  }

  const last20 = completed.slice(0, 20);
  const passed20 = last20.filter((r) => r.conclusion === 'success').length;
  const passRate20 = Math.round((passed20 / last20.length) * 1000) / 10;

  let failureStreak = 0;
  for (const r of last20) {
    if (r.conclusion === 'failure' || r.conclusion === 'timed_out') {
      failureStreak += 1;
    } else {
      break;
    }
  }

  const recoveredFlakes = completed.filter(
    (r) => r.conclusion === 'success' && r.runAttempt > 1,
  ).length;
  const flakeIndex = Math.round((recoveredFlakes / completed.length) * 1000) / 1000;

  const durations = completed.map((r) => Math.max(0, r.durationMs)).sort((a, b) => a - b);
  const totalMs = durations.reduce((acc, d) => acc + d, 0);
  const avgDurationMs = Math.round(totalMs / durations.length);
  const p95Idx = Math.min(durations.length - 1, Math.ceil(0.95 * durations.length) - 1);
  const p95DurationMs = durations[p95Idx] ?? 0;

  const monthlyMinutes = Math.round((totalMs / 60_000) * 10) / 10;
  return {
    passRate20,
    failureStreak,
    flakeIndex,
    avgDurationMs,
    p95DurationMs,
    monthlyMinutes,
  };
}

interface GithubActionsRunsResponse {
  workflow_runs?: Array<{
    id: number;
    name?: string;
    head_branch?: string;
    conclusion?: string | null;
    run_attempt?: number;
    run_started_at?: string;
    created_at?: string;
    updated_at?: string;
    html_url?: string;
  }>;
}

export async function collectCiMetrics(
  client: GithubReadOnlyClient,
  repoId: number,
  slug: string,
  treePaths: ReadonlyArray<string>,
): Promise<CiCollectedResult> {
  const [owner, name] = slug.split('/');
  if (!owner || !name) {
    throw new Error(`Invalid repository slug: ${slug}`);
  }

  const workflowPaths = treePaths.filter((p) =>
    /^\.github\/workflows\/.+\.(yml|yaml)$/i.test(p),
  );

  if (workflowPaths.length === 0) {
    return {
      hasWorkflows: false,
      workflowCount: 0,
      ciPassRate20: null,
      ciFailureStreak: 0,
      runs: [],
      workflowAudits: [],
    };
  }

  let runs: CiWorkflowRunRecord[] = [];
  try {
    const res = await client.requestJson<GithubActionsRunsResponse>(
      `/repos/${owner}/${name}/actions/runs?per_page=50`,
      repoId,
    );
    runs = (res.data.workflow_runs ?? []).map((r) => {
      const startIso = r.run_started_at ?? r.created_at ?? new Date().toISOString();
      const endIso = r.updated_at ?? startIso;
      const dur = Math.max(0, Date.parse(endIso) - Date.parse(startIso));
      return {
        githubRunId: r.id,
        workflowName: r.name ?? 'CI',
        headBranch: r.head_branch ?? 'main',
        conclusion: r.conclusion ?? null,
        runAttempt: r.run_attempt ?? 1,
        durationMs: Number.isFinite(dur) ? dur : 0,
        runStartedAt: startIso,
        htmlUrl: r.html_url ?? `https://github.com/${owner}/${name}/actions/runs/${r.id}`,
      };
    });
  } catch {
    runs = [];
  }

  const stats = computeFlakeAndDurationStats(runs);

  const workflowAudits: WorkflowHygieneAudit[] = [];
  for (const wfPath of workflowPaths.slice(0, 5)) {
    try {
      const contentRes = await client.requestJson<{ content?: string; encoding?: string }>(
        `/repos/${owner}/${name}/contents/${wfPath}`,
        repoId,
      );
      const yamlTxt =
        contentRes.data.encoding === 'base64' && contentRes.data.content
          ? Buffer.from(contentRes.data.content, 'base64').toString('utf8')
          : '';
      const flags = auditWorkflowYamlContent(wfPath, yamlTxt);
      workflowAudits.push({
        path: wfPath,
        ...flags,
        avgDurationMs: stats.avgDurationMs,
        p95DurationMs: stats.p95DurationMs,
        flakeIndex: stats.flakeIndex,
        monthlyMinutes: stats.monthlyMinutes,
      });
    } catch {
      workflowAudits.push({
        path: wfPath,
        hasConcurrencyCancel: false,
        hasCache: false,
        hasDuplicateTriggers: false,
        avgDurationMs: stats.avgDurationMs,
        p95DurationMs: stats.p95DurationMs,
        flakeIndex: stats.flakeIndex,
        monthlyMinutes: stats.monthlyMinutes,
      });
    }
  }

  return {
    hasWorkflows: true,
    workflowCount: workflowPaths.length,
    ciPassRate20: stats.passRate20,
    ciFailureStreak: stats.failureStreak,
    runs,
    workflowAudits,
  };
}
