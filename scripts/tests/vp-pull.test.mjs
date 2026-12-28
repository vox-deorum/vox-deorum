/** Exercises the actual preparation command with two local, independent upstream histories. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const checkpoint = 'vd-upstreams.json';
const urls = {
  vp64: 'https://github.com/VoxPopuliTeam/VP64.git',
  vp32: 'https://github.com/VoxPopuliTeam/Vox-Populi.git',
};
// No test can reach the real upstream, even if a URL rewrite is absent.
const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };

/** Runs fixture Git commands without refreshing the index on read queries. */
function git(repo, ...args) {
  const result = spawnSync('git', ['--no-optional-locks', '-C', repo, ...args], { encoding: 'utf8', env });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}${result.stdout}`);
  return result.stdout.trimEnd();
}

/** Writes a fixture file, making its parent directory if needed. */
function write(repo, path, value) {
  const full = join(repo, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, value);
}

/** Reads text from a fixture file. */
function read(repo, path) {
  return readFileSync(join(repo, path), 'utf8');
}

/** Commits the resolved fixture work as an ordinary single-parent change. */
function commit(repo, message) {
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
  return git(repo, 'rev-parse', 'HEAD');
}

/** Initializes an independent local repository with predictable line handling. */
function init(repo) {
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'master');
  git(repo, 'config', 'core.autocrlf', 'false');
}

/** Separates edits so ordinary independent changes merge while competing edits conflict. */
function gameplay(host, first, second) {
  const separator = Array.from({ length: 10 }, (_, i) => `unchanged line ${i}\n`).join('');
  return `host=${host}\n${separator}first=${first}\n${separator}second=${second}\n`;
}

let template;

/** Builds the reusable pristine fixture with no shared VD/upstream ancestry. */
function createTemplate() {
  const parent = join(root, 'temp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'vp-pull-template-'));
  mkdirSync(join(directory, 'temp'));
  const repo = join(directory, 'civ5-dll');
  const script = join(directory, 'scripts/upstream/vp-pull.mjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(join(root, 'scripts/upstream/vp-pull.mjs'), script);
  const upstream = { vp64: join(directory, 'vp64'), vp32: join(directory, 'vp32') };
  const baseline = {};
  for (const [source, path] of Object.entries(upstream)) {
    init(path);
    write(path, 'gameplay.txt', gameplay(source, 'old', 'old'));
    write(path, 'remove.txt', 'obsolete\n');
    write(path, 'binary.bin', Buffer.from([0, 1, 2]));
    write(path, '.gitattributes', '*.crlf text eol=crlf\n');
    write(path, 'line.crlf', 'old\r\n');
    baseline[source] = commit(path, `${source} baseline`);
  }
  init(repo);
  write(repo, 'gameplay.txt', gameplay('VD host', 'old', 'old'));
  write(repo, 'remove.txt', 'obsolete\n');
  write(repo, 'binary.bin', Buffer.from([0, 1, 2]));
  write(repo, '.gitattributes', '*.crlf text eol=crlf\n');
  write(repo, 'line.crlf', 'old\r\n');
  write(repo, '.gitignore', '*.cache\n');
  write(repo, 'vd-only.txt', 'local work\n');
  write(repo, checkpoint, JSON.stringify(baseline, null, 2) + '\n');
  commit(repo, 'VD baseline');
  return { directory, baseline };
}

after(() => {
  if (template) rmSync(template.directory, { recursive: true, force: true });
});

/** Copies an isolated fixture from the pristine template and points URLs at its copies. */
function fixture(t) {
  template ??= createTemplate();
  const parent = join(root, 'temp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'vp-pull-test-'));
  cpSync(template.directory, directory, { recursive: true });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = join(directory, 'civ5-dll');
  const upstream = { vp64: join(directory, 'vp64'), vp32: join(directory, 'vp32') };
  for (const [source, path] of Object.entries(upstream)) {
    git(repo, 'config', `url.${pathToFileURL(path).href}.insteadOf`, urls[source]);
  }
  return {
    directory, repo, script: join(directory, 'scripts/upstream/vp-pull.mjs'),
    upstream, baseline: { ...template.baseline },
  };
}

/** Captures the actual Git index bytes, HEAD and checkpoint text. */
function state(repo) {
  return {
    head: git(repo, 'rev-parse', 'HEAD'),
    index: readFileSync(join(repo, '.git/index')),
    checkpoint: read(repo, checkpoint),
  };
}

/** Captures every worktree file, including ignored data, for failure comparisons. */
function files(repo) {
  return Object.fromEntries(readdirSync(repo, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.parentPath.startsWith(join(repo, '.git')))
    .map(entry => {
      const full = join(entry.parentPath, entry.name);
      return [full, readFileSync(full)];
    }));
}

/** Invokes the actual worker script and checks that it leaves managed Git state untouched. */
function run(f, request, expected = 0, flags = [], extraEnv = {}) {
  const before = state(f.repo);
  const beforeFiles = expected === 1 ? files(f.repo) : null;
  const path = join(f.directory, 'request.json');
  writeFileSync(path, JSON.stringify(request));
  const result = spawnSync(process.execPath, [f.script, ...flags, path], {
    cwd: f.directory, encoding: 'utf8', env: { ...env, SLOTH_INCOMING_REPO: f.incoming, ...extraEnv },
  });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  assert.equal(result.status, expected, output);
  const after = state(f.repo);
  assert.equal(after.head, before.head);
  assert.deepEqual(after.index, before.index);
  assert.equal(after.checkpoint, before.checkpoint);
  if (expected !== 1) {
    for (const file of ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'CHERRY_PICK_HEAD']) {
      assert.equal(existsSync(join(f.repo, '.git', file)), false, file);
    }
  }
  assert.equal(readdirSync(join(f.directory, 'temp')).length, 0);
  if (expected === 1) assert.deepEqual(files(f.repo), beforeFiles);
  return output;
}

/** Advances the selected checkpoint after manual review, then simulates Sloth landing. */
function land(f, source, target, expectedPaths) {
  const before = state(f.repo);
  const next = JSON.parse(before.checkpoint);
  next[source] = target;
  write(f.repo, checkpoint, JSON.stringify(next, null, 2) + '\n');
  const status = git(f.repo, 'status', '--porcelain=v1', '--untracked-files=all', '-z');
  const paths = status.split('\0').filter(Boolean).map(line => line.slice(3)).sort();
  assert.deepEqual(paths, [...expectedPaths, checkpoint].sort());
  const landed = commit(f.repo, `Account for ${source} through ${target}`);
  assert.equal(git(f.repo, 'rev-list', '--parents', '-n', '1', landed), `${landed} ${before.head}`);
  assert.deepEqual(JSON.parse(read(f.repo, checkpoint)), next);
  assert.equal(git(f.repo, 'status', '--porcelain'), '');
}

for (const first of ['vp64', 'vp32']) {
  const second = first === 'vp64' ? 'vp32' : 'vp64';
  test(`partial adoption in ${first} then ${second} order, pinned advances and checkpoint-only catch-up`, t => {
    const f = fixture(t);
    const a = f.upstream[first];
    const b = f.upstream[second];
    // Each upstream implements one half independently, then takes the other half.
    const firstHalf = first === 'vp64' ? gameplay(first, 'fixed', 'old') : gameplay(first, 'old', 'fixed');
    const secondHalf = second === 'vp64' ? gameplay(second, 'fixed', 'old') : gameplay(second, 'old', 'fixed');
    write(a, 'gameplay.txt', firstHalf);
    const partial = commit(a, 'Implement own half');
    write(b, 'gameplay.txt', secondHalf);
    commit(b, 'Implement own half');
    write(b, 'gameplay.txt', gameplay(second, 'fixed', 'fixed'));
    const full = commit(b, 'Take the other half');
    write(a, 'gameplay.txt', gameplay(first, 'fixed', 'fixed'));
    const catchup = commit(a, 'Take the other half');
    write(b, 'later.txt', 'belongs to the next pull\n');
    const later = commit(b, 'Later tip');

    const initial = { source: first, previous: f.baseline[first], target: partial };
    assert.match(run(f, initial), /Range prepared/);
    assert.equal(git(f.repo, 'remote'), '');
    assert.equal(read(f.repo, 'gameplay.txt'), firstHalf.replace(`host=${first}`, 'host=VD host'));
    land(f, first, partial, ['gameplay.txt']);
    const request = { source: second, previous: f.baseline[second], target: full };
    const output = run(f, request);
    assert.match(output, new RegExp(`Fetched master: ${later}`));
    assert.doesNotMatch(output, /Later tip|later\.txt/);
    assert.equal(read(f.repo, 'gameplay.txt'), gameplay('VD host', 'fixed', 'fixed'));
    assert.equal(existsSync(join(f.repo, 'later.txt')), false);
    land(f, second, full, ['gameplay.txt']);
    assert.equal(read(f.repo, 'vd-only.txt'), 'local work\n');
    assert.match(run(f, { ...request, previous: full }), /Up to date/);
    assert.equal(git(f.repo, 'status', '--porcelain=v1', '--untracked-files=all'), '');
    assert.match(run(f, request, 1), /Stale/);

    assert.match(run(f, { source: first, previous: partial, target: catchup }), /Proposed paths against HEAD:\s*\(none\)/);
    land(f, first, catchup, []);
    run(f, { source: second, previous: full, target: later });
    assert.equal(read(f.repo, 'later.txt'), 'belongs to the next pull\n');
    land(f, second, later, ['later.txt']);
    assert.equal(read(f.repo, 'gameplay.txt'), gameplay('VD host', 'fixed', 'fixed'));
  });
}

test('conflicts retain newer VP32 gameplay, host intent and binary evidence', t => {
  const f = fixture(t);
  const vp32 = f.upstream.vp32;
  write(vp32, 'gameplay.txt', gameplay('vp32', 'fixed // VP32 comment', 'newest'));
  write(vp32, 'binary.bin', Buffer.from([0, 2, 3]));
  const newest = commit(vp32, 'Newer gameplay and binary');
  run(f, { source: 'vp32', previous: f.baseline.vp32, target: newest });
  land(f, 'vp32', newest, ['gameplay.txt', 'binary.bin']);

  const vp64 = f.upstream.vp64;
  write(vp64, 'gameplay.txt', gameplay('vp64', 'fixed // equivalent VP64 comment', 'older fix'));
  write(vp64, 'binary.bin', Buffer.from([0, 4, 5]));
  const target = commit(vp64, 'Catch up partially');
  const output = run(f, { source: 'vp64', previous: f.baseline.vp64, target }, 2);
  assert.match(output, /CONFLICT/);
  assert.match(output, /Conflicts prepared/);
  assert.match(output, /[123]\s+binary\.bin/);
  assert.match(output, /[123]\s+gameplay\.txt/);
  assert.match(read(f.repo, 'gameplay.txt'), /<<<<<<< /);
  assert.deepEqual(readFileSync(join(f.repo, 'binary.bin')), Buffer.from([0, 2, 3]));
  // Prefer equivalent upstream naming while preserving newer behavior and the host.
  write(f.repo, 'gameplay.txt', gameplay('VD host', 'fixed // equivalent VP64 comment', 'newest'));
  land(f, 'vp64', target, ['gameplay.txt']);
  assert.equal(JSON.parse(read(f.repo, checkpoint)).vp32, newest);
});

test('materialization handles additions, deletes, hidden paths, binary and CRLF checkout', t => {
  const f = fixture(t);
  const source = f.upstream.vp64;
  write(source, 'added file.txt', 'new\n');
  write(source, 'data.cache', 'required data\n');
  write(source, 'container.cache/new.txt', 'new nested file\n');
  write(source, 'binary.bin', Buffer.from([0, 8, 255]));
  write(source, 'line.crlf', 'new\r\n');
  write(source, 'added.crlf', 'another\r\n');
  rmSync(join(source, 'remove.txt'));
  const target = commit(source, 'Mixed changes');
  const request = { source: 'vp64', previous: f.baseline.vp64, target };
  write(f.repo, 'data.cache', 'unrelated ignored work\n');
  assert.match(run(f, request, 1), /collides with existing untracked or ignored path "data\.cache"/);
  assert.equal(read(f.repo, 'data.cache'), 'unrelated ignored work\n');
  rmSync(join(f.repo, 'data.cache'));
  write(f.repo, 'data.cache/child.txt', 'ignored directory content\n');
  assert.match(run(f, request, 1), /collides with existing untracked or ignored path "data\.cache\/child\.txt"/);
  rmSync(join(f.repo, 'data.cache/child.txt'));
  rmdirSync(join(f.repo, 'data.cache'));
  write(f.repo, 'container.cache', 'ignored file in place of incoming directory\n');
  assert.match(run(f, request, 1), /collides with existing untracked or ignored path "container\.cache"/);
  rmSync(join(f.repo, 'container.cache'));
  write(f.repo, 'container.cache/keep.cache', 'ignored sibling\n');
  write(f.repo, 'keep.cache', 'other ignored work\n');
  const output = run(f, request);
  assert.match(output, /A\s+"added file\.txt"/);
  assert.match(output, /D\s+"remove\.txt"/);
  assert.match(output, /New path hidden by ignore rules: "data\.cache"/);
  assert.match(output, /New path hidden by ignore rules: "container\.cache\/new\.txt"/);
  assert.equal(read(f.repo, 'line.crlf'), 'new\r\n');
  assert.equal(read(f.repo, 'added.crlf'), 'another\r\n');
  assert.equal(read(f.repo, 'data.cache'), 'required data\n');
  assert.equal(read(f.repo, 'keep.cache'), 'other ignored work\n');
  assert.equal(read(f.repo, 'container.cache/keep.cache'), 'ignored sibling\n');
  assert.deepEqual(readFileSync(join(f.repo, 'binary.bin')), Buffer.from([0, 8, 255]));
  assert.equal(existsSync(join(f.repo, 'remove.txt')), false);
  assert.doesNotMatch(git(f.repo, 'status', '--porcelain=v1', '--untracked-files=all'), /data\.cache/);
  write(f.repo, '.gitignore', '*.cache\n!/data.cache\n!/container.cache/\n');
  land(f, 'vp64', target, ['added file.txt', 'data.cache', 'container.cache/new.txt', 'binary.bin', 'line.crlf', 'added.crlf', 'remove.txt', '.gitignore']);
});

test('invalid input, dirty copy, missing objects, wrong history and rewritten baseline are refused', t => {
  const f = fixture(t);
  const previous = f.baseline.vp64;
  const source = f.upstream.vp64;
  write(source, 'added.txt', 'new\n');
  const target = commit(source, 'Advance');
  const request = { source: 'vp64', previous, target };
  const usage = spawnSync(process.execPath, [f.script], { cwd: f.directory, encoding: 'utf8', env });
  assert.equal(usage.status, 1);
  assert.match(usage.stdout + usage.stderr, /Usage: node scripts\/upstream\/vp-pull\.mjs/);
  assert.match(run(f, { ...request, target: 'master' }, 1), /Request must contain/);
  assert.match(run(f, { ...request, url: 'file:///other' }, 1), /Request must contain/);
  assert.match(run(f, { ...request, previous: '1'.repeat(40) }, 1), /Stale/);
  // Dirty untracked work is refused before fetching.
  write(f.repo, 'untracked.txt', 'work\n');
  assert.match(run(f, request, 1), /must be clean/);
  rmSync(join(f.repo, 'untracked.txt'));
  write(f.repo, 'gameplay.txt', 'work\n');
  assert.match(run(f, request, 1), /must be clean/);
  write(f.repo, 'gameplay.txt', gameplay('VD host', 'old', 'old'));
  write(f.repo, 'staged.txt', 'staged work\n');
  git(f.repo, 'add', 'staged.txt');
  assert.match(run(f, request, 1), /must be clean/);
  git(f.repo, 'rm', '-f', 'staged.txt');
  write(f.repo, '.git/MERGE_HEAD', `${git(f.repo, 'rev-parse', 'HEAD')}\n`);
  assert.match(run(f, request, 1), /Git operation in progress/);
  assert.equal(existsSync(join(f.repo, '.git/MERGE_HEAD')), true);
  rmSync(join(f.repo, '.git/MERGE_HEAD'));
  assert.match(run(f, { ...request, target: '1'.repeat(40) }, 1), /cat-file/);
  const blob = git(source, 'rev-parse', `${previous}:gameplay.txt`);
  assert.match(run(f, { ...request, target: blob }, 1), /is not a commit/);
  // Known VP64 object cannot be requested under the other source key.
  assert.match(run(f, { source: 'vp32', previous: f.baseline.vp32, target }, 1), /not an ancestor/);
  const tip = git(source, 'rev-parse', 'HEAD');
  git(source, 'checkout', '-q', '--orphan', 'rewritten');
  git(source, 'rm', '-q', '-rf', '.');
  write(source, 'rewrite.txt', 'rewritten\n');
  const rewritten = commit(source, 'Rewritten history');
  git(source, 'branch', '-M', 'master');
  assert.match(run(f, { ...request, target: rewritten }, 1), /rewritten baseline/);
  assert.match(run(f, { ...request, target: tip }, 1), /not in vp64 master history/);
  const invalid = { ...f.baseline, vp64: '2'.repeat(40) };
  write(f.repo, checkpoint, JSON.stringify(invalid, null, 2) + '\n');
  commit(f.repo, 'Invalid checkpoint');
  assert.match(run(f, { ...request, previous: invalid.vp64, target: rewritten }, 1), /cat-file/);
  rmSync(join(f.repo, '.git'), { recursive: true, force: true });
  init(f.directory);
  const uninitializedPath = join(f.directory, 'uninitialized.json');
  writeFileSync(uninitializedPath, JSON.stringify(request));
  const uninitialized = spawnSync(process.execPath, [f.script, uninitializedPath], {
    cwd: f.directory, encoding: 'utf8', env: { ...env, SLOTH_INCOMING_REPO: f.incoming },
  });
  assert.equal(uninitialized.status, 1);
  assert.match(uninitialized.stdout + uninitialized.stderr, /civ5-dll must be an initialized Git checkout/);
});

test('the selected range cannot replace the VD-owned checkpoint', t => {
  const f = fixture(t);
  write(f.upstream.vp32, checkpoint, '{"upstream": true}\n');
  const target = commit(f.upstream.vp32, 'Introduce conflicting checkpoint');
  assert.match(run(f, { source: 'vp32', previous: f.baseline.vp32, target }, 1), /VD-owned vd-upstreams\.json/);
  const prRequest = prepareHistory(f, 'vp32', f.baseline.vp32, target, target);
  assert.match(run(f, prRequest, 1, ['--pr']), /PR changes vd-upstreams\.json/);
  write(f.repo, checkpoint, '{}\n');
  commit(f.repo, 'Malformed checkpoint');
  assert.match(run(f, { source: 'vp32', previous: f.baseline.vp32, target }, 1), /Invalid vd-upstreams\.json/);
});

/** Prepare numbered refs in a standalone bare repo, then disconnect the fixture upstream. */
function prepareHistory(f, source, master, first, second) {
  const repo = f.upstream[source];
  f.incoming = join(f.directory, 'incoming.git');
  git(repo, 'clone', '--bare', '--no-local', '.', f.incoming);
  git(f.incoming, 'update-ref', 'refs/incoming/1/branch', 'refs/heads/master');
  git(f.incoming, 'update-ref', 'refs/incoming/1/base', master);
  git(f.incoming, 'update-ref', 'refs/incoming/2/base', master);
  git(f.incoming, 'update-ref', 'refs/incoming/1/head', first);
  git(f.incoming, 'update-ref', 'refs/incoming/2/head', second);
  rmSync(repo, { recursive: true, force: true });
  return { source, master, pulls: [{ number: 42, head: first }, { number: 17, head: second }] };
}

test('offline stacked PRs validate every pin before merging in submission order', t => {
  const f = fixture(t);
  const source = 'vp32';
  const repo = f.upstream[source];
  write(repo, 'unrelated.txt', 'upstream only');
  const master = commit(repo, 'unrelated');
  write(repo, 'later.txt', 'later master');
  commit(repo, 'master advanced');
  git(repo, 'switch', '-c', 'stack', master);
  write(repo, 'gameplay.txt', gameplay(source, 'one', 'old'));
  const first = commit(repo, 'first');
  write(repo, 'gameplay.txt', gameplay(source, 'two', 'old'));
  const second = commit(repo, 'second');
  const request = prepareHistory(f, source, master, first, second);
  assert.match(run(f, { ...request, pulls: [{ number: 0, head: first }] }, 1, ['--pr']), /Expected source/);
  assert.match(run(f, request, 1, ['--pr'], { SLOTH_INCOMING_REPO: '' }), /Missing SLOTH_INCOMING_REPO/);
  const tip = git(f.incoming, 'rev-parse', 'refs/incoming/1/branch');
  git(f.incoming, 'update-ref', '-d', 'refs/incoming/1/branch');
  assert.match(run(f, request, 1, ['--pr']), /Missing prepared master tip/);
  git(f.incoming, 'update-ref', 'refs/incoming/1/branch', f.baseline[source]);
  assert.match(run(f, request, 1, ['--pr']), /not in prepared master history/);
  git(f.incoming, 'update-ref', 'refs/incoming/1/branch', tip);
  for (const [kind, pin] of [['base', master], ['head', second]]) {
    const ref = `refs/incoming/2/${kind}`;
    git(f.incoming, 'update-ref', ref, first);
    const failure = run(f, request, 1, ['--pr']);
    assert.ok(failure.includes(ref) && failure.includes(pin), failure);
    assert.doesNotMatch(failure, /Incoming paths/);
    git(f.incoming, 'update-ref', ref, pin);
  }
  const output = run(f, request, 0, ['--pr']);
  assert.match(output, new RegExp(`#42: ${master}\\.\\.${first}.*#17: ${first}\\.\\.${second}`, 's'));
  assert.match(output, /PR candidate prepared/);
  assert.equal(read(f.repo, 'gameplay.txt'), gameplay('VD host', 'two', 'old'));
  assert.ok(!existsSync(join(f.repo, 'unrelated.txt')));
});

test('a VD pull request applies to the root, leaving local work, the index and civ5-dll alone', t => {
  const parent = join(root, 'temp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'vp-pull-vd-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const github = join(directory, 'github');
  const repo = join(directory, 'vd');
  const script = join(repo, 'scripts/upstream/vp-pull.mjs');
  const pointer = sha => ['update-index', '--add', '--cacheinfo', `160000,${sha.repeat(40)},civ5-dll`];
  /** Commits tracked files and a civ5-dll pointer without staging the nested checkout. */
  const snapshot = (path, sha, message) => {
    git(path, 'add', '-A', '--', '.', ':(exclude)civ5-dll');
    git(path, ...pointer(sha));
    git(path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
    return git(path, 'rev-parse', 'HEAD');
  };
  init(github);
  write(github, 'app.txt', gameplay('shared', 'old', 'old'));
  mkdirSync(join(github, 'civ5-dll'));
  const base = snapshot(github, '1', 'base');
  write(github, 'app.txt', gameplay('shared', 'pr', 'old'));
  write(github, 'added.txt', 'from the PR\n');
  const head = snapshot(github, '2', 'PR');

  init(repo);
  write(repo, 'app.txt', gameplay('shared', 'old', 'local'));
  write(repo, '.gitignore', '/temp\n.tmp/\n');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(join(root, 'scripts/upstream/vp-pull.mjs'), script);
  // The DLL checkout sits at another commit than the recorded pointer and has its own work.
  const dll = join(repo, 'civ5-dll');
  init(dll);
  write(dll, 'dll.cpp', 'one\n');
  commit(dll, 'DLL');
  write(dll, 'dll.cpp', 'edited\n');
  const local = snapshot(repo, '1', 'VD with later local work');

  const incoming = join(directory, 'incoming.git');
  git(github, 'clone', '--bare', '--no-local', '.', incoming);
  for (const [ref, sha] of [['branch', base], ['base', base], ['head', head]]) {
    git(incoming, 'update-ref', `refs/incoming/1/${ref}`, sha);
  }
  write(repo, '.tmp/request.json', JSON.stringify({ source: 'vd', master: base, pulls: [{ number: 36, head }] }));
  const index = readFileSync(join(repo, '.git/index'));

  const result = spawnSync(process.execPath, [script, '--pr', join(repo, '.tmp/request.json')], {
    cwd: repo, encoding: 'utf8', env: { ...env, SLOTH_INCOMING_REPO: incoming },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /PR candidate prepared/);
  assert.match(result.stdout, /#36 moves the civ5-dll pointer/);
  assert.equal(read(repo, 'app.txt'), gameplay('shared', 'pr', 'local'));
  assert.equal(read(repo, 'added.txt'), 'from the PR\n');
  assert.equal(read(dll, 'dll.cpp'), 'edited\n');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), local);
  assert.deepEqual(readFileSync(join(repo, '.git/index')), index);
});

test('conflicting master and earlier PR bases leave the candidate for resolution', t => {
  const f = fixture(t);
  const source = 'vp32';
  const repo = f.upstream[source];
  write(repo, 'gameplay.txt', gameplay(source, 'master', 'old'));
  const master = commit(repo, 'master change');
  git(repo, 'switch', '-c', 'stack', f.baseline[source]);
  write(repo, 'gameplay.txt', gameplay(source, 'first', 'old'));
  const first = commit(repo, 'first PR');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'merge', '--no-commit', '-s', 'ours', master);
  write(repo, 'gameplay.txt', gameplay(source, 'resolved', 'old'));
  const second = commit(repo, 'resolve against master');
  const output = run(f, prepareHistory(f, source, master, first, second), 2, ['--pr']);
  assert.match(output, /Remaining PRs: none/);
  const candidate = read(f.repo, 'gameplay.txt');
  assert.match(candidate, /host=VD host/);
  assert.match(candidate, /first=first/);
  assert.match(candidate, /first=resolved/);
});
