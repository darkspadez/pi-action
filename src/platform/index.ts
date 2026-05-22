/**
 * @file Platform module barrel export.
 *
 * Re-exports platform types and the GitHub platform provider.
 */

export {
  type PlatformContext,
  type PlatformProvider,
  type ReactionHandle,
  type IssueOrPRThread,
  type ThreadComment,
  type ReviewComment,
  type GetIssueOrPRThreadParams,
  type CreatePullRequestParams,
  type CreatePullRequestDetails,
  type UpdatePullRequestParams,
  type UpdatePullRequestDetails,
  type CreateReactionType,
  type AddIssueCommentParams,
  type AddIssueCommentDetails,
  type UpdateCommentParams,
  type UpdateCommentDetails,
  type CreateInlineCommentParams,
  type CreateInlineCommentDetails,
  type ListCommentsParams,
  type ListCommentsDetails,
} from './types';

import { createPlatformProvider as createGithubProvider } from './github/provider';
import { createPlatformProvider as createGitlabProvider } from './gitlab/provider';
import type { Platform } from './detect';
import type { CoreAdapter } from '../types';
import type { PlatformProvider } from './types';

/**
 * Create the platform provider for the detected platform.
 */
export function createPlatformProvider(platform: Platform, core: CoreAdapter): PlatformProvider {
  if (platform === 'gitlab') {
    return createGitlabProvider(core);
  }
  return createGithubProvider(core);
}
