import { redactSecrets } from '@aaa/schema';
import type { GithubReadOnlyClient } from '../client.js';

export interface DeploymentCollectedResult {
  hasDeploymentTargetMd: boolean;
  hasVercelDrift: boolean;
  hasNonRootDockerfile: boolean;
  hasAgentConfigs: boolean;
  agentConfigIssues: string[];
}

const AGENT_CONFIG_PATHS = [
  'AGENTS.md',
  'CLAUDE.md',
  '.cursorrules',
  '.github/copilot-instructions.md',
  '.mcp.json',
];

export function inspectAgentConfigContent(path: string, content: string, isPublicRepo: boolean): string[] {
  const findings: string[] = [];
  if (/\bvercel\b/i.test(content) && !/no\s+vercel|ban\w*\s+vercel|remove\s+vercel|prohibit\w*\s+vercel/i.test(content)) {
    findings.push(`${path}: references prohibited Vercel deployment`);
  }
  if (/\b(ghp_|github_pat_|ghs_)[A-Za-z0-9_]{8,}/.test(content)) {
    findings.push(`${path}: contains credential token pattern (${redactSecrets(path)})`);
  }
  if (/\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|203\.0\.113\.\d{1,3})\b/.test(content)) {
    findings.push(`${path}: contains raw internal/test IPv4 literal`);
  }
  if (/git\s+push\s+--force(?!-with-lease)/i.test(content)) {
    findings.push(`${path}: contains unsafe git push --force directive`);
  }
  if (isPublicRepo && !/\b(test|vitest|pytest|verify|check)\b/i.test(content) && path.endsWith('.md')) {
    findings.push(`${path}: missing explicit test verification guidance`);
  }
  return findings;
}

export async function collectDeploymentAndAgentDrift(
  client: GithubReadOnlyClient,
  repoId: number,
  slug: string,
  treePaths: ReadonlyArray<string>,
  isPublicRepo: boolean,
): Promise<DeploymentCollectedResult> {
  const [owner, name] = slug.split('/');
  if (!owner || !name) {
    throw new Error(`Invalid repository slug: ${slug}`);
  }

  const lowerPaths = treePaths.map((p) => p.toLowerCase());
  const hasDeploymentTargetMd = lowerPaths.includes('deployment_target.md');
  const hasVercelDrift = lowerPaths.some(
    (p) => p === 'vercel.json' || p.startsWith('.vercel/'),
  );

  let hasNonRootDockerfile = true;
  const dockerfilePath = treePaths.find((p) => /(^|\/)dockerfile$/i.test(p));
  if (dockerfilePath) {
    try {
      const dfRes = await client.requestJson<{ content?: string; encoding?: string }>(
        `/repos/${owner}/${name}/contents/${dockerfilePath}`,
        repoId,
      );
      const dfTxt =
        dfRes.data.encoding === 'base64' && dfRes.data.content
          ? Buffer.from(dfRes.data.content, 'base64').toString('utf8')
          : '';
      const userMatches = [...dfTxt.matchAll(/^\s*USER\s+([^\s#]+)/gim)];
      const lastUser = userMatches.at(-1)?.[1]?.toLowerCase();
      hasNonRootDockerfile = Boolean(lastUser && lastUser !== 'root' && lastUser !== '0');
    } catch {
      hasNonRootDockerfile = false;
    }
  }

  const foundAgentConfigs = treePaths.filter((p) =>
    AGENT_CONFIG_PATHS.some((cand) => cand.toLowerCase() === p.toLowerCase()),
  );
  const agentConfigIssues: string[] = [];

  for (const cfgPath of foundAgentConfigs) {
    try {
      const res = await client.requestJson<{ content?: string; encoding?: string }>(
        `/repos/${owner}/${name}/contents/${cfgPath}`,
        repoId,
      );
      const txt =
        res.data.encoding === 'base64' && res.data.content
          ? Buffer.from(res.data.content, 'base64').toString('utf8')
          : '';
      agentConfigIssues.push(...inspectAgentConfigContent(cfgPath, txt, isPublicRepo));
    } catch {
      // ignore fetch error on individual optional agent file
    }
  }

  return {
    hasDeploymentTargetMd,
    hasVercelDrift,
    hasNonRootDockerfile,
    hasAgentConfigs: foundAgentConfigs.length > 0,
    agentConfigIssues,
  };
}
