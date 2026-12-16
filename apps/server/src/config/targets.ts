import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  ExpectedHostingSchema,
  RepoCategorySchema,
  RepoVisibilitySchema,
  generateSyntheticPortfolio,
} from '@aaa/schema';
import type { AppEnv } from './env.js';

export const TargetRepoEntrySchema = z.object({
  slug: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
  display_name: z.string().min(1).optional(),
  visibility: RepoVisibilitySchema.default('private'),
  category: RepoCategorySchema.default('service'),
  default_branch: z.string().min(1).default('main'),
  expected_hosting: ExpectedHostingSchema.default('hetzner'),
  depends_on: z.array(z.string()).default([]),
  project_v2_owner: z.string().optional(),
  project_v2_number: z.number().int().positive().optional(),
});
export type TargetRepoEntry = z.infer<typeof TargetRepoEntrySchema>;

export const TargetsConfigSchema = z.object({
  version: z.literal('1.0').default('1.0'),
  repositories: z.array(TargetRepoEntrySchema).min(1).max(500),
});
export type TargetsConfig = z.infer<typeof TargetsConfigSchema>;

export function assertStrictFilePermissions(filePath: string, enforceStrict: boolean): void {
  const st = statSync(filePath);
  if (!st.isFile()) {
    throw new Error(`Targets config path is not a file: ${filePath}`);
  }
  if (enforceStrict && process.platform !== 'win32') {
    const mode = st.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new Error(
        `Fail-closed permission error: ${filePath} has mode 0${mode.toString(8)}; expected 0600 or 0400 (no group/other access)`,
      );
    }
  }
}

export function parseTargetsFile(filePath: string, enforceStrict: boolean): TargetsConfig {
  assertStrictFilePermissions(filePath, enforceStrict);
  const raw = readFileSync(filePath, 'utf8');
  const ext = extname(filePath).toLowerCase();
  const parsedRaw: unknown = ext === '.json' ? JSON.parse(raw) : parseYaml(raw);
  const result = TargetsConfigSchema.safeParse(parsedRaw);
  if (!result.success) {
    const lineErrors = result.error.issues
      .map((iss) => `line/field [${iss.path.join('.')}]: ${iss.message}`)
      .join('; ');
    throw new Error(`Invalid targets config (${filePath}): ${lineErrors}`);
  }
  return result.data;
}

export class TargetRegistry {
  private current: TargetsConfig;
  private readonly env: AppEnv;

  public constructor(env: AppEnv) {
    this.env = env;
    this.current = this.loadInitial();
  }

  private loadInitial(): TargetsConfig {
    const isProd = this.env.AAA_ENV === 'production' || this.env.NODE_ENV === 'production';
    if (this.env.AAA_TARGETS_PATH) {
      return parseTargetsFile(this.env.AAA_TARGETS_PATH, isProd);
    }
    if (this.env.AAA_ENV === 'synthetic' || this.env.AAA_DEMO_MODE) {
      const bundles = generateSyntheticPortfolio(25, 180);
      return {
        version: '1.0',
        repositories: bundles.map((b) => ({
          slug: b.telemetry.slug,
          display_name: b.telemetry.displayName,
          visibility: b.telemetry.visibility,
          category: b.telemetry.repoCategory,
          default_branch: b.telemetry.defaultBranch,
          expected_hosting: b.telemetry.expectedHosting,
          depends_on: b.dependsOn,
        })),
      };
    }
    throw new Error('AAA_TARGETS_PATH must be provided when synthetic mode is disabled');
  }

  public reload(): { reloaded: boolean; error?: string } {
    if (!this.env.AAA_TARGETS_PATH) {
      return { reloaded: false, error: 'No AAA_TARGETS_PATH configured' };
    }
    try {
      const isProd = this.env.AAA_ENV === 'production' || this.env.NODE_ENV === 'production';
      const next = parseTargetsFile(this.env.AAA_TARGETS_PATH, isProd);
      this.current = next;
      return { reloaded: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { reloaded: false, error: msg };
    }
  }

  public getTargets(): TargetRepoEntry[] {
    return this.current.repositories;
  }

  public hasSlug(slug: string): boolean {
    return this.current.repositories.some((r) => r.slug === slug);
  }
}
