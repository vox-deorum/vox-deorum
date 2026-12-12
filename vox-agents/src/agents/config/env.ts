import { resolve } from 'node:path';

/** Return the runtime environment file path unless the test runner disabled it. */
export function getEnvFilePath(): string | undefined {
  return process.env.VD_SKIP_ENV_FILE === '1' ? undefined : resolve('.env');
}
