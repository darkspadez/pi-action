import { describe, expect, test, beforeEach } from 'bun:test';
import { createPlatformProvider } from '../../../src/platform/gitlab/provider';
import type { PlatformProvider } from '../../../src/platform/types';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: () => '',
  setFailed: () => {}, setOutput: () => {}, notice: () => {},
  debug: () => {}, info: () => {}, warning: () => {},
};

describe('gitlab createPlatformProvider', () => {
  beforeEach(() => {
    process.env.CI_PROJECT_NAMESPACE = 'group';
    process.env.CI_PROJECT_NAME = 'app';
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PROJECT_DIR = '/builds/group/app';
    process.env.CI_PIPELINE_ID = '5';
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
});
