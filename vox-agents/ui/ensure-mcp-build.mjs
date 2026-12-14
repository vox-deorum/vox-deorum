import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// A fresh copy needs both the runtime deal metadata and the declarations used by Vue.
const mcp = new URL('../../mcp-server/', import.meta.url);
const outputs = ['deal-metadata.js', 'deal-metadata.d.ts', 'deal-schema.d.ts'];
if (outputs.some(file => !existsSync(new URL(`dist/diplomacy/deals/${file}`, mcp)))) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
    cwd: mcp,
    stdio: 'inherit',
  });
}
