/** Verify a published x64 gamecore and desktop server before changing the installation pin. */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const repo = 'CIVITAS-John/vox-populi';
/** The pin field holding each published binary's SHA-256. */
export const binaries = { sha256: 'CvGameCore_Expansion2.dll', serverSha256: 'VP64Server.exe' };

/** Run a read-only Git or GitHub CLI query without a shell. */
export function query(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Resolve the DLL checkout without falling back to the parent repository. */
export function dllCommit(root) {
  const source = join(root, 'civ5-dll');
  const top = query('git', ['-C', source, 'rev-parse', '--show-toplevel']);
  if (realpathSync(top) !== realpathSync(source)) {
    throw new Error('Initialize the civ5-dll submodule before updating its pin.');
  }
  return query('git', ['-C', source, 'rev-parse', '--verify', 'HEAD^{commit}']);
}

/** Match the full source revision and GitHub's digests of its Release assets. */
export function updateDllPin(root, dryRun = false, built) {
  const commit = dllCommit(root);
  const tag = `vd-x64-${commit}`;
  let release;
  try {
    release = JSON.parse(query('gh', ['api', `repos/${repo}/releases/tags/${tag}`]));
  } catch (error) {
    if (!error.message.includes('HTTP 404')) throw error;
    throw new Error(
      `GitHub could not find or access release ${repo}@${tag} (HTTP 404). ` +
      'Check the publish job in Build Vox Deorum x64 for this push and your repository access. ' +
      'For older pushes with only a standalone artifact, run npm run publish:dll on Windows. ' +
      'See docs/developers/distribution/releasing.md#the-pre-built-desktop-pair.'
    );
  }
  if (release.draft || release.prerelease || release.tag_name !== tag ||
      release.target_commitish !== commit) {
    throw new Error(`Expected a published, non-prerelease release ${tag} targeting ${commit}.`);
  }
  const pin = { commit };
  for (const [field, name] of Object.entries(binaries)) {
    const asset = release.assets.find(item => item.name === name);
    if (!(asset?.size > 0) || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
      throw new Error(`Expected ${name} in release ${tag} with a size and a SHA-256 digest.`);
    }
    pin[field] = asset.digest.slice(7);
  }
  const pinPath = join(root, 'scripts', 'dll-release-info.json');
  if (built && Object.keys(pin).some(field => pin[field] !== built[field])) {
    throw new Error('The published commit or digests differ from the local desktop build. Pin unchanged.');
  }
  const previous = JSON.parse(readFileSync(pinPath, 'utf8'));
  for (const [field, name] of Object.entries(binaries)) {
    if (previous.commit === commit && previous[field] && previous[field] !== pin[field]) {
      throw new Error(`The published ${name} changed for an already pinned commit.`);
    }
  }
  const changed = Object.keys(pin).some(field => previous[field] !== pin[field]);
  if (changed && !dryRun) writeFileSync(pinPath, JSON.stringify(pin, null, 2) + '\n');
  return { tag, changed, ...pin };
}

// Print the selection for review without staging or committing files.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, check: { type: 'boolean' } } });
    const result = updateDllPin(repositoryRoot, values['dry-run'] || values.check);
    if (values.check && result.changed) {
      throw new Error('Stale desktop pin. Run npm run update:dll and commit scripts/dll-release-info.json.');
    }
    const action = !result.changed ? 'Already current' : values['dry-run'] ? 'Would update' : 'Updated';
    const digests = Object.entries(binaries).map(([field, name]) => `  ${result[field]}  ${name}\n`).join('');
    process.stdout.write(`${action}: ${result.tag}\n${digests}`);
  } catch (error) {
    process.stderr.write(`update:dll: ${error.message}\n`);
    process.exitCode = 1;
  }
}
