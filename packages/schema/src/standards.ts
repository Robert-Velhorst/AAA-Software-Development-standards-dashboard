import { z } from 'zod';

export const RepoCategorySchema = z.enum(['service', 'library', 'cli', 'spec']);
export type RepoCategory = z.infer<typeof RepoCategorySchema>;

export const RepoVisibilitySchema = z.enum(['public', 'private', 'internal']);
export type RepoVisibility = z.infer<typeof RepoVisibilitySchema>;

export const ExpectedHostingSchema = z.enum(['hetzner', 'local', 'na']);
export type ExpectedHosting = z.infer<typeof ExpectedHostingSchema>;

export const RulePillarSchema = z.enum(['ci', 'security', 'docs', 'deployment', 'roadmap']);
export type RulePillar = z.infer<typeof RulePillarSchema>;

export const RuleSeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type RuleSeverity = z.infer<typeof RuleSeveritySchema>;

export const RuleVerdictSchema = z.enum([
  'pass',
  'warn',
  'fail',
  'na',
  'insufficient_scope',
  'waived',
]);
export type RuleVerdict = z.infer<typeof RuleVerdictSchema>;

export const ComplianceTierSchema = z.enum(['green', 'amber', 'red', 'unknown']);
export type ComplianceTier = z.infer<typeof ComplianceTierSchema>;

export const StageCodeSchema = z.enum([
  'S0',
  'S1',
  'S2',
  'S3',
  'S4',
  'S5',
  'S6',
  'S7',
  'S8',
  'S9',
]);
export type StageCode = z.infer<typeof StageCodeSchema>;

export const MaturityStageSchema = z.enum([
  '01 - Empty Skeleton (0%)',
  '02 - Spec Ready, No Code (0%)',
  '03 - Landing Shell & Mock Pilot',
  '04 - Unmerged Prototypes',
  '05 - Early Single-Slice MVP',
  '06 - App Built, Live Integrations Mocked/Manual',
  '07 - Full App Built, Stage-Gate Untouched',
  '08 - Full App Built, Stage-Gate In Progress',
  '09 - Feature-Complete App, Hardening Backlog Open',
  '10 - 4-Pillar Suite Executed, Remediating Findings',
  '11 - Roadmap Done, Needs 4-Pillar Suite & Sweeps',
  '12 - Shipped Release, Needs 4-Pillar Suite & Hygiene',
  '13 - Launch Ready — All Sweeps, 4-Pillar Suite & Hygiene Done (100%)',
]);
export type MaturityStage = z.infer<typeof MaturityStageSchema>;

export const ApplicableWhenSchema = z.object({
  categories: z.array(RepoCategorySchema).optional(),
  languages_any: z.array(z.string().min(1)).optional(),
  requires_ci: z.boolean().optional(),
  requires_agent_configs: z.boolean().optional(),
});

export const StandardRuleSchema = z.object({
  rule_id: z.string().regex(/^[A-Z0-9-]+$/),
  pillar: RulePillarSchema,
  layer: z.string().min(2),
  title: z.string().min(3),
  description: z.string().min(5),
  severity: RuleSeveritySchema,
  weight: z.number().int().min(1).max(100),
  applicable_when: ApplicableWhenSchema.optional(),
  remediation_hint: z.string().min(3),
  remediation_command: z.string().min(2),
});
export type StandardRule = z.infer<typeof StandardRuleSchema>;

export const StandardCatalogSchema = z.object({
  schema_version: z.literal('1.0'),
  name: z.string().min(1),
  description: z.string().min(1),
  rules: z.array(StandardRuleSchema).min(1),
});
export type StandardCatalog = z.infer<typeof StandardCatalogSchema>;

export const WaiverExceptionTypeSchema = z.enum([
  'risk_accepted',
  'compensating_control',
  'false_positive',
  'deferred_prototype',
]);
export type WaiverExceptionType = z.infer<typeof WaiverExceptionTypeSchema>;

export const WaiverCreateRequestSchema = z
  .object({
    repoSlug: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
    ruleId: z.string().regex(/^[A-Z0-9-]+$/),
    findingFingerprint: z.string().max(200).optional(),
    exceptionType: WaiverExceptionTypeSchema,
    justification: z.string().trim().min(10).max(2000),
    compensatingControl: z.string().trim().max(1000).optional(),
    trackingIssueUrl: z.string().url().optional(),
    expiresInDays: z.number().int().min(7).max(90).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    const permanent = val.expiresInDays === null || val.expiresInDays === undefined;
    if (
      permanent &&
      val.exceptionType !== 'false_positive'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresInDays'],
        message:
          'expiresInDays (7-90 days) is mandatory for risk_accepted, compensating_control, and deferred_prototype waivers',
      });
    }
    if (val.exceptionType === 'compensating_control' && !val.compensatingControl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['compensatingControl'],
        message: 'compensatingControl note is required for compensating_control waivers',
      });
    }
  });
export type WaiverCreateRequest = z.infer<typeof WaiverCreateRequestSchema>;

export const WaiverRecordSchema = z.object({
  id: z.number().int().positive(),
  repoSlug: z.string(),
  ruleId: z.string(),
  findingFingerprint: z.string().nullable(),
  exceptionType: WaiverExceptionTypeSchema,
  justification: z.string(),
  compensatingControl: z.string().nullable(),
  trackingIssueUrl: z.string().nullable(),
  approver: z.string(),
  status: z.enum(['active', 'revoked', 'expired_reopened']),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
});
export type WaiverRecord = z.infer<typeof WaiverRecordSchema>;

export const RuleEvaluationResultSchema = z.object({
  ruleId: z.string(),
  pillar: RulePillarSchema,
  severity: RuleSeveritySchema,
  status: RuleVerdictSchema,
  rawStatus: RuleVerdictSchema,
  weight: z.number().int().nonnegative(),
  message: z.string(),
  remediationHint: z.string().nullable(),
  remediationCommand: z.string().nullable(),
  waiver: WaiverRecordSchema.nullable().optional(),
});
export type RuleEvaluationResult = z.infer<typeof RuleEvaluationResultSchema>;

export const SyncRunStatusSchema = z.object({
  id: z.number().int().positive(),
  triggerType: z.enum(['scheduled', 'manual', 'cli', 'webhook']),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: z.enum(['running', 'completed', 'partial', 'failed', 'paused']),
  reposTargeted: z.number().int().nonnegative(),
  reposSucceeded: z.number().int().nonnegative(),
  reposFailed: z.number().int().nonnegative(),
  rateLimitRemaining: z.number().int().nonnegative().nullable(),
  notes: z.string().nullable(),
});
export type SyncRunStatus = z.infer<typeof SyncRunStatusSchema>;

export const RepoSummaryDtoSchema = z.object({
  id: z.number().int().positive(),
  slug: z.string(),
  displayName: z.string(),
  visibility: RepoVisibilitySchema,
  repoCategory: RepoCategorySchema,
  defaultBranch: z.string(),
  expectedHosting: ExpectedHostingSchema,
  lastSyncedAt: z.string().nullable(),
  lastSyncStatus: z.enum(['ok', 'error', 'rate_limited', 'pending']),
  lastSyncError: z.string().nullable(),
  latestScore: z.number().int().min(0).max(100),
  rawScore: z.number().int().min(0).max(100),
  latestTier: ComplianceTierSchema,
  ciScore: z.number().int().min(0).max(100),
  securityScore: z.number().int().min(0).max(100),
  docsLicenseScore: z.number().int().min(0).max(100),
  deploymentScore: z.number().int().min(0).max(100),
  ciPassRate20: z.number().min(0).max(100).nullable(),
  openAdvisoriesCritical: z.number().int().nonnegative(),
  openAdvisoriesHigh: z.number().int().nonnegative(),
  openAdvisoriesMedium: z.number().int().nonnegative(),
  openAdvisoriesLow: z.number().int().nonnegative(),
  spdxLicense: z.string().nullable(),
  branchProtected: z.enum(['protected', 'unprotected', 'unknown', 'insufficient_scope']),
  unlabeledRoadmapIssues: z.number().int().nonnegative(),
  hasVercelDrift: z.boolean(),
  worktreeState: z.enum(['clean', 'dirty', 'unknown']),
  stageCode: StageCodeSchema,
  maturityStage: MaturityStageSchema,
  activeWaivers: z.number().int().nonnegative(),
  isStale: z.boolean(),
});
export type RepoSummaryDto = z.infer<typeof RepoSummaryDtoSchema>;

export const RepoTelemetryInputSchema = z.object({
  slug: z.string().min(3),
  displayName: z.string().min(1),
  visibility: RepoVisibilitySchema,
  repoCategory: RepoCategorySchema,
  defaultBranch: z.string().default('main'),
  expectedHosting: ExpectedHostingSchema.default('hetzner'),
  languages: z.array(z.string()).default(['typescript']),
  hasWorkflows: z.boolean(),
  workflowCount: z.number().int().nonnegative().default(0),
  ciPassRate20: z.number().min(0).max(100).nullable(),
  ciFailureStreak: z.number().int().nonnegative().default(0),
  openAdvisoriesCritical: z.number().int().nonnegative().default(0),
  openAdvisoriesHigh: z.number().int().nonnegative().default(0),
  openAdvisoriesMedium: z.number().int().nonnegative().default(0),
  openAdvisoriesLow: z.number().int().nonnegative().default(0),
  spdxLicense: z.string().nullable(),
  hasSecurityMd: z.boolean(),
  hasContributingMd: z.boolean(),
  hasCodeOfConductMd: z.boolean().default(true),
  hasMasterPlanMd: z.boolean(),
  hasFeaturesMd: z.boolean(),
  hasTestResultsMd: z.boolean(),
  testResultsMatchesHead: z.boolean().default(true),
  readmeBytes: z.number().int().nonnegative(),
  branchProtected: z.enum(['protected', 'unprotected', 'unknown', 'insufficient_scope']),
  hasDeploymentTargetMd: z.boolean(),
  hasVercelDrift: z.boolean(),
  hasNonRootDockerfile: z.boolean().default(true),
  unlabeledRoadmapIssues: z.number().int().nonnegative().default(0),
  roadmapStagesCompleted: z.number().int().min(0).max(10).default(0),
  hasAgentConfigs: z.boolean().default(false),
  agentConfigIssues: z.array(z.string()).default([]),
  eolStatus: z.enum(['pass', 'warn', 'fail']).default('pass'),
  licenseConflictCount: z.number().int().nonnegative().default(0),
  worktreeState: z.enum(['clean', 'dirty', 'unknown']).default('clean'),
  branchesCount: z.number().int().nonnegative().default(1),
  openPrsCount: z.number().int().nonnegative().default(0),
  hasSemverRelease: z.boolean().default(false),
});
export type RepoTelemetryInput = z.infer<typeof RepoTelemetryInputSchema>;

export const ProblemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  instance: z.string().optional(),
});
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;
