import { redactSecrets } from '@aaa/schema';
import { buildAaaServer } from './app.js';

async function main(): Promise<void> {
  const ctx = await buildAaaServer({ enableScheduler: true });

  const shutdown = async (signal: string): Promise<void> => {
    ctx.app.log.info({ signal }, 'shutting_down_aaa_server');
    await ctx.app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await ctx.app.listen({ host: ctx.env.AAA_HOST, port: ctx.env.AAA_PORT });
  } catch (err) {
    ctx.app.log.error({ err: redactSecrets(err instanceof Error ? err.message : String(err)) }, 'listen_failed');
    process.exit(1);
  }
}

void main();
