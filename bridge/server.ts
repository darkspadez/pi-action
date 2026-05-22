/**
 * @file Standalone Bun webhook bridge: GitLab Note webhook → pipeline trigger.
 *
 * Deploy this anywhere reachable by your GitLab instance (container, VM,
 * serverless). Configure a project webhook for "Comments" pointing at /webhook
 * with the same secret token.
 */

import { shouldTrigger, buildTriggerForm, isMergeRequest, type NoteHook } from './handler.js';

/** Per-request timeout (ms) for outbound GitLab API calls. */
const REQUEST_TIMEOUT_MS = 10_000;
/** Safe default when PI_MIN_ACCESS_LEVEL is unset or malformed (Developer). */
const DEFAULT_MIN_ACCESS_LEVEL = 30;

export interface BridgeConfig {
  webhookSecret: string;
  triggerToken: string;
  trigger: string;
  minAccessLevel: number;
  postPlaceholder: boolean;
}

export interface GitLabClient {
  getAccessLevel(projectId: number, userId: number): Promise<number>;
  postNote(
    projectId: number,
    kind: 'issues' | 'merge_requests',
    iid: number,
    body: string
  ): Promise<{ id: number }>;
  triggerPipeline(
    projectId: number,
    form: URLSearchParams
  ): Promise<{ id: number; web_url: string }>;
}

/** Build a real GitLabClient backed by fetch + a PAT. */
export function createGitLabClient(serverUrl: string, pat: string): GitLabClient {
  const base = `${serverUrl.replace(/\/$/, '')}/api/v4`;
  const headers = { 'PRIVATE-TOKEN': pat };
  return {
    async getAccessLevel(projectId, userId) {
      const res = await fetch(`${base}/projects/${projectId}/members/all/${userId}`, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.status === 404) {
        return 0;
      }
      if (!res.ok) {
        throw new Error(`member lookup failed: ${res.status}`);
      }
      const m = (await res.json()) as { access_level?: number };
      return m.access_level ?? 0;
    },
    async postNote(projectId, kind, iid, body) {
      const res = await fetch(`${base}/projects/${projectId}/${kind}/${iid}/notes`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`postNote failed: ${res.status}`);
      }
      return (await res.json()) as { id: number };
    },
    async triggerPipeline(projectId, form) {
      const res = await fetch(`${base}/projects/${projectId}/trigger/pipeline`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`trigger failed: ${res.status} ${await res.text()}`);
      }
      return (await res.json()) as { id: number; web_url: string };
    },
  };
}

function noteableIid(hook: NoteHook): number | undefined {
  return isMergeRequest(hook) ? hook.merge_request?.iid : hook.issue?.iid;
}

export async function handleRequest(
  request: Request,
  config: BridgeConfig,
  client: GitLabClient
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405 });
  }
  if (request.headers.get('X-Gitlab-Token') !== config.webhookSecret) {
    return new Response('unauthorized', { status: 401 });
  }

  let hook: NoteHook;
  try {
    hook = (await request.json()) as NoteHook;
  } catch {
    return new Response('bad request', { status: 400 });
  }

  if (!shouldTrigger(hook, config.trigger)) {
    return new Response('ignored', { status: 200 });
  }

  const projectId = hook.project?.id;
  const userId = hook.user?.id;
  const iid = noteableIid(hook);
  if (!projectId || !userId || !iid) {
    return new Response('missing project/user/iid', { status: 400 });
  }

  try {
    const level = await client.getAccessLevel(projectId, userId);
    if (level < config.minAccessLevel) {
      return new Response(`insufficient access (${level})`, { status: 403 });
    }

    let initialNoteId: number | undefined;
    if (config.postPlaceholder) {
      const kind = isMergeRequest(hook) ? 'merge_requests' : 'issues';
      const note = await client.postNote(projectId, kind, iid, '🤖 **Pi is working on it...**');
      initialNoteId = note.id;
    }

    const form = buildTriggerForm(hook, {
      token: config.triggerToken,
      ...(initialNoteId !== undefined ? { initialNoteId } : {}),
    });
    const pipeline = await client.triggerPipeline(projectId, form);
    return new Response(JSON.stringify({ triggered: true, pipeline: pipeline.web_url }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[bridge] GitLab API call failed`, { projectId, userId, iid, message });
    return new Response(JSON.stringify({ error: 'upstream GitLab API error' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/** Bootstrap config from environment when run directly. */
export function loadConfig(): BridgeConfig {
  const required = (name: string): string => {
    const v = process.env[name];
    if (!v) {
      throw new Error(`Missing required env var ${name}`);
    }
    return v;
  };
  // Fall back to a safe default on a malformed value: a NaN minAccessLevel makes
  // `level < NaN` always false, which would silently disable the access gate.
  const parsedLevel = parseInt(process.env.PI_MIN_ACCESS_LEVEL ?? '', 10);
  const minAccessLevel =
    Number.isNaN(parsedLevel) || parsedLevel < 0 ? DEFAULT_MIN_ACCESS_LEVEL : parsedLevel;

  return {
    webhookSecret: required('PI_WEBHOOK_SECRET'),
    triggerToken: required('PI_TRIGGER_TOKEN'),
    trigger: process.env.PI_TRIGGER ?? '/pi',
    minAccessLevel,
    postPlaceholder: process.env.PI_POST_PLACEHOLDER !== 'false',
  };
}

// Only start a listener when executed directly (not when imported by tests).
if (import.meta.main) {
  const reqEnv = (name: string): string => {
    const v = process.env[name];
    if (!v) {
      throw new Error(`Missing required env var ${name}`);
    }
    return v;
  };
  const config = loadConfig();
  const client = createGitLabClient(
    process.env.CI_SERVER_URL ?? reqEnv('GITLAB_SERVER_URL'),
    reqEnv('GITLAB_PAT')
  );
  const port = parseInt(process.env.PORT ?? '8080', 10);
  Bun.serve({
    port,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/health') {
        return new Response('ok');
      }
      if (url.pathname === '/webhook') {
        return handleRequest(req, config, client);
      }
      return new Response('not found', { status: 404 });
    },
  });
  console.info(`Pi bridge listening on :${port}`);
}
