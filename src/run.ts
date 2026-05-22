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
  console.error(`Unhandled error: ${msg}`);
  process.exitCode = 1;
});
