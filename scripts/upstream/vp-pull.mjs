/** Prepares a pinned upstream range in the DLL worktree without advancing its checkpoint. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const repo = join(root, 'civ5-dll');
const sources = new Map([
  ['vp64', 'https://github.com/VoxPopuliTeam/VP64.git'],
  ['vp32', 'https://github.com/VoxPopuliTeam/Vox-Populi.git'],
]);
const checkpoint = 'vd-upstreams.json';
const sha = /^[0-9a-f]{40}$/;

/** Runs Git with optional locks disabled, using a disposable index only when supplied. */
function git(args, accepted = [0], index) {
  const env = { ...process.env };
  if (index) env.GIT_INDEX_FILE = index;
  const result = spawnSync('git', ['--no-optional-locks', '-C', repo, ...args], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env,
  });
  if (result.error) throw result.error;
  if (!accepted.includes(result.status)) {
    throw new Error(`git ${args.join(' ')} failed:\n${result.stderr}${result.stdout}`);
  }
  return result;
}

/** Checks that a JSON object has exactly the expected fields. */
function hasKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** Checks a complete SHA, without accepting a tag, abbreviation or revision expression. */
function isSha(value) {
  return typeof value === 'string' && sha.test(value);
}

/** Checks that the requested object is itself a commit. */
function requireCommit(value) {
  if (git(['cat-file', '-t', value]).stdout.trim() !== 'commit') {
    throw new Error(`${value} is not a commit.`);
  }
}

/** Checks the DLL checkout and refuses to prepare over existing work or an ongoing Git operation. */
function requireCleanCheckout() {
  const top = git(['rev-parse', '--show-toplevel']).stdout.trim();
  if (realpathSync(top) !== realpathSync(repo)) {
    throw new Error('civ5-dll must be an initialized Git checkout.');
  }
  for (const state of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge',
    'rebase-apply', 'sequencer', 'BISECT_START', 'index.lock']) {
    const path = git(['rev-parse', '--git-path', state]).stdout.trim();
    if (existsSync(resolve(repo, path))) throw new Error(`DLL Git operation in progress: ${state}.`);
  }
  const status = git(['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none']).stdout;
  if (status) throw new Error(`DLL worktree and index must be clean:\n${status}`);
}

/** Lists net changed paths, including additions and deletions, without rename abbreviation. */
function changedPaths(from, to, ...paths) {
  const fields = git(['diff', '--name-status', '-z', '--no-renames', from, to, '--', ...paths]).stdout.split('\0');
  const changes = [];
  for (let i = 0; i < fields.length - 1; i += 2) changes.push([fields[i], fields[i + 1]]);
  return changes;
}

/** Reports a path inventory without losing spaces or unusual characters in names. */
function reportPaths(title, changes) {
  process.stdout.write(`${title}:\n${changes.map(([status, path]) => `${status}\t${JSON.stringify(path)}\n`).join('') || '(none)\n'}`);
}

/** Refuses to overwrite untracked files, including ignored files that read-tree can replace. */
function requireNoCollisions(changes) {
  const additions = changes.filter(([status]) => status === 'A').map(([, path]) => path);
  if (!additions.length) return;
  const ignoreCase = git(['config', '--bool', 'core.ignoreCase'], [0, 1]).stdout.trim() === 'true';
  const normalize = path => (ignoreCase ? path.toLowerCase() : path).replace(/\/$/, '');
  // Omitting --exclude-standard includes ignored paths, regardless of ignore rules in the proposed tree.
  const untracked = git(['ls-files', '--others', '-z']).stdout.split('\0').filter(Boolean);
  for (const path of additions) {
    const added = normalize(path);
    const collision = untracked.find(file => {
      const existing = normalize(file);
      return added === existing || added.startsWith(`${existing}/`) || existing.startsWith(`${added}/`);
    });
    if (collision) throw new Error(`Proposed path ${JSON.stringify(path)} collides with existing untracked or ignored path ${JSON.stringify(collision)}.`);
  }
}

/** Materializes a merge tree using Git checkout conversions and its normal preflight checks. */
function materialize(head, tree) {
  const parent = join(root, '.tmp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'vp-pull-'));
  const index = join(directory, 'index');
  try {
    git(['read-tree', head], [0], index);
    // A tree-loaded index lacks worktree stat information. Populate it before checkout.
    git(['update-index', '--refresh'], [0], index);
    const args = ['read-tree', '-m', '-u', '--no-sparse-checkout', head, tree];
    // Check Git's own checkout constraints before making any worktree changes.
    git([...args, '--dry-run'], [0], index);
    git(args, [0], index);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Validates, fetches and prepares one request, keeping checkpoint advancement with the worker. */
function main() {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/upstream/vp-pull.mjs <request.json>');
  const request = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  if (!hasKeys(request, ['source', 'previous', 'target']) || !sources.has(request.source)
    || !isSha(request.previous) || !isSha(request.target)) {
    throw new Error('Request must contain source (vp64 or vp32), previous and target (full lowercase commit SHAs).');
  }
  const { source, previous, target } = request;
  requireCleanCheckout();
  const head = git(['rev-parse', '--verify', 'HEAD']).stdout.trim();
  const checkpoints = JSON.parse(git(['show', `${head}:${checkpoint}`]).stdout);
  if (!hasKeys(checkpoints, [...sources.keys()]) || !Object.values(checkpoints).every(isSha)) {
    throw new Error(`Invalid ${checkpoint} in HEAD.`);
  }
  if (checkpoints[source] !== previous) {
    throw new Error(`Stale ${source} request: HEAD checkpoint is ${checkpoints[source]}, requested previous is ${previous}.`);
  }

  git(['fetch', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance', sources.get(source), 'refs/heads/master']);
  const tip = git(['rev-parse', '--verify', 'FETCH_HEAD']).stdout.trim();
  requireCommit(previous);
  requireCommit(target);
  if (git(['merge-base', '--is-ancestor', previous, target], [0, 1]).status !== 0) {
    throw new Error(`Previous checkpoint ${previous} is not an ancestor of target ${target}. Missing range or rewritten baseline.`);
  }
  if (git(['merge-base', '--is-ancestor', target, tip], [0, 1]).status !== 0) {
    throw new Error(`Target ${target} is not in ${source} master history (${tip}).`);
  }
  process.stdout.write(`${source}: ${previous}..${target}\nDLL HEAD: ${head}\nFetched master: ${tip}\n`);
  if (previous === target) {
    process.stdout.write('Up to date.\n');
    return;
  }
  process.stdout.write(`Incoming commits:\n${git(['log', '--oneline', `${previous}..${target}`]).stdout}`);
  reportPaths('Incoming paths', changedPaths(previous, target));
  if (changedPaths(previous, target, checkpoint).length) {
    throw new Error(`Upstream changes the VD-owned ${checkpoint}.`);
  }

  const merge = git(['merge-tree', '--write-tree', `--merge-base=${previous}`, head, target], [0, 1]);
  const [tree, ...details] = merge.stdout.trimEnd().split('\n');
  if (!isSha(tree.trim())) throw new Error(`No proposed merge tree:\n${merge.stdout}${merge.stderr}`);
  const proposed = tree.trim();
  if (changedPaths(head, proposed, checkpoint).length) {
    throw new Error(`Proposed tree changes the VD-owned ${checkpoint}.`);
  }
  const changes = changedPaths(head, proposed);
  reportPaths('Proposed paths against HEAD', changes);
  if (merge.status === 1) {
    process.stdout.write(`Unresolved conflict paths, stages and messages:\n${details.join('\n')}\n${merge.stderr}`);
  }
  requireNoCollisions(changes);
  materialize(head, proposed);
  for (const [status, path] of changes) {
    if (status === 'A' && git(['check-ignore', '--no-index', '--', `./${path}`], [0, 1]).status === 0) {
      process.stdout.write(`WARNING: New path hidden by ignore rules: ${JSON.stringify(path)}\n`);
    }
  }
  if (merge.status === 1) {
    process.stdout.write('Conflicts prepared. Resolve them manually before advancing the checkpoint.\n');
    process.exitCode = 2;
  } else {
    process.stdout.write('Range prepared. Review all incoming changes before advancing the checkpoint.\n');
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`vp-pull: ${error.message}\nCheckpoint not advanced. Inspect the DLL status before retrying.\n`);
  process.exitCode = 1;
}
