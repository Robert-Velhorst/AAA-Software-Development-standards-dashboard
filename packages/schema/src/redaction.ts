const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bghp_[A-Za-z0-9_]{8,}\b/g, replacement: '[REDACTED:GITHUB_PAT]' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, replacement: '[REDACTED:GITHUB_PAT]' },
  { pattern: /\bghs_[A-Za-z0-9_]{8,}\b/g, replacement: '[REDACTED:GITHUB_APP_TOKEN]' },
  { pattern: /\bgho_[A-Za-z0-9_]{8,}\b/g, replacement: '[REDACTED:GITHUB_OAUTH]' },
  { pattern: /\bAuthorization:\s*(Bearer|Basic)\s+[^\s"']+/gi, replacement: 'Authorization: $1 [REDACTED]' },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, replacement: 'Bearer [REDACTED]' },
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED:PRIVATE_KEY]',
  },
  { pattern: /https?:\/\/[^/\s:@]+:[^/\s@]+@/gi, replacement: 'https://[REDACTED]@' },
  { pattern: /[A-Za-z]:\\Users\\[^\\\s"']+/g, replacement: '[REDACTED:WIN_PATH]' },
  { pattern: /\/Users\/[^/\s"']+/g, replacement: '[REDACTED:MAC_PATH]' },
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redactUnknown(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item));
  }
  if (value !== null && typeof value === 'object') {
    const record: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (/(password|secret|token|authorization|cookie|private_?key|api_?key)/i.test(k)) {
        record[k] = '[REDACTED]';
      } else {
        record[k] = redactUnknown(v);
      }
    }
    return record;
  }
  return value;
}

const FORMULA_PREFIX_RE = /^[\s\t\r]*[=+\-@\t\r]/;

export function sanitizeCsvCell(raw: string | number | boolean | null | undefined): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function toFormulaSafeCsv(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string {
  const lines: string[] = [headers.map((h) => sanitizeCsvCell(redactSecrets(h))).join(',')];
  for (const row of rows) {
    lines.push(
      row
        .map((cell) => {
          const val = typeof cell === 'string' ? redactSecrets(cell) : cell;
          return sanitizeCsvCell(val);
        })
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
