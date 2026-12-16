import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';

const BackupStatusSchema = z.object({
  lastBackupAt: z.string(),
  lastRestoreTestAt: z.string(),
  restoreDrillPassed: z.boolean(),
  litestreamLagSeconds: z.number().nonnegative(),
  backupSizeBytes: z.number().int().nonnegative(),
  targetStorage: z.string(),
});

export type BackupStatusReport = z.infer<typeof BackupStatusSchema> & {
  source: 'file' | 'synthetic_default' | 'unconfigured';
};

export function collectBackupStatus(env: AppEnv): BackupStatusReport {
  if (env.AAA_BACKUP_STATUS_PATH && existsSync(env.AAA_BACKUP_STATUS_PATH)) {
    try {
      const parsed = BackupStatusSchema.parse(
        JSON.parse(readFileSync(env.AAA_BACKUP_STATUS_PATH, 'utf8')),
      );
      return { ...parsed, source: 'file' };
    } catch {
      return {
        lastBackupAt: 'unknown',
        lastRestoreTestAt: 'unknown',
        restoreDrillPassed: false,
        litestreamLagSeconds: 0,
        backupSizeBytes: 0,
        targetStorage: 'hetzner-backup-unverified',
        source: 'unconfigured',
      };
    }
  }

  if (env.AAA_ENV === 'synthetic' || env.AAA_ENV === 'test') {
    return {
      lastBackupAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      lastRestoreTestAt: new Date(Date.now() - 48 * 3_600_000).toISOString(),
      restoreDrillPassed: true,
      litestreamLagSeconds: 2.4,
      backupSizeBytes: 4_820_992,
      targetStorage: 'hetzner-eu-fsn1-synthetic',
      source: 'synthetic_default',
    };
  }

  return {
    lastBackupAt: 'never',
    lastRestoreTestAt: 'never',
    restoreDrillPassed: false,
    litestreamLagSeconds: 0,
    backupSizeBytes: 0,
    targetStorage: 'not-configured',
    source: 'unconfigured',
  };
}
