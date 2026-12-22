import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** Stable dashboard names for telemetry roots. Never resolve a client-supplied instance path. */
export function telemetryRoots(local: string): Map<string, string> {
  const instance = process.env.VD_INSTANCE_DIR;
  if (!instance) return new Map([['', local]]);
  const roots = new Map<string, string>();
  const legacy = process.env.VD_LEGACY_TELEMETRY || path.resolve('telemetry');
  if (existsSync(legacy)) roots.set('@legacy', legacy);
  const parent = path.dirname(instance);
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const telemetry = path.join(parent, entry.name, 'telemetry');
    if (existsSync(telemetry)) roots.set('@' + entry.name, telemetry);
  }
  return roots;
}

/** MCP publishes the knowledge database last. Hide seats from interrupted or ongoing imports. */
export function importingSeat(root: string, filename: string): boolean {
  if (!process.env.VD_INSTANCE_DIR) return false;
  const game = /^(.+)-player-\d+\.db$/.exec(filename)?.[1];
  if (!game) return false;
  const knowledge = path.join(path.dirname(root), 'data', game + '.db');
  return existsSync(knowledge + '.seeding') && !existsSync(knowledge);
}

/** Resolve dashboard selections within a listed root, keeping unqualified local links working. */
export function resolveTelemetry(local: string, name: string): string | undefined {
  let root = local;
  if (process.env.VD_INSTANCE_DIR && name.startsWith('@')) {
    const [key, ...parts] = name.split(/[\\/]/);
    const selected = telemetryRoots(local).get(key);
    if (!selected) return undefined;
    root = selected;
    name = parts.join('/');
  }
  const full = path.resolve(root, name);
  const relative = path.relative(root, full);
  if (!full.endsWith('.db') || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  return importingSeat(root, path.basename(full)) ? undefined : full;
}
