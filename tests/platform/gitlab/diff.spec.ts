import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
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

  test('fetchMRDiff fetches changes and applies ignore filter', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({
        changes: [
          { old_path: 'src/x.ts', new_path: 'src/x.ts', diff: '@@ -1 +1 @@\n+x\n' },
          { old_path: 'dist/y.js', new_path: 'dist/y.js', diff: '@@ -1 +1 @@\n+y\n' },
        ],
      }), { status: 200 })) as unknown as typeof fetch;

    const diff = await fetchMRDiff(7, 1000, ['dist/']);
    expect(diff).toContain('src/x.ts');
    expect(diff).not.toContain('dist/y.js');
  });

  test('fetchMRDiff truncates to maxDiffLines with a marker', async () => {
    const longDiff = Array.from({ length: 20 }, (_, i) => `+line${i}`).join('\n');
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ changes: [{ old_path: 'a.ts', new_path: 'a.ts', diff: longDiff }] }),
        { status: 200 }
      )) as unknown as typeof fetch;

    const diff = await fetchMRDiff(7, 5);
    expect(diff.split('\n').length).toBe(6); // 5 kept lines + the truncation marker
    expect(diff).toContain('... (truncated at 5 lines,');
  });
});
