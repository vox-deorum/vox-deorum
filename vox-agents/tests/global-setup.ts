import { rm } from 'node:fs/promises';
import type { TestProject } from 'vitest/node';

/** Remove this invocation's telemetry only after the workers release their SQLite handles. */
export function setup(project: TestProject): () => Promise<void> {
  const directory = project.config.env!.TELEMETRY_DIR;
  return async () => {
    try {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      console.warn(`Failed to clean test telemetry directory ${directory}:`, error);
    }
  };
}
