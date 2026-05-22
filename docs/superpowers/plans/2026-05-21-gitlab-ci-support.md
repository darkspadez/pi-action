# GitLab CI/CD Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add first-class GitLab CI/CD support to pi-action so the Pi coding agent runs on free self-hosted GitLab with full feature parity to the existing GitHub Action — both non-interactively (pipeline jobs) and interactively (`/pi` comments) — selecting the platform automatically at runtime.

**Architecture:** The codebase already has two injectable seams: a `CoreAdapter` (CI runtime: inputs/outputs/logging, currently `@actions/core`) and a `PlatformProvider` (git-host operations, currently `src/platform/github/`). We (1) make both seams platform-neutral and auto-detected, (2) add a GitLab `PlatformProvider` that talks to the GitLab REST API via hand-rolled `fetch` using a Project/Personal Access Token, (3) ship a GitLab CI/CD component + prompt template for non-interactive runs, and (4) ship a small standalone Bun webhook bridge that converts `/pi` Note webhooks into pipeline-trigger calls for the interactive path. GitHub behavior is preserved unchanged throughout.

**Tech Stack:** TypeScript, Bun (runtime + test runner), `@earendil-works/pi-coding-agent` SDK, `typebox` for tool schemas, `@js-temporal/polyfill`. GitLab access uses the global `fetch` (no new dependency). GitHub access keeps `@actions/core` + `@actions/github` + Octokit.

---

## Platform Terminology Mapping

This table is the canonical reference for every GitLab method. The neutral `PlatformProvider` contract keeps GitHub-flavored names; the GitLab provider reinterprets them.

| Neutral / GitHub concept | GitLab concept | GitLab REST endpoint / CI var |
|---|---|---|
| `owner` / `repo` | namespace / project | `CI_PROJECT_NAMESPACE` / `CI_PROJECT_NAME`; API uses `CI_PROJECT_ID` |
| issue number (`issue_number`) | issue `iid` | `/projects/:id/issues/:iid` |
| PR / `pull_number` | merge request `iid` | `/projects/:id/merge_requests/:iid`; `CI_MERGE_REQUEST_IID` |
| comment / `add_issue_comment` | note | `POST /projects/:id/{issues,merge_requests}/:iid/notes` |
| inline review comment | diff note in a discussion | `POST /projects/:id/merge_requests/:iid/discussions` with `position` |
| reaction (`eyes`) | award emoji | `POST .../notes/:note_id/award_emoji` (`name=eyes`); `DELETE .../award_emoji/:id` |
| PR diff | MR changes | `GET /projects/:id/merge_requests/:iid/changes` |
| create PR | create MR | `POST /projects/:id/merge_requests` |
| update PR | update MR | `PUT /projects/:id/merge_requests/:iid` |
| default branch | default branch | `CI_DEFAULT_BRANCH` or `GET /projects/:id`.`default_branch` |
| server URL | instance URL | `CI_SERVER_URL` |
| action run URL | job URL | `CI_JOB_URL` |
| `side: LEFT/RIGHT` | `old_path`+`old_line` / `new_path`+`new_line` | position object on diff note |
| author permission | member access level | `GET /projects/:id/members/all/:user_id` (`access_level >= 30`) |

**Auth:** All GitLab API calls send header `PRIVATE-TOKEN: <token>` where the token is a Project or Personal Access Token with `api` scope. `CI_JOB_TOKEN` is **insufficient** for notes/discussions on free self-hosted and must NOT be used for write operations.

---

## File Structure

**New files (source):**
- `src/platform/detect.ts` — `detectPlatform(): 'github' | 'gitlab'` from CI env vars.
- `src/adapters/gitlab-core-adapter.ts` — `GitLabCoreAdapter` (env inputs, dotenv outputs, stdout logging).
- `src/adapters/core-adapter-factory.ts` — `createCoreAdapter(platform)`.
- `src/platform/gitlab/index.ts` — barrel + module CoreAdapter context (mirrors github/index.ts).
- `src/platform/gitlab/constants.ts` — limits, trigger, branch prefix.
- `src/platform/gitlab/context.ts` — build `PlatformContext` + template context from CI vars/webhook payload.
- `src/platform/gitlab/api.ts` — hand-rolled `fetch` REST client.
- `src/platform/gitlab/comments.ts` — note creation, header/footer formatting, award emoji.
- `src/platform/gitlab/thread.ts` — issue/MR thread fetch.
- `src/platform/gitlab/diff.ts` — MR changes → unified diff.
- `src/platform/gitlab/merge-request.ts` — create/update MR (git CLI + API).
- `src/platform/gitlab/provider.ts` — the GitLab `PlatformProvider`.
- `templates/pi.gitlab-ci.yml` — GitLab CI/CD component (non-interactive + interactive job).
- `.gitlab/prompts/pi-assistant.md` — GitLab prompt template (parity with `.github/prompts/pi-assistant.md`).
- `bridge/server.ts` — standalone Bun webhook receiver.
- `bridge/Dockerfile` — container image for the bridge.
- `bridge/README.md` — deploy + configuration docs.

**Modified files (source):**
- `src/platform/types.ts` — add `ReactionHandle`, `postInitialComment`, `getTemplateContext`; replace `CreateReactionType` in the contract.
- `src/platform/index.ts` — `createPlatformProvider(platform, core)` dispatch.
- `src/platform/github/provider.ts` — accept `core`, call `setCoreAdapter`, add `postInitialComment`/`getTemplateContext`, adapt reactions to `ReactionHandle`.
- `src/adapters/git-adapter.ts` — replace `RealGitAdapter` with provider-delegating `ProviderGitAdapter`.
- `src/types.ts` — `GitAdapter` uses `ReactionHandle`.
- `src/orchestrator.ts` — decouple from `@actions/github`; use provider context + `getTemplateContext`.
- `src/run.ts` — detect platform, build neutral adapters.
- `README.md` — GitLab usage section.

**Modified files (tests):** `tests/orchestrator.spec.ts`, `tests/adapters/git-adapter.spec.ts`, `tests/platform/github/provider.spec.ts`.

**New files (tests):** `tests/platform/gitlab/*.spec.ts`, `tests/adapters/gitlab-core-adapter.spec.ts`, `tests/platform/detect.spec.ts`, `tests/bridge/server.spec.ts`.

---

# Phase 0 — Platform-neutral foundation

Goal of this phase: GitHub keeps working identically, but the runtime seams (`CoreAdapter`, `PlatformProvider`) become platform-neutral and auto-detected, so Phase 1 only has to add one new provider. Every task ends green.

### Task 0.1: Add platform detection

**Files:**
- Create: `src/platform/detect.ts`
- Test: `tests/platform/detect.spec.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/detect.spec.ts
import { describe, expect, test, afterEach } from 'bun:test';
import { detectPlatform } from '../../src/platform/detect';

describe('detectPlatform', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  test('returns gitlab when GITLAB_CI is true', () => {
    process.env.GITLAB_CI = 'true';
    delete process.env.GITHUB_ACTIONS;
    expect(detectPlatform()).toBe('gitlab');
  });

  test('returns github when GITHUB_ACTIONS is true', () => {
    process.env.GITHUB_ACTIONS = 'true';
    delete process.env.GITLAB_CI;
    expect(detectPlatform()).toBe('github');
  });

  test('defaults to github when neither is set', () => {
    delete process.env.GITLAB_CI;
    delete process.env.GITHUB_ACTIONS;
    expect(detectPlatform()).toBe('github');
  });

  test('honors explicit PI_PLATFORM override', () => {
    process.env.PI_PLATFORM = 'gitlab';
    delete process.env.GITLAB_CI;
    expect(detectPlatform()).toBe('gitlab');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/detect.spec.ts`
Expected: FAIL — `Cannot find module '../../src/platform/detect'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/platform/detect.ts
/**
 * @file Runtime CI platform detection.
 */

export type Platform = 'github' | 'gitlab';

/**
 * Detect which CI platform the action is running on.
 *
 * Precedence: explicit `PI_PLATFORM` override > `GITLAB_CI` > `GITHUB_ACTIONS`.
 * Defaults to `github` to preserve existing behavior.
 */
export function detectPlatform(): Platform {
  const override = process.env.PI_PLATFORM?.toLowerCase();
  if (override === 'gitlab' || override === 'github') {
    return override;
  }
  if (process.env.GITLAB_CI === 'true') {
    return 'gitlab';
  }
  return 'github';
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/platform/detect.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/platform/detect.ts tests/platform/detect.spec.ts
git commit -m "feat(platform): add runtime CI platform detection"
```

---

### Task 0.2: Add `ReactionHandle` and extend the `PlatformProvider` contract

**Files:**
- Modify: `src/platform/types.ts`
- Modify: `src/platform/index.ts`
- Modify: `src/types.ts`

This task only changes types; it compiles but downstream implementations are updated in later tasks within this same phase, so run the full type-check at the end of the phase rather than mid-task. Commit at the end.

- [ ] **Step 1: Add `ReactionHandle` and new methods to `src/platform/types.ts`**

Replace the `CreateReactionType` import-and-reexport usage in the provider contract with a neutral handle. In `src/platform/types.ts`:

Add near the top (after the existing imports):

```typescript
/**
 * Opaque, platform-neutral handle to a reaction/award-emoji that was added,
 * carrying only what is needed to remove it later.
 */
export interface ReactionHandle {
  id: number;
}
```

Change the two reaction methods on `PlatformProvider` from `CreateReactionType` to `ReactionHandle`:

```typescript
  addReaction(): Promise<ReactionHandle | undefined>;

  deleteReaction(reaction: ReactionHandle | undefined): Promise<void>;
```

Add two new methods to the `PlatformProvider` interface (place after `getStartTime`):

```typescript
  /**
   * Post the initial header/progress comment before the agent runs.
   */
  postInitialComment(): Promise<void>;

  /**
   * Return the platform's native event context object for prompt-file
   * templating (`{{context.*}}` placeholders). GitHub returns the
   * `@actions/github` context; GitLab returns its CI/webhook context.
   */
  getTemplateContext(): Record<string, unknown>;
```

- [ ] **Step 2: Re-export `ReactionHandle` from `src/platform/index.ts`**

Add `ReactionHandle` to the `export { ... } from './types'` block:

```typescript
  type PlatformContext,
  type PlatformProvider,
  type ReactionHandle,
  type IssueOrPRThread,
```

- [ ] **Step 3: Update `src/types.ts` `GitAdapter` to use `ReactionHandle`**

Change the import on line 9:

```typescript
import type { ReactionHandle, PlatformProvider } from './platform';
```

Change the `GitAdapter` methods:

```typescript
  /** Add an "eyes" reaction to the triggering comment. */
  addReaction(): Promise<ReactionHandle | undefined>;
  /** Remove a previously added reaction. */
  deleteReaction(reaction: ReactionHandle | undefined): Promise<void>;
```

(There is no test or commit in this task on its own; it is finalized by Task 0.6's type-check + commit.)

---

### Task 0.3: Make the GitHub provider accept a `CoreAdapter` and satisfy the extended contract

**Files:**
- Modify: `src/platform/github/provider.ts`
- Modify: `tests/platform/github/provider.spec.ts`

- [ ] **Step 1: Update `createPlatformProvider` in `src/platform/github/provider.ts`**

Add imports at the top of the file:

```typescript
import { context } from '@actions/github';
import { setCoreAdapter, postInitialComment } from './index';
import type { CoreAdapter } from '../../types';
import type { ReactionHandle } from '../types';
```

(Note: `createFinalComment`, `getPrompt`, etc. are already imported; only add the new symbols. `postInitialComment` is exported from `./comments` via `./index`.)

Change the function signature and body:

```typescript
export function createPlatformProvider(core: CoreAdapter): PlatformProvider {
  setCoreAdapter(core);
  return {
    getContext(): PlatformContext {
      return {
        repo: context.repo,
        issue: context.issue,
        eventName: context.eventName,
        payload: context.payload,
        serverUrl: context.serverUrl || 'https://github.com',
        runId: context.runId,
        workspace: process.env.GITHUB_WORKSPACE ?? process.cwd(),
      };
    },

    getTemplateContext(): Record<string, unknown> {
      return context as unknown as Record<string, unknown>;
    },

    async addReaction(): Promise<ReactionHandle | undefined> {
      const r = await addReaction();
      return r ? { id: r.data.id } : undefined;
    },

    async deleteReaction(reaction: ReactionHandle | undefined): Promise<void> {
      if (!reaction) return;
      // Reconstruct the octokit-shaped argument the github module expects.
      await deleteReaction({ data: { id: reaction.id } } as unknown as CreateReactionType);
    },

    async postInitialComment(): Promise<void> {
      await postInitialComment();
    },

    async createFinalComment(body: string, metadata: CommentMetadata): Promise<void> {
      await createFinalComment(body, metadata);
    },
```

Keep the rest of the methods (`getPrompt`, `getStartTime`, `createPullRequest`, …) exactly as they are. The existing `CreateReactionType` import in this file stays (it's now used only for the cast).

- [ ] **Step 2: Update the GitHub provider test to pass a core adapter**

In `tests/platform/github/provider.spec.ts`, replace the two `createPlatformProvider()` call sites and add a mock core. After the existing `mock.module('@actions/github', ...)` block, add:

```typescript
import type { CoreAdapter } from '../../../src/types';

const testCore: CoreAdapter = {
  getInput: () => '',
  setFailed: () => {},
  setOutput: () => {},
  notice: () => {},
  debug: () => {},
  info: () => {},
  warning: () => {},
};
```

Change every `createPlatformProvider()` to `createPlatformProvider(testCore)`, and add `postInitialComment` and `getTemplateContext` to the `requiredMethods` array:

```typescript
    const requiredMethods: (keyof PlatformProvider)[] = [
      'addReaction',
      'deleteReaction',
      'createFinalComment',
      'postInitialComment',
      'getTemplateContext',
      'getPrompt',
      'getStartTime',
      'createPullRequest',
      'updatePullRequest',
      'getIssueOrPRThread',
      'getContext',
    ];
```

- [ ] **Step 3: Run the test**

Run: `bun test tests/platform/github/provider.spec.ts`
Expected: PASS (3 tests). If type errors surface from `src/types.ts`, they are resolved by later tasks in this phase — only the runtime test matters here.

- [ ] **Step 4: Commit**

```bash
git add src/platform/github/provider.ts tests/platform/github/provider.spec.ts
git commit -m "refactor(github): provider takes CoreAdapter, adds postInitialComment/getTemplateContext"
```

---

### Task 0.4: Replace `RealGitAdapter` with a provider-delegating `ProviderGitAdapter`

**Files:**
- Modify: `src/adapters/git-adapter.ts`
- Modify: `tests/adapters/git-adapter.spec.ts`

- [ ] **Step 1: Rewrite `tests/adapters/git-adapter.spec.ts` to test delegation**

```typescript
/**
 * Tests for ProviderGitAdapter — verifies it delegates each lifecycle
 * method to the injected PlatformProvider.
 */
import { describe, expect, test, mock } from 'bun:test';
import { ProviderGitAdapter } from '../../src/adapters/git-adapter';
import type { PlatformProvider, ReactionHandle } from '../../src/platform';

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
    createPullRequest: mock(async () => ({ content: [], details: {} as any })),
    updatePullRequest: mock(async () => ({ content: [], details: {} as any })),
    getIssueOrPRThread: mock(async () => undefined),
    getPRDiff: mock(async () => ''),
    addIssueComment: mock(async () => ({}) as any),
    updateComment: mock(async () => ({}) as any),
    createInlineComment: mock(async () => ({}) as any),
    listComments: mock(async () => ({}) as any),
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

  test('getStartTime delegates to provider', () => {
    const provider = createMockProvider();
    const adapter = new ProviderGitAdapter(provider);
    expect(adapter.getStartTime()).toBeUndefined();
    expect(provider.getStartTime).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/adapters/git-adapter.spec.ts`
Expected: FAIL — `ProviderGitAdapter` is not exported.

- [ ] **Step 3: Rewrite `src/adapters/git-adapter.ts`**

```typescript
/**
 * @file Provider-delegating GitAdapter.
 *
 * Adapts a platform-neutral PlatformProvider to the GitAdapter interface used
 * by the orchestrator for the comment/reaction lifecycle.
 */

import type { Temporal } from '@js-temporal/polyfill';
import type { GitAdapter, CommentMetadata } from '../types';
import type { PlatformProvider, ReactionHandle } from '../platform';

export class ProviderGitAdapter implements GitAdapter {
  constructor(private readonly provider: PlatformProvider) {}

  addReaction(): Promise<ReactionHandle | undefined> {
    return this.provider.addReaction();
  }

  deleteReaction(reaction: ReactionHandle | undefined): Promise<void> {
    return this.provider.deleteReaction(reaction);
  }

  postInitialComment(): Promise<void> {
    return this.provider.postInitialComment();
  }

  createFinalComment(body: string, metadata: CommentMetadata): Promise<void> {
    return this.provider.createFinalComment(body, metadata);
  }

  getPrompt(inputPrompt?: string): Promise<string | undefined> {
    return this.provider.getPrompt(inputPrompt);
  }

  getStartTime(): Temporal.Instant | undefined {
    return this.provider.getStartTime();
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/adapters/git-adapter.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/adapters/git-adapter.ts tests/adapters/git-adapter.spec.ts
git commit -m "refactor(adapters): replace RealGitAdapter with provider-delegating ProviderGitAdapter"
```

---

### Task 0.5: Add the core-adapter factory and dispatch in `platform/index.ts`

**Files:**
- Create: `src/adapters/core-adapter-factory.ts`
- Modify: `src/platform/index.ts`

The GitLab core adapter does not exist yet (Task 1.1), so the factory references it lazily through a function it imports; to keep this task self-contained and green, the GitLab branch throws a clear "not yet implemented" until Task 1.1 lands. We wire the real branch in Task 1.1.

- [ ] **Step 1: Create the factory**

```typescript
// src/adapters/core-adapter-factory.ts
/**
 * @file Factory that builds the CoreAdapter for the detected platform.
 */

import { RealCoreAdapter } from './core-adapter';
import type { CoreAdapter } from '../types';
import type { Platform } from '../platform/detect';

export function createCoreAdapter(platform: Platform): CoreAdapter {
  if (platform === 'gitlab') {
    // Wired up in Task 1.1.
    throw new Error('GitLab core adapter not yet implemented');
  }
  return new RealCoreAdapter();
}
```

- [ ] **Step 2: Add the provider dispatch to `src/platform/index.ts`**

Replace the final export line `export { createPlatformProvider } from './github/index';` with a dispatch function:

```typescript
import { createPlatformProvider as createGithubProvider } from './github/provider';
import type { Platform } from './detect';
import type { CoreAdapter } from '../types';

/**
 * Create the platform provider for the detected platform.
 */
export function createPlatformProvider(platform: Platform, core: CoreAdapter): PlatformProvider {
  if (platform === 'gitlab') {
    // Wired up in Task 1.9.
    throw new Error('GitLab platform provider not yet implemented');
  }
  return createGithubProvider(core);
}
```

(Add the `PlatformProvider` type to the existing type imports if not already in scope; it is re-exported from `./types` in the same file.)

- [ ] **Step 3: Commit (no dedicated test; covered by Task 0.6 + run.ts)**

```bash
git add src/adapters/core-adapter-factory.ts src/platform/index.ts
git commit -m "feat(platform): add platform-dispatched core adapter and provider factories"
```

---

### Task 0.6: Decouple the orchestrator from `@actions/github` and rewire `run.ts`

**Files:**
- Modify: `src/orchestrator.ts`
- Modify: `src/run.ts`
- Modify: `tests/orchestrator.spec.ts`

- [ ] **Step 1: Update the orchestrator test mock to include the new provider methods**

In `tests/orchestrator.spec.ts`, change the reaction mock (line ~55) and add the two new provider methods to `mockProvider`:

```typescript
  const addReactionMock = mock(async () => ({ id: 123 }));
```

Add to the `mockProvider` object (after `getStartTime`):

```typescript
    postInitialComment: mock(async () => {}),
    getTemplateContext: mock(() => ({ payload: {} })),
```

Change the import on line 23:

```typescript
import type { ReactionHandle, PlatformProvider } from '../src/platform';
```

(The orchestrator constructor signature is unchanged, so `createOrchestrator` stays the same.)

- [ ] **Step 2: Decouple `src/orchestrator.ts`**

Remove the `@actions/github` import (line 14: `import * as github from '@actions/github';`).

In `readAndRenderPromptFile`, change the workspace resolution and namespace:

```typescript
  private readAndRenderPromptFile(filePath: string): string {
    const workspace = this.platformProvider.getContext().workspace;
    const workspacePath = path.isAbsolute(filePath)
      ? filePath
      : path.join(workspace, filePath);

    this.core.debug(`[prompt_file] reading template from ${workspacePath}`);

    let template: string;
    try {
      template = fs.readFileSync(workspacePath, 'utf8');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`Failed to read prompt_file '${filePath}': ${msg}`);
    }

    const namespace: Record<string, unknown> = {
      context: this.platformProvider.getTemplateContext(),
      env: process.env,
    };
    // ... rest unchanged (the .replace(...) block stays as-is)
```

In `exportSessionHtml`, replace the GitHub-specific run-id dir name:

```typescript
    const runId = this.platformProvider.getContext().runId;
    const outputDir = path.join(
      process.env.RUNNER_TEMP ?? os.tmpdir(),
      `pi-session-html-${runId ?? 'local'}`
    );
```

Change the `CreateReactionType` import (line 25) to `ReactionHandle`:

```typescript
import type { ReactionHandle, PlatformProvider } from './platform';
```

and update the local `let reaction: CreateReactionType | undefined;` declaration in `execute()` to `let reaction: ReactionHandle | undefined;`, plus the `finalize(...)` parameter type from `CreateReactionType | undefined` to `ReactionHandle | undefined`.

- [ ] **Step 3: Rewire `src/run.ts`**

```typescript
/**
 * @file CI entry point — detects the platform and wires neutral adapters.
 */

import { ActionOrchestrator } from './orchestrator';
import { detectPlatform } from './platform/detect';
import { createCoreAdapter } from './adapters/core-adapter-factory';
import { createPlatformProvider } from './platform';
import { ProviderGitAdapter } from './adapters/git-adapter';
import { createRealPiAgent } from './adapters/pi-agent-adapter';

export async function run() {
  const platform = detectPlatform();
  const core = createCoreAdapter(platform);
  const platformProvider = createPlatformProvider(platform, core);
  const gitAdapter = new ProviderGitAdapter(platformProvider);

  const orchestrator = new ActionOrchestrator(
    core,
    gitAdapter,
    createRealPiAgent,
    platformProvider
  );

  await orchestrator.execute();
}

run().catch(error => {
  console.error('Unhandled error in run():', error);
  const msg = error instanceof Error ? error.message : String(error);
  // core may not be constructable on some platforms; print and exit non-zero.
  console.error(`Unhandled error: ${msg}`);
  process.exitCode = 1;
});
```

- [ ] **Step 4: Run the full suite + type-check**

Run: `bun test && bun run type-check`
Expected: PASS. All existing GitHub tests green; `tsc --noEmit` clean. Fix any remaining `CreateReactionType` references the compiler flags (only `src/types.ts`, `src/orchestrator.ts`, and the github provider cast should reference it).

- [ ] **Step 5: Commit**

```bash
git add src/orchestrator.ts src/run.ts tests/orchestrator.spec.ts
git commit -m "refactor: decouple orchestrator/run from @actions/github via PlatformProvider"
```

---

# Phase 1 — GitLab platform provider (non-interactive)

Goal: a complete GitLab `PlatformProvider` with full feature parity, runnable inside a GitLab pipeline job. Auto-detection from Phase 0 selects it. Each task is independently tested with mocked `fetch`.

### Task 1.1: GitLab core adapter (inputs / outputs / logging)

**Files:**
- Create: `src/adapters/gitlab-core-adapter.ts`
- Modify: `src/adapters/core-adapter-factory.ts`
- Test: `tests/adapters/gitlab-core-adapter.spec.ts`

GitLab has no `@actions/core`. Inputs come from `INPUT_*` env vars (the CI template sets them, mirroring GitHub's `getInput` transform). Outputs are written to a dotenv file (`$PI_OUTPUT_FILE`, default `pi.env`) that the job exposes via `artifacts:reports:dotenv`. Logging is plain stdout/stderr.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/adapters/gitlab-core-adapter.spec.ts
import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitLabCoreAdapter } from '../../src/adapters/gitlab-core-adapter';

describe('GitLabCoreAdapter', () => {
  const saved = { ...process.env };
  let outFile: string;

  beforeEach(() => {
    outFile = path.join(os.tmpdir(), `pi-out-${Date.now()}-${Math.random()}.env`);
    process.env.PI_OUTPUT_FILE = outFile;
  });

  afterEach(() => {
    process.env = { ...saved };
    if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
  });

  test('getInput reads INPUT_<UPPER_SNAKE> env var', () => {
    process.env.INPUT_PROVIDER = 'anthropic';
    const core = new GitLabCoreAdapter();
    expect(core.getInput('provider')).toBe('anthropic');
  });

  test('getInput trims whitespace and returns empty string when unset', () => {
    process.env.INPUT_MODEL = '  gpt-5.4  ';
    const core = new GitLabCoreAdapter();
    expect(core.getInput('model')).toBe('gpt-5.4');
    expect(core.getInput('missing')).toBe('');
  });

  test('setOutput appends KEY=value lines to the dotenv file', () => {
    const core = new GitLabCoreAdapter();
    core.setOutput('success', true);
    core.setOutput('cost', 0.12);
    const contents = fs.readFileSync(outFile, 'utf8');
    expect(contents).toContain('SUCCESS=true');
    expect(contents).toContain('COST=0.12');
  });

  test('setOutput escapes newlines so multi-line values stay single-line', () => {
    const core = new GitLabCoreAdapter();
    core.setOutput('response', 'line1\nline2');
    const contents = fs.readFileSync(outFile, 'utf8');
    const lines = contents.trim().split('\n');
    expect(lines.length).toBe(1);
    expect(lines[0]).toBe('RESPONSE=line1\\nline2');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/adapters/gitlab-core-adapter.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the adapter**

```typescript
// src/adapters/gitlab-core-adapter.ts
/**
 * @file CoreAdapter implementation for GitLab CI.
 *
 * Inputs: read from `INPUT_<UPPER_SNAKE>` env vars (set by the CI template),
 * matching @actions/core's getInput naming so config code is identical.
 * Outputs: appended as `KEY=value` lines to a dotenv file ($PI_OUTPUT_FILE,
 * default `pi.env`) that the job exposes via artifacts:reports:dotenv.
 * Logging: plain stdout/stderr; debug gated on CI_DEBUG_TRACE/PI_DEBUG.
 */

import * as fs from 'node:fs';
import type { CoreAdapter } from '../types';

function inputEnvName(name: string): string {
  return `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
}

export class GitLabCoreAdapter implements CoreAdapter {
  private readonly outputFile: string;

  constructor() {
    this.outputFile = process.env.PI_OUTPUT_FILE ?? 'pi.env';
  }

  getInput(name: string): string {
    return (process.env[inputEnvName(name)] ?? '').trim();
  }

  setOutput(name: string, value: string | number | boolean): void {
    const key = name.replace(/ /g, '_').toUpperCase();
    // dotenv reports must be single-line KEY=value; escape newlines.
    const safe = String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
    fs.appendFileSync(this.outputFile, `${key}=${safe}\n`);
  }

  setFailed(error: Error): void {
    process.stderr.write(`ERROR: ${error.message}\n`);
    process.exitCode = 1;
  }

  notice(message: string): void {
    process.stdout.write(`NOTICE: ${message}\n`);
  }

  warning(message: string): void {
    process.stdout.write(`WARNING: ${message}\n`);
  }

  info(message: string): void {
    process.stdout.write(`${message}\n`);
  }

  debug(message: string): void {
    if (process.env.PI_DEBUG === 'true' || process.env.CI_DEBUG_TRACE === 'true') {
      process.stdout.write(`DEBUG: ${message}\n`);
    }
  }
}
```

- [ ] **Step 4: Wire the factory's GitLab branch**

In `src/adapters/core-adapter-factory.ts`, replace the `throw` with the real adapter:

```typescript
import { RealCoreAdapter } from './core-adapter';
import { GitLabCoreAdapter } from './gitlab-core-adapter';
import type { CoreAdapter } from '../types';
import type { Platform } from '../platform/detect';

export function createCoreAdapter(platform: Platform): CoreAdapter {
  if (platform === 'gitlab') {
    return new GitLabCoreAdapter();
  }
  return new RealCoreAdapter();
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `bun test tests/adapters/gitlab-core-adapter.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add src/adapters/gitlab-core-adapter.ts src/adapters/core-adapter-factory.ts tests/adapters/gitlab-core-adapter.spec.ts
git commit -m "feat(gitlab): add GitLab core adapter (env inputs, dotenv outputs)"
```

---

### Task 1.2: GitLab module context + constants

**Files:**
- Create: `src/platform/gitlab/index.ts`
- Create: `src/platform/gitlab/constants.ts`
- Test: `tests/platform/gitlab/module-context.spec.ts`

This mirrors `src/platform/github/index.ts`'s `setCoreAdapter`/`getCoreAdapter` singleton so the GitLab modules and Pi tools can log without threading the adapter through every call.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/module-context.spec.ts
import { describe, expect, test, beforeEach } from 'bun:test';
import {
  setCoreAdapter,
  getCoreAdapter,
  resetModuleContext,
  isModuleContextInitialized,
} from '../../../src/platform/gitlab/index';
import type { CoreAdapter } from '../../../src/types';

function mockCore(): CoreAdapter {
  return {
    getInput: () => '',
    setFailed: () => {},
    setOutput: () => {},
    notice: () => {},
    debug: () => {},
    info: () => {},
    warning: () => {},
  };
}

describe('gitlab module context', () => {
  beforeEach(() => resetModuleContext());

  test('isModuleContextInitialized false before set', () => {
    expect(isModuleContextInitialized()).toBe(false);
  });

  test('setCoreAdapter then getCoreAdapter returns it', () => {
    const c = mockCore();
    setCoreAdapter(c);
    expect(getCoreAdapter()).toBe(c);
    expect(isModuleContextInitialized()).toBe(true);
  });

  test('getCoreAdapter throws when uninitialized', () => {
    expect(() => getCoreAdapter()).toThrow(/not initialized/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/module-context.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement constants**

```typescript
// src/platform/gitlab/constants.ts
/** @file Shared constants for the GitLab platform module. */

export const AWARD_EMOJI_EYES = 'eyes' as const;
export const MAX_TITLE_LENGTH = 255;
export const BRANCH_PREFIX = 'pi/issue' as const;
export const DEFAULT_TRIGGER = '/pi';
export const MAX_COMMENTS = 100;
export const MAX_REVIEW_COMMENTS = 50;
export const MAX_DIFF_LINES = 1000;
/** GitLab member access level threshold for "can write" (Developer). */
export const MIN_WRITE_ACCESS_LEVEL = 30;
```

- [ ] **Step 4: Implement the module context (`src/platform/gitlab/index.ts`)**

```typescript
// src/platform/gitlab/index.ts
/**
 * @file GitLab module barrel + CoreAdapter context manager.
 *
 * Mirrors src/platform/github/index.ts so GitLab modules and Pi tools can
 * log without threading the adapter through every call.
 */

import type { CoreAdapter } from '../../types';

class GitLabModuleContext {
  private _core: CoreAdapter | undefined;

  setCoreAdapter(core: CoreAdapter): void {
    if (core === undefined) {
      throw new Error('CoreAdapter must be a valid instance, not undefined');
    }
    this._core = core;
  }

  getCoreAdapter(): CoreAdapter {
    if (!this._core) {
      throw new Error(
        'GitLab module context not initialized. Call setCoreAdapter() before using gitlab functions.'
      );
    }
    return this._core;
  }

  isInitialized(): boolean {
    return this._core !== undefined;
  }

  reset(core?: CoreAdapter): void {
    this._core = core;
  }
}

const moduleContext = new GitLabModuleContext();

export function setCoreAdapter(core: CoreAdapter): void {
  moduleContext.setCoreAdapter(core);
}
export function getCoreAdapter(): CoreAdapter {
  return moduleContext.getCoreAdapter();
}
export function resetModuleContext(core?: CoreAdapter): void {
  moduleContext.reset(core);
}
export function isModuleContextInitialized(): boolean {
  return moduleContext.isInitialized();
}

export { createPlatformProvider } from './provider';
```

> The final re-export of `./provider` will not resolve until Task 1.9 creates it. To keep this task green, temporarily comment out that last line and add it in Task 1.9. (Note this in the commit message.)

- [ ] **Step 5: Run test to verify it passes**

Run: `bun test tests/platform/gitlab/module-context.spec.ts`
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add src/platform/gitlab/index.ts src/platform/gitlab/constants.ts tests/platform/gitlab/module-context.spec.ts
git commit -m "feat(gitlab): add module context manager and constants"
```

---

### Task 1.3: GitLab REST API client (hand-rolled fetch)

**Files:**
- Create: `src/platform/gitlab/api.ts`
- Test: `tests/platform/gitlab/api.spec.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/api.spec.ts
import { describe, expect, test, beforeEach, afterEach, mock } from 'bun:test';
import { resetModuleContext, setCoreAdapter } from '../../../src/platform/gitlab/index';
import { gitlabRequest, projectId, apiBase } from '../../../src/platform/gitlab/api';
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

  test('gitlabRequest throws with status and body on error', async () => {
    globalThis.fetch = (async () =>
      new Response('forbidden', { status: 403 })) as unknown as typeof fetch;
    await expect(gitlabRequest('GET', '/projects/42')).rejects.toThrow(/403/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/api.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the client**

```typescript
// src/platform/gitlab/api.ts
/**
 * @file Hand-rolled GitLab REST API client (no SDK dependency).
 *
 * Uses the global fetch. Auth via PRIVATE-TOKEN (Project/Personal Access
 * Token with `api` scope). Base URL derives from CI_SERVER_URL.
 */

import { getCoreAdapter } from './index';

export function apiBase(): string {
  const server = process.env.CI_SERVER_URL ?? 'https://gitlab.com';
  return `${server.replace(/\/$/, '')}/api/v4`;
}

export function projectId(): string {
  const id = process.env.CI_PROJECT_ID;
  if (!id) {
    throw new Error('CI_PROJECT_ID is not set — cannot address the GitLab project');
  }
  return id;
}

function token(): string {
  const t = getCoreAdapter().getInput('gitlab_token');
  if (!t) {
    throw new Error(
      'Missing `gitlab_token` (INPUT_GITLAB_TOKEN). Provide a Project or Personal Access ' +
        'Token with `api` scope; CI_JOB_TOKEN cannot write notes/discussions.'
    );
  }
  return t;
}

export interface GitLabRequestOptions {
  /** Query string parameters. */
  query?: Record<string, string | number | boolean | undefined>;
  /** JSON request body. */
  body?: unknown;
  /** When true, return the raw text body instead of parsing JSON. */
  raw?: boolean;
}

function buildUrl(path: string, query?: GitLabRequestOptions['query']): string {
  const url = new URL(`${apiBase()}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

/**
 * Perform a GitLab API request. Throws on non-2xx with status + body text.
 *
 * @returns Parsed JSON (or raw text when `opts.raw`), plus response headers
 *          are available via the {@link gitlabRequestWithHeaders} variant.
 */
export async function gitlabRequest<T = unknown>(
  method: string,
  path: string,
  opts: GitLabRequestOptions = {}
): Promise<T> {
  const { response, data } = await gitlabRequestWithHeaders<T>(method, path, opts);
  void response;
  return data;
}

/**
 * Like {@link gitlabRequest} but also returns the Response (for pagination
 * headers like x-total).
 */
export async function gitlabRequestWithHeaders<T = unknown>(
  method: string,
  path: string,
  opts: GitLabRequestOptions = {}
): Promise<{ data: T; response: Response }> {
  const headers: Record<string, string> = { 'PRIVATE-TOKEN': token() };
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const url = buildUrl(path, opts.query);
  getCoreAdapter().debug(`[gitlab-api] ${method} ${url}`);

  const response = await fetch(url, { method, headers, body });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`GitLab API ${method} ${path} failed: ${response.status} ${text}`);
  }

  const data = (opts.raw ? await response.text() : await response.json()) as T;
  return { data, response };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/platform/gitlab/api.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/platform/gitlab/api.ts tests/platform/gitlab/api.spec.ts
git commit -m "feat(gitlab): add hand-rolled REST API client"
```

---

### Task 1.4: GitLab context extraction

**Files:**
- Create: `src/platform/gitlab/context.ts`
- Test: `tests/platform/gitlab/context.spec.ts`

The context comes from CI vars for non-interactive runs and from a webhook payload (passed by the Phase 3 bridge as the `PI_GITLAB_EVENT` env var, a JSON string) for interactive runs.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/context.spec.ts
import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  buildContext,
  getNoteableIid,
  isMergeRequestContext,
  parseEvent,
} from '../../../src/platform/gitlab/context';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: () => '',
  setFailed: () => {},
  setOutput: () => {},
  notice: () => {},
  debug: () => {},
  info: () => {},
  warning: () => {},
};

describe('gitlab context', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    resetModuleContext(core);
    process.env = { ...saved };
    process.env.CI_PROJECT_NAMESPACE = 'group';
    process.env.CI_PROJECT_NAME = 'app';
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PIPELINE_ID = '777';
    process.env.CI_PROJECT_DIR = '/builds/group/app';
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  test('buildContext from MR pipeline vars', () => {
    process.env.CI_MERGE_REQUEST_IID = '12';
    const ctx = buildContext();
    expect(ctx.repo).toEqual({ owner: 'group', repo: 'app' });
    expect(ctx.issue.number).toBe(12);
    expect(ctx.eventName).toBe('merge_request');
    expect(ctx.serverUrl).toBe('https://gitlab.example.com');
    expect(ctx.runId).toBe(777);
    expect(ctx.workspace).toBe('/builds/group/app');
  });

  test('parseEvent reads PI_GITLAB_EVENT note payload', () => {
    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { note: '/pi please fix', noteable_type: 'MergeRequest', id: 5 },
      merge_request: { iid: 34 },
      user: { username: 'alice' },
    });
    const ev = parseEvent();
    expect(ev?.object_kind).toBe('note');
    expect(getNoteableIid(ev!)).toBe(34);
    expect(isMergeRequestContext(ev!)).toBe(true);
  });

  test('buildContext prefers webhook MR iid over CI var', () => {
    process.env.CI_MERGE_REQUEST_IID = '12';
    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { note: '/pi', noteable_type: 'MergeRequest' },
      merge_request: { iid: 99 },
    });
    expect(buildContext().issue.number).toBe(99);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/context.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement context**

```typescript
// src/platform/gitlab/context.ts
/**
 * @file GitLab context extraction from CI variables and webhook payloads.
 */

import { Temporal } from '@js-temporal/polyfill';
import { DEFAULT_TRIGGER } from './constants';
import { getCoreAdapter } from './index';
import type { PlatformContext } from '../types';

/** Minimal shape of a GitLab Note webhook event. */
export interface GitLabNoteEvent {
  object_kind: string;
  object_attributes?: {
    id?: number;
    note?: string;
    noteable_type?: 'Issue' | 'MergeRequest' | string;
    created_at?: string;
  };
  issue?: { iid?: number; title?: string; description?: string };
  merge_request?: { iid?: number; title?: string; description?: string };
  user?: { username?: string; id?: number };
  project?: { id?: number; path_with_namespace?: string };
}

/** Parse the webhook payload passed by the bridge via PI_GITLAB_EVENT. */
export function parseEvent(): GitLabNoteEvent | undefined {
  const raw = process.env.PI_GITLAB_EVENT;
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as GitLabNoteEvent;
  } catch {
    getCoreAdapter().warning('[gitlab-context] PI_GITLAB_EVENT is not valid JSON — ignoring');
    return undefined;
  }
}

export function isMergeRequestContext(ev: GitLabNoteEvent): boolean {
  return ev.object_attributes?.noteable_type === 'MergeRequest' || ev.merge_request !== undefined;
}

/** Return the iid of the issue or MR the note is attached to. */
export function getNoteableIid(ev: GitLabNoteEvent): number | undefined {
  return isMergeRequestContext(ev) ? ev.merge_request?.iid : ev.issue?.iid;
}

function num(envName: string): number | undefined {
  const v = process.env[envName];
  return v ? parseInt(v, 10) : undefined;
}

/**
 * Build the platform-neutral context from CI vars, overlaid with webhook data.
 */
export function buildContext(): PlatformContext {
  const ev = parseEvent();

  const mrIid = num('CI_MERGE_REQUEST_IID');
  const webhookIid = ev ? getNoteableIid(ev) : undefined;
  const issueNumber = webhookIid ?? mrIid ?? 0;

  const eventName = ev
    ? 'note'
    : mrIid !== undefined
      ? 'merge_request'
      : (process.env.CI_PIPELINE_SOURCE ?? 'pipeline');

  return {
    repo: {
      owner: process.env.CI_PROJECT_NAMESPACE ?? '',
      repo: process.env.CI_PROJECT_NAME ?? '',
    },
    issue: { number: issueNumber },
    eventName,
    payload: (ev as unknown as Record<string, unknown>) ?? {},
    serverUrl: process.env.CI_SERVER_URL ?? 'https://gitlab.com',
    runId: num('CI_PIPELINE_ID') ?? 0,
    workspace: process.env.CI_PROJECT_DIR ?? process.cwd(),
  };
}

/** Native context object for prompt-file `{{context.*}}` templating. */
export function buildTemplateContext(): Record<string, unknown> {
  const ev = parseEvent();
  return {
    payload: ev ?? {},
    project: {
      id: process.env.CI_PROJECT_ID,
      path_with_namespace: process.env.CI_PROJECT_PATH,
      namespace: process.env.CI_PROJECT_NAMESPACE,
      name: process.env.CI_PROJECT_NAME,
    },
    merge_request_iid: process.env.CI_MERGE_REQUEST_IID,
    server_url: process.env.CI_SERVER_URL,
    pipeline_url: process.env.CI_PIPELINE_URL,
    job_url: process.env.CI_JOB_URL,
  };
}

function getTrigger(): string {
  return getCoreAdapter().getInput('trigger') || DEFAULT_TRIGGER;
}

/** Start time: webhook note time, else CI pipeline creation time. */
export function getStartTimeFromContext(): Temporal.Instant | undefined {
  const ev = parseEvent();
  const ts = ev?.object_attributes?.created_at ?? process.env.CI_PIPELINE_CREATED_AT;
  if (!ts) return undefined;
  try {
    // GitLab timestamps may be "2026-05-21 10:00:00 UTC" — normalize.
    return Temporal.Instant.from(new Date(ts).toISOString());
  } catch {
    return undefined;
  }
}

/** Issue/MR title+description+number for prompt enrichment, if available. */
export function getIssueOrMRContext():
  | { title: string; number: number; body?: string }
  | undefined {
  const ev = parseEvent();
  if (!ev) return undefined;
  const node = isMergeRequestContext(ev) ? ev.merge_request : ev.issue;
  if (!node?.title || node.iid === undefined) return undefined;
  return {
    title: node.title,
    number: node.iid,
    ...(node.description !== undefined ? { body: node.description } : {}),
  };
}

/** Strip the trigger phrase and return the note body as the prompt source. */
export function getTriggeringNoteBody(): string | undefined {
  const ev = parseEvent();
  const note = ev?.object_attributes?.note;
  if (!note) return undefined;
  return note.replace(getTrigger(), '').trim();
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/platform/gitlab/context.spec.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/platform/gitlab/context.ts tests/platform/gitlab/context.spec.ts
git commit -m "feat(gitlab): add context extraction from CI vars and webhook payload"
```

---

### Task 1.5: GitLab comment formatting + notes + award emoji

**Files:**
- Create: `src/platform/gitlab/comments.ts`
- Test: `tests/platform/gitlab/comments.spec.ts`

This file implements: the header/footer formatting (parity with `github/comments.ts`, but linking to `CI_JOB_URL`), `postInitialComment`, `createFinalComment`, `addNote`, `updateNote`, `listNotes`, and award-emoji add/remove. It targets the issue or MR identified by context.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/comments.spec.ts
import { describe, expect, test, beforeEach, afterEach, mock } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  formatExecutionTime,
  formatNumber,
  prependHeader,
  noteablePath,
} from '../../../src/platform/gitlab/comments';
import { Temporal } from '@js-temporal/polyfill';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: () => '',
  setFailed: () => {},
  setOutput: () => {},
  notice: () => {},
  debug: () => {},
  info: () => {},
  warning: () => {},
};

describe('gitlab comment helpers', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    resetModuleContext(core);
    process.env = { ...saved };
    process.env.CI_PROJECT_ID = '42';
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  test('formatExecutionTime renders compact units', () => {
    expect(formatExecutionTime(Temporal.Duration.from({ seconds: 90 }))).toBe('1m 30s');
    expect(formatExecutionTime(Temporal.Duration.from({ seconds: 0 }))).toBe('0s');
  });

  test('formatNumber abbreviates thousands/millions', () => {
    expect(formatNumber(1500)).toBe('1.5K');
    expect(formatNumber(2_000_000)).toBe('2.0M');
    expect(formatNumber(42)).toBe('42');
  });

  test('prependHeader is idempotent (strips an existing header)', () => {
    const once = prependHeader('Body');
    const twice = prependHeader(once);
    expect(twice.split('Pi Action').length - 1).toBe(1);
  });

  test('noteablePath builds MR vs issue path', () => {
    expect(noteablePath('merge_requests', 7)).toBe('/projects/42/merge_requests/7');
    expect(noteablePath('issues', 9)).toBe('/projects/42/issues/9');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/comments.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement comments**

```typescript
// src/platform/gitlab/comments.ts
/**
 * @file GitLab notes, award emoji, and final-comment formatting.
 */

import { Temporal } from '@js-temporal/polyfill';
import { gitlabRequest, gitlabRequestWithHeaders, projectId } from './api';
import { getCoreAdapter } from './index';
import {
  buildContext,
  getStartTimeFromContext,
  parseEvent,
  isMergeRequestContext,
  getNoteableIid,
} from './context';
import { AWARD_EMOJI_EYES } from './constants';
import type { CommentMetadata, SessionStats } from '../../types';
import type { ThreadComment } from '../types';

type Noteable = 'issues' | 'merge_requests';

function debug(msg: string): void {
  getCoreAdapter().debug(msg);
}

export function formatExecutionTime(duration: Temporal.Duration): string {
  const r = duration.round({ largestUnit: 'hour', smallestUnit: 'second' });
  const parts: string[] = [];
  if (r.hours > 0) parts.push(`${r.hours}h`);
  if (r.minutes > 0) parts.push(`${r.minutes}m`);
  if (r.seconds > 0 || parts.length === 0) parts.push(`${r.seconds}s`);
  return parts.join(' ');
}

export function formatNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
  return String(value);
}

const HEADER_SENTINEL = '> 🤖 **Pi Action**';

function jobUrl(): string | undefined {
  return process.env.CI_JOB_URL || process.env.CI_PIPELINE_URL || undefined;
}

export function buildHeader(): string {
  const provider = process.env.INPUT_PROVIDER ?? '';
  const model = process.env.INPUT_MODEL ?? '';
  const modelStr = provider && model ? `${provider}/${model}` : model || provider;

  const startTime = getStartTimeFromContext() ?? Temporal.Now.instant();
  const startTimeStr = new Date(startTime.epochMilliseconds).toUTCString();

  const parts: string[] = [HEADER_SENTINEL];
  const url = jobUrl();
  if (url) parts.push(`[GitLab CI Job](${url})`);
  if (modelStr) parts.push(`Model: \`${modelStr}\``);
  parts.push(`Started: ${startTimeStr}`);
  return parts.join(' | ');
}

export function prependHeader(body: string): string {
  let stripped = body;
  if (stripped.startsWith(HEADER_SENTINEL)) {
    const nl = stripped.indexOf('\n');
    stripped = (nl !== -1 ? stripped.slice(nl + 1) : '').replace(/^\n+/, '');
  }
  const header = buildHeader();
  return stripped ? `${header}\n\n${stripped}` : header;
}

export function noteablePath(kind: Noteable, iid: number): string {
  return `/projects/${projectId()}/${kind}/${iid}`;
}

/** Resolve the noteable (issue vs MR) and iid for the current context. */
function resolveNoteable(): { kind: Noteable; iid: number } | undefined {
  const ev = parseEvent();
  if (ev) {
    const iid = getNoteableIid(ev);
    if (iid) return { kind: isMergeRequestContext(ev) ? 'merge_requests' : 'issues', iid };
  }
  const ctx = buildContext();
  if (ctx.issue.number) {
    // CI MR pipelines set CI_MERGE_REQUEST_IID; otherwise treat as MR by default.
    return { kind: 'merge_requests', iid: ctx.issue.number };
  }
  return undefined;
}

interface GitLabNote {
  id: number;
  body: string;
  author?: { username?: string; bot?: boolean };
  created_at: string;
  updated_at?: string;
}

export async function addNote(kind: Noteable, iid: number, body: string): Promise<GitLabNote> {
  return gitlabRequest<GitLabNote>('POST', `${noteablePath(kind, iid)}/notes`, {
    body: { body },
  });
}

export async function updateNote(
  kind: Noteable,
  iid: number,
  noteId: number,
  body: string
): Promise<GitLabNote> {
  return gitlabRequest<GitLabNote>('PUT', `${noteablePath(kind, iid)}/notes/${noteId}`, {
    body: { body },
  });
}

export async function listNotes(kind: Noteable, iid: number, max = 100): Promise<ThreadComment[]> {
  const out: ThreadComment[] = [];
  let page = 1;
  while (out.length < max) {
    const { data } = await gitlabRequestWithHeaders<GitLabNote[]>(
      'GET',
      `${noteablePath(kind, iid)}/notes`,
      { query: { per_page: Math.min(max, 100), page, sort: 'asc' } }
    );
    if (data.length === 0) break;
    for (const n of data) {
      if (out.length >= max) break;
      out.push({
        id: n.id,
        author: n.author?.username ?? 'unknown',
        author_type: n.author?.bot ? 'bot' : 'user',
        created_at: n.created_at,
        body: n.body,
        ...(n.updated_at ? { updated_at: n.updated_at } : {}),
      });
    }
    if (data.length < 100) break;
    page++;
  }
  return out;
}

/**
 * Post the initial header/progress note. If PI_INITIAL_NOTE_ID is set (the
 * bridge or pipeline pre-posted a placeholder), update it; else create one.
 */
export async function postInitialComment(): Promise<void> {
  const target = resolveNoteable();
  if (!target) {
    debug('[comments] no issue/MR in context, skipping initial comment');
    return;
  }
  const existingId = process.env.PI_INITIAL_NOTE_ID
    ? parseInt(process.env.PI_INITIAL_NOTE_ID, 10)
    : undefined;

  if (existingId) {
    let existingBody = '';
    try {
      const note = await gitlabRequest<GitLabNote>(
        'GET',
        `${noteablePath(target.kind, target.iid)}/notes/${existingId}`
      );
      existingBody = note.body ?? '';
    } catch {
      /* fall back to header alone */
    }
    await updateNote(target.kind, target.iid, existingId, prependHeader(existingBody));
    return;
  }
  await addNote(target.kind, target.iid, buildHeader());
}

function buildFooter(metadata?: CommentMetadata): string {
  const parts: string[] = [];
  const url = jobUrl();
  if (url) parts.push(`[View CI job](${url})`);
  if (metadata?.provider && metadata.model) {
    let m = `Model: ${metadata.provider}/${metadata.model}`;
    if (metadata.thinkingLevel && metadata.thinkingLevel !== 'off') {
      m += ` (thinking: ${metadata.thinkingLevel})`;
    }
    parts.push(m);
  }
  if (metadata?.modelDirectiveFallback) {
    parts.push(`⚠️ Requested model "${metadata.modelDirectiveFallback}" not found, used default`);
  }
  if (metadata?.executionDuration !== undefined) {
    parts.push(`Time: ${formatExecutionTime(metadata.executionDuration)}`);
  }
  const stats: SessionStats | undefined = metadata?.sessionStats;
  if (stats) {
    let t = `Tokens: ${formatNumber(stats.totalTokens)}`;
    if (stats.cost > 0) t += ` ($${stats.cost.toFixed(4)})`;
    parts.push(t);
    if (stats.version) parts.push(`Pi SDK v${stats.version}`);
  }
  return parts.join(' | ');
}

export async function createFinalComment(body: string, metadata?: CommentMetadata): Promise<void> {
  if (!body) return;
  const target = resolveNoteable();
  if (!target) {
    debug('[comments] no issue/MR in context, skipping final comment');
    return;
  }
  const withHeader = prependHeader(body);
  const footer = buildFooter(metadata);
  const finalBody = footer ? `${withHeader}\n\n---\n\n${footer}` : withHeader;

  // If a progress note exists, update it in place; else create a new note.
  const existingId = process.env.PI_INITIAL_NOTE_ID
    ? parseInt(process.env.PI_INITIAL_NOTE_ID, 10)
    : undefined;
  if (existingId) {
    await updateNote(target.kind, target.iid, existingId, finalBody);
  } else {
    await addNote(target.kind, target.iid, finalBody);
  }
}

interface AwardEmoji {
  id: number;
  name: string;
}

/** Add an "eyes" award emoji to the triggering note (interactive runs only). */
export async function addReaction(): Promise<{ id: number } | undefined> {
  const ev = parseEvent();
  const noteId = ev?.object_attributes?.id;
  const target = resolveNoteable();
  if (!noteId || !target) {
    debug('[reactions] no triggering note in context, skipping award emoji');
    return undefined;
  }
  const award = await gitlabRequest<AwardEmoji>(
    'POST',
    `${noteablePath(target.kind, target.iid)}/notes/${noteId}/award_emoji`,
    { body: { name: AWARD_EMOJI_EYES } }
  );
  return { id: award.id };
}

export async function deleteReaction(handle: { id: number } | undefined): Promise<void> {
  if (!handle) return;
  const ev = parseEvent();
  const noteId = ev?.object_attributes?.id;
  const target = resolveNoteable();
  if (!noteId || !target) return;
  try {
    await gitlabRequest(
      'DELETE',
      `${noteablePath(target.kind, target.iid)}/notes/${noteId}/award_emoji/${handle.id}`
    );
  } catch {
    /* best-effort cleanup */
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/platform/gitlab/comments.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/platform/gitlab/comments.ts tests/platform/gitlab/comments.spec.ts
git commit -m "feat(gitlab): add notes, award emoji, and final-comment formatting"
```

---

### Task 1.6: GitLab MR diff fetching

**Files:**
- Create: `src/platform/gitlab/diff.ts`
- Test: `tests/platform/gitlab/diff.spec.ts`

GitLab returns per-file diffs from `/merge_requests/:iid/changes`. We reconstruct a unified-diff string compatible with the existing `filterDiffByIgnoreFiles` shape (`diff --git a/… b/…`), then reuse the same ignore-filter and truncation logic as GitHub.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/diff.spec.ts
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/diff.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement diff**

```typescript
// src/platform/gitlab/diff.ts
/**
 * @file MR diff fetching for GitLab.
 *
 * Reconstructs a unified `diff --git` string from GitLab's per-file changes,
 * then reuses ignore-filtering + truncation matching the GitHub behavior.
 */

import { gitlabRequest, projectId } from './api';
import { getCoreAdapter } from './index';
import { MAX_DIFF_LINES } from './constants';

function debug(msg: string): void {
  getCoreAdapter().debug(msg);
}

export interface GitLabChange {
  old_path: string;
  new_path: string;
  diff: string;
  new_file?: boolean;
  deleted_file?: boolean;
  renamed_file?: boolean;
}

export function matchesIgnorePattern(filePath: string, ignoreFiles: string[]): boolean {
  const clean = filePath.replace(/^[ab]\//, '');
  return ignoreFiles.some(pattern =>
    pattern.endsWith('/') ? clean.startsWith(pattern) : clean === pattern || clean.startsWith(pattern + '/')
  );
}

/** Reconstruct a unified diff string with `diff --git` headers per file. */
export function changesToUnifiedDiff(changes: GitLabChange[], ignoreFiles?: string[]): string {
  const blocks: string[] = [];
  for (const c of changes) {
    if (ignoreFiles && ignoreFiles.length > 0 && matchesIgnorePattern(c.new_path, ignoreFiles)) {
      continue;
    }
    const header = `diff --git a/${c.old_path} b/${c.new_path}`;
    const body = c.diff.endsWith('\n') ? c.diff : `${c.diff}\n`;
    blocks.push(`${header}\n${body}`);
  }
  return blocks.join('');
}

/** Fetch and assemble the MR diff, truncating to maxDiffLines. */
export async function fetchMRDiff(
  mrIid: number,
  maxDiffLines: number = MAX_DIFF_LINES,
  ignoreFiles?: string[]
): Promise<string> {
  try {
    const data = await gitlabRequest<{ changes: GitLabChange[] }>(
      'GET',
      `/projects/${projectId()}/merge_requests/${mrIid}/changes`
    );
    let diff = changesToUnifiedDiff(data.changes ?? [], ignoreFiles);
    if (!diff) return '';

    const lines = diff.split('\n');
    if (lines.length > maxDiffLines) {
      diff =
        lines.slice(0, maxDiffLines).join('\n') +
        `\n... (truncated at ${maxDiffLines} lines, ${lines.length - maxDiffLines} more)`;
    }
    return diff;
  } catch (e) {
    debug(`[fetchMRDiff] failed: ${e instanceof Error ? e.message : String(e)}`);
    return '';
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/platform/gitlab/diff.spec.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/platform/gitlab/diff.ts tests/platform/gitlab/diff.spec.ts
git commit -m "feat(gitlab): add MR diff fetching with ignore-filter and truncation"
```

---

### Task 1.7: GitLab thread fetch + comment operations (full parity)

**Files:**
- Create: `src/platform/gitlab/thread.ts`
- Test: `tests/platform/gitlab/thread.spec.ts`

Implements `getIssueOrMRThread` (→ neutral `IssueOrPRThread`) and the four comment operations the Pi tools need: `addIssueComment`, `updateComment`, `createInlineComment` (diff note via discussions + position), `listComments`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/thread.spec.ts
import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  getIssueOrMRThread,
  addIssueComment,
  createInlineComment,
} from '../../../src/platform/gitlab/thread';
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
      if (url.includes('/notes')) return jsonResponse([{ id: 1, body: 'hi', author: { username: 'bob' }, created_at: 'c' }]);
      if (url.includes('/discussions')) return jsonResponse([]);
      return jsonResponse({});
    }) as unknown as typeof fetch;

    const thread = await getIssueOrMRThread({ pull_number: 7, is_merge_request: true });
    expect(thread?.number).toBe(7);
    expect(thread?.is_pull_request).toBe(true);
    expect(thread?.head_branch).toBe('feat');
    expect(thread?.comments[0].body).toBe('hi');
  });

  test('addIssueComment posts a note and returns details', async () => {
    globalThis.fetch = (async () =>
      jsonResponse({ id: 55 }, 201)) as unknown as typeof fetch;
    const details = await addIssueComment({ issue_number: 9, body: 'hello' });
    expect(details.comment_id).toBe(55);
    expect(details.issue_number).toBe(9);
  });

  test('createInlineComment posts a diff discussion with position', async () => {
    let captured: any;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/merge_requests/7')) {
        return jsonResponse({ diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' } });
      }
      captured = JSON.parse(String(init.body));
      return jsonResponse({ id: 'disc1', notes: [{ id: 88 }] }, 201);
    }) as unknown as typeof fetch;

    const details = await createInlineComment({ pull_number: 7, path: 'a.ts', line: 10, body: 'nit' });
    expect(details.comment_id).toBe(88);
    expect(captured.position.new_path).toBe('a.ts');
    expect(captured.position.new_line).toBe(10);
    expect(captured.position.head_sha).toBe('h');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/thread.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement thread + comment operations**

```typescript
// src/platform/gitlab/thread.ts
/**
 * @file GitLab thread fetch and comment operations (notes + diff discussions).
 */

import { gitlabRequest, gitlabRequestWithHeaders, projectId } from './api';
import { getCoreAdapter } from './index';
import { addNote, updateNote, listNotes, noteablePath, prependHeader } from './comments';
import { buildContext, parseEvent, isMergeRequestContext, getNoteableIid } from './context';
import { MAX_COMMENTS } from './constants';
import type {
  IssueOrPRThread,
  ThreadComment,
  ReviewComment,
  AddIssueCommentParams,
  AddIssueCommentDetails,
  UpdateCommentParams,
  UpdateCommentDetails,
  CreateInlineCommentParams,
  CreateInlineCommentDetails,
  ListCommentsParams,
  ListCommentsDetails,
  GetIssueOrPRThreadParams,
} from '../types';

function debug(msg: string): void {
  getCoreAdapter().debug(msg);
}

interface GitLabMR {
  iid: number;
  title: string;
  description: string | null;
  state: string;
  author?: { username?: string; bot?: boolean };
  created_at?: string;
  updated_at?: string;
  closed_at?: string;
  merged_at?: string;
  labels?: string[];
  source_branch?: string;
  target_branch?: string;
  sha?: string;
  diff_refs?: { base_sha: string; start_sha: string; head_sha: string };
}

interface GitLabIssue {
  iid: number;
  title: string;
  description: string | null;
  state: string;
  author?: { username?: string; bot?: boolean };
  created_at?: string;
  updated_at?: string;
  closed_at?: string;
  labels?: string[];
}

interface GitLabDiscussion {
  id: string;
  notes: Array<{
    id: number;
    body: string;
    author?: { username?: string; bot?: boolean };
    created_at: string;
    position?: { new_path?: string; new_line?: number | null; old_line?: number | null };
    type?: string | null;
  }>;
}

function mapState(state: string, mergedAt?: string): 'open' | 'closed' | 'merged' {
  if (mergedAt) return 'merged';
  if (state === 'opened') return 'open';
  if (state === 'closed' || state === 'merged') return state === 'merged' ? 'merged' : 'closed';
  return 'closed';
}

/** Resolve the target noteable from explicit params or context. */
function resolveTarget(
  params?: GetIssueOrPRThreadParams & { pull_number?: number; is_merge_request?: boolean }
): { kind: 'issues' | 'merge_requests'; iid: number } | undefined {
  if (params?.pull_number) return { kind: 'merge_requests', iid: params.pull_number };
  if (params?.issue_number) {
    return { kind: params.is_merge_request ? 'merge_requests' : 'issues', iid: params.issue_number };
  }
  const ev = parseEvent();
  if (ev) {
    const iid = getNoteableIid(ev);
    if (iid) return { kind: isMergeRequestContext(ev) ? 'merge_requests' : 'issues', iid };
  }
  const ctx = buildContext();
  if (ctx.issue.number) return { kind: 'merge_requests', iid: ctx.issue.number };
  return undefined;
}

export async function getIssueOrMRThread(
  params?: GetIssueOrPRThreadParams & { pull_number?: number; is_merge_request?: boolean }
): Promise<IssueOrPRThread | undefined> {
  const target = resolveTarget(params);
  if (!target) {
    debug('[thread] could not resolve issue/MR target');
    return undefined;
  }
  const maxComments = params?.max_comments ?? MAX_COMMENTS;

  try {
    if (target.kind === 'merge_requests') {
      const mr = await gitlabRequest<GitLabMR>('GET', noteablePath('merge_requests', target.iid));
      const [comments, reviewComments] = await Promise.all([
        listNotes('merge_requests', target.iid, maxComments),
        fetchDiffDiscussions(target.iid),
      ]);
      return {
        number: mr.iid,
        title: mr.title,
        body: mr.description,
        state: mapState(mr.state, mr.merged_at),
        author: mr.author?.username ?? 'unknown',
        author_type: mr.author?.bot ? 'bot' : 'user',
        created_at: mr.created_at,
        updated_at: mr.updated_at,
        closed_at: mr.closed_at,
        merged_at: mr.merged_at,
        labels: mr.labels ?? [],
        is_pull_request: true,
        head_branch: mr.source_branch,
        base_branch: mr.target_branch,
        head_sha: mr.sha,
        comments,
        review_comments: reviewComments,
      };
    }
    const issue = await gitlabRequest<GitLabIssue>('GET', noteablePath('issues', target.iid));
    const comments = await listNotes('issues', target.iid, maxComments);
    return {
      number: issue.iid,
      title: issue.title,
      body: issue.description,
      state: mapState(issue.state),
      author: issue.author?.username ?? 'unknown',
      author_type: issue.author?.bot ? 'bot' : 'user',
      created_at: issue.created_at,
      updated_at: issue.updated_at,
      closed_at: issue.closed_at,
      merged_at: undefined,
      labels: issue.labels ?? [],
      is_pull_request: false,
      head_branch: undefined,
      base_branch: undefined,
      head_sha: undefined,
      comments,
      review_comments: [],
    };
  } catch (e) {
    debug(`[thread] fetch failed: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

/** Fetch inline diff notes from MR discussions. */
async function fetchDiffDiscussions(mrIid: number): Promise<ReviewComment[]> {
  const out: ReviewComment[] = [];
  try {
    const discussions = await gitlabRequest<GitLabDiscussion[]>(
      'GET',
      `${noteablePath('merge_requests', mrIid)}/discussions`,
      { query: { per_page: 100 } }
    );
    for (const d of discussions) {
      for (const n of d.notes) {
        if (!n.position) continue; // only diff notes
        out.push({
          id: n.id,
          path: n.position.new_path ?? '',
          line: n.position.new_line ?? n.position.old_line ?? null,
          side: n.position.new_line != null ? 'RIGHT' : 'LEFT',
          author: n.author?.username ?? 'unknown',
          author_type: n.author?.bot ? 'bot' : 'user',
          created_at: n.created_at,
          body: n.body,
        });
      }
    }
  } catch {
    /* best-effort */
  }
  return out;
}

export async function addIssueComment(
  params: AddIssueCommentParams
): Promise<AddIssueCommentDetails> {
  const { issue_number, body } = params;
  if (!issue_number) throw new Error('issue_number is required');
  if (!body?.trim()) throw new Error('Comment body is required and cannot be empty');

  // An MR is also addressable; default to issues, fall back to MR on 404.
  const note = await addNote('issues', issue_number, body).catch(() =>
    addNote('merge_requests', issue_number, body)
  );
  return {
    comment_id: note.id,
    issue_number,
    url: `${process.env.CI_SERVER_URL}/${process.env.CI_PROJECT_PATH}/-/issues/${issue_number}#note_${note.id}`,
  };
}

export async function updateComment(params: UpdateCommentParams): Promise<UpdateCommentDetails> {
  const { comment_id } = params;
  const body = prependHeader(params.body);
  if (!comment_id) throw new Error('comment_id is required');
  if (!body?.trim()) throw new Error('Comment body is required and cannot be empty');

  const target = resolveTarget();
  if (!target) throw new Error('No issue/MR context to update a note on');
  const note = await updateNote(target.kind, target.iid, comment_id, body);
  return {
    comment_id: note.id,
    url: `${process.env.CI_SERVER_URL}/${process.env.CI_PROJECT_PATH}/-/merge_requests/${target.iid}#note_${note.id}`,
    updated: true,
  };
}

export async function createInlineComment(
  params: CreateInlineCommentParams
): Promise<CreateInlineCommentDetails> {
  const { pull_number, body, path, line, side = 'RIGHT' } = params;
  if (!pull_number) throw new Error('pull_number is required');
  if (!body?.trim()) throw new Error('Comment body is required and cannot be empty');
  if (!path) throw new Error('path is required for inline comments');
  if (!line) throw new Error('line is required for inline comments');

  const mr = await gitlabRequest<GitLabMR>('GET', noteablePath('merge_requests', pull_number));
  if (!mr.diff_refs) throw new Error('MR diff_refs unavailable — cannot place diff note');

  const position: Record<string, unknown> = {
    position_type: 'text',
    base_sha: mr.diff_refs.base_sha,
    start_sha: mr.diff_refs.start_sha,
    head_sha: mr.diff_refs.head_sha,
    new_path: path,
    old_path: path,
  };
  if (side === 'RIGHT') position.new_line = line;
  else position.old_line = line;

  const discussion = await gitlabRequest<GitLabDiscussion>(
    'POST',
    `${noteablePath('merge_requests', pull_number)}/discussions`,
    { body: { body, position } }
  );
  const noteId = discussion.notes?.[0]?.id ?? 0;
  return {
    comment_id: noteId,
    pull_number,
    path,
    line,
    url: `${process.env.CI_SERVER_URL}/${process.env.CI_PROJECT_PATH}/-/merge_requests/${pull_number}#note_${noteId}`,
  };
}

export async function listComments(params: ListCommentsParams): Promise<ListCommentsDetails> {
  const iid = params.issue_number ?? params.pull_number;
  if (!iid) throw new Error('Either issue_number or pull_number is required');
  const kind: 'issues' | 'merge_requests' = params.pull_number ? 'merge_requests' : 'issues';

  const issueComments =
    params.include_issue_comments !== false ? await listNotes(kind, iid, 100) : [];
  const reviewComments =
    params.include_review_comments && params.pull_number
      ? await fetchDiffDiscussions(params.pull_number)
      : [];

  return {
    issue_comments: issueComments,
    review_comments: reviewComments,
    total_issue_comments: issueComments.length,
    total_review_comments: reviewComments.length,
  };
}

export type { ThreadComment };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/platform/gitlab/thread.spec.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/platform/gitlab/thread.ts tests/platform/gitlab/thread.spec.ts
git commit -m "feat(gitlab): add thread fetch and full comment operations"
```

---

### Task 1.8: GitLab merge-request create/update

**Files:**
- Create: `src/platform/gitlab/merge-request.ts`
- Test: `tests/platform/gitlab/merge-request.spec.ts`

The git CLI portion (branch/commit/push) is identical to GitHub; only the API calls differ. We isolate the API + validation logic for unit testing and keep the git steps behind an injectable runner so tests don't shell out.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/merge-request.spec.ts
import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  validateCreateMRParams,
  generateMRDescription,
  createMergeRequest,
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

  test('generateMRDescription falls back to default text', () => {
    expect(generateMRDescription('custom', 5, 'issue')).toBe('custom');
    expect(generateMRDescription(undefined, 5, 'issue')).toContain('Closes #5');
  });

  test('createMergeRequest dryRun does not call git or API', async () => {
    const gitCalls: string[] = [];
    const result = await createMergeRequest(
      { title: 'My MR', dryRun: true },
      { git: (a) => { gitCalls.push(a); return ''; }, contextIid: 5, contextType: 'issue' }
    );
    expect(result.details.dryRun).toBe(true);
    expect(gitCalls.length).toBe(0);
  });

  test('createMergeRequest creates branch + posts API', async () => {
    const gitCalls: string[] = [];
    const fakeGit = (args: string): string => {
      gitCalls.push(args);
      if (args === 'branch --show-current') return 'main';
      if (args === 'status --porcelain') return ' M file.ts';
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
    expect(gitCalls.some(c => c.startsWith('push origin'))).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/merge-request.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement merge-request**

```typescript
// src/platform/gitlab/merge-request.ts
/**
 * @file MR creation/update for GitLab (git CLI + REST API).
 */

import { Temporal } from '@js-temporal/polyfill';
import { execSync } from 'node:child_process';
import { gitlabRequest, projectId } from './api';
import { getCoreAdapter } from './index';
import { BRANCH_PREFIX, MAX_TITLE_LENGTH } from './constants';
import type {
  CreatePullRequestParams,
  CreatePullRequestDetails,
  UpdatePullRequestParams,
  UpdatePullRequestDetails,
} from '../github/tools/pull-request';

type GitRunner = (args: string) => string;

interface MRDeps {
  git: GitRunner;
  contextIid: number | undefined;
  contextType: 'issue' | 'pull_request' | undefined;
}

function defaultGit(args: string): string {
  const workspace = process.env.CI_PROJECT_DIR ?? process.cwd();
  try {
    return execSync(`git -C "${workspace}" ${args}`, {
      encoding: 'utf-8',
      timeout: 60_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string; stdout?: string; status?: number };
    const detail = [err.stderr?.trim(), err.stdout?.trim()].filter(Boolean).join('\n');
    const base = `git ${args} exited with status ${err.status ?? '?'}`;
    throw new Error(detail ? `${base}:\n${detail}` : base);
  }
}

export function validateCreateMRParams(params: CreatePullRequestParams): void {
  if (!params.title || params.title.trim() === '') {
    throw new Error('Merge request title is required and cannot be empty');
  }
  if (params.title.length > MAX_TITLE_LENGTH) {
    throw new Error(
      `Merge request title exceeds maximum length of ${MAX_TITLE_LENGTH} (got ${params.title.length})`
    );
  }
}

export function generateMRDescription(
  providedBody: string | undefined,
  iid: number | undefined,
  contextType: 'issue' | 'pull_request' | undefined
): string {
  if (providedBody) return providedBody;
  if (!iid) return 'Created by pi coding agent.';
  if (contextType === 'issue') return `Closes #${iid}\n\nCreated by pi coding agent.`;
  return `Related to !${iid}\n\nCreated by pi coding agent.`;
}

async function defaultBranch(provided?: string): Promise<string> {
  if (provided) return provided;
  if (process.env.CI_DEFAULT_BRANCH) return process.env.CI_DEFAULT_BRANCH;
  const project = await gitlabRequest<{ default_branch: string }>('GET', `/projects/${projectId()}`);
  return project.default_branch;
}

interface MRApiResponse {
  iid: number;
  web_url: string;
  source_branch: string;
  target_branch: string;
}

export async function createMergeRequest(
  params: CreatePullRequestParams,
  deps?: Partial<MRDeps>
): Promise<{ content: { type: 'text'; text: string }[]; details: CreatePullRequestDetails }> {
  validateCreateMRParams(params);
  const git = deps?.git ?? defaultGit;
  const core = getCoreAdapter();

  const iid = deps?.contextIid;
  const ts = Temporal.Now.instant().epochMilliseconds;
  const generatedHead = `${BRANCH_PREFIX}-${iid ?? 'unknown'}-${ts}`;
  const base = await defaultBranch(params.base);
  const description = generateMRDescription(params.body, iid, deps?.contextType);

  if (params.dryRun) {
    const message = [
      `[DRY RUN] Would create merge request:`,
      `- Title: ${params.title}`,
      `- Description: ${description || '(empty)'}`,
      `- Target: ${base}`,
      `- Source: ${generatedHead}`,
    ].join('\n');
    return {
      content: [{ type: 'text', text: message }],
      details: { pullRequestNumber: 0, pullRequestUrl: '', headBranch: generatedHead, baseBranch: base, dryRun: true },
    };
  }

  // Determine head branch: reuse current branch if ahead of base, else create.
  const current = git('branch --show-current');
  let head: string;
  if (current && current !== base && parseInt(git(`rev-list --count ${base}..HEAD`) || '0', 10) > 0) {
    head = current;
    git('add -A');
    if (git('status --porcelain')) git(`commit -m "${params.title.replace(/"/g, '\\"')}"`);
  } else {
    head = generatedHead;
    git(`checkout ${base}`);
    git(`checkout -b ${head}`);
    git('add -A');
    if (!git('status --porcelain')) {
      throw new Error('No changes detected. Make changes before creating a merge request.');
    }
    git(`commit -m "${params.title.replace(/"/g, '\\"')}"`);
  }
  git(`push origin ${head}`);

  const mr = await gitlabRequest<MRApiResponse>('POST', `/projects/${projectId()}/merge_requests`, {
    body: {
      source_branch: head,
      target_branch: base,
      title: params.title,
      description,
      remove_source_branch: true,
    },
  });

  const message = `Merge request !${mr.iid} created: ${mr.web_url}`;
  core.info(`SUCCESS: ${message}`);
  return {
    content: [{ type: 'text', text: message }],
    details: {
      pullRequestNumber: mr.iid,
      pullRequestUrl: mr.web_url,
      headBranch: mr.source_branch,
      baseBranch: mr.target_branch,
      dryRun: false,
    },
  };
}

export async function updateMergeRequest(
  params: UpdatePullRequestParams,
  deps?: Partial<MRDeps>
): Promise<{ content: { type: 'text'; text: string }[]; details: UpdatePullRequestDetails }> {
  const git = deps?.git ?? defaultGit;
  const core = getCoreAdapter();
  const iid = params.pull_number ?? deps?.contextIid;
  if (!iid) throw new Error('Merge request iid not provided and not available in context.');

  const mr = await gitlabRequest<MRApiResponse>('GET', `/projects/${projectId()}/merge_requests/${iid}`);
  const head = mr.source_branch;
  const baseBranch = mr.target_branch;

  if (params.dryRun) {
    const parts = [`[DRY RUN] Would update merge request !${iid}:`];
    if (params.title !== undefined) parts.push(`- Title: ${params.title}`);
    if (params.body !== undefined) parts.push(`- Description: ${params.body}`);
    parts.push(`- Source branch: ${head}`, `- Target branch: ${baseBranch}`);
    return {
      content: [{ type: 'text', text: parts.join('\n') }],
      details: { pullRequestNumber: iid, pullRequestUrl: mr.web_url, headBranch: head, baseBranch, dryRun: true },
    };
  }

  git(`checkout ${head}`);
  git('add -A');
  let commitSha: string | undefined;
  if (git('status --porcelain')) {
    const msg = params.message ?? `Update MR !${iid}: changes by pi coding agent`;
    git(`commit -m "${msg.replace(/"/g, '\\"')}"`);
    git(`push origin ${head}`);
    commitSha = git('rev-parse HEAD');
  }

  let titleUpdated = false;
  let bodyUpdated = false;
  if (params.title !== undefined || params.body !== undefined) {
    const updates: Record<string, string> = {};
    if (params.title !== undefined) updates.title = params.title;
    if (params.body !== undefined) updates.description = params.body;
    await gitlabRequest('PUT', `/projects/${projectId()}/merge_requests/${iid}`, { body: updates });
    titleUpdated = params.title !== undefined;
    bodyUpdated = params.body !== undefined;
  }

  const parts = [`Merge request !${iid} updated: ${mr.web_url}`];
  if (commitSha) parts.push(`- New commit: ${commitSha}`);
  if (titleUpdated) parts.push('- Title updated');
  if (bodyUpdated) parts.push('- Description updated');
  core.info(`SUCCESS: ${parts.join('\n')}`);

  const details: UpdatePullRequestDetails = {
    pullRequestNumber: iid,
    pullRequestUrl: mr.web_url,
    headBranch: head,
    baseBranch,
    dryRun: false,
  };
  if (commitSha) details.commitSha = commitSha;
  if (titleUpdated) details.titleUpdated = true;
  if (bodyUpdated) details.bodyUpdated = true;
  return { content: [{ type: 'text', text: parts.join('\n') }], details };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/platform/gitlab/merge-request.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/platform/gitlab/merge-request.ts tests/platform/gitlab/merge-request.spec.ts
git commit -m "feat(gitlab): add merge-request create/update (git CLI + API)"
```

---

### Task 1.9: GitLab `PlatformProvider` + factory wiring

**Files:**
- Create: `src/platform/gitlab/provider.ts`
- Modify: `src/platform/gitlab/index.ts` (re-enable the `./provider` export)
- Modify: `src/platform/index.ts` (wire the gitlab branch)
- Test: `tests/platform/gitlab/provider.spec.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/platform/gitlab/provider.spec.ts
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
    for (const m of required) expect(typeof provider[m]).toBe('function');
  });

  test('getContext returns namespace/project from CI vars', () => {
    const ctx = createPlatformProvider(core).getContext();
    expect(ctx.repo).toEqual({ owner: 'group', repo: 'app' });
    expect(ctx.serverUrl).toBe('https://gitlab.example.com');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/platform/gitlab/provider.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the provider**

```typescript
// src/platform/gitlab/provider.ts
/**
 * @file GitLab PlatformProvider implementation.
 */

import { setCoreAdapter } from './index';
import {
  buildContext,
  buildTemplateContext,
  getStartTimeFromContext,
  getIssueOrMRContext,
  getTriggeringNoteBody,
} from './context';
import {
  addReaction,
  deleteReaction,
  createFinalComment,
  postInitialComment,
} from './comments';
import {
  getIssueOrMRThread,
  addIssueComment,
  updateComment,
  createInlineComment,
  listComments,
} from './thread';
import { fetchMRDiff } from './diff';
import { createMergeRequest, updateMergeRequest } from './merge-request';
import { MAX_DIFF_LINES } from './constants';
import type { Temporal } from '@js-temporal/polyfill';
import type { CoreAdapter, CommentMetadata } from '../../types';
import type {
  PlatformProvider,
  PlatformContext,
  ReactionHandle,
  IssueOrPRThread,
  GetIssueOrPRThreadParams,
  CreatePullRequestParams,
  CreatePullRequestDetails,
  UpdatePullRequestParams,
  UpdatePullRequestDetails,
  AddIssueCommentParams,
  AddIssueCommentDetails,
  UpdateCommentParams,
  UpdateCommentDetails,
  CreateInlineCommentParams,
  CreateInlineCommentDetails,
  ListCommentsParams,
  ListCommentsDetails,
} from '../types';

function enrich(instruction: string, label: string): string {
  const ctx = getIssueOrMRContext();
  if (!ctx) return instruction;
  const parts = [`Issue/MR #${ctx.number}: ${ctx.title}`];
  if (ctx.body) parts.push(`\nDescription:\n${ctx.body}`);
  parts.push(`\n\n${label}:\n${instruction}`);
  return parts.join('');
}

export function createPlatformProvider(core: CoreAdapter): PlatformProvider {
  setCoreAdapter(core);
  return {
    getContext(): PlatformContext {
      return buildContext();
    },

    getTemplateContext(): Record<string, unknown> {
      return buildTemplateContext();
    },

    async addReaction(): Promise<ReactionHandle | undefined> {
      return addReaction();
    },

    async deleteReaction(reaction: ReactionHandle | undefined): Promise<void> {
      await deleteReaction(reaction);
    },

    async postInitialComment(): Promise<void> {
      await postInitialComment();
    },

    async createFinalComment(body: string, metadata: CommentMetadata): Promise<void> {
      await createFinalComment(body, metadata);
    },

    async getPrompt(inputPrompt?: string): Promise<string | undefined> {
      if (inputPrompt) {
        const trimmed = inputPrompt.trim();
        if (!trimmed) {
          core.notice('prompt input is empty, skipping');
          return undefined;
        }
        return enrich(trimmed, 'Instruction');
      }
      const note = getTriggeringNoteBody();
      if (!note) {
        core.notice('no triggering note found in context, skipping');
        return undefined;
      }
      return enrich(note, 'Comment/Instruction');
    },

    getStartTime(): Temporal.Instant | undefined {
      return getStartTimeFromContext();
    },

    async createPullRequest(params: CreatePullRequestParams) {
      const ctx = buildContext();
      const contextType = ctx.eventName === 'merge_request' ? 'pull_request' : 'issue';
      return createMergeRequest(params, {
        contextIid: ctx.issue.number || undefined,
        contextType,
      }) as Promise<{ content: { type: 'text'; text: string }[]; details: CreatePullRequestDetails }>;
    },

    async updatePullRequest(params: UpdatePullRequestParams) {
      const ctx = buildContext();
      return updateMergeRequest(params, {
        contextIid: ctx.issue.number || undefined,
      }) as Promise<{ content: { type: 'text'; text: string }[]; details: UpdatePullRequestDetails }>;
    },

    async getIssueOrPRThread(params?: GetIssueOrPRThreadParams): Promise<IssueOrPRThread | undefined> {
      return getIssueOrMRThread(params);
    },

    async getPRDiff(
      _owner: string,
      _repo: string,
      pullNumber: number,
      ignoreFiles?: string[]
    ): Promise<string> {
      return fetchMRDiff(pullNumber, MAX_DIFF_LINES, ignoreFiles);
    },

    async addIssueComment(params: AddIssueCommentParams): Promise<AddIssueCommentDetails> {
      return addIssueComment(params);
    },

    async updateComment(params: UpdateCommentParams): Promise<UpdateCommentDetails> {
      return updateComment(params);
    },

    async createInlineComment(params: CreateInlineCommentParams): Promise<CreateInlineCommentDetails> {
      return createInlineComment(params);
    },

    async listComments(params: ListCommentsParams): Promise<ListCommentsDetails> {
      return listComments(params);
    },
  };
}
```

- [ ] **Step 4: Re-enable the provider export in `src/platform/gitlab/index.ts`**

Uncomment / restore the last line:

```typescript
export { createPlatformProvider } from './provider';
```

- [ ] **Step 5: Wire the gitlab branch in `src/platform/index.ts`**

```typescript
import { createPlatformProvider as createGithubProvider } from './github/provider';
import { createPlatformProvider as createGitlabProvider } from './gitlab/provider';
import type { Platform } from './detect';
import type { CoreAdapter } from '../types';

export function createPlatformProvider(platform: Platform, core: CoreAdapter): PlatformProvider {
  if (platform === 'gitlab') {
    return createGitlabProvider(core);
  }
  return createGithubProvider(core);
}
```

- [ ] **Step 6: Run the full suite + type-check**

Run: `bun test && bun run type-check`
Expected: PASS. All GitHub + GitLab tests green; `tsc --noEmit` clean.

- [ ] **Step 7: Commit**

```bash
git add src/platform/gitlab/provider.ts src/platform/gitlab/index.ts src/platform/index.ts tests/platform/gitlab/provider.spec.ts
git commit -m "feat(gitlab): wire GitLab PlatformProvider into the platform factory"
```

---

### Task 1.10: Update the system prompt to be platform-neutral

**Files:**
- Modify: `src/pi/prompt.ts:9-10`

The `SYSTEM_PROMPT` says "GitHub Actions" and "GitHub PR or issue". Make it neutral so GitLab output reads correctly.

- [ ] **Step 1: Edit the system prompt**

Replace the `SYSTEM_PROMPT` string with:

```typescript
export const SYSTEM_PROMPT =
  'You are a non-interactive assistant running in a CI/CD environment (GitHub Actions or GitLab CI). You are usually tasked with code reviews and generating code changes. You will not interact with the user directly. The output (or error) you generate will be posted back as a comment to the user. Avoid long preambles about what you are going to do; focus on the final result, remembering the user is reading the output as a comment on a pull/merge request or issue. IMPORTANT: Do NOT add any footer, signature, metadata, "View run" text, or similar closing to your response. A footer will be appended automatically — only output your actual response content.';
```

- [ ] **Step 2: Run the prompt-directives + agent-logic tests**

Run: `bun test tests/prompt-directives.spec.ts tests/pi/agent-logic.spec.ts`
Expected: PASS (these don't assert on the system prompt text; verify nothing regressed).

- [ ] **Step 3: Commit**

```bash
git add src/pi/prompt.ts
git commit -m "refactor(prompt): make system prompt platform-neutral (GitHub or GitLab)"
```

---

# Phase 2 — GitLab CI distribution

Goal: an end-to-end usable GitLab integration. After this phase, a user can add a few lines to their `.gitlab-ci.yml` and get non-interactive Pi runs (MR review, scheduled, manual prompt).

### Task 2.1: GitLab CI/CD component template

**Files:**
- Create: `templates/pi.gitlab-ci.yml`

GitLab components include only YAML, not code, so the job fetches the pi-action source at a pinned ref and runs it with Bun. Inputs are passed as `INPUT_*` variables (matching `GitLabCoreAdapter.getInput`).

- [ ] **Step 1: Create the component template**

```yaml
# templates/pi.gitlab-ci.yml
#
# Pi coding agent — GitLab CI/CD component.
#
# Usage (non-interactive, e.g. review every MR):
#
#   include:
#     - component: $CI_SERVER_FQDN/your-group/pi-action/pi@main
#       inputs:
#         provider: anthropic
#         model: claude-sonnet-4-5
#
# Required CI/CD variables (Settings → CI/CD → Variables):
#   GITLAB_PAT   — Project/Personal Access Token with `api` scope (masked)
#   LLM_API_KEY  — provider API key (masked)
#
spec:
  inputs:
    stage:
      default: test
    provider:
      description: LLM provider (anthropic, openai, google, openrouter, ...)
    model:
      description: Model id (e.g. claude-sonnet-4-5)
    trigger:
      default: "/pi"
    base_url:
      default: ""
    thinking_level:
      default: "off"
    prompt:
      default: ""
    prompt_file:
      default: ""
    extensions:
      default: ""
    load_builtin_extensions:
      default: "true"
    export_session_html:
      default: "false"
    suppress_final_comment:
      default: "false"
    retries:
      default: "3"
    pi_action_repo:
      description: Git URL of the pi-action repo reachable from the runner
      default: "https://github.com/mcowger/pi-action.git"
    pi_action_ref:
      default: "main"
    image:
      default: "oven/bun:1"
---

"pi-agent":
  stage: $[[ inputs.stage ]]
  image: $[[ inputs.image ]]
  variables:
    # Map component inputs → INPUT_* vars consumed by GitLabCoreAdapter.getInput
    INPUT_PROVIDER: "$[[ inputs.provider ]]"
    INPUT_MODEL: "$[[ inputs.model ]]"
    INPUT_TRIGGER: "$[[ inputs.trigger ]]"
    INPUT_BASE_URL: "$[[ inputs.base_url ]]"
    INPUT_THINKING_LEVEL: "$[[ inputs.thinking_level ]]"
    INPUT_PROMPT: "$[[ inputs.prompt ]]"
    INPUT_PROMPT_FILE: "$[[ inputs.prompt_file ]]"
    INPUT_EXTENSIONS: "$[[ inputs.extensions ]]"
    INPUT_LOAD_BUILTIN_EXTENSIONS: "$[[ inputs.load_builtin_extensions ]]"
    INPUT_EXPORT_SESSION_HTML: "$[[ inputs.export_session_html ]]"
    INPUT_SUPPRESS_FINAL_COMMENT: "$[[ inputs.suppress_final_comment ]]"
    INPUT_RETRIES: "$[[ inputs.retries ]]"
    # Secrets come from project CI/CD variables:
    INPUT_TOKEN: "$LLM_API_KEY"
    INPUT_GITLAB_TOKEN: "$GITLAB_PAT"
    PI_OUTPUT_FILE: "pi.env"
    GIT_STRATEGY: clone
    GIT_DEPTH: "0"
  before_script:
    - apt-get update -y >/dev/null 2>&1 || true
    - command -v git >/dev/null || (apt-get install -y git >/dev/null)
    - git config --global user.email "pi-agent@noreply.${CI_SERVER_HOST}"
    - git config --global user.name "Pi Agent"
    # Authenticated push URL using the PAT (so create/update MR can push).
    - git remote set-url origin "https://oauth2:${GITLAB_PAT}@${CI_SERVER_HOST}/${CI_PROJECT_PATH}.git"
    - git clone --depth 1 --branch "$[[ inputs.pi_action_ref ]]" "$[[ inputs.pi_action_repo ]]" /opt/pi-action
    - (cd /opt/pi-action && bun install --frozen-lockfile)
  script:
    - cd "$CI_PROJECT_DIR"
    - bun run /opt/pi-action/src/run.ts
  after_script:
    - 'echo "Pi outputs:"; cat pi.env 2>/dev/null || true'
  artifacts:
    when: always
    reports:
      dotenv: pi.env
    paths:
      - pi.env
```

- [ ] **Step 2: Validate YAML syntax locally**

Run: `bun -e "const y=require('node:fs').readFileSync('templates/pi.gitlab-ci.yml','utf8'); console.log(y.includes('pi-agent') ? 'ok' : 'missing-job')"`
Expected: prints `ok`. (Full schema validation happens when GitLab lints the included component; this checks the file is present and parseable.)

- [ ] **Step 3: Commit**

```bash
git add templates/pi.gitlab-ci.yml
git commit -m "feat(gitlab): add CI/CD component template for non-interactive runs"
```

---

### Task 2.2: GitLab prompt template

**Files:**
- Create: `.gitlab/prompts/pi-assistant.md`

Parity with `.github/prompts/pi-assistant.md`, but using GitLab terminology and the GitLab template namespace (`context.payload.*` from the webhook event, `context.merge_request_iid`).

- [ ] **Step 1: Create the prompt template**

```markdown
You are a coding assistant running in GitLab CI for this project.

## YOUR TASK
You were triggered by this note (comment):
> {{context.payload.object_attributes.note}}

**This note defines your task.** Do exactly what it asks — nothing more, nothing less.
The issue/MR description and thread are background context — they are NOT additional tasks.

## CRITICAL: Post your TODO list FIRST, then investigate
1. FIRST: update the progress note with your plan checklist
2. THEN: do your investigation/coding
3. Update the TODO after meaningful progress

## Progress note
A progress note has been posted for you: note ID **{{env.PI_INITIAL_NOTE_ID}}**.
Use `update_comment` on that ID for ALL updates — do NOT use `add_issue_comment`.

## CRITICAL: Determine context BEFORE planning
This trigger fires for notes on **both issues and merge requests**.
Check `context.payload.object_attributes.noteable_type` — `"MergeRequest"` means you are on an MR, `"Issue"` means an issue.

### If on an ISSUE:
- Plan and implement the requested changes, then use `create_pull_request` to open a new merge request.

### If on a MERGE REQUEST — MANDATORY:
- **NEVER create a new MR.** It already exists.
- **NEVER do a code review** unless explicitly asked — the user wants code changes.
- **DO** check out the MR's source branch, implement the changes, and push commits to it via `update_pull_request`.

## When coding is required
- Keep changes minimal and focused on the request — do not refactor unrelated code.
- NEVER close the issue or MR — leave it open for the user.
- Use the `create_pull_request` / `update_pull_request` tools rather than raw git for branching/pushing.

## Response style
- Be concise. Use headings and bullets. No filler. No footer (one is appended automatically).
```

- [ ] **Step 2: Commit**

```bash
git add .gitlab/prompts/pi-assistant.md
git commit -m "feat(gitlab): add GitLab prompt template"
```

---

### Task 2.3: Document GitLab usage in the README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Add a "GitLab CI/CD" section after the GitHub "Usage" section**

Insert before the `## Inputs` heading:

````markdown
## GitLab CI/CD

pi-action auto-detects GitLab (`GITLAB_CI`) and runs the same agent against the
GitLab REST API. It works on free self-hosted GitLab.

### Prerequisites

- A **Project or Personal Access Token** with `api` scope, stored as a masked
  CI/CD variable named `GITLAB_PAT`. (The default `CI_JOB_TOKEN` cannot create
  notes/discussions and will not work.)
- Your provider API key as a masked variable `LLM_API_KEY`.

### Non-interactive (review every merge request)

```yaml
# .gitlab-ci.yml
include:
  - component: $CI_SERVER_FQDN/your-group/pi-action/pi@main
    inputs:
      provider: anthropic
      model: claude-sonnet-4-5
      prompt: "Review this merge request for bugs and security issues."

workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
```

### Manual / scheduled prompt run

Trigger a pipeline manually and set a `INPUT_PROMPT` variable, or set
`prompt_file: .gitlab/prompts/pi-assistant.md`.

### Interactive `/pi` comments

Comment-driven runs require the **Pi webhook bridge** (a small service you host)
because GitLab cannot start a pipeline directly from a comment. See
[`bridge/README.md`](./bridge/README.md).

### Auth & server URL

- API base URL is derived from `CI_SERVER_URL` automatically — self-managed
  instances need no extra config.
- All inputs are passed as component inputs / `INPUT_*` CI variables.
````

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: document GitLab CI/CD usage"
```

---

# Phase 3 — Interactive webhook bridge

Goal: ship a self-hostable bridge that turns `/pi` Note webhooks into pipeline-trigger calls, giving free self-hosted GitLab the comment-driven experience. After this phase, commenting `/pi …` on an issue or MR launches a Pi pipeline.

### Task 3.1: Bridge core logic (payload validation + variable building)

**Files:**
- Create: `bridge/handler.ts`
- Test: `tests/bridge/handler.spec.ts`

We separate pure logic (verify token, detect trigger, check permission, build trigger variables) from the HTTP server so it is unit-testable.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/bridge/handler.spec.ts
import { describe, expect, test } from 'bun:test';
import { shouldTrigger, buildTriggerForm, type NoteHook } from '../../bridge/handler';

const baseHook: NoteHook = {
  object_kind: 'note',
  object_attributes: { id: 5, note: '/pi please fix', noteable_type: 'MergeRequest' },
  merge_request: { iid: 12, source_branch: 'feat' },
  user: { id: 7, username: 'alice' },
  project: { id: 42, path_with_namespace: 'group/app', default_branch: 'main' },
};

describe('bridge handler', () => {
  test('shouldTrigger true when note starts with trigger', () => {
    expect(shouldTrigger(baseHook, '/pi')).toBe(true);
  });

  test('shouldTrigger false for non-note events', () => {
    expect(shouldTrigger({ ...baseHook, object_kind: 'push' }, '/pi')).toBe(false);
  });

  test('shouldTrigger false when trigger phrase absent', () => {
    expect(shouldTrigger({ ...baseHook, object_attributes: { ...baseHook.object_attributes, note: 'hello' } }, '/pi')).toBe(false);
  });

  test('buildTriggerForm sets ref to MR source branch and passes event JSON', () => {
    const form = buildTriggerForm(baseHook, { token: 'trig', initialNoteId: 99 });
    expect(form.get('token')).toBe('trig');
    expect(form.get('ref')).toBe('feat');
    expect(form.get('variables[PI_PLATFORM]')).toBe('gitlab');
    expect(form.get('variables[PI_INITIAL_NOTE_ID]')).toBe('99');
    const ev = JSON.parse(form.get('variables[PI_GITLAB_EVENT]') as string);
    expect(ev.merge_request.iid).toBe(12);
  });

  test('buildTriggerForm uses default branch for issue notes', () => {
    const issueHook: NoteHook = {
      ...baseHook,
      object_attributes: { id: 5, note: '/pi', noteable_type: 'Issue' },
      merge_request: undefined,
      issue: { iid: 3 },
    };
    const form = buildTriggerForm(issueHook, { token: 'trig' });
    expect(form.get('ref')).toBe('main');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/bridge/handler.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the handler logic**

```typescript
// bridge/handler.ts
/**
 * @file Pure logic for the GitLab → pipeline-trigger bridge.
 */

export interface NoteHook {
  object_kind: string;
  object_attributes: {
    id?: number;
    note?: string;
    noteable_type?: 'Issue' | 'MergeRequest' | string;
    created_at?: string;
  };
  merge_request?: { iid?: number; source_branch?: string };
  issue?: { iid?: number };
  user?: { id?: number; username?: string };
  project?: { id?: number; path_with_namespace?: string; default_branch?: string };
}

export function shouldTrigger(hook: NoteHook, trigger: string): boolean {
  if (hook.object_kind !== 'note') return false;
  const note = hook.object_attributes?.note ?? '';
  return note.includes(trigger);
}

export function isMergeRequest(hook: NoteHook): boolean {
  return hook.object_attributes?.noteable_type === 'MergeRequest' || hook.merge_request !== undefined;
}

/** The git ref the triggered pipeline should run against. */
export function resolveRef(hook: NoteHook): string {
  if (isMergeRequest(hook) && hook.merge_request?.source_branch) {
    return hook.merge_request.source_branch;
  }
  return hook.project?.default_branch ?? 'main';
}

export interface TriggerOptions {
  /** Pipeline trigger token. */
  token: string;
  /** Pre-posted progress note id, if the bridge created one. */
  initialNoteId?: number;
}

/** Build the multipart form for POST /projects/:id/trigger/pipeline. */
export function buildTriggerForm(hook: NoteHook, opts: TriggerOptions): URLSearchParams {
  const form = new URLSearchParams();
  form.set('token', opts.token);
  form.set('ref', resolveRef(hook));
  form.set('variables[PI_PLATFORM]', 'gitlab');
  form.set('variables[PI_GITLAB_EVENT]', JSON.stringify(hook));
  if (opts.initialNoteId !== undefined) {
    form.set('variables[PI_INITIAL_NOTE_ID]', String(opts.initialNoteId));
  }
  return form;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/bridge/handler.spec.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add bridge/handler.ts tests/bridge/handler.spec.ts
git commit -m "feat(bridge): add pure handler logic (trigger detection, form building)"
```

---

### Task 3.2: Bridge HTTP server (Bun) with secret + permission checks

**Files:**
- Create: `bridge/server.ts`
- Test: `tests/bridge/server.spec.ts`

The server: verifies the `X-Gitlab-Token` secret, ignores non-trigger notes, checks the commenter's project access level (≥30), optionally posts a placeholder note, then calls the trigger API. GitLab calls (permission check, note, trigger) go through an injectable `GitLabClient` so the server is testable without network.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/bridge/server.spec.ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/bridge/server.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the server**

```typescript
// bridge/server.ts
/**
 * @file Standalone Bun webhook bridge: GitLab Note webhook → pipeline trigger.
 *
 * Deploy this anywhere reachable by your GitLab instance (container, VM,
 * serverless). Configure a project webhook for "Comments" pointing at /webhook
 * with the same secret token.
 */

import { shouldTrigger, buildTriggerForm, isMergeRequest, type NoteHook } from './handler';

export interface BridgeConfig {
  webhookSecret: string;
  triggerToken: string;
  trigger: string;
  minAccessLevel: number;
  postPlaceholder: boolean;
}

export interface GitLabClient {
  getAccessLevel(projectId: number, userId: number): Promise<number>;
  postNote(projectId: number, kind: 'issues' | 'merge_requests', iid: number, body: string): Promise<{ id: number }>;
  triggerPipeline(projectId: number, form: URLSearchParams): Promise<{ id: number; web_url: string }>;
}

/** Build a real GitLabClient backed by fetch + a PAT. */
export function createGitLabClient(serverUrl: string, pat: string): GitLabClient {
  const base = `${serverUrl.replace(/\/$/, '')}/api/v4`;
  const headers = { 'PRIVATE-TOKEN': pat };
  return {
    async getAccessLevel(projectId, userId) {
      const res = await fetch(`${base}/projects/${projectId}/members/all/${userId}`, { headers });
      if (res.status === 404) return 0;
      if (!res.ok) throw new Error(`member lookup failed: ${res.status}`);
      const m = (await res.json()) as { access_level?: number };
      return m.access_level ?? 0;
    },
    async postNote(projectId, kind, iid, body) {
      const res = await fetch(`${base}/projects/${projectId}/${kind}/${iid}/notes`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) throw new Error(`postNote failed: ${res.status}`);
      return (await res.json()) as { id: number };
    },
    async triggerPipeline(projectId, form) {
      const res = await fetch(`${base}/projects/${projectId}/trigger/pipeline`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) throw new Error(`trigger failed: ${res.status} ${await res.text()}`);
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
  if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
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

  const form = buildTriggerForm(hook, { token: config.triggerToken, initialNoteId });
  const pipeline = await client.triggerPipeline(projectId, form);
  return new Response(JSON.stringify({ triggered: true, pipeline: pipeline.web_url }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Bootstrap the server from environment when run directly. */
export function loadConfig(): BridgeConfig {
  const required = (name: string): string => {
    const v = process.env[name];
    if (!v) throw new Error(`Missing required env var ${name}`);
    return v;
  };
  return {
    webhookSecret: required('PI_WEBHOOK_SECRET'),
    triggerToken: required('PI_TRIGGER_TOKEN'),
    trigger: process.env.PI_TRIGGER ?? '/pi',
    minAccessLevel: parseInt(process.env.PI_MIN_ACCESS_LEVEL ?? '30', 10),
    postPlaceholder: process.env.PI_POST_PLACEHOLDER !== 'false',
  };
}

// Only start a listener when executed directly (not when imported by tests).
if (import.meta.main) {
  const config = loadConfig();
  const client = createGitLabClient(
    process.env.CI_SERVER_URL ?? required('GITLAB_SERVER_URL'),
    required('GITLAB_PAT')
  );
  function required(name: string): string {
    const v = process.env[name];
    if (!v) throw new Error(`Missing required env var ${name}`);
    return v;
  }
  const port = parseInt(process.env.PORT ?? '8080', 10);
  Bun.serve({
    port,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/health') return new Response('ok');
      if (url.pathname === '/webhook') return handleRequest(req, config, client);
      return new Response('not found', { status: 404 });
    },
  });
  console.log(`Pi bridge listening on :${port}`);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/bridge/server.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add bridge/server.ts tests/bridge/server.spec.ts
git commit -m "feat(bridge): add Bun webhook server with secret + permission checks"
```

---

### Task 3.3: Bridge Dockerfile + deploy docs + interactive pipeline rule

**Files:**
- Create: `bridge/Dockerfile`
- Create: `bridge/README.md`
- Modify: `templates/pi.gitlab-ci.yml` (add the interactive trigger rule)

- [ ] **Step 1: Create the Dockerfile**

```dockerfile
# bridge/Dockerfile
FROM oven/bun:1
WORKDIR /app
COPY bridge/handler.ts bridge/server.ts ./bridge/
EXPOSE 8080
ENV PORT=8080
CMD ["bun", "run", "bridge/server.ts"]
```

- [ ] **Step 2: Create the deploy docs**

```markdown
# bridge/README.md

# Pi Webhook Bridge (GitLab interactive `/pi`)

GitLab cannot start a pipeline directly from a comment, so this small service
receives **Note** webhooks, validates the `/pi` trigger and the commenter's
permission, optionally posts a "working on it" note, then calls the GitLab
**pipeline trigger** API. The triggered pipeline runs the Pi component with the
note payload passed via `PI_GITLAB_EVENT`.

## 1. Create a pipeline trigger token

Project → Settings → CI/CD → Pipeline trigger tokens → **Add new token**. Save
the token value as `PI_TRIGGER_TOKEN` for the bridge.

## 2. Create a Project/Personal Access Token

`api` scope. Used by the bridge for the permission check and the placeholder
note. Save as `GITLAB_PAT`.

## 3. Run the bridge

```bash
docker build -f bridge/Dockerfile -t pi-bridge .
docker run -d -p 8080:8080 \
  -e PI_WEBHOOK_SECRET=choose-a-strong-secret \
  -e PI_TRIGGER_TOKEN=glptt-... \
  -e GITLAB_PAT=glpat-... \
  -e GITLAB_SERVER_URL=https://gitlab.example.com \
  -e PI_TRIGGER=/pi \
  pi-bridge
```

Health check: `GET /health` → `ok`.

## 4. Configure the project webhook

Project → Settings → Webhooks → **Add new webhook**:
- URL: `https://your-bridge-host/webhook`
- Secret token: the same value as `PI_WEBHOOK_SECRET`
- Trigger: **Comments** (Note events). Optionally **Confidential comments**.

## 5. Add the interactive job to `.gitlab-ci.yml`

```yaml
include:
  - component: $CI_SERVER_FQDN/your-group/pi-action/pi@main
    inputs:
      provider: anthropic
      model: claude-sonnet-4-5
      prompt_file: .gitlab/prompts/pi-assistant.md
```

The `pi-agent` job is configured to run when the pipeline source is the trigger
token (interactive) **or** a merge request event (non-interactive).

## Security notes

- The bridge enforces a minimum access level (default 30 = Developer) via
  `PI_MIN_ACCESS_LEVEL`.
- The webhook secret is verified on every request (`X-Gitlab-Token`).
- The PAT must be kept secret; scope it to the single project where possible.
```

- [ ] **Step 3: Add the interactive trigger rule to the component**

In `templates/pi.gitlab-ci.yml`, add a `rules:` block to the `"pi-agent"` job so it runs for trigger-token pipelines and MR events:

```yaml
  rules:
    - if: $CI_PIPELINE_SOURCE == "trigger"
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_PIPELINE_SOURCE == "web"
    - if: $CI_PIPELINE_SOURCE == "schedule"
```

(Place it immediately under the `image:` line, before `variables:`.)

- [ ] **Step 4: Run the full bridge test suite**

Run: `bun test tests/bridge/`
Expected: PASS (handler + server tests).

- [ ] **Step 5: Commit**

```bash
git add bridge/Dockerfile bridge/README.md templates/pi.gitlab-ci.yml
git commit -m "feat(bridge): add Dockerfile, deploy docs, and interactive pipeline rules"
```

---

### Task 3.4: Final validation across the whole repo

**Files:** none (verification only)

- [ ] **Step 1: Run lint, type-check, and the full test suite**

Run: `bun run validate && bun test`
Expected: ESLint clean, `tsc --noEmit` clean, all tests green (GitHub suite unchanged + new GitLab + bridge suites).

- [ ] **Step 2: Confirm GitHub path is unaffected by simulating detection**

Run: `bun -e "process.env.GITHUB_ACTIONS='true'; const {detectPlatform}=await import('./src/platform/detect.ts'); console.log(detectPlatform());"`
Expected: prints `github`.

Run: `bun -e "process.env.GITLAB_CI='true'; const {detectPlatform}=await import('./src/platform/detect.ts'); console.log(detectPlatform());"`
Expected: prints `gitlab`.

- [ ] **Step 3: Commit any formatting fixups**

```bash
bun run format:fix
git add -A
git commit -m "chore: format and final validation for GitLab support" || echo "nothing to commit"
```

---

## Self-Review

**Spec coverage (against the decisions captured up front):**
- *Both interactive + non-interactive* → Phase 2 (non-interactive component) + Phase 3 (bridge for `/pi` comments). ✅
- *Full parity* → Task 1.5 (notes, award-emoji reactions, header/footer), Task 1.6 (diff), Task 1.7 (thread, add/update/list comments, inline diff discussions), Task 1.8 (create/update MR). All eight Pi tools route through the GitLab provider unchanged. ✅
- *Auto-detect platform* → Task 0.1 `detectPlatform`, wired in Task 0.5/0.6/1.9. ✅
- *Hand-rolled fetch + access token* → Task 1.3 `api.ts` (no new dependency; `PRIVATE-TOKEN`). ✅
- *CI_SERVER_URL for self-hosted* → Task 1.3 `apiBase()`, Task 1.4 context. ✅
- *Free self-hosted constraints* → PAT requirement documented (Task 2.3, 3.3); CI_JOB_TOKEN explicitly rejected; trigger-token bridge for comments. ✅

**Placeholder scan:** No `TBD`/`implement later`/"add error handling" steps; every code step shows complete code. Repeated `git()` helper is shown in full in both `merge-request.ts` (no cross-task "same as Task N" references). ✅

**Type consistency:** `ReactionHandle { id: number }` is introduced in Task 0.2 and used identically in Task 0.3 (GitHub wrap), 0.4 (adapter), 0.6 (orchestrator), 1.5/1.9 (GitLab). The GitLab provider returns the existing neutral `CreatePullRequestDetails`/`UpdatePullRequestDetails` types imported from `../github/tools/...` (Task 1.8 import) so `PlatformProvider` signatures match across providers. `getTemplateContext`/`postInitialComment` added to the interface (0.2) are implemented by both providers (0.3 GitHub, 1.9 GitLab) and the orchestrator mock (0.6). ✅

**Known follow-ups (intentionally out of scope, not blockers):**
- `buildHeader`/`formatExecutionTime`/`formatNumber` are duplicated between `github/comments.ts` and `gitlab/comments.ts`. A later DRY pass could extract a shared `comment-format` module parameterized by `(runUrl, modelStr, startTime)`. Kept duplicated here to avoid churn/risk in the working GitHub path.
- The GitLab component fetches pi-action source at a ref; teams wanting hermetic builds can bake a Docker image instead (documented as the `image:` input).

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-05-21-gitlab-ci-support.md`. The three phases are independently shippable/mergeable: **Phase 0** is a pure refactor (GitHub unchanged), **Phase 1** adds the GitLab provider, **Phase 2** makes it usable in a pipeline, **Phase 3** adds interactive comments.

Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?
