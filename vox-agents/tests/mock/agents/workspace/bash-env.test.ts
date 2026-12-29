/** Host libraries and the bash sandbox share the same Node process. */
import { DefenseInDepthBox, SecurityViolationError } from 'just-bash';
import { afterEach, expect, it, vi } from 'vitest';

const key = 'VD_TEST_BASH_ENV';

afterEach(() => {
  DefenseInDepthBox.resetInstance();
  vi.unstubAllEnvs();
});

it('lets the host overwrite an existing variable while blocking the same write in bash', async () => {
  vi.stubEnv(key, 'before');
  const handle = DefenseInDepthBox.getInstance(true).activate();
  try {
    // The Claude Agent SDK writes its version on every query, including retries.
    process.env[key] = 'host';
    const child = Object.create(process.env);
    child[key] = 'child';
    expect(child[key]).toBe('child');
    await expect(handle.run(async () => {
      process.env[key] = 'sandbox';
    })).rejects.toBeInstanceOf(SecurityViolationError);
    expect(process.env[key]).toBe('host');
  } finally {
    handle.deactivate();
  }
});

it('records sandbox writes in audit mode without reporting the host write', async () => {
  vi.stubEnv(key, 'before');
  const box = DefenseInDepthBox.getInstance({ auditMode: true });
  const handle = box.activate();
  try {
    process.env[key] = 'host';
    await handle.run(async () => {
      process.env[key] = 'audited';
    });
    expect(process.env[key]).toBe('audited');
    expect(box.getStats().violations.filter(v => v.path === `process.env.${key}`)).toHaveLength(1);
  } finally {
    handle.deactivate();
  }
});
