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
