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
