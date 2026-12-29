/**
 * Tests for the recordings folder of scripts/linux/run-batch.sh. A fake docker or apptainer stands
 * in for the runtime: it runs the launcher's in-image check against host folders and records what a
 * worker would be started with.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launchMockFixture } from '../../helpers/launch-mock-fixture.mjs';

const linux = join(import.meta.dirname, '..', '..', '..', '..', 'scripts', 'linux');

/** Git Bash on Windows, where a bare `bash` may be WSL's. */
const bash = process.platform === 'win32'
  ? resolve(launchMockFixture(() => execFileSync('git', ['--exec-path'], { encoding: 'utf8' })).trim(), '..', '..', '..', 'bin', 'bash.exe')
  : 'bash';

// The check call runs the launcher's script with the image paths pointed at host folders. Any other call is a worker.
const fakeRuntime = `#!/usr/bin/env bash
args=("$@")
mount='' script='' probe=''
for ((i = 0; i < \${#args[@]}; i++)); do
  case \${args[i]} in
    *:/recordings) mount=\${args[i]%:/recordings} ;;
    -c) script=\${args[i+1]}; probe=\${args[i+3]} ;;
  esac
done
if [[ -z $script ]]; then
  if [[ $0 == */apptainer && -n $OPENAI_API_KEY ]]; then
    [[ $APPTAINERENV_OPENAI_API_KEY == "$OPENAI_API_KEY" ]] || exit 6
  fi
  printf '%s\\n' "$@" > "$FAKE_WORKER"
  exit 0
fi
script=\${script//\\/recordings/\${FAKE_VIEW:-$mount}}
script=\${script//\\/opt\\/vd\\/batch.sh/$FAKE_BATCH}
if [[ -n \${FAKE_READONLY:-} ]]; then
  mktemp() { return 1; }
  export -f mktemp
fi
exec bash -c "$script" vd-check "$probe"
`;

let root: string;
let recordings: string;
let worker: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd-run-batch-'));
  recordings = join(root, 'recordings');
  worker = join(root, 'worker-args');
  await mkdir(join(root, 'bin'));
  await mkdir(join(root, 'empty'));
  for (const name of ['docker', 'apptainer']) {
    await writeFile(join(root, 'bin', name), fakeRuntime);
    await chmod(join(root, 'bin', name), 0o755);
  }
  await writeFile(join(root, 'old-batch.sh'), '--seed) seed=$2 ;;\n');
  await writeFile(join(root, 'play.json'), '{}');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Start one named worker through the real launcher with the fake runtime first on PATH. */
function launch(runtime: string, extra: string[], fake: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, FAKE_WORKER: worker, FAKE_BATCH: join(linux, 'batch.sh').replaceAll('\\', '/') };
  // Exercise the offline path even on a developer machine with provider keys.
  for (const key of Object.keys(env)) {
    if (/_API_KEY$|^OPENAI_COMPATIBLE_URL$|^LLM_.*_TIMEOUT_MS$/i.test(key)) delete env[key];
  }
  Object.assign(env, fake);
  const path = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[path] = `${join(root, 'bin')}${delimiter}${env[path]}`;
  return launchMockFixture(() => spawnSync(bash,
    [join(linux, 'run-batch.sh').replaceAll('\\', '/'), runtime, '--name', 'hard-ai', '--config', 'play.json', ...extra],
    { cwd: root, env, encoding: 'utf8' }));
}

/** The arguments the worker was started with, or undefined when none started. */
async function workerArgs(): Promise<string[] | undefined> {
  return readFile(worker, 'utf8').then(text => text.trimEnd().split('\n'), () => undefined);
}

describe.each([['docker', '-v'], ['apptainer', '--bind']])('run-batch.sh recordings with %s', (runtime, mountOption) => {
  it('checks the folder, mounts it and tells the image to publish there', async () => {
    const result = launch(runtime, ['--recordings', 'recordings']);
    expect(result.status, result.stderr).toBe(0);
    const args = (await workerArgs())!;
    const mount = args.find(arg => arg.endsWith(':/recordings'))!;
    expect(mount).toMatch(/\/recordings:\/recordings$/);
    expect(args[args.indexOf(mount) - 1]).toBe(mountOption);
    expect(args.slice(args.indexOf('--recordings'), args.indexOf('--recordings') + 2)).toEqual(['--recordings', '/recordings']);
    expect(await readdir(recordings)).toEqual([]);
  });

  it.each([
    ['an image built before this option', { FAKE_BATCH: 'old-batch.sh' }, /Refresh the image/],
    ['a runtime that mounts an empty folder', { FAKE_VIEW: 'empty' }, /does not see the files/],
    ['a folder the container cannot write', { FAKE_READONLY: '1' }, /cannot write the recordings folder/],
  ])('stops before any game for %s', async (_case, fake, message) => {
    const result = launch(runtime, ['--recordings', 'recordings'], fake as Record<string, string>);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(message);
    expect(await workerArgs()).toBeUndefined();
    expect(await readdir(recordings)).toEqual([]);
  });

  it('needs no recordings folder', async () => {
    const result = launch(runtime, []);
    expect(result.status, result.stderr).toBe(0);
    const args = (await workerArgs())!;
    expect(args.filter(arg => arg.includes('recordings'))).toEqual([]);
    if (runtime === 'docker') expect(args[args.indexOf('--network') + 1]).toBe('none');
  });

  it('forwards a provider key without putting its value in the worker arguments', async () => {
    const key = 'fake provider key';
    const result = launch(runtime, [], { OPENAI_API_KEY: key });
    expect(result.status, result.stderr).toBe(0);
    const args = (await workerArgs())!;
    expect(args.join(' ')).not.toContain(key);
    if (runtime === 'docker') {
      expect(args).not.toContain('--network');
      expect(args[args.indexOf('OPENAI_API_KEY') - 1]).toBe('-e');
    }
  });
});
