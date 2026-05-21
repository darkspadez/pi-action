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

// NOTE: The provider barrel re-export is intentionally deferred until Task 1.9
// creates src/platform/gitlab/provider.ts. Do NOT add it yet — it would break
// the build because the module does not exist.
// export { createPlatformProvider } from './provider';
