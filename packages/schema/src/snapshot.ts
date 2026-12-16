import { z } from 'zod';

export const PILLAR_21_KEYS = [
  'p1_go',
  'p1_frontend',
  'p1_python',
  'p1_database',
  'p1_scripts',
  'p1_repo',
  'p2_backend',
  'p2_browser',
  'p2_database',
  'p3_hardware',
  'p3_containers',
  'p3_code',
  'p3_monitoring',
  'p3_ai_routing',
  'p4_code',
  'p4_secrets',
  'p4_deps',
  'p4_containers',
  'p4_web',
  'p4_ai_safety',
  'p4_licenses',
] as const;

export type Pillar21Key = (typeof PILLAR_21_KEYS)[number];

const PillarCellsShape: Record<Pillar21Key, z.ZodOptional<z.ZodString>> = {
  p1_go: z.string().min(1).optional(),
  p1_frontend: z.string().min(1).optional(),
  p1_python: z.string().min(1).optional(),
  p1_database: z.string().min(1).optional(),
  p1_scripts: z.string().min(1).optional(),
  p1_repo: z.string().min(1).optional(),
  p2_backend: z.string().min(1).optional(),
  p2_browser: z.string().min(1).optional(),
  p2_database: z.string().min(1).optional(),
  p3_hardware: z.string().min(1).optional(),
  p3_containers: z.string().min(1).optional(),
  p3_code: z.string().min(1).optional(),
  p3_monitoring: z.string().min(1).optional(),
  p3_ai_routing: z.string().min(1).optional(),
  p4_code: z.string().min(1).optional(),
  p4_secrets: z.string().min(1).optional(),
  p4_deps: z.string().min(1).optional(),
  p4_containers: z.string().min(1).optional(),
  p4_web: z.string().min(1).optional(),
  p4_ai_safety: z.string().min(1).optional(),
  p4_licenses: z.string().min(1).optional(),
};

export const PillarSnapshot21V1Schema = z
  .object({
    needed_layers: z.number().int().min(0).max(21),
    confirmed_layers: z.number().int().min(0).max(21),
    na_layers: z.number().int().min(0).max(21).default(0),
    p1_summary: z.string().min(1),
    p2_summary: z.string().min(1),
    p3_summary: z.string().min(1),
    p4_summary: z.string().min(1),
    cells: z.object(PillarCellsShape),
  })
  .superRefine((val, ctx) => {
    if (val.confirmed_layers > val.needed_layers) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['confirmed_layers'],
        message: 'confirmed_layers cannot exceed needed_layers',
      });
    }
    if (val.needed_layers + val.na_layers > 21) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['na_layers'],
        message: 'needed_layers + na_layers cannot exceed 21',
      });
    }
  });
export type PillarSnapshot21V1 = z.infer<typeof PillarSnapshot21V1Schema>;

export const PortfolioSnapshotRepoEntrySchema = z.object({
  slug: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
  commit_sha: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional(),
  worktree_state: z.enum(['clean', 'dirty', 'unknown']).default('unknown'),
  four_pillar: PillarSnapshot21V1Schema,
});
export type PortfolioSnapshotRepoEntry = z.infer<typeof PortfolioSnapshotRepoEntrySchema>;

export const PortfolioSnapshotImportV1Schema = z.object({
  schema_version: z.literal('1.0'),
  source_tool: z.string().trim().min(2).max(120),
  generated_at: z.string().datetime({ offset: true }),
  repositories: z.array(PortfolioSnapshotRepoEntrySchema).min(1).max(500),
});
export type PortfolioSnapshotImportV1 = z.infer<typeof PortfolioSnapshotImportV1Schema>;

export const WorktreeParityPayloadSchema = z
  .object({
    repoSlug: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
    currentBranch: z.string().min(1).max(120),
    aheadCount: z.number().int().min(0),
    behindCount: z.number().int().min(0),
    dirtyFileCount: z.number().int().min(0),
    lastCommitSha: z.string().regex(/^[0-9a-f]{7,40}$/),
    timestamp: z.string().datetime({ offset: true }),
  })
  .strict();
export type WorktreeParityPayload = z.infer<typeof WorktreeParityPayloadSchema>;
