/** Publish a checked desktop build from the committed DLL source on a maintainer's machine. */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { binaries, dllCommit, query, repo, updateDllPin } from './update-dll-pin.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Require both build jobs on the exact pushed revision. */
function checkBuild(commit) {
  const runs = `actions/workflows/build_vd.yml/runs?event=push&branch=vox-deorum-vp64&head_sha=${commit}`;
  const [run] = JSON.parse(query('gh', ['api', `repos/${repo}/${runs}`])).workflow_runs;
  if (run?.conclusion !== 'success') throw new Error(`Wait for Build Vox Deorum x64 to pass on ${commit}.`);
  const { jobs } = JSON.parse(query('gh', ['api', `repos/${repo}/actions/runs/${run.id}/jobs`]));
  for (const name of ['build (debug)', 'build (release)']) {
    if (!jobs.some(job => job.name === name && job.head_sha === commit && job.conclusion === 'success')) {
      throw new Error(`Missing successful ${name} on ${commit}.`);
    }
  }
}

/** Refuse existing tags and releases, including drafts without tags. */
function checkAvailable(tag) {
  const refs = query('gh', ['api', `repos/${repo}/git/matching-refs/tags/${tag}`]);
  const release = spawnSync('gh', ['release', 'view', tag, '-R', repo, '--json', 'tagName'], { encoding: 'utf8' });
  if (release.error) throw release.error;
  if (JSON.parse(refs).length || release.status === 0) {
    throw new Error(`${tag} already exists. For a published desktop bundle run npm run update:dll.`);
  }
  if (release.stderr.trim() !== 'release not found') throw new Error(release.stderr.trim());
}

/** Keep uncommitted files and previous build products out of the release. */
function publish(dryRun) {
  const commit = dllCommit(root);
  const tag = `vd-x64-${commit}`;
  process.stdout.write(`Checking ${repo}@${tag}\n`);
  checkBuild(commit);
  checkAvailable(tag);
  if (!dryRun && query('gh', ['api', `repos/${repo}`, '--jq', '.permissions.push']) !== 'true') {
    throw new Error(`Sign in with gh using an account with write access to ${repo}.`);
  }
  const temp = join(root, 'temp');
  mkdirSync(temp, { recursive: true });
  const stage = mkdtempSync(join(temp, 'vd-'));
  const source = join(stage, 'src');
  const build = join(stage, 'build');
  try {
    query('git', ['clone', '--shared', '--no-checkout', join(root, 'civ5-dll'), source]);
    query('git', ['-C', source, 'checkout', '--detach', commit]);
    execFileSync('python', ['-B', 'build_vd.py', '--release', '--desktop'], {
      cwd: source, stdio: 'inherit', env: { ...process.env, VD_BUILD_DIR: build },
    });
    const bin = join(build, 'release', 'desktop', 'bin');
    const files = [...Object.values(binaries), 'CvGameCore_Expansion2.pdb'].map(name => join(bin, name));
    const built = { commit };
    for (const file of files) {
      if (!statSync(file).size) throw new Error(`Empty release asset: ${file}`);
    }
    for (const [field, name] of Object.entries(binaries)) {
      built[field] = createHash('sha256').update(readFileSync(join(bin, name))).digest('hex');
      process.stdout.write(`${built[field]}  ${name}\n`);
    }
    if (dryRun) return;
    if (dllCommit(root) !== commit) throw new Error('civ5-dll changed during the build. Publication stopped.');
    checkAvailable(tag);
    execFileSync('gh', ['release', 'create', tag, '-R', repo, '--target', commit, '--latest=false',
      '--title', tag, '--notes', 'VD x64 desktop Release', ...files], { stdio: 'inherit' });
    updateDllPin(root, false, built);
    process.stdout.write(`Pinned ${tag}. Review scripts/dll-release-info.json and civ5-dll before committing.\n`);
  } finally {
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}

try {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' } } });
  publish(values['dry-run']);
} catch (error) {
  process.stderr.write(`publish:dll: ${error.message}\n`);
  process.exitCode = 1;
}
