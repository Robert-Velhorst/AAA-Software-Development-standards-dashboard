export interface CacheEntry {
  value: unknown;
  fetchedAtMs: number;
}

const MEMORY_CACHE = new Map<string, CacheEntry>();
const MAX_ENTRIES = 64;

export function getCachedValue(key: string, maxAgeMs = 60_000): {
  value: unknown;
  isStale: boolean;
} {
  const entry = MEMORY_CACHE.get(key);
  if (!entry) return { value: null, isStale: true };
  const age = Date.now() - entry.fetchedAtMs;
  return { value: entry.value, isStale: age > maxAgeMs };
}

export function setCachedValue(key: string, value: unknown): void {
  if (MEMORY_CACHE.size >= MAX_ENTRIES) {
    const firstKey = MEMORY_CACHE.keys().next().value;
    if (firstKey !== undefined) {
      MEMORY_CACHE.delete(firstKey);
    }
  }
  MEMORY_CACHE.set(key, { value, fetchedAtMs: Date.now() });
}

export function invalidateCachePrefix(prefix: string): void {
  for (const key of MEMORY_CACHE.keys()) {
    if (key.startsWith(prefix)) {
      MEMORY_CACHE.delete(key);
    }
  }
}

export function clearSwrCache(): void {
  MEMORY_CACHE.clear();
}
