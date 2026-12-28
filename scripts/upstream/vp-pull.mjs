/**
 * Prepares pinned incoming changes without moving HEAD or the index: an upstream range or pull
 * requests in the DLL worktree (checkpoints stay put), or Vox Deorum's own pull requests in the root.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dll = join(root, 'civ5-dll');
/** The checkout being prepared: the DLL, or the root for Vox Deorum's own pull requests. */
let repo = dll;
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

/** Names the checkout being prepared in messages. */
function checkoutName() {
  return repo === dll ? 'DLL' : 'VD';
}

/** Checks the target checkout and refuses to prepare over existing work or an ongoing Git operation. */
function requireCleanCheckout() {
  const top = git(['rev-parse', '--show-toplevel']).stdout.trim();
  if (realpathSync(top) !== realpathSync(repo)) {
    throw new Error('civ5-dll must be an initialized Git checkout.');
  }
  for (const state of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge',
    'rebase-apply', 'sequencer', 'BISECT_START', 'index.lock']) {
    const path = git(['rev-parse', '--git-path', state]).stdout.trim();
    if (existsSync(resolve(repo, path))) throw new Error(`${checkoutName()} Git operation in progress: ${state}.`);
  }
  // The root's preparation never writes into civ5-dll, so its state there does not matter.
  const submodules = repo === dll ? 'none' : 'all';
  const status = git(['status', '--porcelain=v1', '--untracked-files=all', `--ignore-submodules=${submodules}`]).stdout;
  if (status) throw new Error(`${checkoutName()} worktree and index must be clean:\n${status}`);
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
  const parent = join(root, 'temp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'vp-pull-'));
  const index = join(directory, 'index');
  try {
    git(['read-tree', head], [0], index);
    // A tree-loaded index lacks worktree stat information. Populate it before checkout.
    git(['update-index', '--ignore-submodules', '--refresh'], [0], index);
    const args = ['read-tree', '-m', '-u', '--no-sparse-checkout', '--no-recurse-submodules', head, tree];
    // Check Git's own checkout constraints before making any worktree changes.
    git([...args, '--dry-run'], [0], index);
    git(args, [0], index);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Give an intermediate tree a commit identity for merge-tree without moving any ref. */
function temporaryCommit(tree, parents = []) {
  return git(['-c', 'user.name=VD', '-c', 'user.email=vd@example.invalid', 'commit-tree', tree,
    ...parents.flatMap(parent => ['-p', parent]), '-m', 'Temporary PR preparation']).stdout.trim();
}

/** Verify the whole selection before importing the exact commits from Sloth's local history. */
function importPRs(master, pulls) {
  if (!process.env.SLOTH_INCOMING_REPO) throw new Error('Missing SLOTH_INCOMING_REPO. Run through Evaluate PR.');
  const incoming = realpathSync(process.env.SLOTH_INCOMING_REPO);
  const listing = git(['--git-dir', incoming, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/incoming/']);
  const refs = new Map(listing.stdout.trim().split('\n').map(line => line.trim().split(' ')));
  const tip = refs.get('refs/incoming/1/branch');
  if (!tip) throw new Error('Missing prepared master tip refs/incoming/1/branch.');
  for (const [index, pull] of pulls.entries()) {
    for (const [kind, pin] of [['base', master], ['head', pull.head]]) {
      const ref = `refs/incoming/${index + 1}/${kind}`;
      const actual = refs.get(ref);
      if (actual !== pin) throw new Error(`PR #${pull.number}: expected ${ref} at ${pin}, found ${actual ?? 'no ref'}.`);
    }
  }
  git(['fetch', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance', incoming,
    tip, ...pulls.map(pull => pull.head)]);
  requireCommit(tip);
  requireCommit(master);
  if (git(['merge-base', '--is-ancestor', master, tip], [0, 1]).status) {
    throw new Error(`Pinned base ${master} is not in prepared master history (${tip}).`);
  }
  for (const pull of pulls) requireCommit(pull.head);
}

/** Prepare pinned PRs in order. Earlier heads count as integrated alongside the pinned master. */
function preparePRs(request) {
  const { source, master, pulls } = request;
  if (!hasKeys(request, ['source', 'master', 'pulls']) || (source !== 'vd' && !sources.has(source)) || !isSha(master)
    || !Array.isArray(pulls) || !pulls.length || pulls.some(p => !hasKeys(p, ['number', 'head'])
      || !Number.isSafeInteger(p.number) || p.number < 1 || !isSha(p.head))) {
    throw new Error('Expected source, master SHA and ordered pulls [{number, head SHA}].');
  }
  repo = source === 'vd' ? root : dll;
  requireCleanCheckout();
  const head = git(['rev-parse', '--verify', 'HEAD']).stdout.trim();
  importPRs(master, pulls);

  let ours = head;
  const covered = [master];
  for (const { number, head: target } of pulls) {
    // A dependent PR may have merged both newer master changes and an earlier PR.
    const bases = git(['merge-base', '--all', target, ...covered]).stdout.trim().split(/\s+/);
    let base = bases[0];
    for (const other of bases.slice(1)) {
      // Keep conflict markers in the virtual base so the candidate merge can surface the resolution.
      const [tree] = git(['merge-tree', '--write-tree', base, other], [0, 1]).stdout.split('\n');
      base = temporaryCommit(tree.trim(), [base, other]);
    }
    process.stdout.write(`${source} #${number}: ${base}..${target} (bases: ${bases.join(', ')})\n`);
    const incoming = changedPaths(base, target);
    reportPaths('Incoming paths', incoming);
    if (changedPaths(base, target, checkpoint).length) throw new Error(`PR changes ${checkpoint}.`);
    if (repo === dll) {
      reportPaths('Verify coverage manually: installed assets and inputs outside the Release build may be unused',
        incoming.filter(([, path]) => !/\.(cpp|h|hpp|inl)$/i.test(path)));
    } else if (incoming.some(([, path]) => path === 'civ5-dll')) {
      process.stdout.write(`WARNING: #${number} moves the civ5-dll pointer. The DLL changes are not applied; handle them in civ5-dll.\n`);
    }
    const merge = git(['merge-tree', '--write-tree', `--merge-base=${base}`, ours, target], [0, 1]);
    const tree = merge.stdout.split(/\s+/)[0];
    if (!isSha(tree)) throw new Error(merge.stdout + merge.stderr);
    if (merge.status || covered.length === pulls.length) {
      publish(head, merge, merge.status
        ? `Conflicts prepared through #${number}. Resolve manually. Remaining PRs: ${pulls.slice(covered.length).map(p => p.number).join(', ') || 'none'}.`
        : `PR candidate prepared${repo === dll ? '. Leave both checkpoints unchanged' : ''}.`);
      return;
    }
    ours = temporaryCommit(tree);
    covered.push(target);
  }
}

/** Validates, fetches and prepares one request, keeping checkpoint advancement with the worker. */
function main() {
  if (process.argv.length === 4 && process.argv[2] === '--pr') {
    return preparePRs(JSON.parse(readFileSync(process.argv[3], 'utf8')));
  }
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
  publish(head, merge, merge.status ? 'Conflicts prepared. Resolve them manually before advancing the checkpoint.'
    : 'Range prepared. Review all incoming changes before advancing the checkpoint.');
}

/** Check and write the proposed tree once, leaving the actual index alone. */
function publish(head, merge, message) {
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
  process.stdout.write(message + '\n');
  if (merge.status === 1) process.exitCode = 2;
}

try {
  main();
} catch (error) {
  process.stderr.write(`vp-pull: ${error.message}\nCheckpoint not advanced. Inspect the ${checkoutName()} status before retrying.\n`);
  process.exitCode = 1;
}
