import '../../scripts/tests/owned-loopback.mjs';

// In-process servers must return startup failures and stop without exiting the worker.
process.env.NODE_ENV = 'test';
delete process.env.MCP_SHUTDOWN_URL_FILE;
