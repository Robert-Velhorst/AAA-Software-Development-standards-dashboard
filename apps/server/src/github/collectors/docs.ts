import { parse as parseYaml } from 'yaml';
import type { GithubReadOnlyClient } from '../client.js';

export interface RepoTreeEntry {
  path: string;
  type: 'blob' | 'tree';
  size?: number;
}

export interface FeaturesEvidenceSummary {
  workingCount: number;
  partialCount: number;
  toBuildCount: number;
  excludedCount: number;
  brokenRelativeLinks: string[];
  referencedIssues: number[];
  testResultsSha: string | null;
  evidenceFreshness: 'current' | 'behind_head' | 'missing_evidence';
}

export interface DocsHygieneCollected {
  spdxLicense: string | null;
  readmeBytes: number;
  hasSecurityMd: boolean;
  hasContributingMd: boolean;
  hasCodeOfConductMd: boolean;
  hasMasterPlanMd: boolean;
  hasFeaturesMd: boolean;
  hasTestResultsMd: boolean;
  testResultsMatchesHead: boolean;
  branchProtected: 'protected' | 'unprotected' | 'unknown' | 'insufficient_scope';
  branchesCount: number;
  openPrsCount: number;
  hasSemverRelease: boolean;
  languages: string[];
  dependencies: Record<string, string>;
  treePaths: string[];
  headSha: string | null;
  featuresEvidence: FeaturesEvidenceSummary | null;
}

const RELATIVE_MD_LINK_RE = /\[[^\]]+\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g;

export function verifyFeaturesAndTestResultsMarkdown(
  featuresMd: string | null,
  testResultsMd: string | null,
  treePaths: ReadonlyArray<string>,
  headSha: string | null,
): FeaturesEvidenceSummary {
  const pathSet = new Set(treePaths.map((p) => p.toLowerCase()));
  let workingCount = 0;
  let partialCount = 0;
  let toBuildCount = 0;
  let excludedCount = 0;
  const brokenRelativeLinks: string[] = [];
  const referencedIssues = new Set<number>();

  if (featuresMd) {
    for (const line of featuresMd.split(/\r?\n/)) {
      if (line.includes('✅ Werkt')) workingCount += 1;
      else if (line.includes('🟡 Deels')) partialCount += 1;
      else if (line.includes('⬜ Nog te bouwen')) toBuildCount += 1;
      else if (line.includes('⛔ Bewust niet geautomatiseerd')) excludedCount += 1;

      const issueMatches = line.matchAll(/\/issues\/(\d+)|#(\d+)\b/g);
      for (const m of issueMatches) {
        const raw = m[1] ?? m[2];
        if (raw) referencedIssues.add(Number(raw));
      }

      const linkMatches = line.matchAll(RELATIVE_MD_LINK_RE);
      for (const lm of linkMatches) {
        const target = lm[1];
        if (!target || /^(https?:|mailto:|#)/i.test(target)) continue;
        const normalized = target.replace(/^\.\//, '').replace(/^\.\.\//, '').toLowerCase();
        if (!pathSet.has(normalized) && !pathSet.has(`dev/${normalized}`) && !pathSet.has(`docs/${normalized}`)) {
          brokenRelativeLinks.push(target);
        }
      }
    }
  }

  let testResultsSha: string | null = null;
  if (testResultsMd) {
    const shaMatch = /\b([0-9a-f]{7,40})\b/i.exec(testResultsMd);
    if (shaMatch?.[1]) {
      testResultsSha = shaMatch[1].toLowerCase();
    }
  }

  let evidenceFreshness: 'current' | 'behind_head' | 'missing_evidence' = 'missing_evidence';
  if (testResultsMd && testResultsSha) {
    evidenceFreshness =
      headSha && headSha.toLowerCase().startsWith(testResultsSha.slice(0, 7))
        ? 'current'
        : 'behind_head';
  }

  return {
    workingCount,
    partialCount,
    toBuildCount,
    excludedCount,
    brokenRelativeLinks: [...new Set(brokenRelativeLinks)],
    referencedIssues: [...referencedIssues].sort((a, b) => a - b),
    testResultsSha,
    evidenceFreshness,
  };
}

interface GithubRepoApi {
  default_branch?: string;
  license?: { spdx_id?: string | null } | null;
  language?: string | null;
}

interface GithubBranchApi {
  name: string;
}

interface GithubTreeApi {
  tree?: RepoTreeEntry[];
}

interface GithubContentApi {
  content?: string;
  encoding?: string;
  size?: number;
}

function decodeBase64Content(resp: GithubContentApi): string {
  if (resp.encoding === 'base64' && resp.content) {
    return Buffer.from(resp.content, 'base64').toString('utf8');
  }
  return '';
}

export async function collectDocsAndHygiene(
  client: GithubReadOnlyClient,
  repoId: number,
  slug: string,
): Promise<DocsHygieneCollected> {
  const [owner, name] = slug.split('/');
  if (!owner || !name) {
    throw new Error(`Invalid repository slug: ${slug}`);
  }

  const repoRes = await client.requestJson<GithubRepoApi>(`/repos/${owner}/${name}`, repoId);
  const defaultBranch = repoRes.data.default_branch ?? 'main';
  const spdxLicense = repoRes.data.license?.spdx_id ?? null;

  let headSha: string | null = null;
  let treeEntries: RepoTreeEntry[] = [];
  try {
    const branchRes = await client.requestJson<{ commit?: { sha?: string } }>(
      `/repos/${owner}/${name}/branches/${encodeURIComponent(defaultBranch)}`,
      repoId,
    );
    headSha = branchRes.data.commit?.sha ?? null;
  } catch {
    headSha = null;
  }

  try {
    const treeRes = await client.requestJson<GithubTreeApi>(
      `/repos/${owner}/${name}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`,
      repoId,
    );
    treeEntries = treeRes.data.tree ?? [];
  } catch {
    treeEntries = [];
  }

  const blobMap = new Map<string, number>();
  for (const e of treeEntries) {
    if (e.type === 'blob') {
      blobMap.set(e.path.toLowerCase(), e.size ?? 0);
    }
  }

  const treePaths = treeEntries.filter((e) => e.type === 'blob').map((e) => e.path);

  let branchProtected: DocsHygieneCollected['branchProtected'] = 'unknown';
  try {
    await client.requestJson<unknown>(
      `/repos/${owner}/${name}/branches/${encodeURIComponent(defaultBranch)}/protection`,
      repoId,
    );
    branchProtected = 'protected';
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('HTTP 404')) branchProtected = 'unprotected';
    else if (msg.includes('HTTP 403')) branchProtected = 'insufficient_scope';
  }

  let branchesCount = 1;
  try {
    const brList = await client.requestJson<GithubBranchApi[]>(
      `/repos/${owner}/${name}/branches?per_page=100`,
      repoId,
    );
    branchesCount = brList.data.length;
  } catch {
    branchesCount = 1;
  }

  let openPrsCount = 0;
  try {
    const prs = await client.requestJson<unknown[]>(
      `/repos/${owner}/${name}/pulls?state=open&per_page=100`,
      repoId,
    );
    openPrsCount = prs.data.length;
  } catch {
    openPrsCount = 0;
  }

  let hasSemverRelease = false;
  try {
    const rels = await client.requestJson<Array<{ tag_name?: string; draft?: boolean }>>(
      `/repos/${owner}/${name}/releases?per_page=20`,
      repoId,
    );
    hasSemverRelease = rels.data.some(
      (r) => !r.draft && /^v?\d+\.\d+\.\d+/.test(r.tag_name ?? ''),
    );
  } catch {
    hasSemverRelease = false;
  }

  const dependencies: Record<string, string> = {};
  if (blobMap.has('package.json')) {
    try {
      const pkgRes = await client.requestJson<GithubContentApi>(
        `/repos/${owner}/${name}/contents/package.json`,
        repoId,
      );
      const pkgJson = JSON.parse(decodeBase64Content(pkgRes.data)) as {
        dependencies?: Record<string, string>;
      };
      if (pkgJson.dependencies) {
        Object.assign(dependencies, pkgJson.dependencies);
      }
    } catch {
      // keep empty dependencies on decode failure
    }
  }

  let featuresMd: string | null = null;
  if (blobMap.has('dev/features.md')) {
    try {
      const fRes = await client.requestJson<GithubContentApi>(
        `/repos/${owner}/${name}/contents/dev/FEATURES.md`,
        repoId,
      );
      featuresMd = decodeBase64Content(fRes.data);
    } catch {
      featuresMd = null;
    }
  }

  let testResultsMd: string | null = null;
  if (blobMap.has('dev/test-results.md')) {
    try {
      const tRes = await client.requestJson<GithubContentApi>(
        `/repos/${owner}/${name}/contents/dev/TEST-RESULTS.md`,
        repoId,
      );
      testResultsMd = decodeBase64Content(tRes.data);
    } catch {
      testResultsMd = null;
    }
  }

  const featuresEvidence =
    featuresMd || testResultsMd
      ? verifyFeaturesAndTestResultsMarkdown(featuresMd, testResultsMd, treePaths, headSha)
      : null;

  const languages = new Set<string>();
  if (repoRes.data.language) languages.add(repoRes.data.language.toLowerCase());
  if (blobMap.has('package.json') || treePaths.some((p) => p.endsWith('.ts') || p.endsWith('.tsx'))) {
    languages.add('typescript');
  }
  if (blobMap.has('go.mod') || treePaths.some((p) => p.endsWith('.go'))) {
    languages.add('go');
  }
  if (blobMap.has('pyproject.toml') || treePaths.some((p) => p.endsWith('.py'))) {
    languages.add('python');
  }

  // Reference yaml parser so YAML checks in downstream collectors stay uniform
  void parseYaml;

  return {
    spdxLicense: spdxLicense === 'NOASSERTION' ? null : spdxLicense,
    readmeBytes: blobMap.get('readme.md') ?? 0,
    hasSecurityMd: blobMap.has('security.md') || blobMap.has('.github/security.md'),
    hasContributingMd: blobMap.has('contributing.md') || blobMap.has('.github/contributing.md'),
    hasCodeOfConductMd: blobMap.has('code_of_conduct.md') || blobMap.has('.github/code_of_conduct.md'),
    hasMasterPlanMd: blobMap.has('docs/master_plan.md'),
    hasFeaturesMd: blobMap.has('dev/features.md'),
    hasTestResultsMd: blobMap.has('dev/test-results.md'),
    testResultsMatchesHead: featuresEvidence?.evidenceFreshness === 'current',
    branchProtected,
    branchesCount,
    openPrsCount,
    hasSemverRelease,
    languages: [...languages],
    dependencies,
    treePaths,
    headSha,
    featuresEvidence,
  };
}
