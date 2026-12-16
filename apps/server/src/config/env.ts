import { z } from 'zod';
import { redactSecrets } from '@aaa/schema';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  AAA_ENV: z.enum(['production', 'synthetic', 'test']).default('synthetic'),
  AAA_DEMO_MODE: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  AAA_HOST: z.string().min(1).default('127.0.0.1'),
  AAA_PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  AAA_DB_PATH: z.string().min(1).default('./.local-dev/aaa.sqlite'),
  AAA_SESSION_SECRET: z.string().optional(),
  AAA_OPERATOR_USERNAME: z.string().min(1).default('operator'),
  AAA_OPERATOR_PASSWORD_HASH: z.string().optional(),
  AAA_TARGETS_PATH: z.string().optional(),
  AAA_SNAPSHOT_IMPORT_TOKEN_HASH: z.string().optional(),
  AAA_METRICS_TOKEN: z.string().optional(),
  AAA_MCP_TOKEN_HASH: z.string().optional(),
  AAA_GITHUB_WEBHOOK_SECRET: z.string().optional(),
  AAA_INGESTION_PAUSED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  AAA_SYNC_INTERVAL_FAST_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  AAA_SYNC_INTERVAL_FULL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  AAA_RATE_LIMIT_FLOOR: z.coerce.number().int().min(10).max(5000).default(150),
  AAA_MAX_SSE_CLIENTS: z.coerce.number().int().min(1).max(1000).default(50),
  AAA_COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1')),
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_TOKEN_FILE: z.string().optional(),
  GITHUB_API_BASE_URL: z.string().url().default('https://api.github.com'),
  AAA_ALLOWED_GITHUB_HOSTS: z.string().default('api.github.com'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  AAA_BACKUP_STATUS_PATH: z.string().optional(),
  AAA_WEB_DIST_DIR: z.string().optional(),
});

export type AppEnv = z.infer<typeof EnvSchema> & {
  allowedGithubHosts: string[];
  cookieSecure: boolean;
  sessionSecret: string;
};

const SYNTHETIC_DEFAULT_SECRET = 'synthetic-dev-session-secret-not-for-production-32bytes';

export function loadAppEnv(rawEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = EnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((iss) => `${iss.path.join('.')}: ${iss.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${redactSecrets(details)}`);
  }

  const env = parsed.data;
  const isProd = env.AAA_ENV === 'production' || env.NODE_ENV === 'production';

  if (isProd) {
    if (env.AAA_ENV === 'synthetic' || env.AAA_DEMO_MODE) {
      throw new Error(
        'Fail-closed boot error: AAA_ENV=synthetic and AAA_DEMO_MODE=true are prohibited when NODE_ENV=production or AAA_ENV=production',
      );
    }
    if (!env.AAA_SESSION_SECRET || Buffer.byteLength(env.AAA_SESSION_SECRET, 'utf8') < 32) {
      throw new Error(
        'Fail-closed boot error: AAA_SESSION_SECRET must be at least 32 bytes in production',
      );
    }
    if (!env.AAA_OPERATOR_PASSWORD_HASH || env.AAA_OPERATOR_PASSWORD_HASH.trim().length < 16) {
      throw new Error(
        'Fail-closed boot error: AAA_OPERATOR_PASSWORD_HASH is required in production',
      );
    }
    if (!env.AAA_TARGETS_PATH || env.AAA_TARGETS_PATH.trim().length === 0) {
      throw new Error(
        'Fail-closed boot error: AAA_TARGETS_PATH is required in production',
      );
    }
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      throw new Error('Fail-closed boot error: AAA refuses to run as root UID 0 in production');
    }
  }

  const allowedGithubHosts = env.AAA_ALLOWED_GITHUB_HOSTS.split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  const sessionSecret = env.AAA_SESSION_SECRET ?? SYNTHETIC_DEFAULT_SECRET;
  const cookieSecure = env.AAA_COOKIE_SECURE ?? isProd;

  return {
    ...env,
    allowedGithubHosts,
    cookieSecure,
    sessionSecret,
  };
}
