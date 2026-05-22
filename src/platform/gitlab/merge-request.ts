/**
 * @file MR creation/update for GitLab (git CLI + REST API).
 */

import { Temporal } from '@js-temporal/polyfill';
import { execFileSync } from 'node:child_process';
import { gitlabRequest, projectId } from './api';
import { getCoreAdapter } from './index';
import { BRANCH_PREFIX, MAX_TITLE_LENGTH } from './constants';
import type {
  CreatePullRequestParams,
  CreatePullRequestDetails,
} from '../github/tools/pull-request';
import type {
  UpdatePullRequestParams,
  UpdatePullRequestDetails,
} from '../github/tools/pull-request-update';

type GitRunner = (args: string[]) => string;

interface MRDeps {
  git: GitRunner;
  contextIid: number | undefined;
  contextType: 'issue' | 'pull_request' | undefined;
}

/**
 * Redact embedded credentials (e.g. `https://oauth2:<token>@host`) from text
 * before it is surfaced. Git echoes the remote URL on push failures, and that
 * error is posted back as a note via the API — where GitLab's job-log masking
 * does NOT apply — so the token must never reach it.
 */
export function redactCredentials(text: string): string {
  return text.replace(/(https?:\/\/)[^/@\s]+@/gi, '$1***@');
}

function defaultGit(args: string[]): string {
  const workspace = process.env.CI_PROJECT_DIR ?? process.cwd();
  try {
    // execFileSync (no shell) so agent-controlled values (titles, branches)
    // can never be interpreted as shell syntax.
    return execFileSync('git', ['-C', workspace, ...args], {
      encoding: 'utf-8',
      timeout: 60_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string; stdout?: string; status?: number };
    const detail = [err.stderr?.trim(), err.stdout?.trim()].filter(Boolean).join('\n');
    const base = `git ${redactCredentials(args.join(' '))} exited with status ${err.status ?? '?'}`;
    throw new Error(detail ? `${base}:\n${redactCredentials(detail)}` : base);
  }
}

/**
 * Count commits on the current branch ahead of `base`. Returns 0 if the
 * `rev-list` fails — e.g. `base` is not a local ancestor in a shallow CI
 * checkout — so callers fall back to creating a fresh branch.
 */
function commitsAhead(git: GitRunner, base: string): number {
  try {
    return parseInt(git(['rev-list', '--count', `${base}..HEAD`]) || '0', 10) || 0;
  } catch {
    return 0;
  }
}

export function validateCreateMRParams(params: CreatePullRequestParams): void {
  if (!params.title || params.title.trim() === '') {
    throw new Error('Merge request title is required and cannot be empty');
  }
  if (params.title.length > MAX_TITLE_LENGTH) {
    throw new Error(
      `Merge request title exceeds maximum length of ${MAX_TITLE_LENGTH} (got ${params.title.length})`
    );
  }
}

export function generateMRDescription(
  providedBody: string | undefined,
  iid: number | undefined,
  contextType: 'issue' | 'pull_request' | undefined
): string {
  if (providedBody) {
    return providedBody;
  }
  if (!iid) {
    return 'Created by pi coding agent.';
  }
  if (contextType === 'issue') {
    return `Closes #${iid}\n\nCreated by pi coding agent.`;
  }
  return `Related to !${iid}\n\nCreated by pi coding agent.`;
}

async function defaultBranch(provided?: string): Promise<string> {
  if (provided) {
    return provided;
  }
  if (process.env.CI_DEFAULT_BRANCH) {
    return process.env.CI_DEFAULT_BRANCH;
  }
  const project = await gitlabRequest<{ default_branch: string }>('GET', `/projects/${projectId()}`);
  return project.default_branch;
}

interface MRApiResponse {
  iid: number;
  web_url: string;
  source_branch: string;
  target_branch: string;
}

export async function createMergeRequest(
  params: CreatePullRequestParams,
  deps?: Partial<MRDeps>
): Promise<{ content: { type: 'text'; text: string }[]; details: CreatePullRequestDetails }> {
  validateCreateMRParams(params);
  const git = deps?.git ?? defaultGit;
  const core = getCoreAdapter();

  const iid = deps?.contextIid;
  const ts = Temporal.Now.instant().epochMilliseconds;
  const generatedHead = `${BRANCH_PREFIX}-${iid ?? 'unknown'}-${ts}`;
  const base = await defaultBranch(params.base);
  const description = generateMRDescription(params.body, iid, deps?.contextType);

  if (params.dryRun) {
    const message = [
      `[DRY RUN] Would create merge request:`,
      `- Title: ${params.title}`,
      `- Description: ${description || '(empty)'}`,
      `- Target: ${base}`,
      `- Source: ${generatedHead}`,
    ].join('\n');
    return {
      content: [{ type: 'text', text: message }],
      details: { pullRequestNumber: 0, pullRequestUrl: '', headBranch: generatedHead, baseBranch: base, dryRun: true },
    };
  }

  // Determine head branch: reuse current branch if ahead of base, else create.
  const current = git(['branch', '--show-current']);
  let head: string;
  if (current && current !== base && commitsAhead(git, base) > 0) {
    head = current;
    git(['add', '-A']);
    if (git(['status', '--porcelain'])) {
      git(['commit', '-m', params.title]);
    }
  } else {
    head = generatedHead;
    git(['checkout', base]);
    git(['checkout', '-b', head]);
    git(['add', '-A']);
    if (!git(['status', '--porcelain'])) {
      throw new Error('No changes detected. Make changes before creating a merge request.');
    }
    git(['commit', '-m', params.title]);
  }
  git(['push', 'origin', head]);

  const mr = await gitlabRequest<MRApiResponse>('POST', `/projects/${projectId()}/merge_requests`, {
    body: {
      source_branch: head,
      target_branch: base,
      title: params.title,
      description,
      remove_source_branch: true,
    },
  });

  const message = `Merge request !${mr.iid} created: ${mr.web_url}`;
  core.info(`SUCCESS: ${message}`);
  return {
    content: [{ type: 'text', text: message }],
    details: {
      pullRequestNumber: mr.iid,
      pullRequestUrl: mr.web_url,
      headBranch: mr.source_branch,
      baseBranch: mr.target_branch,
      dryRun: false,
    },
  };
}

export async function updateMergeRequest(
  params: UpdatePullRequestParams,
  deps?: Partial<MRDeps>
): Promise<{ content: { type: 'text'; text: string }[]; details: UpdatePullRequestDetails }> {
  const git = deps?.git ?? defaultGit;
  const core = getCoreAdapter();
  const iid = params.pull_number ?? deps?.contextIid;
  if (!iid) {
    throw new Error('Merge request iid not provided and not available in context.');
  }

  const mr = await gitlabRequest<MRApiResponse>('GET', `/projects/${projectId()}/merge_requests/${iid}`);
  const head = mr.source_branch;
  const baseBranch = mr.target_branch;

  if (params.dryRun) {
    const parts = [`[DRY RUN] Would update merge request !${iid}:`];
    if (params.title !== undefined) {
      parts.push(`- Title: ${params.title}`);
    }
    if (params.body !== undefined) {
      parts.push(`- Description: ${params.body}`);
    }
    parts.push(`- Source branch: ${head}`, `- Target branch: ${baseBranch}`);
    return {
      content: [{ type: 'text', text: parts.join('\n') }],
      details: { pullRequestNumber: iid, pullRequestUrl: mr.web_url, headBranch: head, baseBranch, dryRun: true },
    };
  }

  git(['checkout', head]);
  git(['add', '-A']);
  let commitSha: string | undefined;
  if (git(['status', '--porcelain'])) {
    const msg = params.message ?? `Update MR !${iid}: changes by pi coding agent`;
    git(['commit', '-m', msg]);
    git(['push', 'origin', head]);
    commitSha = git(['rev-parse', 'HEAD']);
  }

  let titleUpdated = false;
  let bodyUpdated = false;
  if (params.title !== undefined || params.body !== undefined) {
    const updates: Record<string, string> = {};
    if (params.title !== undefined) {
      updates.title = params.title;
    }
    if (params.body !== undefined) {
      updates.description = params.body;
    }
    await gitlabRequest('PUT', `/projects/${projectId()}/merge_requests/${iid}`, { body: updates });
    titleUpdated = params.title !== undefined;
    bodyUpdated = params.body !== undefined;
  }

  const parts = [`Merge request !${iid} updated: ${mr.web_url}`];
  if (commitSha) {
    parts.push(`- New commit: ${commitSha}`);
  }
  if (titleUpdated) {
    parts.push('- Title updated');
  }
  if (bodyUpdated) {
    parts.push('- Description updated');
  }
  core.info(`SUCCESS: ${parts.join('\n')}`);

  const details: UpdatePullRequestDetails = {
    pullRequestNumber: iid,
    pullRequestUrl: mr.web_url,
    headBranch: head,
    baseBranch,
    dryRun: false,
  };
  if (commitSha) {
    details.commitSha = commitSha;
  }
  if (titleUpdated) {
    details.titleUpdated = true;
  }
  if (bodyUpdated) {
    details.bodyUpdated = true;
  }
  return { content: [{ type: 'text', text: parts.join('\n') }], details };
}
