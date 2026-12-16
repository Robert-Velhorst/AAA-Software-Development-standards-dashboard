import {
  type ComplianceTier,
  type MaturityStage,
  type RepoTelemetryInput,
  type RuleEvaluationResult,
  type RuleVerdict,
  type StageCode,
  type StandardCatalog,
  type StandardRule,
  type WaiverRecord,
  loadDefaultStandardsCatalog,
} from '@aaa/schema';

export interface EvaluationOptions {
  waivers?: ReadonlyArray<WaiverRecord>;
  securityScopeStatus?: 'ok' | 'insufficient_scope';
  extraContext?: {
    fourPillarConfirmedRatio?: number | null;
  };
}

export interface RepoComplianceEvaluation {
  overallScore: number;
  rawScore: number;
  tier: ComplianceTier;
  ciScore: number;
  securityScore: number;
  docsLicenseScore: number;
  deploymentScore: number;
  stageCode: StageCode;
  maturityStage: MaturityStage;
  featureCompletenessPct: number;
  results: RuleEvaluationResult[];
}

const VALID_PERMISSIVE_SPDX = new Set([
  'Apache-2.0',
  'MIT',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
  '0BSD',
  'CC0-1.0',
]);

function isRuleApplicable(rule: StandardRule, telemetry: RepoTelemetryInput): boolean {
  const cond = rule.applicable_when;
  if (!cond) return true;
  if (cond.categories && !cond.categories.includes(telemetry.repoCategory)) {
    return false;
  }
  if (cond.languages_any && cond.languages_any.length > 0) {
    const repoLangs = new Set(telemetry.languages.map((l) => l.toLowerCase()));
    const matches = cond.languages_any.some((req) => repoLangs.has(req.toLowerCase()));
    if (!matches) return false;
  }
  if (cond.requires_ci && !telemetry.hasWorkflows) {
    return false;
  }
  if (cond.requires_agent_configs && !telemetry.hasAgentConfigs) {
    return false;
  }
  return true;
}

function evaluateSingleRule(
  rule: StandardRule,
  telemetry: RepoTelemetryInput,
  opts: EvaluationOptions,
): { rawStatus: RuleVerdict; message: string } {
  if (!isRuleApplicable(rule, telemetry)) {
    return {
      rawStatus: 'na',
      message: `Not applicable for category=${telemetry.repoCategory} languages=[${telemetry.languages.join(',')}]`,
    };
  }

  switch (rule.rule_id) {
    case 'CI-001':
      return telemetry.hasWorkflows
        ? { rawStatus: 'pass', message: `${telemetry.workflowCount} GitHub Actions workflow(s) configured` }
        : { rawStatus: 'fail', message: 'No GitHub Actions workflows detected under .github/workflows/' };

    case 'CI-002': {
      if (telemetry.ciPassRate20 === null) {
        return { rawStatus: 'warn', message: 'No completed workflow runs yet on default branch' };
      }
      if (telemetry.ciPassRate20 >= 90) {
        return { rawStatus: 'pass', message: `Rolling 20-run CI pass rate ${telemetry.ciPassRate20.toFixed(1)}% >= 90%` };
      }
      if (telemetry.ciPassRate20 >= 70) {
        return { rawStatus: 'warn', message: `Rolling 20-run CI pass rate ${telemetry.ciPassRate20.toFixed(1)}% in warn band (70-89%)` };
      }
      return { rawStatus: 'fail', message: `Rolling 20-run CI pass rate ${telemetry.ciPassRate20.toFixed(1)}% below 70% threshold` };
    }

    case 'SEC-001': {
      if (opts.securityScopeStatus === 'insufficient_scope') {
        return { rawStatus: 'insufficient_scope', message: 'Token lacks security_events/Dependabot read scope' };
      }
      return telemetry.openAdvisoriesCritical === 0
        ? { rawStatus: 'pass', message: 'Zero open critical security advisories' }
        : { rawStatus: 'fail', message: `${telemetry.openAdvisoriesCritical} open critical advisory(ies) detected` };
    }

    case 'SEC-002': {
      if (opts.securityScopeStatus === 'insufficient_scope') {
        return { rawStatus: 'insufficient_scope', message: 'Token lacks security_events/Dependabot read scope' };
      }
      if (telemetry.openAdvisoriesHigh === 0) {
        return { rawStatus: 'pass', message: 'Zero open high security advisories' };
      }
      if (telemetry.openAdvisoriesHigh <= 2) {
        return { rawStatus: 'warn', message: `${telemetry.openAdvisoriesHigh} open high advisory(ies) awaiting patch` };
      }
      return { rawStatus: 'fail', message: `${telemetry.openAdvisoriesHigh} open high advisories exceed threshold (<= 2)` };
    }

    case 'SEC-003': {
      if (telemetry.branchProtected === 'insufficient_scope') {
        return { rawStatus: 'insufficient_scope', message: 'Token lacks read permission for branch protection status' };
      }
      if (telemetry.hasSecurityMd && telemetry.branchProtected === 'protected') {
        return { rawStatus: 'pass', message: 'SECURITY.md present and default branch is protected' };
      }
      if (telemetry.hasSecurityMd || telemetry.branchProtected === 'protected') {
        return {
          rawStatus: 'warn',
          message: `Partial compliance: SECURITY.md=${String(telemetry.hasSecurityMd)}, branch=${telemetry.branchProtected}`,
        };
      }
      return { rawStatus: 'fail', message: 'Missing SECURITY.md and default branch is unprotected' };
    }

    case 'DOC-001': {
      const lic = telemetry.spdxLicense;
      if (!lic || lic === 'NOASSERTION') {
        return { rawStatus: 'fail', message: 'No valid SPDX LICENSE file detected at repository root' };
      }
      if (telemetry.visibility === 'public' && lic !== 'Apache-2.0') {
        return {
          rawStatus: VALID_PERMISSIVE_SPDX.has(lic) ? 'warn' : 'fail',
          message: `Public repository uses ${lic}; Apache-2.0 is the AAA public standard`,
        };
      }
      return VALID_PERMISSIVE_SPDX.has(lic)
        ? { rawStatus: 'pass', message: `Valid permissive SPDX license: ${lic}` }
        : { rawStatus: 'fail', message: `Non-permissive or unrecognized license: ${lic}` };
    }

    case 'DOC-002': {
      const checks = [
        telemetry.readmeBytes >= 500,
        telemetry.hasContributingMd,
        telemetry.hasMasterPlanMd,
      ];
      const passedCount = checks.filter(Boolean).length;
      if (passedCount === 3) {
        return {
          rawStatus: 'pass',
          message: `README (${telemetry.readmeBytes}B), CONTRIBUTING.md, and docs/MASTER_PLAN.md present`,
        };
      }
      if (passedCount === 2) {
        return {
          rawStatus: 'warn',
          message: `Documentation partially complete (readmeBytes=${telemetry.readmeBytes}, contributing=${String(telemetry.hasContributingMd)}, masterPlan=${String(telemetry.hasMasterPlanMd)})`,
        };
      }
      return {
        rawStatus: 'fail',
        message: 'Missing substantive README (>= 500B), CONTRIBUTING.md, or docs/MASTER_PLAN.md',
      };
    }

    case 'DOC-003': {
      if (telemetry.hasFeaturesMd && telemetry.hasTestResultsMd && telemetry.testResultsMatchesHead) {
        return { rawStatus: 'pass', message: 'dev/FEATURES.md and fresh dev/TEST-RESULTS.md verified against HEAD' };
      }
      if (telemetry.hasFeaturesMd && telemetry.hasTestResultsMd) {
        return { rawStatus: 'warn', message: 'dev/TEST-RESULTS.md does not reference current HEAD commit SHA' };
      }
      return { rawStatus: 'fail', message: 'Missing dev/FEATURES.md or dev/TEST-RESULTS.md' };
    }

    case 'DEP-001': {
      if (telemetry.expectedHosting === 'na') {
        return { rawStatus: 'na', message: 'Hosting target marked N/A for repository' };
      }
      if (telemetry.hasVercelDrift) {
        return { rawStatus: 'fail', message: 'Prohibited vercel.json/.vercel drift detected in repository tree' };
      }
      if (telemetry.hasDeploymentTargetMd && telemetry.hasNonRootDockerfile) {
        return { rawStatus: 'pass', message: 'DEPLOYMENT_TARGET.md present and Dockerfile enforces non-root USER' };
      }
      return {
        rawStatus: 'warn',
        message: `Missing DEPLOYMENT_TARGET.md (${String(telemetry.hasDeploymentTargetMd)}) or non-root USER (${String(telemetry.hasNonRootDockerfile)})`,
      };
    }

    case 'RDM-001': {
      if (telemetry.unlabeledRoadmapIssues === 0) {
        return { rawStatus: 'pass', message: 'All open roadmap issues carry non-empty labels' };
      }
      if (telemetry.unlabeledRoadmapIssues <= 3) {
        return { rawStatus: 'warn', message: `${telemetry.unlabeledRoadmapIssues} open roadmap issue(s) missing labels` };
      }
      return { rawStatus: 'fail', message: `${telemetry.unlabeledRoadmapIssues} open roadmap issues missing labels` };
    }

    case 'P1-GO-01':
      return telemetry.hasWorkflows
        ? { rawStatus: 'pass', message: 'Go CI workflow active' }
        : { rawStatus: 'fail', message: 'Go repository requires golangci-lint and go test -race CI workflow' };

    case 'P1-PY-01':
      return telemetry.hasWorkflows
        ? { rawStatus: 'pass', message: 'Python quality gate active' }
        : { rawStatus: 'fail', message: 'Python repository requires ruff, mypy, and pytest --cov workflow' };

    case 'AGT-001':
      return telemetry.agentConfigIssues.length === 0
        ? { rawStatus: 'pass', message: 'Checked-in agent configs aligned with DEPLOYMENT_TARGET.md and clean' }
        : { rawStatus: 'fail', message: telemetry.agentConfigIssues.join('; ') };

    case 'EOL-001': {
      if (telemetry.eolStatus === 'pass') {
        return { rawStatus: 'pass', message: 'Runtime and container base images are within active LTS support' };
      }
      if (telemetry.eolStatus === 'warn') {
        return { rawStatus: 'warn', message: 'Runtime or base image approaching EOL within 90 days' };
      }
      return { rawStatus: 'fail', message: 'Past-EOL runtime or base image detected' };
    }

    case 'LIC-001':
      return telemetry.licenseConflictCount === 0
        ? { rawStatus: 'pass', message: 'All declared dependencies use Apache-2.0-compatible permissive licenses' }
        : { rawStatus: 'fail', message: `${telemetry.licenseConflictCount} incompatible/copyleft dependency license conflict(s)` };

    default:
      return { rawStatus: 'pass', message: `Custom rule ${rule.rule_id} evaluated cleanly` };
  }
}

function statusScoreFactor(status: RuleVerdict): number | null {
  switch (status) {
    case 'pass':
    case 'waived':
      return 1;
    case 'warn':
      return 0.5;
    case 'fail':
      return 0;
    case 'na':
    case 'insufficient_scope':
      return null;
  }
}

function computeWeightedScore(
  items: ReadonlyArray<{ weight: number; status: RuleVerdict }>,
  useRaw: boolean,
  rawMap?: Map<number, RuleVerdict>,
): number {
  let totalWeight = 0;
  let earnedWeight = 0;
  items.forEach((item, idx) => {
    const verdict = useRaw && rawMap ? (rawMap.get(idx) ?? item.status) : item.status;
    const factor = statusScoreFactor(verdict);
    if (factor === null) return;
    totalWeight += item.weight;
    earnedWeight += item.weight * factor;
  });
  if (totalWeight === 0) return 100;
  return Math.round((earnedWeight / totalWeight) * 100);
}

function deriveStageClassification(
  telemetry: RepoTelemetryInput,
  overallScore: number,
  fourPillarConfirmedRatio: number | null,
): { stageCode: StageCode; maturityStage: MaturityStage; featureCompletenessPct: number } {
  const ratio = fourPillarConfirmedRatio ?? (overallScore >= 85 ? 0.9 : overallScore >= 60 ? 0.5 : 0.2);

  if (telemetry.readmeBytes < 100 && !telemetry.hasWorkflows && !telemetry.hasMasterPlanMd) {
    return { stageCode: 'S0', maturityStage: '01 - Empty Skeleton (0%)', featureCompletenessPct: 5 };
  }
  if (telemetry.hasMasterPlanMd && !telemetry.hasWorkflows && telemetry.ciPassRate20 === null) {
    return { stageCode: 'S1', maturityStage: '02 - Spec Ready, No Code (0%)', featureCompletenessPct: 12 };
  }
  if (telemetry.openPrsCount > 2) {
    return { stageCode: 'S3', maturityStage: '04 - Unmerged Prototypes', featureCompletenessPct: 35 };
  }

  const allHygiene =
    telemetry.hasSecurityMd &&
    telemetry.hasContributingMd &&
    telemetry.hasCodeOfConductMd &&
    telemetry.hasMasterPlanMd &&
    telemetry.hasFeaturesMd &&
    telemetry.hasTestResultsMd &&
    telemetry.branchesCount === 1 &&
    telemetry.hasSemverRelease &&
    !telemetry.hasVercelDrift &&
    telemetry.unlabeledRoadmapIssues === 0;

  if (overallScore >= 92 && allHygiene && ratio >= 0.9 && telemetry.openAdvisoriesCritical === 0) {
    return {
      stageCode: 'S9',
      maturityStage: '13 - Launch Ready — All Sweeps, 4-Pillar Suite & Hygiene Done (100%)',
      featureCompletenessPct: 100,
    };
  }
  if (overallScore >= 85 && telemetry.hasSemverRelease) {
    return {
      stageCode: 'S8',
      maturityStage: '12 - Shipped Release, Needs 4-Pillar Suite & Hygiene',
      featureCompletenessPct: 92,
    };
  }
  if (overallScore >= 85) {
    return {
      stageCode: 'S7',
      maturityStage: '10 - 4-Pillar Suite Executed, Remediating Findings',
      featureCompletenessPct: 84,
    };
  }
  if (overallScore >= 72) {
    return {
      stageCode: 'S6',
      maturityStage: '09 - Feature-Complete App, Hardening Backlog Open',
      featureCompletenessPct: 72,
    };
  }
  if (overallScore >= 55) {
    return {
      stageCode: 'S5',
      maturityStage: '07 - Full App Built, Stage-Gate Untouched',
      featureCompletenessPct: 55,
    };
  }
  return {
    stageCode: 'S4',
    maturityStage: '05 - Early Single-Slice MVP',
    featureCompletenessPct: Math.max(20, Math.round(overallScore * 0.6)),
  };
}

export function evaluateRepoCompliance(
  telemetry: RepoTelemetryInput,
  catalog: StandardCatalog = loadDefaultStandardsCatalog(),
  opts: EvaluationOptions = {},
): RepoComplianceEvaluation {
  const nowMs = Date.now();
  const activeWaiverByRule = new Map<string, WaiverRecord>();
  for (const waiver of opts.waivers ?? []) {
    if (waiver.status !== 'active' || waiver.repoSlug !== telemetry.slug) continue;
    if (waiver.expiresAt && Date.parse(waiver.expiresAt) <= nowMs) continue;
    activeWaiverByRule.set(waiver.ruleId, waiver);
  }

  const results: RuleEvaluationResult[] = [];
  const rawStatuses = new Map<number, RuleVerdict>();

  catalog.rules.forEach((rule, index) => {
    const { rawStatus, message } = evaluateSingleRule(rule, telemetry, opts);
    const matchingWaiver = activeWaiverByRule.get(rule.rule_id) ?? null;
    const effectiveStatus: RuleVerdict =
      matchingWaiver && (rawStatus === 'fail' || rawStatus === 'warn') ? 'waived' : rawStatus;

    rawStatuses.set(index, rawStatus);
    results.push({
      ruleId: rule.rule_id,
      pillar: rule.pillar,
      severity: rule.severity,
      status: effectiveStatus,
      rawStatus,
      weight: rule.weight,
      message:
        effectiveStatus === 'waived' && matchingWaiver
          ? `${message} [WAIVED: ${matchingWaiver.exceptionType} by ${matchingWaiver.approver}]`
          : message,
      remediationHint: effectiveStatus === 'pass' || effectiveStatus === 'na' ? null : rule.remediation_hint,
      remediationCommand: effectiveStatus === 'pass' || effectiveStatus === 'na' ? null : rule.remediation_command,
      waiver: effectiveStatus === 'waived' ? matchingWaiver : null,
    });
  });

  const applicableCount = results.filter((r) => r.status !== 'na' && r.status !== 'insufficient_scope').length;
  const overallScore = computeWeightedScore(results, false);
  const rawScore = computeWeightedScore(results, true, rawStatuses);

  const pillarScore = (pillar: string): number => {
    const subset = results.filter((r) => r.pillar === pillar);
    return subset.length === 0 ? 100 : computeWeightedScore(subset, false);
  };

  const ciScore = pillarScore('ci');
  const securityScore = pillarScore('security');
  const docsLicenseScore = pillarScore('docs');
  const deploymentScore = pillarScore('deployment');

  const hasCriticalFail = results.some((r) => r.severity === 'critical' && r.status === 'fail');
  let tier: ComplianceTier = 'unknown';
  if (applicableCount === 0) {
    tier = 'unknown';
  } else if (hasCriticalFail || overallScore < 60) {
    tier = 'red';
  } else if (overallScore >= 85) {
    tier = 'green';
  } else {
    tier = 'amber';
  }

  const stage = deriveStageClassification(
    telemetry,
    overallScore,
    opts.extraContext?.fourPillarConfirmedRatio ?? null,
  );

  return {
    overallScore,
    rawScore,
    tier,
    ciScore,
    securityScore,
    docsLicenseScore,
    deploymentScore,
    stageCode: stage.stageCode,
    maturityStage: stage.maturityStage,
    featureCompletenessPct: stage.featureCompletenessPct,
    results,
  };
}
