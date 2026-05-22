/**
 * @file GitLab context extraction from CI variables and webhook payloads.
 */

import { Temporal } from '@js-temporal/polyfill';
import { DEFAULT_TRIGGER } from './constants';
import { getCoreAdapter } from './index';
import type { PlatformContext } from '../types';

/** Minimal shape of a GitLab Note webhook event. */
export interface GitLabNoteEvent {
  object_kind: string;
  object_attributes?: {
    id?: number;
    note?: string;
    noteable_type?: 'Issue' | 'MergeRequest' | string;
    created_at?: string;
  };
  issue?: { iid?: number; title?: string; description?: string };
  merge_request?: { iid?: number; title?: string; description?: string };
  user?: { username?: string; id?: number };
  project?: { id?: number; path_with_namespace?: string };
}

/** Parse the webhook payload passed by the bridge via PI_GITLAB_EVENT. */
export function parseEvent(): GitLabNoteEvent | undefined {
  const raw = process.env.PI_GITLAB_EVENT;
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as GitLabNoteEvent;
  } catch {
    getCoreAdapter().warning('[gitlab-context] PI_GITLAB_EVENT is not valid JSON — ignoring');
    return undefined;
  }
}

export function isMergeRequestContext(ev: GitLabNoteEvent): boolean {
  return ev.object_attributes?.noteable_type === 'MergeRequest' || ev.merge_request !== undefined;
}

/** Return the iid of the issue or MR the note is attached to. */
export function getNoteableIid(ev: GitLabNoteEvent): number | undefined {
  return isMergeRequestContext(ev) ? ev.merge_request?.iid : ev.issue?.iid;
}

function num(envName: string): number | undefined {
  const v = process.env[envName];
  return v ? parseInt(v, 10) : undefined;
}

/**
 * Build the platform-neutral context from CI vars, overlaid with webhook data.
 */
export function buildContext(): PlatformContext {
  const ev = parseEvent();

  const mrIid = num('CI_MERGE_REQUEST_IID');
  const webhookIid = ev ? getNoteableIid(ev) : undefined;
  const issueNumber = webhookIid ?? mrIid ?? 0;

  const eventName = ev
    ? 'note'
    : mrIid !== undefined
      ? 'merge_request'
      : (process.env.CI_PIPELINE_SOURCE ?? 'pipeline');

  return {
    repo: {
      owner: process.env.CI_PROJECT_NAMESPACE ?? '',
      repo: process.env.CI_PROJECT_NAME ?? '',
    },
    issue: { number: issueNumber },
    eventName,
    payload: (ev as unknown as Record<string, unknown>) ?? {},
    serverUrl: process.env.CI_SERVER_URL ?? 'https://gitlab.com',
    runId: num('CI_PIPELINE_ID') ?? 0,
    workspace: process.env.CI_PROJECT_DIR ?? process.cwd(),
  };
}

/** Native context object for prompt-file `{{context.*}}` templating. */
export function buildTemplateContext(): Record<string, unknown> {
  const ev = parseEvent();
  return {
    payload: ev ?? {},
    project: {
      id: process.env.CI_PROJECT_ID,
      path_with_namespace: process.env.CI_PROJECT_PATH,
      namespace: process.env.CI_PROJECT_NAMESPACE,
      name: process.env.CI_PROJECT_NAME,
    },
    merge_request_iid: process.env.CI_MERGE_REQUEST_IID,
    server_url: process.env.CI_SERVER_URL,
    pipeline_url: process.env.CI_PIPELINE_URL,
    job_url: process.env.CI_JOB_URL,
  };
}

function getTrigger(): string {
  return getCoreAdapter().getInput('trigger') || DEFAULT_TRIGGER;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Start time: webhook note time, else CI pipeline creation time. */
export function getStartTimeFromContext(): Temporal.Instant | undefined {
  const ev = parseEvent();
  const ts = ev?.object_attributes?.created_at ?? process.env.CI_PIPELINE_CREATED_AT;
  if (!ts) {
    return undefined;
  }
  try {
    // GitLab timestamps may be "2026-05-21 10:00:00 UTC" — normalize via Date.
    return Temporal.Instant.from(new Date(ts).toISOString());
  } catch {
    return undefined;
  }
}

/** Issue/MR title+description+number for prompt enrichment, if available. */
export function getIssueOrMRContext():
  | { title: string; number: number; body?: string }
  | undefined {
  const ev = parseEvent();
  if (!ev) {
    return undefined;
  }
  const node = isMergeRequestContext(ev) ? ev.merge_request : ev.issue;
  if (!node?.title || node.iid === undefined) {
    return undefined;
  }
  return {
    title: node.title,
    number: node.iid,
    ...(node.description !== undefined ? { body: node.description } : {}),
  };
}

/** Strip the trigger phrase and return the note body as the prompt source. */
export function getTriggeringNoteBody(): string | undefined {
  const ev = parseEvent();
  const note = ev?.object_attributes?.note;
  if (!note) {
    return undefined;
  }
  // Strip the trigger only when it is the leading token, so an in-body mention
  // of the trigger phrase is preserved.
  const trigger = getTrigger();
  const trimmed = note.trimStart();
  const leadingTrigger = new RegExp(`^${escapeRegExp(trigger)}(?=$|\\s)`);
  const stripped = leadingTrigger.test(trimmed) ? trimmed.slice(trigger.length) : trimmed;
  return stripped.trim();
}
