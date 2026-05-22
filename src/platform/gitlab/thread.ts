/**
 * @file GitLab thread fetch and comment operations (notes + diff discussions).
 */

import { gitlabRequest, GitLabApiError } from './api';
import { getCoreAdapter } from './index';
import { addNote, updateNote, listNotes, noteablePath, prependHeader } from './comments';
import { parseEvent, isMergeRequestContext, getNoteableIid, buildContext } from './context';
import { MAX_COMMENTS, MAX_REVIEW_COMMENTS } from './constants';
import type {
  IssueOrPRThread,
  ReviewComment,
  AddIssueCommentParams,
  AddIssueCommentDetails,
  UpdateCommentParams,
  UpdateCommentDetails,
  CreateInlineCommentParams,
  CreateInlineCommentDetails,
  ListCommentsParams,
  ListCommentsDetails,
  GetIssueOrPRThreadParams,
} from '../types';

type Noteable = 'issues' | 'merge_requests';

function debug(msg: string): void {
  getCoreAdapter().debug(msg);
}

/** Build the web URL anchor for a note on an issue or MR. */
function noteUrl(kind: Noteable, iid: number, noteId: number): string {
  return `${process.env.CI_SERVER_URL}/${process.env.CI_PROJECT_PATH}/-/${kind}/${iid}#note_${noteId}`;
}

interface GitLabMR {
  iid: number;
  title: string;
  description: string | null;
  state: string;
  author?: { username?: string; bot?: boolean };
  created_at?: string;
  updated_at?: string;
  closed_at?: string;
  merged_at?: string;
  labels?: string[];
  source_branch?: string;
  target_branch?: string;
  sha?: string;
  diff_refs?: { base_sha: string; start_sha: string; head_sha: string };
}

interface GitLabIssue {
  iid: number;
  title: string;
  description: string | null;
  state: string;
  author?: { username?: string; bot?: boolean };
  created_at?: string;
  updated_at?: string;
  closed_at?: string;
  labels?: string[];
}

interface GitLabDiscussionNote {
  id: number;
  body: string;
  author?: { username?: string; bot?: boolean };
  created_at: string;
  position?: { new_path?: string; new_line?: number | null; old_line?: number | null };
  type?: string | null;
}

interface GitLabDiscussion {
  id: string;
  notes: GitLabDiscussionNote[];
}

function mapState(state: string, mergedAt?: string): 'open' | 'closed' | 'merged' {
  if (mergedAt) {
    return 'merged';
  }
  if (state === 'opened') {
    return 'open';
  }
  if (state === 'merged') {
    return 'merged';
  }
  return 'closed';
}

/** Resolve the target noteable from explicit params or context. */
function resolveTarget(
  params?: GetIssueOrPRThreadParams & { pull_number?: number; is_merge_request?: boolean }
): { kind: 'issues' | 'merge_requests'; iid: number } | undefined {
  if (params?.pull_number) {
    return { kind: 'merge_requests', iid: params.pull_number };
  }
  if (params?.issue_number) {
    return { kind: params.is_merge_request ? 'merge_requests' : 'issues', iid: params.issue_number };
  }
  const ev = parseEvent();
  if (ev) {
    const iid = getNoteableIid(ev);
    if (iid) {
      return { kind: isMergeRequestContext(ev) ? 'merge_requests' : 'issues', iid };
    }
  }
  const ctx = buildContext();
  if (ctx.issue.number) {
    return { kind: 'merge_requests', iid: ctx.issue.number };
  }
  return undefined;
}

/** Fetch inline diff notes from MR discussions (paginated). */
async function fetchDiffDiscussions(mrIid: number): Promise<ReviewComment[]> {
  const out: ReviewComment[] = [];
  const perPage = 100;
  let page = 1;
  try {
    while (out.length < MAX_REVIEW_COMMENTS) {
      const discussions = await gitlabRequest<GitLabDiscussion[]>(
        'GET',
        `${noteablePath('merge_requests', mrIid)}/discussions`,
        { query: { per_page: perPage, page } }
      );
      if (discussions.length === 0) {
        break;
      }
      for (const d of discussions) {
        for (const n of d.notes) {
          if (out.length >= MAX_REVIEW_COMMENTS) {
            break;
          }
          if (!n.position) {
            continue;
          }
          out.push({
            id: n.id,
            path: n.position.new_path ?? '',
            line: n.position.new_line ?? n.position.old_line ?? null,
            side:
              n.position.new_line !== null && n.position.new_line !== undefined ? 'RIGHT' : 'LEFT',
            author: n.author?.username ?? 'unknown',
            author_type: n.author?.bot ? 'bot' : 'user',
            created_at: n.created_at,
            body: n.body,
          });
        }
        if (out.length >= MAX_REVIEW_COMMENTS) {
          break;
        }
      }
      if (discussions.length < perPage) {
        break;
      }
      page++;
    }
  } catch {
    /* best-effort */
  }
  return out;
}

export async function getIssueOrMRThread(
  params?: GetIssueOrPRThreadParams & { pull_number?: number; is_merge_request?: boolean }
): Promise<IssueOrPRThread | undefined> {
  const target = resolveTarget(params);
  if (!target) {
    debug('[thread] could not resolve issue/MR target');
    return undefined;
  }
  const maxComments = params?.max_comments ?? MAX_COMMENTS;

  try {
    if (target.kind === 'merge_requests') {
      const mr = await gitlabRequest<GitLabMR>('GET', noteablePath('merge_requests', target.iid));
      const [comments, reviewComments] = await Promise.all([
        listNotes('merge_requests', target.iid, maxComments),
        fetchDiffDiscussions(target.iid),
      ]);
      return {
        number: mr.iid,
        title: mr.title,
        body: mr.description,
        state: mapState(mr.state, mr.merged_at),
        author: mr.author?.username ?? 'unknown',
        author_type: mr.author?.bot ? 'bot' : 'user',
        created_at: mr.created_at,
        updated_at: mr.updated_at,
        closed_at: mr.closed_at,
        merged_at: mr.merged_at,
        labels: mr.labels ?? [],
        is_pull_request: true,
        head_branch: mr.source_branch,
        base_branch: mr.target_branch,
        head_sha: mr.sha,
        comments,
        review_comments: reviewComments,
      };
    }
    const issue = await gitlabRequest<GitLabIssue>('GET', noteablePath('issues', target.iid));
    const comments = await listNotes('issues', target.iid, maxComments);
    return {
      number: issue.iid,
      title: issue.title,
      body: issue.description,
      state: mapState(issue.state),
      author: issue.author?.username ?? 'unknown',
      author_type: issue.author?.bot ? 'bot' : 'user',
      created_at: issue.created_at,
      updated_at: issue.updated_at,
      closed_at: issue.closed_at,
      merged_at: undefined,
      labels: issue.labels ?? [],
      is_pull_request: false,
      head_branch: undefined,
      base_branch: undefined,
      head_sha: undefined,
      comments,
      review_comments: [],
    };
  } catch (e) {
    debug(`[thread] fetch failed: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

export async function addIssueComment(
  params: AddIssueCommentParams
): Promise<AddIssueCommentDetails> {
  const { issue_number, body } = params;
  if (!issue_number) {
    throw new Error('issue_number is required');
  }
  if (!body?.trim()) {
    throw new Error('Comment body is required and cannot be empty');
  }

  // When commenting on the triggering issue/MR, use its known kind — issues and
  // MRs have independent iid sequences, so probing /issues first could post to
  // an unrelated issue that happens to share the iid with the target MR.
  const ctxTarget = resolveTarget();
  if (ctxTarget && ctxTarget.iid === issue_number) {
    const note = await addNote(ctxTarget.kind, issue_number, body);
    return {
      comment_id: note.id,
      issue_number,
      url: noteUrl(ctxTarget.kind, issue_number, note.id),
    };
  }

  // The iid differs from the current context (or there is none): the kind is
  // unknown, so try an issue first and fall back to an MR only when the issue
  // genuinely does not exist (404). Other errors (auth, network) must propagate.
  const posted = await addNote('issues', issue_number, body)
    .then(note => ({ note, kind: 'issues' as const }))
    .catch((err: unknown) => {
      if (err instanceof GitLabApiError && err.status === 404) {
        return addNote('merge_requests', issue_number, body).then(note => ({
          note,
          kind: 'merge_requests' as const,
        }));
      }
      throw err;
    });
  return {
    comment_id: posted.note.id,
    issue_number,
    url: noteUrl(posted.kind, issue_number, posted.note.id),
  };
}

export async function updateComment(params: UpdateCommentParams): Promise<UpdateCommentDetails> {
  const { comment_id } = params;
  if (!comment_id) {
    throw new Error('comment_id is required');
  }
  // Validate the caller's raw body before the header is prepended.
  if (!params.body?.trim()) {
    throw new Error('Comment body is required and cannot be empty');
  }
  const body = prependHeader(params.body);

  const target = resolveTarget();
  if (!target) {
    throw new Error('No issue/MR context to update a note on');
  }
  const note = await updateNote(target.kind, target.iid, comment_id, body);
  return {
    comment_id: note.id,
    url: noteUrl(target.kind, target.iid, note.id),
    updated: true,
  };
}

export async function createInlineComment(
  params: CreateInlineCommentParams
): Promise<CreateInlineCommentDetails> {
  const { pull_number, body, path, line, side = 'RIGHT' } = params;
  if (!pull_number) {
    throw new Error('pull_number is required');
  }
  if (!body?.trim()) {
    throw new Error('Comment body is required and cannot be empty');
  }
  if (!path) {
    throw new Error('path is required for inline comments');
  }
  if (!line) {
    throw new Error('line is required for inline comments');
  }

  const mr = await gitlabRequest<GitLabMR>('GET', noteablePath('merge_requests', pull_number));
  if (!mr.diff_refs) {
    throw new Error('MR diff_refs unavailable — cannot place diff note');
  }

  const position: Record<string, unknown> = {
    position_type: 'text',
    base_sha: mr.diff_refs.base_sha,
    start_sha: mr.diff_refs.start_sha,
    head_sha: mr.diff_refs.head_sha,
    new_path: path,
    old_path: path,
  };
  if (side === 'RIGHT') {
    position.new_line = line;
  } else {
    position.old_line = line;
  }

  const discussion = await gitlabRequest<GitLabDiscussion>(
    'POST',
    `${noteablePath('merge_requests', pull_number)}/discussions`,
    { body: { body, position } }
  );
  const noteId = discussion.notes?.[0]?.id;
  if (!noteId) {
    throw new Error('GitLab returned a discussion with no notes — inline comment id unavailable');
  }
  return {
    comment_id: noteId,
    pull_number,
    path,
    line,
    url: noteUrl('merge_requests', pull_number, noteId),
  };
}

export async function listComments(params: ListCommentsParams): Promise<ListCommentsDetails> {
  const iid = params.issue_number ?? params.pull_number;
  if (!iid) {
    throw new Error('Either issue_number or pull_number is required');
  }
  const kind: 'issues' | 'merge_requests' = params.pull_number ? 'merge_requests' : 'issues';

  const issueComments =
    params.include_issue_comments !== false ? await listNotes(kind, iid, 100) : [];
  const reviewComments =
    params.include_review_comments && params.pull_number
      ? await fetchDiffDiscussions(params.pull_number)
      : [];

  return {
    issue_comments: issueComments,
    review_comments: reviewComments,
    total_issue_comments: issueComments.length,
    total_review_comments: reviewComments.length,
  };
}
