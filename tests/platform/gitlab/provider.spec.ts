import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { createPlatformProvider } from '../../../src/platform/gitlab/provider';
import type { PlatformProvider } from '../../../src/platform/types';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: () => '',
  setFailed: () => {}, setOutput: () => {}, notice: () => {},
  debug: () => {}, info: () => {}, warning: () => {},
};

describe('gitlab createPlatformProvider', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env = { ...saved };
    process.env.CI_PROJECT_NAMESPACE = 'group';
    process.env.CI_PROJECT_NAME = 'app';
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PROJECT_DIR = '/builds/group/app';
    process.env.CI_PIPELINE_ID = '5';
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  test('implements all required PlatformProvider methods', () => {
    const provider = createPlatformProvider(core);
    const required: (keyof PlatformProvider)[] = [
      'getContext', 'getTemplateContext', 'addReaction', 'deleteReaction',
      'createFinalComment', 'postInitialComment', 'getPrompt', 'getStartTime',
      'createPullRequest', 'updatePullRequest', 'getIssueOrPRThread', 'getPRDiff',
      'addIssueComment', 'updateComment', 'createInlineComment', 'listComments',
    ];
    for (const m of required) {
      expect(typeof provider[m]).toBe('function');
    }
  });

  test('getContext returns namespace/project from CI vars', () => {
    const ctx = createPlatformProvider(core).getContext();
    expect(ctx.repo).toEqual({ owner: 'group', repo: 'app' });
    expect(ctx.serverUrl).toBe('https://gitlab.example.com');
  });

  test('createPullRequest on an MR note uses MR-relation description', async () => {
    process.env.CI_PROJECT_ID = '42';
    process.env.CI_DEFAULT_BRANCH = 'main'; // avoids a network call for the base branch
    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { id: 1, note: '/pi', noteable_type: 'MergeRequest' },
      merge_request: { iid: 12 },
    });
    const provider = createPlatformProvider(core);
    // dryRun avoids any git/API calls and surfaces the generated description.
    const result = await provider.createPullRequest({ title: 'X', dryRun: true });
    expect(result.content[0]?.text).toContain('Related to !12');
  });
});
