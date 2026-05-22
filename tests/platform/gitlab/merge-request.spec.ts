import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  validateCreateMRParams,
  generateMRDescription,
  createMergeRequest,
  redactCredentials,
} from '../../../src/platform/gitlab/merge-request';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: (n: string) => (n === 'gitlab_token' ? 'glpat' : ''),
  setFailed: () => {}, setOutput: () => {}, notice: () => {},
  debug: () => {}, info: () => {}, warning: () => {},
};

describe('gitlab merge request', () => {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  beforeEach(() => {
    resetModuleContext(core);
    process.env = { ...saved };
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PROJECT_ID = '42';
    process.env.CI_DEFAULT_BRANCH = 'main';
  });
  afterEach(() => { globalThis.fetch = realFetch; process.env = { ...saved }; });

  test('validateCreateMRParams rejects empty title', () => {
    expect(() => validateCreateMRParams({ title: '' })).toThrow(/title is required/);
  });

  test('redactCredentials masks tokens embedded in remote URLs', () => {
    const dirty = 'fatal: unable to push to https://oauth2:glpat-SECRET@gitlab.example.com/g/p.git';
    const clean = redactCredentials(dirty);
    expect(clean).not.toContain('glpat-SECRET');
    expect(clean).toContain('https://***@gitlab.example.com');
  });

  test('validateCreateMRParams rejects a title longer than 255 chars', () => {
    expect(() => validateCreateMRParams({ title: 'x'.repeat(256) })).toThrow(/maximum length/);
  });

  test('generateMRDescription falls back to default text', () => {
    expect(generateMRDescription('custom', 5, 'issue')).toBe('custom');
    expect(generateMRDescription(undefined, 5, 'issue')).toContain('Closes #5');
    expect(generateMRDescription(undefined, undefined, undefined)).toBe('Created by pi coding agent.');
    expect(generateMRDescription(undefined, 8, 'pull_request')).toContain('Related to !8');
  });

  test('createMergeRequest dryRun does not call git or API', async () => {
    const gitCalls: string[][] = [];
    const result = await createMergeRequest(
      { title: 'My MR', dryRun: true },
      { git: (a: string[]) => { gitCalls.push(a); return ''; }, contextIid: 5, contextType: 'issue' }
    );
    expect(result.details.dryRun).toBe(true);
    expect(gitCalls.length).toBe(0);
  });

  test('createMergeRequest creates branch + posts API', async () => {
    const gitCalls: string[][] = [];
    const fakeGit = (args: string[]): string => {
      gitCalls.push(args);
      if (args.join(' ') === 'branch --show-current') { return 'main'; }
      if (args.join(' ') === 'status --porcelain') { return ' M file.ts'; }
      return '';
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ iid: 31, web_url: 'https://gl/mr/31', source_branch: 'pi/issue-5-1', target_branch: 'main' }), { status: 201 })
    ) as unknown as typeof fetch;

    const result = await createMergeRequest(
      { title: 'My MR' },
      { git: fakeGit, contextIid: 5, contextType: 'issue' }
    );
    expect(result.details.pullRequestNumber).toBe(31);
    expect(gitCalls.some(c => c[0] === 'push' && c[1] === 'origin')).toBe(true);
  });

  test('createMergeRequest passes a metacharacter title to git as a literal arg', async () => {
    const commitArgs: string[][] = [];
    const fakeGit = (args: string[]): string => {
      commitArgs.push(args);
      if (args.join(' ') === 'branch --show-current') { return 'main'; }
      if (args.join(' ') === 'status --porcelain') { return ' M file.ts'; }
      return '';
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ iid: 1, web_url: 'u', source_branch: 's', target_branch: 'main' }), { status: 201 })
    ) as unknown as typeof fetch;

    const dangerous = 'fix `rm -rf /` "$(whoami)"';
    await createMergeRequest({ title: dangerous }, { git: fakeGit, contextIid: 1, contextType: 'issue' });
    const commit = commitArgs.find(c => c[0] === 'commit');
    // The title is a single arg, byte-for-byte — never spliced into a shell string.
    expect(commit).toEqual(['commit', '-m', dangerous]);
  });
});
