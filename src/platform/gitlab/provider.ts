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
  parseEvent,
  isMergeRequestContext,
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
  if (!ctx) {
    return instruction;
  }
  const parts = [`Issue/MR #${ctx.number}: ${ctx.title}`];
  if (ctx.body) {
    parts.push(`\nDescription:\n${ctx.body}`);
  }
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

    async createPullRequest(
      params: CreatePullRequestParams
    ): Promise<{ content: { type: 'text'; text: string }[]; details: CreatePullRequestDetails }> {
      const ctx = buildContext();
      // For a `/pi` note the eventName is 'note', so detect MR vs issue from the
      // webhook payload; fall back to the CI eventName for non-interactive runs.
      const ev = parseEvent();
      const isMR = ev ? isMergeRequestContext(ev) : ctx.eventName === 'merge_request';
      const contextType = isMR ? 'pull_request' : 'issue';
      return createMergeRequest(params, {
        contextIid: ctx.issue.number || undefined,
        contextType,
      });
    },

    async updatePullRequest(
      params: UpdatePullRequestParams
    ): Promise<{ content: { type: 'text'; text: string }[]; details: UpdatePullRequestDetails }> {
      const ctx = buildContext();
      return updateMergeRequest(params, {
        contextIid: ctx.issue.number || undefined,
      });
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
