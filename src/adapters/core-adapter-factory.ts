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
