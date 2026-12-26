/**
 * Keeps the Claude Agent SDK able to start queries while a sandboxed bash command runs.
 */

/**
 * Remove the version variable that the SDK sets in `process.env` at the start of every query.
 *
 * While any just-bash command runs, `process.env` is a proxy that rejects assigning a variable that
 * already exists, even from code outside the sandbox. A query that starts then, for example for
 * another seat, fails with "'process.env' only accepts a configurable, writable, and enumerable data
 * descriptor". Creating a variable works, so remove this one right after each query starts. The CLI
 * process already has its copy.
 */
export function clearAgentSdkVersion(): void {
  delete process.env.CLAUDE_AGENT_SDK_VERSION;
}

// Vox Agents may itself run under a process that set the variable.
clearAgentSdkVersion();
