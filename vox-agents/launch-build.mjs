import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const cache = join(root, 'temp', 'launch-build');
const stamp = join(cache, 'success');
const backup = join(cache, 'previous');
const services = ['bridge-service', 'mcp-server', 'vox-agents'];
const ui = 'vox-agents/ui';
const outputs = [...services.map(name => name + '/dist'), 'vox-agents/dist-ui', 'vox-agents/dist-newspaper'];
const required = [
  ...services.map(name => name + '/dist/index.js'),
  'mcp-server/dist/diplomacy/deals/deal-metadata.js',
  'mcp-server/dist/diplomacy/deals/deal-metadata.d.ts',
  'mcp-server/dist/diplomacy/deals/deal-schema.d.ts',
  'vox-agents/dist/instrumentation.js', 'vox-agents/dist-ui/index.html',
  ...['index.html', 'export.html', 'sample.json'].map(file => 'vox-agents/dist-newspaper/' + file),
];

/** Reject incomplete copies with the remedy for this launch type. */
function verifyFile(path, remedy) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) {
    throw new Error('Missing or empty build output: ' + path + '. ' + remedy);
  }
}

/** Check runtime entry points even for installations without a source manifest. */
function verify(base, entry, remedy) {
  for (const file of [...required, 'vox-agents/dist/' + entry]) {
    const path = join(base, file);
    verifyFile(path, remedy);
    if (!file.endsWith('.html')) continue;

    // Vite emits /assets/ for the dashboard and ./assets/ for the reader and exporter.
    const html = readFileSync(path, 'utf8');
    const assets = /<(?:script|link)\b[^>]*?\s(?:src|href)=["'](?:\.?\/)?(assets\/[^"'?#]+)/gi;
    for (const [, asset] of html.matchAll(assets)) {
      verifyFile(join(dirname(path), asset), remedy);
    }
  }
}

/** List files in deterministic order, leaving dependency trees out of the mirror. */
function* files(base, dir) {
  for (const item of readdirSync(join(base, dir), { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.name === 'node_modules') continue;
    if (item.isDirectory()) {
      yield* files(base, path);
    } else yield path;
  }
}

/** Mirror the workspace layout so relative MCP imports and the UI precheck stay in staging. */
function inputs() {
  const paths = ['scripts/utilities/package-newspaper-sample.mjs', 'vox-agents/launch-build.mjs',
    'vox-agents/tests/helpers/ui-deal.ts', 'vox-agents/tests/helpers/ui-strategist-turns.json'];
  for (const dir of ['', ...services]) {
    for (const file of readdirSync(join(root, dir))) {
      if (/^(package(-lock)?|tsconfig.*)\.json$/.test(file)) paths.push(join(dir, file));
    }
    if (dir) paths.push(...files(root, dir + '/src'));
  }
  paths.push(...files(root, ui), ...files(root, 'vox-agents/newspaper'));
  return paths.sort();
}

/** Detect edits and deletions, including changes that preserve the modification time. */
function fingerprint(paths) {
  const hash = createHash('sha256').update(process.version);
  for (const path of paths) hash.update(path).update('\0').update(readFileSync(join(root, path)));
  return hash.digest('hex');
}

/** Track all emitted chunks and declarations, including Vite's generated filenames. */
function inventory(base) {
  const hash = createHash('sha256');
  for (const dir of outputs) {
    if (!existsSync(join(base, dir))) return '';
    for (const path of [...files(base, dir)].sort()) {
      const stat = statSync(join(base, path));
      hash.update(JSON.stringify([path, stat.size, stat.mtimeMs]));
    }
  }
  return hash.digest('hex');
}

/** Use an OS-owned Windows pipe so a killed builder cannot leave a stale lock. */
async function acquire() {
  const key = createHash('sha256').update(root.toLowerCase()).digest('hex');
  const start = Date.now();
  let report = start;
  for (;;) {
    const lock = createServer(socket => socket.destroy());
    try {
      await new Promise((ready, fail) => {
        lock.once('error', fail);
        lock.listen('\\\\.\\pipe\\vd-build-' + key, ready);
      });
      return lock;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      if (Date.now() - start > 300000) throw new Error('Build wait exceeded five minutes. Check the other launch and retry.');
      if (Date.now() >= report) {
        process.stdout.write('Waiting for another launch to finish building this checkout...\n');
        report = Date.now() + 15000;
      }
      await delay(500);
    }
  }
}

/** Restore moved directories after a failed or interrupted promotion. */
function recover() {
  if (!existsSync(backup)) return;
  if (!existsSync(stamp)) {
    for (const dir of outputs) {
      const saved = join(backup, dir);
      if (!existsSync(saved) && !existsSync(saved + '.absent')) continue;
      rmSync(join(root, dir), { recursive: true, force: true });
      if (existsSync(saved)) renameSync(saved, join(root, dir));
    }
  }
  rmSync(backup, { recursive: true });
}

/** Keep the old directories until the new set has its success record. */
function publish(stage, digest) {
  const next = join(stage, 'success');
  writeFileSync(next, digest + inventory(stage));
  rmSync(stamp, { force: true });
  try {
    for (const dir of outputs) {
      const live = join(root, dir);
      const saved = join(backup, dir);
      mkdirSync(dirname(saved), { recursive: true });
      if (existsSync(live)) renameSync(live, saved);
      else writeFileSync(saved + '.absent', '');
      renameSync(join(stage, dir), live);
    }
    renameSync(next, stamp);
  } finally {
    recover();
  }
}

/** Run the existing workspace builds in dependency order, stopping on the first failure. */
function compile(stage, paths) {
  for (const path of paths) {
    const target = join(stage, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, path), target);
    // Keep Vue's incremental state out of shared dependency folders.
    if (path.startsWith(join('vox-agents', 'ui', 'tsconfig'))) {
      writeFileSync(target, readFileSync(target, 'utf8').replace('./node_modules/.tmp/', './.tmp/'));
    }
  }
  for (const dir of ['', ...services, ui]) {
    const modules = join(root, dir, 'node_modules');
    if (existsSync(modules)) symlinkSync(modules, join(stage, dir, 'node_modules'), 'junction');
  }
  for (const name of services) {
    process.stdout.write('Building ' + name + '...\n');
    const result = spawnSync('npm.cmd run build', {
      cwd: join(stage, name), shell: true, stdio: 'inherit',
    });
    if (result.error || result.status !== 0) {
      throw new Error(name + ' build failed. Check the compiler output above and run npm install at the repository root and in vox-agents/ui. ' +
        (result.error ?? 'Exit: ' + result.status));
    }
  }
}

/** Prepare the complete checkout once, releasing ownership before any application imports. */
export async function prepareBuild(entry, rebuild, skip) {
  if (!services.some(name => existsSync(join(root, name, 'src/index.ts')))) {
    verify(root, entry, 'Repair the Vox Deorum installation.');
    return;
  }
  const lock = await acquire();
  try {
    recover();
    if (!skip) {
      for (const tool of ['node_modules/typescript/bin/tsc', ui + '/node_modules/vue-tsc/bin/vue-tsc.js']) {
        if (!existsSync(join(root, tool))) {
          throw new Error('Missing ' + tool + '. Run npm install --include=dev at the root and with --prefix vox-agents/ui.');
        }
      }
      const paths = inputs();
      const digest = fingerprint(paths);
      if (rebuild || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== digest + inventory(root)) {
        mkdirSync(cache, { recursive: true });
        for (const name of readdirSync(cache)) {
          if (/^stage-[a-zA-Z0-9]{6}$/.test(name)) rmSync(join(cache, name), { recursive: true, force: true });
        }
        const stage = mkdtempSync(join(cache, 'stage-'));
        try {
          compile(stage, paths);
          verify(stage, entry, 'Check the workspace build scripts.');
          if (digest !== fingerprint(inputs())) throw new Error('Sources changed during compilation. Retry the launch.');
          publish(stage, digest);
        } finally {
          rmSync(stage, { recursive: true, force: true });
        }
      } else process.stdout.write('Using the last successful build.\n');
    }
    verify(root, entry, 'Launch with --rebuild.');
  } finally {
    lock.close();
  }
}
