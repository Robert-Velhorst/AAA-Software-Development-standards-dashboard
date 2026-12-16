import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");

function readUtf8(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function gzipSize(text) {
  return zlib.gzipSync(Buffer.from(text, "utf8"), { level: 9 }).length;
}

test("docs/index.html meets critical-path preload, zero-blocking-asset, and CSP hygiene", () => {
  const html = readUtf8("docs/index.html");
  assert.match(html, /<link\s+rel="preload"\s+href="site\.css"\s+as="style">/i);
  assert.doesNotMatch(html, /<script\b/i, "Landing docs page must stay zero-JS");
  assert.doesNotMatch(html, /\sstyle="/i, "Inline style attributes should not be present");
  assert.doesNotMatch(html, /https?:\/\/fonts\.(googleapis|gstatic)\.com/i, "Avoid blocking external font CDNs");

  const htmlGz = gzipSize(html);
  const cssGz = gzipSize(readUtf8("docs/site.css"));
  assert.ok(htmlGz <= 7000, `docs/index.html gzip (${htmlGz}B) exceeded 7000B budget`);
  assert.ok(cssGz <= 4500, `docs/site.css gzip (${cssGz}B) exceeded 4500B budget`);
  assert.ok(htmlGz + cssGz <= 11000, `Combined docs landing gzip (${htmlGz + cssGz}B) exceeded 11000B budget`);
});

test("docs/site.css applies content-visibility and layout containment for off-screen sections", () => {
  const css = readUtf8("docs/site.css");
  assert.match(css, /content-visibility:\s*auto/);
  assert.match(css, /contain-intrinsic-size:/);
  assert.match(css, /contain:\s*layout\s+style/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test("deploy/hetzner/Caddyfile.hetzner configures HTTP/3, Zstd/Gzip, caching, and SSE flush", () => {
  const caddy = readUtf8("deploy/hetzner/Caddyfile.hetzner");
  assert.match(caddy, /protocols\s+h1\s+h2\s+h3/);
  assert.match(caddy, /encode\s+zstd\s+gzip/);
  assert.match(caddy, /max-age=31536000,\s*immutable/);
  assert.match(caddy, /Cache-Control\s+"no-store"/);
  assert.match(caddy, /flush_interval\s+-1/);
});

test("AAA 2026 Speed Standards doc and MASTER_PLAN DIR-08 stay aligned", () => {
  const standards = readUtf8("docs/SPEED_STANDARDS_2026.md");
  const master = readUtf8("docs/MASTER_PLAN.md");
  assert.match(standards, /p95 <= 10ms/);
  assert.match(standards, /content-visibility: auto/);
  assert.match(standards, /Vary: Accept-Encoding/);
  assert.match(master, /SPEED_STANDARDS_2026\.md/);
  assert.match(master, /Caddyfile\.hetzner/);
});

test("public repository contains no raw private IPv4 literals", () => {
  const publicIpv4Re = /\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(?!192\.0\.2\.)(?:\d{1,3}\.){3}\d{1,3}\b/g;
  const targets = [
    "README.md",
    "PROJECT_DIRECTION.md",
    "DEPLOYMENT_TARGET.md",
    "docs/index.html",
    "docs/site.css",
    "docs/SPEED_STANDARDS_2026.md",
    "docs/MASTER_PLAN.md",
    "deploy/hetzner/Caddyfile.hetzner",
    "test/speed-hygiene.test.mjs",
  ];
  for (const rel of targets) {
    const content = readUtf8(rel);
    const hits = content.match(publicIpv4Re) || [];
    assert.deepEqual(hits, [], `${rel} contained unexpected IPv4 literal: ${hits.join(", ")}`);
  }
});
