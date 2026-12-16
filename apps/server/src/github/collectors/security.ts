import { redactSecrets } from '@aaa/schema';
import type { GithubReadOnlyClient } from '../client.js';

export interface NormalizedAdvisory {
  alertNumber: number;
  sourceTool: 'dependabot' | 'sarif' | 'sbom' | 'osv';
  packageName: string;
  ecosystem: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  state: 'open' | 'fixed' | 'dismissed';
  cveId: string | null;
  installedVersion: string | null;
  fixedVersion: string | null;
  firstSeenAt: string;
  htmlUrl: string;
  slaOverdue: boolean;
}

export interface SecurityCollectedResult {
  scopeStatus: 'ok' | 'insufficient_scope';
  critical: number;
  high: number;
  medium: number;
  low: number;
  advisories: NormalizedAdvisory[];
}

const SLA_HOURS: Record<NormalizedAdvisory['severity'], number> = {
  critical: 24,
  high: 24 * 7,
  medium: 24 * 30,
  low: 24 * 90,
};

export function isSlaOverdue(
  severity: NormalizedAdvisory['severity'],
  firstSeenAtIso: string,
  nowMs = Date.now(),
): boolean {
  const seenMs = Date.parse(firstSeenAtIso);
  if (!Number.isFinite(seenMs)) return false;
  return nowMs - seenMs > SLA_HOURS[severity] * 3_600_000;
}

export function parseSarifFindings(rawJson: string, repoSlug: string): NormalizedAdvisory[] {
  const parsed = JSON.parse(rawJson) as {
    runs?: Array<{
      tool?: { driver?: { name?: string } };
      results?: Array<{
        ruleId?: string;
        level?: string;
        message?: { text?: string };
      }>;
    }>;
  };
  const out: NormalizedAdvisory[] = [];
  let idx = 1;
  for (const run of parsed.runs ?? []) {
    const toolName = run.tool?.driver?.name ?? 'sarif';
    for (const res of run.results ?? []) {
      const level = (res.level ?? 'warning').toLowerCase();
      const severity: NormalizedAdvisory['severity'] =
        level === 'error' ? 'high' : level === 'warning' ? 'medium' : 'low';
      out.push({
        alertNumber: 90_000 + idx++,
        sourceTool: 'sarif',
        packageName: redactSecrets(res.ruleId ?? toolName),
        ecosystem: 'sast',
        severity,
        state: 'open',
        cveId: res.ruleId ?? null,
        installedVersion: null,
        fixedVersion: null,
        firstSeenAt: new Date().toISOString(),
        htmlUrl: `https://github.com/${repoSlug}/security/code-scanning`,
        slaOverdue: false,
      });
    }
  }
  return out;
}

export function parseCycloneDxComponents(
  rawJson: string,
): Array<{ name: string; version: string; license: string }> {
  const parsed = JSON.parse(rawJson) as {
    components?: Array<{
      name?: string;
      version?: string;
      licenses?: Array<{ license?: { id?: string; name?: string } }>;
    }>;
  };
  return (parsed.components ?? [])
    .filter((c): c is { name: string; version?: string; licenses?: Array<{ license?: { id?: string; name?: string } }> } =>
      Boolean(c.name),
    )
    .map((c) => {
      const licObj = c.licenses?.[0]?.license;
      return {
        name: c.name,
        version: c.version ?? '0.0.0',
        license: licObj?.id ?? licObj?.name ?? 'NOASSERTION',
      };
    });
}

interface GithubDependabotAlert {
  number: number;
  state?: string;
  created_at?: string;
  html_url?: string;
  dependency?: {
    package?: { name?: string; ecosystem?: string };
  };
  security_advisory?: {
    severity?: string;
    cve_id?: string | null;
    ghsa_id?: string | null;
  };
  security_vulnerability?: {
    vulnerable_version_range?: string;
    first_patched_version?: { identifier?: string } | null;
  };
}

function normalizeSeverity(raw: string | undefined): NormalizedAdvisory['severity'] {
  const s = (raw ?? 'medium').toLowerCase();
  if (s === 'critical' || s === 'high' || s === 'medium' || s === 'low') {
    return s;
  }
  return 'medium';
}

export async function collectSecurityAdvisories(
  client: GithubReadOnlyClient,
  repoId: number,
  slug: string,
): Promise<SecurityCollectedResult> {
  const [owner, name] = slug.split('/');
  if (!owner || !name) {
    throw new Error(`Invalid repository slug: ${slug}`);
  }

  try {
    const res = await client.requestJson<GithubDependabotAlert[]>(
      `/repos/${owner}/${name}/dependabot/alerts?state=open&per_page=100`,
      repoId,
    );
    const advisories: NormalizedAdvisory[] = res.data.map((a) => {
      const severity = normalizeSeverity(a.security_advisory?.severity);
      const firstSeenAt = a.created_at ?? new Date().toISOString();
      return {
        alertNumber: a.number,
        sourceTool: 'dependabot',
        packageName: a.dependency?.package?.name ?? 'unknown',
        ecosystem: a.dependency?.package?.ecosystem ?? 'npm',
        severity,
        state: 'open',
        cveId: a.security_advisory?.cve_id ?? a.security_advisory?.ghsa_id ?? null,
        installedVersion: a.security_vulnerability?.vulnerable_version_range ?? null,
        fixedVersion: a.security_vulnerability?.first_patched_version?.identifier ?? null,
        firstSeenAt,
        htmlUrl: a.html_url ?? `https://github.com/${slug}/security/dependabot/${a.number}`,
        slaOverdue: isSlaOverdue(severity, firstSeenAt),
      };
    });

    return {
      scopeStatus: 'ok',
      critical: advisories.filter((a) => a.severity === 'critical').length,
      high: advisories.filter((a) => a.severity === 'high').length,
      medium: advisories.filter((a) => a.severity === 'medium').length,
      low: advisories.filter((a) => a.severity === 'low').length,
      advisories,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('HTTP 403') || msg.includes('HTTP 404')) {
      return {
        scopeStatus: 'insufficient_scope',
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        advisories: [],
      };
    }
    throw err;
  }
}
