/**
 * @file Factory that builds the CoreAdapter for the detected platform.
 */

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
