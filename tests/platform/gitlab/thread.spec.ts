import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  getIssueOrMRThread,
  addIssueComment,
  createInlineComment,
  listComments,
} from '../../../src/platform/gitlab/thread';
import { MAX_REVIEW_COMMENTS } from '../../../src/platform/gitlab/constants';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: (n: string) => (n === 'gitlab_token' ? 'glpat' : ''),
  setFailed: () => {}, setOutput: () => {}, notice: () => {},
  debug: () => {}, info: () => {}, warning: () => {},
};

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status });
}

describe('gitlab thread + comments', () => {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  beforeEach(() => {
    resetModuleContext(core);
    process.env = { ...saved };
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PROJECT_ID = '42';
  });
  afterEach(() => { globalThis.fetch = realFetch; process.env = { ...saved }; });

  test('getIssueOrMRThread assembles MR metadata + notes', async () => {
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/merge_requests/7')) {
        return jsonResponse({
          iid: 7, title: 'T', description: 'D', state: 'opened',
          author: { username: 'bob' }, created_at: 'c', updated_at: 'u',
          source_branch: 'feat', target_branch: 'main', sha: 'abc', labels: ['x'],
        });
      }
      if (url.includes('/notes')) { return jsonResponse([{ id: 1, body: 'hi', author: { username: 'bob' }, created_at: 'c' }]); }
      if (url.includes('/discussions')) { return jsonResponse([]); }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    const thread = await getIssueOrMRThread({ pull_number: 7, is_merge_request: true });
    expect(thread?.number).toBe(7);
    expect(thread?.is_pull_request).toBe(true);
    expect(thread?.head_branch).toBe('feat');
    expect(thread?.comments[0]?.body).toBe('hi');
  });

  test('addIssueComment posts a note and returns details', async () => {
    globalThis.fetch = (async () =>
      jsonResponse({ id: 55 }, 201)) as unknown as typeof fetch;
    const details = await addIssueComment({ issue_number: 9, body: 'hello' });
    expect(details.comment_id).toBe(55);
    expect(details.issue_number).toBe(9);
  });

  test('addIssueComment targets the MR (not a same-iid issue) when context is an MR', async () => {
    // The triggering note is on MR !9; an unrelated issue #9 may also exist.
    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { id: 1, note: '/pi', noteable_type: 'MergeRequest' },
      merge_request: { iid: 9 },
    });
    const calledPaths: string[] = [];
    globalThis.fetch = (async (url: string) => {
      calledPaths.push(url);
      return jsonResponse({ id: 55 }, 201);
    }) as unknown as typeof fetch;

    const details = await addIssueComment({ issue_number: 9, body: 'hello' });
    expect(details.comment_id).toBe(55);
    // Must post to the merge_requests notes endpoint, never /issues/9.
    expect(calledPaths.some(p => p.includes('/merge_requests/9/notes'))).toBe(true);
    expect(calledPaths.some(p => p.includes('/issues/9/notes'))).toBe(false);
  });

  test('addIssueComment rethrows a non-404 issues error instead of falling back to MR', async () => {
    // No context (no PI_GITLAB_EVENT, no CI_MERGE_REQUEST_IID) → probe path.
    const calledPaths: string[] = [];
    globalThis.fetch = (async (url: string) => {
      calledPaths.push(url);
      return new Response('forbidden', { status: 403 });
    }) as unknown as typeof fetch;

    await expect(addIssueComment({ issue_number: 9, body: 'hi' })).rejects.toThrow(/403/);
    // Must NOT have fallen back to the merge_requests endpoint on a 403.
    expect(calledPaths.some(p => p.includes('/merge_requests/9/notes'))).toBe(false);
  });

  test('createInlineComment posts a diff discussion with position', async () => {
    let captured:
      | {
          position: {
            new_path?: string;
            new_line?: number;
            head_sha?: string;
          };
        }
      | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/merge_requests/7')) {
        return jsonResponse({ diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' } });
      }
      captured = JSON.parse(String(init.body)) as typeof captured;
      return jsonResponse({ id: 'disc1', notes: [{ id: 88 }] }, 201);
    }) as unknown as typeof fetch;

    const details = await createInlineComment({ pull_number: 7, path: 'a.ts', line: 10, body: 'nit' });
    expect(details.comment_id).toBe(88);
    expect(captured?.position.new_path).toBe('a.ts');
    expect(captured?.position.new_line).toBe(10);
    expect(captured?.position.head_sha).toBe('h');
  });

  test('listComments caps review comments at MAX_REVIEW_COMMENTS within a page', async () => {
    // One page with more positional notes than the cap (50).
    const discussions = Array.from({ length: MAX_REVIEW_COMMENTS + 10 }, (_, i) => ({
      id: `d${i}`,
      notes: [
        {
          id: i + 1,
          body: `note ${i}`,
          author: { username: 'bob' },
          created_at: 'c',
          position: { new_path: 'a.ts', new_line: i + 1 },
        },
      ],
    }));
    globalThis.fetch = (async (url: string) => {
      if (url.includes('/discussions')) {
        return url.includes('page=2') ? jsonResponse([]) : jsonResponse(discussions);
      }
      return jsonResponse([]);
    }) as unknown as typeof fetch;

    const result = await listComments({
      pull_number: 7,
      include_review_comments: true,
      include_issue_comments: false,
    });
    expect(result.review_comments.length).toBe(MAX_REVIEW_COMMENTS);
  });
});
