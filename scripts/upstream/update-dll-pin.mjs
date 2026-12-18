/** Verify a published x64 gamecore before changing the installation pin. */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const repo = 'CIVITAS-John/vox-populi';

/** Run a read-only Git or GitHub CLI query without a shell. */
function query(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Match the full source revision and GitHub's digest of its Release asset. */
export function updateDllPin(root, dryRun = false) {
  const source = join(root, 'civ5-dll');
  const top = query('git', ['-C', source, 'rev-parse', '--show-toplevel']);
  if (realpathSync(top) !== realpathSync(source)) {
    throw new Error('Initialize the civ5-dll submodule before updating its pin.');
  }
  const commit = query('git', ['-C', source, 'rev-parse', '--verify', 'HEAD^{commit}']);
  const tag = `vd-x64-${commit}`;
  let release;
  try {
    release = JSON.parse(query('gh', ['api', `repos/${repo}/releases/tags/${tag}`]));
  } catch (error) {
    if (!error.message.includes('HTTP 404')) throw error;
    throw new Error(
      `GitHub could not find or access release ${repo}@${tag} (HTTP 404). ` +
      'CI uploads an artifact only. Check repository access or publish the matching build ' +
      'as described in docs/developers/distribution/releasing.md#the-pre-built-dll.'
    );
  }
  const asset = release.assets.find(item => item.name === 'CvGameCore_Expansion2.dll');
  if (release.draft || release.prerelease || release.tag_name !== tag ||
      release.target_commitish !== commit || !(asset?.size > 0) ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw new Error(`Expected a published x64 DLL for ${commit} with a SHA-256 digest.`);
  }
  const pinPath = join(root, 'scripts', 'dll-release-info.json');
  const pin = { commit, sha256: asset.digest.slice(7) };
  const previous = JSON.parse(readFileSync(pinPath, 'utf8'));
  if (previous.commit === commit && previous.sha256 !== pin.sha256) {
    throw new Error('The published DLL changed for an already pinned commit.');
  }
  const changed = previous.commit !== commit;
  if (changed && !dryRun) writeFileSync(pinPath, JSON.stringify(pin, null, 2) + '\n');
  return { tag, changed, ...pin };
}

// Print the selection for review without staging or committing files.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' } } });
    const result = updateDllPin(repositoryRoot, values['dry-run']);
    const action = !result.changed ? 'Already current' : values['dry-run'] ? 'Would update' : 'Updated';
    process.stdout.write(`${action}: ${result.tag} (${result.sha256})\n`);
  } catch (error) {
    process.stderr.write(`update:dll: ${error.message}\n`);
    process.exitCode = 1;
  }
}
