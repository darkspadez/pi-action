import { describe, expect, test, beforeEach, afterEach, mock } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import { changesToUnifiedDiff, fetchMRDiff } from '../../../src/platform/gitlab/diff';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: (n: string) => (n === 'gitlab_token' ? 'glpat' : ''),
  setFailed: () => {}, setOutput: () => {}, notice: () => {},
  debug: () => {}, info: () => {}, warning: () => {},
};

describe('gitlab diff', () => {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  beforeEach(() => {
    resetModuleContext(core);
    process.env = { ...saved };
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PROJECT_ID = '42';
  });
  afterEach(() => { globalThis.fetch = realFetch; process.env = { ...saved }; });

  test('changesToUnifiedDiff builds git-style headers', () => {
    const out = changesToUnifiedDiff([
      { old_path: 'a.ts', new_path: 'a.ts', diff: '@@ -1 +1 @@\n-old\n+new\n' },
    ]);
    expect(out).toContain('diff --git a/a.ts b/a.ts');
    expect(out).toContain('+new');
  });

  test('fetchMRDiff fetches the /diffs array and applies the ignore filter', async () => {
    let requestedUrl = '';
    globalThis.fetch = (async (url: string) => {
      requestedUrl = url;
      return new Response(
        JSON.stringify([
          { old_path: 'src/x.ts', new_path: 'src/x.ts', diff: '@@ -1 +1 @@\n+x\n' },
          { old_path: 'dist/y.js', new_path: 'dist/y.js', diff: '@@ -1 +1 @@\n+y\n' },
        ]),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const diff = await fetchMRDiff(7, 1000, ['dist/']);
    expect(requestedUrl).toContain('/merge_requests/7/diffs');
    expect(diff).toContain('src/x.ts');
    expect(diff).not.toContain('dist/y.js');
  });

  test('fetchMRDiff pages through multiple /diffs pages', async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) => ({
      old_path: `f${i}.ts`,
      new_path: `f${i}.ts`,
      diff: `@@ -1 +1 @@\n+f${i}\n`,
    }));
    const fetchMock = mock(async (url: string) => {
      const body = url.includes('page=2')
        ? [{ old_path: 'last.ts', new_path: 'last.ts', diff: '@@ -1 +1 @@\n+last\n' }]
        : fullPage;
      return new Response(JSON.stringify(body), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const diff = await fetchMRDiff(7, 100_000);
    expect(diff).toContain('f0.ts');
    expect(diff).toContain('last.ts'); // came from page 2
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('fetchMRDiff truncates to maxDiffLines with a marker', async () => {
    const longDiff = Array.from({ length: 20 }, (_, i) => `+line${i}`).join('\n');
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([{ old_path: 'a.ts', new_path: 'a.ts', diff: longDiff }]),
        { status: 200 }
      )) as unknown as typeof fetch;

    const diff = await fetchMRDiff(7, 5);
    expect(diff.split('\n').length).toBe(6); // 5 kept lines + the truncation marker
    expect(diff).toContain('... (truncated at 5 lines,');
  });
});
