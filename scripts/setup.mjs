/** Check for or install lua51, the Lua 5.1 interpreter used by scripts/tests/newspaper-reader.lua. */
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const luaSetupDir = join(repoRoot, 'scripts', 'setup', 'lua51');
const includeDir = join(luaSetupDir, 'include');
const hostSource = join(luaSetupDir, 'lua.c');
const importLibrary = join(luaSetupDir, 'lua51_Win32.lib');
const trackedDll = join(repoRoot, 'scripts', 'release', 'lua51_Win32.dll');
const luaInitStep =
  'hand step: clear LUA_INIT in this shell and in the saved environment, then run sloth setup check. apply does not change it.';

/** Print one result line on standard output. */
function say(line) {
  process.stdout.write(`${line}\n`);
}

/** Print one failure line on standard error. */
function complain(line) {
  process.stderr.write(`${line}\n`);
}

/** Join a child process's standard output and standard error. */
function combined(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

/** Return the inherited LUA_INIT value under any spelling, or undefined when it is unset. */
function inheritedLuaInit() {
  const name = Object.keys(process.env).find((key) => key.toUpperCase() === 'LUA_INIT');
  return name === undefined ? undefined : process.env[name];
}

/** Return a child environment without LUA_INIT, including mixed-case spellings, so no probe runs a start-up chunk. */
function probeEnvironment() {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    if (name.toUpperCase() === 'LUA_INIT') delete environment[name];
  }
  return environment;
}

/** Return a child environment with inherited Visual Studio prompt settings removed. */
function buildEnvironment() {
  const environment = probeEnvironment();
  const stale = new Set([
    'VSINSTALLDIR',
    'VCINSTALLDIR',
    'VISUALSTUDIOVERSION',
    'VCTOOLSINSTALLDIR',
    'VCTOOLSVERSION',
    'WINDOWSSDKDIR',
    'WINDOWSSDKVERSION',
    'WINDOWSSDKLIBVERSION',
    'WINDOWSSDK_EXECUTABLEPATH_X64',
    'WINDOWSSDK_EXECUTABLEPATH_X86',
    'FRAMEWORKDIR',
    'FRAMEWORKVERSION',
    'FRAMEWORK35VERSION',
    'INCLUDE',
    'LIB',
    'LIBPATH',
    'PLATFORM',
    'PLATFORMTARGET',
    'DEVENVDIR',
  ]);
  for (const name of Object.keys(environment)) {
    const upper = name.toUpperCase();
    if (stale.has(upper) || upper.startsWith('VSCMD_') || upper.startsWith('__VSCMD_')) {
      delete environment[name];
    }
  }
  return environment;
}

/** Run one executable and collect its text output. */
function run(executable, args, options = {}) {
  return spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, ...options });
}

/** Return the first output line that names Lua 5.1. */
function reportedVersion(result) {
  return combined(result)
    .split(/\r?\n/)
    .find((line) => line.includes('Lua 5.1'));
}

/** Probe an interpreter: it must report Lua 5.1 and run a small script. */
function probeLua(executable) {
  if (!existsSync(executable) || !statSync(executable).isFile()) {
    return { ok: false, reason: `missing at ${executable}` };
  }
  const environment = probeEnvironment();
  const version = run(executable, ['-v'], { env: environment });
  if (version.error || version.status !== 0) {
    return { ok: false, reason: `cannot start (${version.error?.message ?? `exit ${version.status}`})` };
  }
  const reported = reportedVersion(version);
  if (!reported) {
    return { ok: false, reason: `does not report Lua 5.1 (${combined(version).trim() || 'no output'})` };
  }
  const execution = run(executable, ['-e', "io.write('lua51-ok')"], { env: environment });
  const output = combined(execution).trim();
  if (execution.error || execution.status !== 0 || output !== 'lua51-ok') {
    return { ok: false, reason: `does not run a script (${output || `exit ${execution.status}`})` };
  }
  return { ok: true, version: reported.trim() };
}

/** Print the LUA_INIT hand step when the inherited environment sets it, under any spelling. */
function reportLuaInit() {
  if (inheritedLuaInit() !== undefined) say(luaInitStep);
}

/** Report the interpreter and the inherited LUA_INIT setting without changing either. */
function check(tools) {
  let failed = false;
  if (inheritedLuaInit() === undefined) {
    say('LUA_INIT: unset');
  } else {
    say('LUA_INIT: set; clear it for the test run');
    failed = true;
  }
  const result = probeLua(join(tools, 'lua51.exe'));
  if (result.ok) {
    say(`lua51: ok (${result.version})`);
  } else {
    complain(`lua51: ${result.reason}`);
    failed = true;
  }
  return failed ? 1 : 0;
}

/** Return the vcvarsall.bat path for a Visual Studio installation with the x86 C++ tools. */
function findVcvars() {
  const programFiles = process.env['ProgramFiles(x86)'] ?? process.env.ProgramFiles;
  if (!programFiles) return null;
  const vswhere = join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(vswhere)) return null;
  const found = run(vswhere, [
    '-latest',
    '-products',
    '*',
    '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property',
    'installationPath',
  ]);
  const installation = (found.stdout ?? '').trim().split(/\r?\n/).at(0);
  if (!installation) return null;
  const vcvars = join(installation, 'VC', 'Auxiliary', 'Build', 'vcvarsall.bat');
  return existsSync(vcvars) ? vcvars : null;
}

/** Build the 32-bit host in a temporary folder and copy the tracked DLL beside it. */
function buildHost(tools, target) {
  const vcvars = findVcvars();
  if (!vcvars) return { started: false };
  const work = mkdtempSync(join(tmpdir(), 'lua51-build-'));
  try {
    cpSync(includeDir, join(work, 'include'), { recursive: true });
    copyFileSync(hostSource, join(work, 'lua.c'));
    copyFileSync(importLibrary, join(work, 'lua51_Win32.lib'));
    writeFileSync(
      join(work, 'build.cmd'),
      [
        '@echo off',
        'call "%LUA51_VCVARS%" x86 >nul 2>&1',
        'if errorlevel 1 exit /b 43',
        'cl /nologo /MT /O2 /DLUA_BUILD_AS_DLL /Iinclude /Fe:lua51.exe lua.c lua51_Win32.lib',
        '',
      ].join('\r\n'),
    );
    const result = run('cmd.exe', ['/d', '/c', 'build.cmd'], {
      cwd: work,
      env: { ...buildEnvironment(), LUA51_VCVARS: vcvars },
    });
    if (result.status === 43) return { started: false };
    if (result.error || result.status !== 0) {
      return { started: true, ok: false, output: combined(result).trim() };
    }
    copyFileSync(join(work, 'lua51.exe'), target);
    copyFileSync(trackedDll, join(tools, 'lua51_Win32.dll'));
    return { started: true, ok: true };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Install lua51 from an existing build or from the tracked Lua DLL. */
function apply(tools) {
  mkdirSync(tools, { recursive: true });
  const target = join(tools, 'lua51.exe');
  const current = probeLua(target);
  if (current.ok) {
    say(`lua51: ok (${current.version})`);
    reportLuaInit();
    return 0;
  }

  const known = join(tools, 'Lua-5.1.5', 'lua.exe');
  if (existsSync(known)) {
    if (probeLua(known).ok) {
      copyFileSync(known, target);
      const copied = probeLua(target);
      if (copied.ok) {
        say(`lua51: reused ${known}`);
        reportLuaInit();
        return 0;
      }
    }
    rmSync(target, { force: true });
  }

  rmSync(target, { force: true });
  const build = buildHost(tools, target);
  if (!build.started) {
    say(
      'hand step: install the x86 Visual C++ build tools, then run sloth setup apply again. A Lua 5.1 lua51.exe placed in the tools folder is also accepted.',
    );
    reportLuaInit();
    return 0;
  }
  if (!build.ok) {
    if (build.output) complain(build.output);
    complain('lua51: build failed');
    return 1;
  }
  const built = probeLua(target);
  if (!built.ok) {
    complain(`lua51: ${built.reason}`);
    say(
      'hand step: install the Microsoft Visual C++ 2008 SP1 Redistributable (x86) that the game uses, then run sloth setup check.',
    );
    reportLuaInit();
    return 0;
  }
  say(`lua51: built ${target} from the tracked Lua DLL`);
  reportLuaInit();
  return 0;
}

/** Run the requested setup mode against SLOTH_TOOLS. */
function main() {
  const mode = process.argv[2];
  if (mode !== 'check' && mode !== 'apply') {
    complain('usage: node scripts/setup.mjs check|apply');
    return 2;
  }
  const tools = process.env.SLOTH_TOOLS;
  if (!tools) {
    complain('SLOTH_TOOLS: not set');
    return 1;
  }
  return mode === 'check' ? check(tools) : apply(tools);
}

process.exit(main());
