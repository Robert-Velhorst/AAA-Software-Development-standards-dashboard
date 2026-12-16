import { getCachedValue, invalidateCachePrefix, setCachedValue } from '../lib/swrCache';

export interface OperatorSessionInfo {
  authenticated: boolean;
  operatorId: string;
  csrfToken: string;
  expiresAt: string;
  demoMode: boolean;
}

let currentCsrfToken: string | null = null;

export function setApiCsrfToken(token: string | null): void {
  currentCsrfToken = token;
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (init.method ?? 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && currentCsrfToken) {
    headers.set('X-CSRF-Token', currentCsrfToken);
  }

  const resp = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const problem = (await resp.json()) as { detail?: string; error?: string };
      detail = problem.detail ?? problem.error ?? detail;
    } catch {
      // ignore non-json error body
    }
    throw new Error(detail);
  }

  return (await resp.json()) as T;
}

export async function swrGet<T>(path: string): Promise<T> {
  const cached = getCachedValue(path, 15_000);
  if (cached.value !== null && !cached.isStale) {
    return cached.value as T;
  }
  const fresh = await requestJson<T>(path);
  setCachedValue(path, fresh);
  return fresh;
}

export const aaaApi = {
  getSession: () => requestJson<OperatorSessionInfo>('/api/v1/auth/session'),
  login: async (username: string, password: string) => {
    const res = await requestJson<OperatorSessionInfo>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setApiCsrfToken(res.csrfToken);
    return res;
  },
  logout: async () => {
    await requestJson<{ authenticated: boolean }>('/api/v1/auth/logout', { method: 'POST' });
    setApiCsrfToken(null);
    invalidateCachePrefix('/api/v1/');
  },
  getPortfolio: (queryStr = '') => swrGet<Record<string, unknown>>(`/api/v1/portfolio${queryStr}`),
  getMatrix: () => swrGet<Record<string, unknown>>('/api/v1/matrix'),
  getViews: () => requestJson<{ views: Array<{ id: number; name: string; query: Record<string, unknown> }> }>('/api/v1/views'),
  saveView: (name: string, query: Record<string, unknown>) =>
    requestJson<Record<string, unknown>>('/api/v1/views', { method: 'POST', body: JSON.stringify({ name, query }) }),
  deleteView: (id: number) =>
    requestJson<Record<string, unknown>>(`/api/v1/views/${id}`, { method: 'DELETE' }),
  triggerSync: async (slug?: string) => {
    const res = await requestJson<Record<string, unknown>>('/api/v1/sync', {
      method: 'POST',
      body: JSON.stringify(slug ? { slug } : {}),
    });
    invalidateCachePrefix('/api/v1/');
    return res;
  },
  getRepoDetail: (owner: string, repo: string) =>
    requestJson<Record<string, unknown>>(`/api/v1/repos/${owner}/${repo}`),
  createWaiver: async (payload: Record<string, unknown>) => {
    const res = await requestJson<Record<string, unknown>>('/api/v1/waivers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    invalidateCachePrefix('/api/v1/');
    return res;
  },
  revokeWaiver: async (id: number) => {
    const res = await requestJson<Record<string, unknown>>(`/api/v1/waivers/${id}`, { method: 'DELETE' });
    invalidateCachePrefix('/api/v1/');
    return res;
  },
  getStandards: () => swrGet<Record<string, unknown>>('/api/v1/standards'),
  dryRunPolicy: (rulesYaml: string, versionLabel = 'draft') =>
    requestJson<Record<string, unknown>>('/api/v1/standards/dry-run', {
      method: 'POST',
      body: JSON.stringify({ versionLabel, rulesYaml }),
    }),
  publishPolicy: async (rulesYaml: string, versionLabel: string) => {
    const res = await requestJson<Record<string, unknown>>('/api/v1/standards/publish', {
      method: 'POST',
      body: JSON.stringify({ versionLabel, rulesYaml }),
    });
    invalidateCachePrefix('/api/v1/');
    return res;
  },
  getDigest: () => requestJson<Record<string, unknown>>('/api/v1/analytics/digest'),
  regenerateDigest: () => requestJson<Record<string, unknown>>('/api/v1/analytics/digest/generate', { method: 'POST' }),
  getReconcile: () => requestJson<Record<string, unknown>>('/api/v1/analytics/reconcile'),
  getReuse: () => requestJson<Record<string, unknown>>('/api/v1/analytics/reuse'),
  getTopology: () => requestJson<Record<string, unknown>>('/api/v1/analytics/topology'),
  getSupplyChain: () => requestJson<Record<string, unknown>>('/api/v1/analytics/supply-chain'),
  getFleetCi: () => requestJson<Record<string, unknown>>('/api/v1/analytics/fleet-ci'),
  getSyncRuns: () => requestJson<Record<string, unknown>>('/api/v1/sync/runs'),
  getSystemMetrics: () => requestJson<Record<string, unknown>>('/api/v1/system/metrics'),
  getAlerts: () => requestJson<Record<string, unknown>>('/api/v1/alerts'),
  createAlertChannel: (payload: Record<string, unknown>) =>
    requestJson<Record<string, unknown>>('/api/v1/alerts/channels', { method: 'POST', body: JSON.stringify(payload) }),
  testAlertCooldown: (channelId: number, dedupeKey: string) =>
    requestJson<Record<string, unknown>>('/api/v1/alerts/test', { method: 'POST', body: JSON.stringify({ channelId, dedupeKey }) }),
  getAuditEvents: () => requestJson<{ events: Array<Record<string, unknown>> }>('/api/v1/audit-events'),
  previewLegacyImport: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return requestJson<Record<string, unknown>>('/api/v1/imports/preview', {
      method: 'POST',
      body: form,
    });
  },
  commitLegacyImport: (batchId: string) =>
    requestJson<Record<string, unknown>>(`/api/v1/imports/${batchId}/commit`, { method: 'POST' }),
  rollbackLegacyImport: (batchId: string) =>
    requestJson<Record<string, unknown>>(`/api/v1/imports/${batchId}/rollback`, { method: 'POST' }),
};
