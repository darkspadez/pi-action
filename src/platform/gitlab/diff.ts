/**
 * @file MR diff fetching for GitLab.
 *
 * Reconstructs a unified `diff --git` string from GitLab's per-file changes,
 * then reuses ignore-filtering + truncation matching the GitHub behavior.
 */

import { gitlabRequest, projectId } from './api';
import { getCoreAdapter } from './index';
import { MAX_DIFF_LINES } from './constants';

function debug(msg: string): void {
  getCoreAdapter().debug(msg);
}

export interface GitLabChange {
  old_path: string;
  new_path: string;
  diff: string;
  new_file?: boolean;
  deleted_file?: boolean;
  renamed_file?: boolean;
}

export function matchesIgnorePattern(filePath: string, ignoreFiles: string[]): boolean {
  const clean = filePath.replace(/^[ab]\//, '');
  return ignoreFiles.some(pattern =>
    pattern.endsWith('/') ? clean.startsWith(pattern) : clean === pattern || clean.startsWith(pattern + '/')
  );
}

/** Reconstruct a unified diff string with `diff --git` headers per file. */
export function changesToUnifiedDiff(changes: GitLabChange[], ignoreFiles?: string[]): string {
  const blocks: string[] = [];
  for (const c of changes) {
    if (ignoreFiles && ignoreFiles.length > 0 && matchesIgnorePattern(c.new_path, ignoreFiles)) {
      continue;
    }
    const header = `diff --git a/${c.old_path} b/${c.new_path}`;
    const body = c.diff.endsWith('\n') ? c.diff : `${c.diff}\n`;
    blocks.push(`${header}\n${body}`);
  }
  return blocks.join('');
}

/**
 * Fetch and assemble the MR diff, truncating to maxDiffLines.
 *
 * Uses the paginated `/merge_requests/:iid/diffs` endpoint (requires GitLab
 * 15.7+), which returns the per-file diff objects directly as an array — unlike
 * the deprecated, unpaginated `/changes` endpoint that wrapped them in `{ changes }`.
 */
export async function fetchMRDiff(
  mrIid: number,
  maxDiffLines: number = MAX_DIFF_LINES,
  ignoreFiles?: string[]
): Promise<string> {
  try {
    const changes: GitLabChange[] = [];
    const perPage = 100;
    let page = 1;
    // Page through all diffs (bounded by the MR file count; safety cap on pages).
    while (page <= 100) {
      const pageChanges = await gitlabRequest<GitLabChange[]>(
        'GET',
        `/projects/${projectId()}/merge_requests/${mrIid}/diffs`,
        { query: { per_page: perPage, page } }
      );
      if (!pageChanges || pageChanges.length === 0) {
        break;
      }
      changes.push(...pageChanges);
      if (pageChanges.length < perPage) {
        break;
      }
      page++;
    }

    let diff = changesToUnifiedDiff(changes, ignoreFiles);
    if (!diff) {
      return '';
    }

    const lines = diff.split('\n');
    if (lines.length > maxDiffLines) {
      diff =
        lines.slice(0, maxDiffLines).join('\n') +
        `\n... (truncated at ${maxDiffLines} lines, ${lines.length - maxDiffLines} more)`;
    }
    return diff;
  } catch (e) {
    debug(`[fetchMRDiff] failed: ${e instanceof Error ? e.message : String(e)}`);
    return '';
  }
}
