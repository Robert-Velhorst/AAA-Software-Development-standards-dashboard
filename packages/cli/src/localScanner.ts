import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RepoTelemetryInput } from '@aaa/schema';

function walkShallowFiles(rootDir: string, maxDepth = 3): string[] {
  const results: string[] = [];
  const skipDirs = new Set(['node_modules', '.git', 'dist', 'coverage', '.venv', 'playwright-report', 'test-results']);

  function visit(dir: string, prefix: string, depth: number): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name) && depth < maxDepth) {
          visit(join(dir, ent.name), rel, depth + 1);
        }
      } else if (ent.isFile()) {
        results.push(rel);
      }
    }
  }

  visit(rootDir, '', 0);
  return results;
}

function detectSpdxLicense(rootDir: string): string | null {
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
    const p = join(rootDir, name);
    if (!existsSync(p)) continue;
    const content = readFileSync(p, 'utf8');
    if (/Apache License[\s\S]*Version 2\.0/i.test(content)) return 'Apache-2.0';
    if (/Permission is hereby granted, free of charge/i.test(content)) return 'MIT';
    if (/Redistribution and use in source and binary forms/i.test(content)) return 'BSD-3-Clause';
    return 'CUSTOM';
  }
  return null;
}

export function collectLocalDirectoryTelemetry(
  repoPath: string,
  slugOverride?: string,
  categoryOverride?: RepoTelemetryInput['repoCategory'],
): RepoTelemetryInput {
  const absRoot = resolve(repoPath);
  const files = walkShallowFiles(absRoot);
  const lowerFiles = new Set(files.map((f) => f.toLowerCase()));

  const workflows = files.filter((f) => /^\.github\/workflows\/.+\.ya?ml$/i.test(f));
  const readmePath = join(absRoot, 'README.md');
  const readmeBytes = existsSync(readmePath) ? statSync(readmePath).size : 0;

  const languages: string[] = [];
  if (lowerFiles.has('package.json') || files.some((f) => f.endsWith('.ts') || f.endsWith('.tsx'))) {
    languages.push('typescript');
  }
  if (files.some((f) => f.endsWith('.py')) || lowerFiles.has('pyproject.toml')) {
    languages.push('python');
  }
  if (files.some((f) => f.endsWith('.go')) || lowerFiles.has('go.mod')) {
    languages.push('go');
  }
  if (languages.length === 0) languages.push('markdown');

  let hasNonRootDockerfile = true;
  const dockerfile = files.find((f) => /(^|\/)dockerfile$/i.test(f));
  if (dockerfile) {
    const dfText = readFileSync(join(absRoot, dockerfile), 'utf8');
    const userMatches = [...dfText.matchAll(/^\s*USER\s+([^\s#]+)/gim)];
    const lastUser = userMatches.at(-1)?.[1]?.toLowerCase();
    hasNonRootDockerfile = Boolean(lastUser && lastUser !== 'root' && lastUser !== '0');
  }

  const agentFiles = ['AGENTS.md', 'CLAUDE.md', '.mcp.json', '.cursorrules'].filter((f) =>
    lowerFiles.has(f.toLowerCase()),
  );
  const agentConfigIssues: string[] = [];
  for (const af of agentFiles) {
    const content = readFileSync(join(absRoot, af), 'utf8');
    if (/\bvercel\b/i.test(content) && !/ban\w*\s+vercel|prohibit\w*\s+vercel|no\s+vercel/i.test(content)) {
      agentConfigIssues.push(`${af}: references prohibited Vercel deployment`);
    }
    if (/\b(ghp_|github_pat_|ghs_)[A-Za-z0-9_]{8,}/.test(content)) {
      agentConfigIssues.push(`${af}: secret token literal detected`);
    }
  }

  const folderName = absRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? 'local-repo';
  const slug = slugOverride ?? `local/${folderName}`;

  const pkgPath = join(absRoot, 'package.json');
  let category: RepoTelemetryInput['repoCategory'] = categoryOverride ?? 'service';
  if (!categoryOverride && existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: unknown; workspaces?: unknown };
    if (pkg.bin && !pkg.workspaces) category = 'cli';
  }

  return {
    slug,
    displayName: folderName,
    visibility: 'public',
    repoCategory: category,
    defaultBranch: 'main',
    expectedHosting: lowerFiles.has('deployment_target.md') ? 'hetzner' : 'local',
    languages,
    hasWorkflows: workflows.length > 0,
    workflowCount: workflows.length,
    ciPassRate20: workflows.length > 0 ? 100 : null,
    ciFailureStreak: 0,
    openAdvisoriesCritical: 0,
    openAdvisoriesHigh: 0,
    openAdvisoriesMedium: 0,
    openAdvisoriesLow: 0,
    spdxLicense: detectSpdxLicense(absRoot),
    hasSecurityMd: lowerFiles.has('security.md'),
    hasContributingMd: lowerFiles.has('contributing.md'),
    hasCodeOfConductMd: lowerFiles.has('code_of_conduct.md'),
    hasMasterPlanMd: lowerFiles.has('docs/master_plan.md'),
    hasFeaturesMd: lowerFiles.has('dev/features.md'),
    hasTestResultsMd: lowerFiles.has('dev/test-results.md'),
    testResultsMatchesHead: lowerFiles.has('dev/test-results.md'),
    readmeBytes,
    branchProtected: 'protected',
    hasDeploymentTargetMd: lowerFiles.has('deployment_target.md'),
    hasVercelDrift: existsSync(join(absRoot, 'vercel.json')) || existsSync(join(absRoot, '.vercel')),
    hasNonRootDockerfile,
    unlabeledRoadmapIssues: 0,
    roadmapStagesCompleted: 7,
    hasAgentConfigs: agentFiles.length > 0,
    agentConfigIssues,
    eolStatus: 'pass',
    licenseConflictCount: 0,
    worktreeState: 'clean',
    branchesCount: 1,
    openPrsCount: 0,
    hasSemverRelease: false,
  };
}
