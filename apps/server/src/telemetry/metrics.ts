import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type Database from 'better-sqlite3';

export class MetricsRegistry {
  public readonly registry: Registry;
  public readonly httpRequestsTotal: Counter<'method' | 'route' | 'status'>;
  public readonly httpRequestDurationSeconds: Histogram<'method' | 'route'>;
  public readonly syncRunsTotal: Counter<'trigger' | 'status'>;
  public readonly activeSseClients: Gauge;
  public readonly portfolioMeanScore: Gauge;
  public readonly rateLimitRemaining: Gauge;

  public constructor() {
    this.registry = new Registry();
    collectDefaultMetrics({ register: this.registry, prefix: 'aaa_' });

    this.httpRequestsTotal = new Counter({
      name: 'aaa_http_requests_total',
      help: 'Total HTTP requests processed by AAA server',
      labelNames: ['method', 'route', 'status'],
      registers: [this.registry],
    });

    this.httpRequestDurationSeconds = new Histogram({
      name: 'aaa_http_request_duration_seconds',
      help: 'HTTP request latency histogram',
      labelNames: ['method', 'route'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      registers: [this.registry],
    });

    this.syncRunsTotal = new Counter({
      name: 'aaa_sync_runs_total',
      help: 'Completed portfolio sync runs by trigger and status',
      labelNames: ['trigger', 'status'],
      registers: [this.registry],
    });

    this.activeSseClients = new Gauge({
      name: 'aaa_active_sse_clients',
      help: 'Currently connected SSE dashboard clients',
      registers: [this.registry],
    });

    this.portfolioMeanScore = new Gauge({
      name: 'aaa_portfolio_mean_score',
      help: 'Current mean compliance score across enabled repositories',
      registers: [this.registry],
    });

    this.rateLimitRemaining = new Gauge({
      name: 'aaa_github_rate_limit_remaining',
      help: 'Last observed GitHub REST API remaining quota',
      registers: [this.registry],
    });
  }

  public refreshFromDb(db: Database.Database, sseClientCount: number): void {
    this.activeSseClients.set(sseClientCount);
    const meanRow = db
      .prepare('SELECT AVG(latest_score) AS mean FROM repositories WHERE enabled = 1 AND latest_score IS NOT NULL')
      .get() as { mean: number | null };
    if (meanRow.mean !== null) {
      this.portfolioMeanScore.set(Math.round(meanRow.mean * 10) / 10);
    }
    const rlRow = db
      .prepare('SELECT rate_limit_remaining FROM sync_runs WHERE rate_limit_remaining IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get() as { rate_limit_remaining: number | null } | undefined;
    if (rlRow?.rate_limit_remaining !== null && rlRow?.rate_limit_remaining !== undefined) {
      this.rateLimitRemaining.set(rlRow.rate_limit_remaining);
    }
  }
}
