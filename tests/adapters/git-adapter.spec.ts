/**
 * Tests for ProviderGitAdapter — verifies it delegates each lifecycle
 * method to the injected PlatformProvider.
 */
import { describe, expect, test, mock } from 'bun:test';
import { ProviderGitAdapter } from '../../src/adapters/git-adapter';
import type {
  PlatformProvider,
  ReactionHandle,
  CreatePullRequestDetails,
  UpdatePullRequestDetails,
} from '../../src/platform';

const createPullRequestDetails: CreatePullRequestDetails = {
  pullRequestNumber: 1,
  pullRequestUrl: 'https://example.com/pull/1',
  headBranch: 'feature',
  baseBranch: 'main',
  dryRun: false,
};

const updatePullRequestDetails: UpdatePullRequestDetails = {
  pullRequestNumber: 1,
  pullRequestUrl: 'https://example.com/pull/1',
  headBranch: 'feature',
  baseBranch: 'main',
  dryRun: false,
};

function createMockProvider(overrides?: Partial<PlatformProvider>): PlatformProvider {
  return {
    getContext: mock(() => ({
      repo: { owner: 'o', repo: 'r' },
      issue: { number: 1 },
      eventName: 'x',
      payload: {},
      serverUrl: 'https://example.com',
      runId: 1,
      workspace: '/tmp',
    })),
    getTemplateContext: mock(() => ({})),
    addReaction: mock(async () => ({ id: 7 }) as ReactionHandle),
    deleteReaction: mock(async () => {}),
    postInitialComment: mock(async () => {}),
    createFinalComment: mock(async () => {}),
    getPrompt: mock(async () => 'p'),
    getStartTime: mock(() => undefined),
    createPullRequest: mock(async () => ({ content: [], details: createPullRequestDetails })),
    updatePullRequest: mock(async () => ({ content: [], details: updatePullRequestDetails })),
    getIssueOrPRThread: mock(async () => undefined),
    getPRDiff: mock(async () => ''),
    addIssueComment: mock(async () => ({
      comment_id: 1,
      issue_number: 1,
      url: 'https://example.com/comment/1',
    })),
    updateComment: mock(async () => ({
      comment_id: 1,
      url: 'https://example.com/comment/1',
      updated: true,
    })),
    createInlineComment: mock(async () => ({
      comment_id: 1,
      pull_number: 1,
      path: 'src/file.ts',
      line: 1,
      url: 'https://example.com/comment/1',
    })),
    listComments: mock(async () => ({
      issue_comments: [],
      review_comments: [],
      total_issue_comments: 0,
      total_review_comments: 0,
    })),
    ...overrides,
  } as PlatformProvider;
}

describe('ProviderGitAdapter', () => {
  test('addReaction delegates to provider', async () => {
    const provider = createMockProvider();
    const adapter = new ProviderGitAdapter(provider);
    const handle = await adapter.addReaction();
    expect(handle).toEqual({ id: 7 });
    expect(provider.addReaction).toHaveBeenCalled();
  });

  test('postInitialComment delegates to provider', async () => {
    const provider = createMockProvider();
    const adapter = new ProviderGitAdapter(provider);
    await adapter.postInitialComment();
    expect(provider.postInitialComment).toHaveBeenCalled();
  });

  test('createFinalComment forwards body and metadata', async () => {
    const provider = createMockProvider();
    const adapter = new ProviderGitAdapter(provider);
    await adapter.createFinalComment('body', { provider: 'anthropic' });
    expect(provider.createFinalComment).toHaveBeenCalledWith('body', { provider: 'anthropic' });
  });

  test('deleteReaction forwards the handle to the provider', async () => {
    const provider = createMockProvider();
    const adapter = new ProviderGitAdapter(provider);
    await adapter.deleteReaction({ id: 7 });
    expect(provider.deleteReaction).toHaveBeenCalledWith({ id: 7 });
  });

  test('getPrompt forwards the input prompt to the provider', async () => {
    const provider = createMockProvider();
    const adapter = new ProviderGitAdapter(provider);
    const result = await adapter.getPrompt('do the thing');
    expect(result).toBe('p');
    expect(provider.getPrompt).toHaveBeenCalledWith('do the thing');
  });

  test('getStartTime delegates to provider', () => {
    const provider = createMockProvider();
    const adapter = new ProviderGitAdapter(provider);
    expect(adapter.getStartTime()).toBeUndefined();
    expect(provider.getStartTime).toHaveBeenCalled();
  });
});
