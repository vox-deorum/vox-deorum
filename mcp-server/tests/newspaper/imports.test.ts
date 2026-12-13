import { describe, expect, it } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import ts from 'typescript';

const newspaperSource = new URL('../../src/newspaper/', import.meta.url);

/** Collect the runtime imports of a module graph, so type-only schema dependencies remain allowed. */
async function runtimeGraph(starts: URL[]): Promise<{ modules: Set<string>; packages: Set<string> }> {
  const modules = new Set<string>();
  const packages = new Set<string>();
  /** Follow emitted relative imports and record package imports. */
  async function inspect(url: URL): Promise<void> {
    if (modules.has(url.href)) return;
    modules.add(url.href);
    const source = await readFile(url, 'utf8');
    const emitted = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
    for (const { fileName } of ts.preProcessFile(emitted).importedFiles) {
      if (fileName.startsWith('.')) await inspect(new URL(fileName.replace(/\.js$/, '.ts'), url));
      else packages.add(fileName);
    }
  }
  for (const start of starts) await inspect(start);
  return { modules, packages };
}

/** List the TypeScript modules in one newspaper folder. */
async function folderModules(folder: string): Promise<URL[]> {
  const directory = new URL(`${folder}/`, newspaperSource);
  return (await readdir(directory)).filter(name => name.endsWith('.ts')).map(name => new URL(name, directory));
}

describe('offline import boundary', () => {
  it('should keep contracts, evidence and visibility free of live services, getters, tools and Vox Agents', async () => {
    const starts = (await Promise.all(['contracts', 'evidence', 'visibility'].map(folderModules))).flat();
    expect(starts.length).toBeGreaterThan(10);
    const { modules, packages } = await runtimeGraph(starts);
    for (const module of modules) {
      expect(new URL(module).pathname)
        .not.toMatch(/\/src\/(?:server\.ts|knowledge\/(?:store\.ts|getters\/)|newspaper\/archive\/live-store\.ts|tools\/|bridge\/)/);
      expect(new URL(module).pathname).toMatch(/\/mcp-server\/src\//);
    }
    for (const name of packages) expect(name).not.toMatch(/vox-agents/);
    // Contracts are read without a database, so they load no database runtime either.
    const contracts = await runtimeGraph(await folderModules('contracts'));
    for (const name of contracts.packages) expect(name).not.toMatch(/^(?:kysely|better-sqlite3)$/);
  });

  it('should keep every MCP source module, including its type imports, free of Vox Agents', async () => {
    const source = new URL('../../src/', import.meta.url);
    const files = (await readdir(source, { recursive: true })).filter(name => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      const url = new URL(file.replaceAll('\\', '/'), source);
      // Read the source itself rather than the emitted module, so `import type` specifiers are checked too.
      for (const { fileName } of ts.preProcessFile(await readFile(url, 'utf8')).importedFiles) {
        expect(fileName, file).not.toMatch(/vox-agents/);
        if (fileName.startsWith('.')) expect(new URL(fileName, url).pathname, file).toMatch(/\/mcp-server\//);
      }
    }
  });
});
