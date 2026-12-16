import { isIP } from 'node:net';

function isPrivateOrLoopbackIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === undefined || b === undefined) return true;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) {
    return true;
  }
  const ipVer = isIP(lower);
  if (ipVer === 4) {
    return isPrivateOrLoopbackIpv4(lower);
  }
  if (ipVer === 6) {
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80:')
    );
  }
  return false;
}

export function assertAllowedOutboundUrl(
  rawUrl: string,
  allowedHosts: ReadonlyArray<string>,
  allowLoopbackForTests = false,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`SSRF block: malformed outbound URL`);
  }

  const host = parsed.hostname.toLowerCase();
  const normalizedAllowed = allowedHosts.map((h) => h.toLowerCase());

  if (allowLoopbackForTests && (host === '127.0.0.1' || host === 'localhost') && normalizedAllowed.includes(host)) {
    return parsed;
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`SSRF block: outbound URL must use https: (got ${parsed.protocol})`);
  }

  if (isPrivateOrLoopbackHost(host)) {
    throw new Error(`SSRF block: private or loopback target host blocked (${host})`);
  }

  if (!normalizedAllowed.includes(host)) {
    throw new Error(`SSRF block: host ${host} is outside AAA_ALLOWED_GITHUB_HOSTS allowlist`);
  }

  return parsed;
}
