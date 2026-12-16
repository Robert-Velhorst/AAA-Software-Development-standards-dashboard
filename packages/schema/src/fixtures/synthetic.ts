import type { PortfolioSnapshotRepoEntry } from '../snapshot.js';
import type { RepoTelemetryInput } from '../standards.js';

export interface SyntheticRepoBundle {
  telemetry: RepoTelemetryInput;
  snapshot21: PortfolioSnapshotRepoEntry;
  dependencies: Record<string, string>;
  workflows: Array<{
    path: string;
    hasConcurrencyCancel: boolean;
    hasCache: boolean;
    hasDuplicateTriggers: boolean;
    avgDurationMs: number;
    p95DurationMs: number;
    flakeIndex: number;
    monthlyMinutes: number;
  }>;
  advisories: Array<{
    alertNumber: number;
    packageName: string;
    ecosystem: string;
    severity: 'critical' | 'high' | 'medium' | 'low';
    cveId: string;
    installedVersion: string;
    fixedVersion: string;
  }>;
  projectItems: Array<{
    projectTitle: string;
    itemId: string;
    itemTitle: string;
    statusField: string;
    priorityField: string;
  }>;
  dependsOn: string[];
  dailyHistoryScores: number[];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE_REPO_SPECS: ReadonlyArray<{
  slug: string;
  displayName: string;
  category: 'service' | 'library' | 'cli' | 'spec';
  tierProfile: 'green' | 'amber' | 'red';
  languages: string[];
  vercelDrift?: boolean;
  noCi?: boolean;
  hasAgentConfigs?: boolean;
  agentConfigIssues?: string[];
  dependsOn?: string[];
}> = [
  {
    slug: 'example-org/example-repo-a',
    displayName: 'Example Repo A (Reference Service)',
    category: 'service',
    tierProfile: 'green',
    languages: ['typescript'],
    hasAgentConfigs: true,
    dependsOn: ['example-org/core-sdk'],
  },
  {
    slug: 'example-org/portfolio-service-1',
    displayName: 'Portfolio Service 1',
    category: 'service',
    tierProfile: 'amber',
    languages: ['typescript'],
    dependsOn: ['example-org/core-sdk'],
  },
  {
    slug: 'example-org/web-starter',
    displayName: 'Web Starter Portal',
    category: 'service',
    tierProfile: 'green',
    languages: ['typescript'],
    dependsOn: ['example-org/shared-ui'],
  },
  {
    slug: 'example-org/api-gateway',
    displayName: 'API Gateway Edge',
    category: 'service',
    tierProfile: 'amber',
    languages: ['typescript'],
    dependsOn: ['example-org/core-sdk'],
  },
  {
    slug: 'example-org/cli-toolkit',
    displayName: 'CLI Compliance Toolkit',
    category: 'cli',
    tierProfile: 'green',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/core-sdk',
    displayName: 'Core Shared SDK',
    category: 'library',
    tierProfile: 'green',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/shared-ui',
    displayName: 'Shared UI Design Primitives',
    category: 'library',
    tierProfile: 'green',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/worker-service',
    displayName: 'Async Ingestion Worker',
    category: 'service',
    tierProfile: 'amber',
    languages: ['typescript'],
    dependsOn: ['example-org/core-sdk', 'example-org/api-gateway'],
  },
  {
    slug: 'example-org/legacy-drift-app',
    displayName: 'Legacy Drift Web App',
    category: 'service',
    tierProfile: 'red',
    languages: ['typescript'],
    vercelDrift: true,
    hasAgentConfigs: true,
    agentConfigIssues: ['Contains prohibited vercel deploy instruction'],
  },
  {
    slug: 'example-org/python-ml-helper',
    displayName: 'Python Analytics Helper',
    category: 'library',
    tierProfile: 'amber',
    languages: ['python'],
  },
  {
    slug: 'example-org/go-health-probe',
    displayName: 'Go Edge Health Probe',
    category: 'cli',
    tierProfile: 'green',
    languages: ['go'],
  },
  {
    slug: 'example-org/untested-pilot',
    displayName: 'Untested Prototype Shell',
    category: 'service',
    tierProfile: 'red',
    languages: ['typescript'],
    noCi: true,
  },
  {
    slug: 'example-org/architecture-charter',
    displayName: 'Architecture Charter Spec',
    category: 'spec',
    tierProfile: 'green',
    languages: ['markdown'],
  },
  {
    slug: 'example-org/billing-ledger-stub',
    displayName: 'Billing Ledger Adapter',
    category: 'service',
    tierProfile: 'red',
    languages: ['typescript'],
    dependsOn: ['example-org/core-sdk'],
  },
  {
    slug: 'example-org/telemetry-relay',
    displayName: 'Telemetry Event Relay',
    category: 'service',
    tierProfile: 'green',
    languages: ['typescript'],
    dependsOn: ['example-org/core-sdk'],
  },
  {
    slug: 'example-org/audit-exporter',
    displayName: 'Audit Report Exporter',
    category: 'cli',
    tierProfile: 'amber',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/policy-catalog',
    displayName: 'Policy Rule Catalog',
    category: 'library',
    tierProfile: 'green',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/notification-router',
    displayName: 'Alert Notification Router',
    category: 'service',
    tierProfile: 'amber',
    languages: ['typescript'],
    dependsOn: ['example-org/core-sdk'],
  },
  {
    slug: 'example-org/schema-validator',
    displayName: 'Schema Contract Validator',
    category: 'library',
    tierProfile: 'green',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/backup-agent',
    displayName: 'SQLite Snapshot Backup Agent',
    category: 'cli',
    tierProfile: 'green',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/ops-playbook',
    displayName: 'Hetzner Ops Runbook Spec',
    category: 'spec',
    tierProfile: 'green',
    languages: ['markdown'],
  },
  {
    slug: 'example-org/container-base',
    displayName: 'Hardened Node Container Base',
    category: 'library',
    tierProfile: 'amber',
    languages: ['typescript'],
  },
  {
    slug: 'example-org/auth-session-proxy',
    displayName: 'Session Auth Proxy',
    category: 'service',
    tierProfile: 'green',
    languages: ['typescript'],
    dependsOn: ['example-org/core-sdk'],
  },
  {
    slug: 'example-org/metrics-scraper',
    displayName: 'Prometheus Metrics Scraper',
    category: 'service',
    tierProfile: 'amber',
    languages: ['go'],
  },
  {
    slug: 'example-org/sbom-analyzer',
    displayName: 'CycloneDX SBOM Analyzer',
    category: 'cli',
    tierProfile: 'red',
    languages: ['python'],
  },
];

export function generateSyntheticPortfolio(
  repoCount = 25,
  historyDays = 180,
  seed = 20261216,
): SyntheticRepoBundle[] {
  const rand = mulberry32(seed);
  const bundles: SyntheticRepoBundle[] = [];

  for (let i = 0; i < repoCount; i++) {
    const base = BASE_REPO_SPECS[i];
    const slug = base?.slug ?? `example-org/synthetic-repo-${String(i + 1).padStart(3, '0')}`;
    const displayName = base?.displayName ?? `Synthetic Service ${i + 1}`;
    const category = base?.category ?? (i % 4 === 0 ? 'library' : 'service');
    const tier = base?.tierProfile ?? (i % 5 === 0 ? 'red' : i % 3 === 0 ? 'amber' : 'green');
    const languages = base?.languages ?? ['typescript'];
    const isSpec = category === 'spec';
    const isRed = tier === 'red';
    const isAmber = tier === 'amber';
    const hasCi = !isSpec && !(base?.noCi ?? false);

    const crit = isRed ? (i % 2 === 0 ? 1 : 2) : 0;
    const high = isRed ? 2 : isAmber ? 1 : 0;
    const med = isAmber || isRed ? 2 : 0;
    const passRate = !hasCi ? null : isRed ? 62.5 : isAmber ? 84.0 : 98.5;

    const baseScore = isRed ? 44 : isAmber ? 74 : 96;
    const dailyHistoryScores: number[] = [];
    for (let d = 0; d < historyDays; d++) {
      const jitter = Math.round((rand() - 0.5) * 6);
      const trend = Math.round(((d / Math.max(1, historyDays - 1)) - 0.5) * 4);
      dailyHistoryScores.push(Math.max(15, Math.min(100, baseScore + jitter + trend)));
    }

    const commitSha = `${(0x1000000 + i * 7919).toString(16)}${(0xabcdef + seed).toString(16)}`.slice(0, 12);
    const isGo = languages.includes('go');
    const isPy = languages.includes('python');
    const neededLayers = 17 + (isGo ? 1 : 0) + (isPy ? 1 : 0);
    const confirmedLayers = isRed ? 7 : isAmber ? 13 : neededLayers;

    const advisories: SyntheticRepoBundle['advisories'] = [];
    if (crit > 0) {
      advisories.push({
        alertNumber: 1000 + i * 10 + 1,
        packageName: 'undici',
        ecosystem: 'npm',
        severity: 'critical',
        cveId: `CVE-2026-00${String(i + 1).padStart(2, '0')}`,
        installedVersion: '6.19.0',
        fixedVersion: '6.21.2',
      });
    }
    if (high > 0) {
      advisories.push({
        alertNumber: 1000 + i * 10 + 2,
        packageName: 'serialize-javascript',
        ecosystem: 'npm',
        severity: 'high',
        cveId: `CVE-2026-01${String(i + 1).padStart(2, '0')}`,
        installedVersion: '6.0.1',
        fixedVersion: '6.0.2',
      });
    }

    const telemetry: RepoTelemetryInput = {
      slug,
      displayName,
      visibility: 'public',
      repoCategory: category,
      defaultBranch: 'main',
      expectedHosting: category === 'service' ? 'hetzner' : category === 'spec' ? 'na' : 'local',
      languages,
      hasWorkflows: hasCi,
      workflowCount: hasCi ? 2 : 0,
      ciPassRate20: passRate,
      ciFailureStreak: isRed && hasCi ? 3 : 0,
      openAdvisoriesCritical: crit,
      openAdvisoriesHigh: high,
      openAdvisoriesMedium: med,
      openAdvisoriesLow: isAmber ? 1 : 0,
      spdxLicense: isRed && i % 2 === 1 ? null : 'Apache-2.0',
      hasSecurityMd: !isRed,
      hasContributingMd: !isRed,
      hasCodeOfConductMd: true,
      hasMasterPlanMd: !isRed,
      hasFeaturesMd: !isSpec && !isRed,
      hasTestResultsMd: !isSpec && !isRed,
      testResultsMatchesHead: tier === 'green',
      readmeBytes: isRed ? 120 : 4200,
      branchProtected: tier === 'green' ? 'protected' : isAmber ? 'unprotected' : 'insufficient_scope',
      hasDeploymentTargetMd: category !== 'service' || !(base?.vercelDrift ?? false),
      hasVercelDrift: base?.vercelDrift ?? false,
      hasNonRootDockerfile: !isRed,
      unlabeledRoadmapIssues: isRed ? 3 : isAmber ? 1 : 0,
      roadmapStagesCompleted: tier === 'green' ? 10 : isAmber ? 6 : 2,
      hasAgentConfigs: base?.hasAgentConfigs ?? false,
      agentConfigIssues: base?.agentConfigIssues ?? [],
      eolStatus: isRed ? 'fail' : isAmber ? 'warn' : 'pass',
      licenseConflictCount: isRed && slug.includes('billing') ? 1 : 0,
      worktreeState: isRed ? 'dirty' : 'clean',
      branchesCount: isRed ? 4 : isAmber ? 2 : 1,
      openPrsCount: isRed ? 3 : isAmber ? 1 : 0,
      hasSemverRelease: tier === 'green',
    };

    const snapshot21: PortfolioSnapshotRepoEntry = {
      slug,
      commit_sha: commitSha,
      worktree_state: telemetry.worktreeState,
      four_pillar: {
        needed_layers: neededLayers,
        confirmed_layers: confirmedLayers,
        na_layers: 21 - neededLayers,
        p1_summary: `${Math.min(6, Math.max(1, Math.floor(confirmedLayers / 3)))}/5 Confirmed`,
        p2_summary: tier === 'green' ? '3/3 Confirmed' : '1/3 Confirmed',
        p3_summary: tier === 'green' ? '4/4 Confirmed' : '2/4 Confirmed',
        p4_summary: tier === 'green' ? '6/6 Confirmed' : '3/6 Confirmed',
        cells: {
          p1_go: isGo ? (tier === 'green' ? 'Confirmed — golangci-lint & race' : 'Carried Out (Open Findings) — 1 open') : 'N/A — Non-Go TypeScript stack',
          p1_frontend: category === 'cli' ? 'N/A — Headless CLI' : tier === 'green' ? 'Confirmed — ESLint/tsc/Prettier/knip' : 'No — Partial (missing knip)',
          p1_python: isPy ? 'No — Partial (ruff configured; mypy pending)' : 'N/A — Non-Python stack',
          p1_database: category === 'service' ? 'Confirmed — SQLite WAL roundtrip' : 'N/A — Stateless',
          p1_scripts: 'Confirmed — actionlint/yamllint/shellcheck',
          p1_repo: tier === 'green' ? 'Confirmed — markdownlint/lychee/typos' : 'Carried Out (Open Findings) — links',
          p2_backend: 'Confirmed — Fastify OTel + benchmark',
          p2_browser: category === 'service' ? (tier === 'green' ? 'Confirmed — Playwright & bundle <=250KB' : 'No — Partial (bundle watch)') : 'N/A — No browser bundle',
          p2_database: category === 'service' ? 'Confirmed — EXPLAIN QUERY PLAN <=10ms' : 'N/A — No DB',
          p3_hardware: 'Confirmed — <=256 MB RAM profile',
          p3_containers: category === 'service' ? (tier === 'green' ? 'Confirmed — dive >=95%' : 'No — Partial (unbounded)') : 'N/A — Not containerized',
          p3_code: 'Confirmed — V8 heap soak stable',
          p3_monitoring: category === 'service' ? 'Confirmed — Prometheus /metrics' : 'N/A — Non-daemon',
          p3_ai_routing: 'N/A — Deterministic Non-AI Utility',
          p4_code: tier === 'green' ? 'Confirmed — Semgrep SAST clean' : 'Carried Out (Open Findings) — SAST',
          p4_secrets: 'Confirmed — gitleaks & DIR-00 clean',
          p4_deps: crit > 0 ? 'Carried Out (Open Findings) — Critical CVE' : 'Confirmed — OSV/npm audit clean',
          p4_containers: category === 'service' ? 'Confirmed — Trivy/Dockle clean' : 'N/A — Not containerized',
          p4_web: category === 'service' ? 'Confirmed — CSP/HSTS/ZAP clean' : 'N/A — No HTTP ingress',
          p4_ai_safety: 'N/A — Deterministic Non-AI Utility',
          p4_licenses: telemetry.licenseConflictCount > 0 ? 'Carried Out (Open Findings) — GPL skew' : 'Confirmed — Apache-2.0 SPDX clean',
        },
      },
    };

    const dependencies: Record<string, string> = {
      zod: isAmber ? '^3.22.0' : '^3.24.2',
      fastify: isRed ? '^4.26.0' : '^5.2.0',
    };
    if (languages.includes('typescript')) {
      dependencies['typescript'] = '^5.8.2';
    }

    const workflows = hasCi
      ? [
          {
            path: '.github/workflows/ci.yml',
            hasConcurrencyCancel: tier === 'green',
            hasCache: tier !== 'red',
            hasDuplicateTriggers: isRed,
            avgDurationMs: isRed ? 245_000 : 72_000,
            p95DurationMs: isRed ? 390_000 : 118_000,
            flakeIndex: isRed ? 0.25 : isAmber ? 0.08 : 0.0,
            monthlyMinutes: isRed ? 480 : 120,
          },
        ]
      : [];

    const projectItems = [
      {
        projectTitle: 'Portfolio Compliance Board',
        itemId: `PVTI_syn_${i}_1`,
        itemTitle: `[S0-01] Baseline compliance gate for ${displayName}`,
        statusField: tier === 'green' ? 'Done' : isAmber ? 'In progress' : 'Backlog',
        priorityField: isRed ? 'P0' : 'P1',
      },
    ];

    bundles.push({
      telemetry,
      snapshot21,
      dependencies,
      workflows,
      advisories,
      projectItems,
      dependsOn: base?.dependsOn ?? [],
      dailyHistoryScores,
    });
  }

  return bundles;
}
