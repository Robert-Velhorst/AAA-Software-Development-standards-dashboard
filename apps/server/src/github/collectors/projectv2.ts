import type { GithubReadOnlyClient } from '../client.js';

export interface ProjectV2ItemRecord {
  projectTitle: string;
  itemId: string;
  itemTitle: string;
  statusField: string | null;
  priorityField: string | null;
}

export interface ProjectV2CollectedResult {
  unlabeledRoadmapIssues: number;
  roadmapStagesCompleted: number;
  projectItems: ProjectV2ItemRecord[];
}

interface GithubIssueItem {
  number: number;
  title: string;
  state?: string;
  pull_request?: unknown;
  labels?: Array<{ name?: string }>;
}

const ROADMAP_TITLE_RE = /^\[(S\d+|FEAT-[A-Z0-9-]+|SPEED-\d+)\]/i;

interface GraphqlProjectV2Response {
  data?: {
    user?: {
      projectV2?: {
        title?: string;
        items?: {
          pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
          nodes?: Array<{
            id: string;
            content?: { title?: string } | null;
            fieldValues?: {
              nodes?: Array<{
                name?: string;
                field?: { name?: string };
              }>;
            };
          }>;
        };
      };
    };
  };
}

const PROJECT_V2_QUERY = `
query($owner: String!, $number: Int!, $cursor: String) {
  user(login: $owner) {
    projectV2(number: $number) {
      title
      items(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          content {
            ... on Issue { title }
            ... on PullRequest { title }
            ... on DraftIssue { title }
          }
          fieldValues(first: 10) {
            nodes {
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                field { ... on ProjectV2FieldCommon { name } }
              }
            }
          }
        }
      }
    }
  }
}`;

export async function collectProjectV2AndRoadmap(
  client: GithubReadOnlyClient,
  repoId: number,
  slug: string,
  projectOwner?: string,
  projectNumber?: number,
): Promise<ProjectV2CollectedResult> {
  const [owner, name] = slug.split('/');
  if (!owner || !name) {
    throw new Error(`Invalid repository slug: ${slug}`);
  }

  let unlabeledRoadmapIssues = 0;
  let closedStageCount = 0;

  try {
    const openRes = await client.requestJson<GithubIssueItem[]>(
      `/repos/${owner}/${name}/issues?state=open&per_page=100`,
      repoId,
    );
    for (const iss of openRes.data) {
      if (iss.pull_request) continue;
      if (ROADMAP_TITLE_RE.test(iss.title) && (iss.labels ?? []).length === 0) {
        unlabeledRoadmapIssues += 1;
      }
    }

    const closedRes = await client.requestJson<GithubIssueItem[]>(
      `/repos/${owner}/${name}/issues?state=closed&per_page=100`,
      repoId,
    );
    for (const iss of closedRes.data) {
      if (!iss.pull_request && /^\[S\d+-\d+\]/i.test(iss.title)) {
        closedStageCount += 1;
      }
    }
  } catch {
    unlabeledRoadmapIssues = 0;
  }

  const projectItems: ProjectV2ItemRecord[] = [];
  if (projectOwner && projectNumber) {
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      try {
        const gqlRes: { data: GraphqlProjectV2Response } =
          await client.requestJson<GraphqlProjectV2Response>(
            '/graphql',
            repoId,
            'POST',
            {
              query: PROJECT_V2_QUERY,
              variables: { owner: projectOwner, number: projectNumber, cursor },
            },
          );
        const proj = gqlRes.data.data?.user?.projectV2;
        if (!proj?.items?.nodes) break;
        const projTitle = proj.title ?? `Project #${projectNumber}`;
        for (const node of proj.items.nodes) {
          const fv = node.fieldValues?.nodes ?? [];
          const statusVal = fv.find((f) => f.field?.name === 'Status')?.name ?? null;
          const prioVal = fv.find((f) => f.field?.name === 'Priority')?.name ?? null;
          projectItems.push({
            projectTitle: projTitle,
            itemId: node.id,
            itemTitle: node.content?.title ?? 'Untitled item',
            statusField: statusVal,
            priorityField: prioVal,
          });
        }
        if (!proj.items.pageInfo?.hasNextPage || !proj.items.pageInfo.endCursor) {
          break;
        }
        cursor = proj.items.pageInfo.endCursor;
      } catch {
        break;
      }
    }
  }

  return {
    unlabeledRoadmapIssues,
    roadmapStagesCompleted: Math.min(10, closedStageCount),
    projectItems,
  };
}
