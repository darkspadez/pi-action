import { describe, expect, test, mock } from 'bun:test';
import { handleRequest, type BridgeConfig, type GitLabClient } from '../../bridge/server';

function makeClient(overrides?: Partial<GitLabClient>): GitLabClient {
  return {
    getAccessLevel: mock(async () => 40),
    postNote: mock(async () => ({ id: 1001 })),
    triggerPipeline: mock(async () => ({ id: 5000, web_url: 'https://gl/pipe/5000' })),
    ...overrides,
  };
}

const config: BridgeConfig = {
  webhookSecret: 'sekret',
  triggerToken: 'trig',
  trigger: '/pi',
  minAccessLevel: 30,
  postPlaceholder: true,
};

function req(body: unknown, secret = 'sekret'): Request {
  return new Request('http://localhost/webhook', {
    method: 'POST',
    headers: { 'X-Gitlab-Token': secret, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const noteHook = {
  object_kind: 'note',
  object_attributes: { id: 5, note: '/pi fix', noteable_type: 'MergeRequest' },
  merge_request: { iid: 12, source_branch: 'feat' },
  user: { id: 7, username: 'alice' },
  project: { id: 42, path_with_namespace: 'group/app', default_branch: 'main' },
};

describe('bridge server', () => {
  test('rejects bad secret with 401', async () => {
    const res = await handleRequest(req(noteHook, 'wrong'), config, makeClient());
    expect(res.status).toBe(401);
  });

  test('ignores non-trigger notes with 200 (no-op)', async () => {
    const client = makeClient();
    const hook = { ...noteHook, object_attributes: { ...noteHook.object_attributes, note: 'hi' } };
    const res = await handleRequest(req(hook), config, client);
    expect(res.status).toBe(200);
    expect(client.triggerPipeline).not.toHaveBeenCalled();
  });

  test('rejects insufficient permission with 403', async () => {
    const client = makeClient({ getAccessLevel: mock(async () => 10) });
    const res = await handleRequest(req(noteHook), config, client);
    expect(res.status).toBe(403);
    expect(client.triggerPipeline).not.toHaveBeenCalled();
  });

  test('triggers pipeline for authorized /pi note', async () => {
    const client = makeClient();
    const res = await handleRequest(req(noteHook), config, client);
    expect(res.status).toBe(201);
    expect(client.postNote).toHaveBeenCalled();
    expect(client.triggerPipeline).toHaveBeenCalledTimes(1);
  });
});
