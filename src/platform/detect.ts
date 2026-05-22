/**
 * @file Runtime CI platform detection.
 */

export type Platform = 'github' | 'gitlab';

/**
 * Detect which CI platform the action is running on.
 *
 * Precedence: explicit `PI_PLATFORM` override > `GITLAB_CI` env var.
 * Defaults to `'github'` when neither is present, preserving existing behavior.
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
