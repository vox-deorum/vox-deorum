/**
 * Test that a Claude Code query can start while another agent's bash command runs.
 */

import { Bash } from 'just-bash';
import { afterEach, expect, it } from 'vitest';
import { clearAgentSdkVersion } from '../../../../../src/agents/models/providers/claude-code-env.js';

/** What the Claude Agent SDK does at the start of every query. */
const startQuery = () => { process.env.CLAUDE_AGENT_SDK_VERSION = '1.0.0'; };

afterEach(clearAgentSdkVersion);

it('lets the SDK set its version again while a bash command runs', async () => {
  startQuery();
  clearAgentSdkVersion();
  const command = new Bash().exec('sleep 0.2');
  await new Promise((resolve) => setTimeout(resolve, 50));
  try {
    expect(startQuery).not.toThrow();
  } finally {
    await command;
  }
});
