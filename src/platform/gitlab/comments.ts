/**
 * @file GitLab notes, award emoji, and final-comment formatting.
 */

import { Temporal } from '@js-temporal/polyfill';
import { gitlabRequest, gitlabRequestWithHeaders, gitlabRequestVoid, projectId } from './api';
import { getCoreAdapter } from './index';
import {
  buildContext,
  getStartTimeFromContext,
  parseEvent,
  isMergeRequestContext,
  getNoteableIid,
} from './context';
import { AWARD_EMOJI_EYES } from './constants';
import type { CommentMetadata, SessionStats } from '../../types';
import type { ThreadComment } from '../types';

type Noteable = 'issues' | 'merge_requests';

function debug(msg: string): void {
  getCoreAdapter().debug(msg);
}

export function formatExecutionTime(duration: Temporal.Duration): string {
  const r = duration.round({ largestUnit: 'hour', smallestUnit: 'second' });
  const parts: string[] = [];
  if (r.hours > 0) {
    parts.push(`${r.hours}h`);
  }
  if (r.minutes > 0) {
    parts.push(`${r.minutes}m`);
  }
  if (r.seconds > 0 || parts.length === 0) {
    parts.push(`${r.seconds}s`);
  }
  return parts.join(' ');
}

export function formatNumber(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}K`;
  }
  return String(value);
}

const HEADER_SENTINEL = '> 🤖 **Pi Action**';

function jobUrl(): string | undefined {
  // Use `||` (not `??`) so an env var that is set but empty falls through to
  // the next candidate rather than yielding a blank URL.
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
  return process.env.CI_JOB_URL || process.env.CI_PIPELINE_URL || undefined;
}

export function buildHeader(): string {
  const provider = process.env.INPUT_PROVIDER ?? '';
  const model = process.env.INPUT_MODEL ?? '';
  const modelStr = provider && model ? `${provider}/${model}` : model || provider;

  const startTime = getStartTimeFromContext() ?? Temporal.Now.instant();
  const startTimeStr = new Date(startTime.epochMilliseconds).toUTCString();

  const parts: string[] = [HEADER_SENTINEL];
  const url = jobUrl();
  if (url) {
    parts.push(`[GitLab CI Job](${url})`);
  }
  if (modelStr) {
    parts.push(`Model: \`${modelStr}\``);
  }
  parts.push(`Started: ${startTimeStr}`);
  return parts.join(' | ');
}

export function prependHeader(body: string): string {
  let stripped = body;
  if (stripped.startsWith(HEADER_SENTINEL)) {
    const nl = stripped.indexOf('\n');
    stripped = (nl !== -1 ? stripped.slice(nl + 1) : '').replace(/^\n+/, '');
  }
  const header = buildHeader();
  return stripped ? `${header}\n\n${stripped}` : header;
}

export function noteablePath(kind: Noteable, iid: number): string {
  return `/projects/${projectId()}/${kind}/${iid}`;
}

/** Resolve the noteable (issue vs MR) and iid for the current context. */
function resolveNoteable(): { kind: Noteable; iid: number } | undefined {
  const ev = parseEvent();
  if (ev) {
    const iid = getNoteableIid(ev);
    if (iid) {
      return { kind: isMergeRequestContext(ev) ? 'merge_requests' : 'issues', iid };
    }
  }
  const ctx = buildContext();
  if (ctx.issue.number) {
    // CI MR pipelines set CI_MERGE_REQUEST_IID; otherwise treat as MR by default.
    return { kind: 'merge_requests', iid: ctx.issue.number };
  }
  return undefined;
}

interface GitLabNote {
  id: number;
  body: string;
  author?: { username?: string; bot?: boolean };
  created_at: string;
  updated_at?: string;
}

export async function addNote(kind: Noteable, iid: number, body: string): Promise<GitLabNote> {
  return gitlabRequest<GitLabNote>('POST', `${noteablePath(kind, iid)}/notes`, {
    body: { body },
  });
}

export async function updateNote(
  kind: Noteable,
  iid: number,
  noteId: number,
  body: string
): Promise<GitLabNote> {
  return gitlabRequest<GitLabNote>('PUT', `${noteablePath(kind, iid)}/notes/${noteId}`, {
    body: { body },
  });
}

export async function listNotes(kind: Noteable, iid: number, max = 100): Promise<ThreadComment[]> {
  const out: ThreadComment[] = [];
  const perPage = Math.min(max, 100);
  let page = 1;
  while (out.length < max) {
    const { data } = await gitlabRequestWithHeaders<GitLabNote[]>(
      'GET',
      `${noteablePath(kind, iid)}/notes`,
      { query: { per_page: perPage, page, sort: 'asc' } }
    );
    if (data.length === 0) {
      break;
    }
    for (const n of data) {
      if (out.length >= max) {
        break;
      }
      out.push({
        id: n.id,
        author: n.author?.username ?? 'unknown',
        author_type: n.author?.bot ? 'bot' : 'user',
        created_at: n.created_at,
        body: n.body,
        ...(n.updated_at ? { updated_at: n.updated_at } : {}),
      });
    }
    if (data.length < perPage) {
      break;
    }
    page++;
  }
  return out;
}

/** Parse the optional pre-posted progress note id from PI_INITIAL_NOTE_ID. */
function resolveInitialNoteId(): number | undefined {
  const raw = process.env.PI_INITIAL_NOTE_ID;
  if (!raw) {
    return undefined;
  }
  const id = parseInt(raw, 10);
  return Number.isNaN(id) ? undefined : id;
}

/**
 * Post the initial header/progress note. If PI_INITIAL_NOTE_ID is set (the
 * bridge or pipeline pre-posted a placeholder), update it; else create one.
 */
export async function postInitialComment(): Promise<void> {
  const target = resolveNoteable();
  if (!target) {
    debug('[comments] no issue/MR in context, skipping initial comment');
    return;
  }
  const existingId = resolveInitialNoteId();

  if (existingId) {
    let existingBody = '';
    try {
      const note = await gitlabRequest<GitLabNote>(
        'GET',
        `${noteablePath(target.kind, target.iid)}/notes/${existingId}`
      );
      existingBody = note.body ?? '';
    } catch {
      /* fall back to header alone */
    }
    await updateNote(target.kind, target.iid, existingId, prependHeader(existingBody));
    return;
  }
  await addNote(target.kind, target.iid, buildHeader());
}

function buildFooter(metadata?: CommentMetadata): string {
  const parts: string[] = [];
  const url = jobUrl();
  if (url) {
    parts.push(`[View CI job](${url})`);
  }
  if (metadata?.provider && metadata.model) {
    let m = `Model: ${metadata.provider}/${metadata.model}`;
    if (metadata.thinkingLevel && metadata.thinkingLevel !== 'off') {
      m += ` (thinking: ${metadata.thinkingLevel})`;
    }
    parts.push(m);
  }
  if (metadata?.modelDirectiveFallback) {
    parts.push(`⚠️ Requested model "${metadata.modelDirectiveFallback}" not found, used default`);
  }
  if (metadata?.executionDuration !== undefined) {
    parts.push(`Time: ${formatExecutionTime(metadata.executionDuration)}`);
  }
  const stats: SessionStats | undefined = metadata?.sessionStats;
  if (stats) {
    let t = `Tokens: ${formatNumber(stats.totalTokens)}`;
    if (stats.cost > 0) {
      t += ` ($${stats.cost.toFixed(4)})`;
    }
    parts.push(t);
    if (stats.version) {
      parts.push(`Pi SDK v${stats.version}`);
    }
  }
  return parts.join(' | ');
}

export async function createFinalComment(body: string, metadata?: CommentMetadata): Promise<void> {
  if (!body) {
    return;
  }
  const target = resolveNoteable();
  if (!target) {
    debug('[comments] no issue/MR in context, skipping final comment');
    return;
  }
  const withHeader = prependHeader(body);
  const footer = buildFooter(metadata);
  const finalBody = footer ? `${withHeader}\n\n---\n\n${footer}` : withHeader;

  const existingId = resolveInitialNoteId();
  if (existingId) {
    await updateNote(target.kind, target.iid, existingId, finalBody);
  } else {
    await addNote(target.kind, target.iid, finalBody);
  }
}

interface AwardEmoji {
  id: number;
  name: string;
}

/** Add an "eyes" award emoji to the triggering note (interactive runs only). */
export async function addReaction(): Promise<{ id: number } | undefined> {
  const ev = parseEvent();
  const noteId = ev?.object_attributes?.id;
  const target = resolveNoteable();
  if (!noteId || !target) {
    debug('[reactions] no triggering note in context, skipping award emoji');
    return undefined;
  }
  const award = await gitlabRequest<AwardEmoji>(
    'POST',
    `${noteablePath(target.kind, target.iid)}/notes/${noteId}/award_emoji`,
    { body: { name: AWARD_EMOJI_EYES } }
  );
  return { id: award.id };
}

export async function deleteReaction(handle: { id: number } | undefined): Promise<void> {
  if (!handle) {
    return;
  }
  const ev = parseEvent();
  const noteId = ev?.object_attributes?.id;
  const target = resolveNoteable();
  if (!noteId || !target) {
    return;
  }
  try {
    await gitlabRequestVoid(
      'DELETE',
      `${noteablePath(target.kind, target.iid)}/notes/${noteId}/award_emoji/${handle.id}`
    );
  } catch {
    /* best-effort cleanup */
  }
}
