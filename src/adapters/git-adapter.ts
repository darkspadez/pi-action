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
