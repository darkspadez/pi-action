import { describe, expect, test, beforeEach, afterEach, mock } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  gitlabRequest,
  gitlabRequestVoid,
  projectId,
  apiBase,
  GitLabApiError,
} from '../../../src/platform/gitlab/api';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: (n: string) => (n === 'gitlab_token' ? 'glpat-test' : ''),
  setFailed: () => {},
  setOutput: () => {},
  notice: () => {},
  debug: () => {},
  info: () => {},
  warning: () => {},
};

describe('gitlab api client', () => {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };

  beforeEach(() => {
    resetModuleContext(core);
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PROJECT_ID = '42';
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    process.env = { ...saved };
  });

  test('apiBase derives from CI_SERVER_URL', () => {
    expect(apiBase()).toBe('https://gitlab.example.com/api/v4');
  });

  test('projectId reads CI_PROJECT_ID', () => {
    expect(projectId()).toBe('42');
  });

  test('gitlabRequest sends PRIVATE-TOKEN and parses JSON', async () => {
    const fetchMock = mock(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://gitlab.example.com/api/v4/projects/42/issues/3/notes');
      expect((init.headers as Record<string, string>)['PRIVATE-TOKEN']).toBe('glpat-test');
      expect(init.method).toBe('POST');
      return new Response(JSON.stringify({ id: 99 }), { status: 201 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await gitlabRequest<{ id: number }>('POST', '/projects/42/issues/3/notes', {
      body: { body: 'hi' },
    });
    expect(result.id).toBe(99);
  });

  test('gitlabRequest throws GitLabApiError with status and body on error', async () => {
    globalThis.fetch = (async () =>
      new Response('forbidden', { status: 403 })) as unknown as typeof fetch;
    await expect(gitlabRequest('GET', '/projects/42')).rejects.toThrow(/403/);
    try {
      await gitlabRequest('GET', '/projects/42');
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(GitLabApiError);
      expect((e as GitLabApiError).status).toBe(403);
    }
  });

  test('gitlabRequestVoid resolves on an empty 204 response without parsing a body', async () => {
    globalThis.fetch = (async () =>
      new Response(null, { status: 204 })) as unknown as typeof fetch;
    await expect(
      gitlabRequestVoid('DELETE', '/projects/42/merge_requests/1/award_emoji/9')
    ).resolves.toBeUndefined();
  });

  test('gitlabRequestVoid throws GitLabApiError on a non-2xx response', async () => {
    globalThis.fetch = (async () =>
      new Response('nope', { status: 404 })) as unknown as typeof fetch;
    await expect(gitlabRequestVoid('DELETE', '/x')).rejects.toThrow(/404/);
  });
});
