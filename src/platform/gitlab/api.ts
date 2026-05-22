/**
 * @file Hand-rolled GitLab REST API client (no SDK dependency).
 *
 * Uses the global fetch. Auth via PRIVATE-TOKEN (Project/Personal Access
 * Token with `api` scope). Base URL derives from CI_SERVER_URL.
 */

import { getCoreAdapter } from './index';

/** Error carrying the HTTP status so callers can branch on it (e.g. 404). */
export class GitLabApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'GitLabApiError';
  }
}

export function apiBase(): string {
  const server = process.env.CI_SERVER_URL ?? 'https://gitlab.com';
  return `${server.replace(/\/$/, '')}/api/v4`;
}

export function projectId(): string {
  const id = process.env.CI_PROJECT_ID;
  if (!id) {
    throw new Error('CI_PROJECT_ID is not set — cannot address the GitLab project');
  }
  return id;
}

function token(): string {
  const t = getCoreAdapter().getInput('gitlab_token');
  if (!t) {
    throw new Error(
      'Missing `gitlab_token` (INPUT_GITLAB_TOKEN). Provide a Project or Personal Access ' +
        'Token with `api` scope; CI_JOB_TOKEN cannot write notes/discussions.'
    );
  }
  return t;
}

export interface GitLabRequestOptions {
  /** Query string parameters. */
  query?: Record<string, string | number | boolean | undefined>;
  /** JSON request body. */
  body?: unknown;
  /** When true, return the raw text body instead of parsing JSON. */
  raw?: boolean;
}

function buildUrl(path: string, query?: GitLabRequestOptions['query']): string {
  const url = new URL(`${apiBase()}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) {
        url.searchParams.set(k, String(v));
      }
    }
  }
  return url.toString();
}

/**
 * Perform the HTTP request and return the raw Response. Throws GitLabApiError
 * (carrying the status) on a non-2xx response. Body parsing is left to callers.
 */
async function rawRequest(
  method: string,
  path: string,
  opts: GitLabRequestOptions = {}
): Promise<Response> {
  const headers: Record<string, string> = { 'PRIVATE-TOKEN': token() };
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const url = buildUrl(path, opts.query);
  getCoreAdapter().debug(`[gitlab-api] ${method} ${url}`);

  const response = await fetch(url, { method, headers, body });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new GitLabApiError(
      `GitLab API ${method} ${path} failed: ${response.status} ${text}`,
      response.status
    );
  }
  return response;
}

/**
 * Perform a GitLab API request that returns a body. Throws on non-2xx.
 */
export async function gitlabRequest<T = unknown>(
  method: string,
  path: string,
  opts: GitLabRequestOptions = {}
): Promise<T> {
  const { data } = await gitlabRequestWithHeaders<T>(method, path, opts);
  return data;
}

/**
 * Like {@link gitlabRequest} but also returns the Response (for pagination
 * headers like x-total).
 */
export async function gitlabRequestWithHeaders<T = unknown>(
  method: string,
  path: string,
  opts: GitLabRequestOptions = {}
): Promise<{ data: T; response: Response }> {
  const response = await rawRequest(method, path, opts);
  const data = (opts.raw ? await response.text() : await response.json()) as T;
  return { data, response };
}

/**
 * Perform a request expected to have no response body (e.g. DELETE → 204).
 * Throws on non-2xx; the success body, if any, is ignored.
 */
export async function gitlabRequestVoid(
  method: string,
  path: string,
  opts: GitLabRequestOptions = {}
): Promise<void> {
  await rawRequest(method, path, opts);
}
