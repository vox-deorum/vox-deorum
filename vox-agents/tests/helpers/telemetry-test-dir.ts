import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Return a distinct telemetry path for this Vitest invocation. */
export function createTestTelemetryPath(): string {
  return join(tmpdir(), `vox-agents-telemetry-test-${randomUUID()}`);
}
