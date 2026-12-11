/** Block real provider and sidecar processes in mock workers and mock Archivist children. */
import '../../scripts/tests/owned-loopback.mjs';
import { syncBuiltinESMExports } from 'node:module';
import { fixtureLaunch } from './helpers/launch-mock-fixture.mjs';

const children = process.getBuiltinModule('node:child_process');

/** Fail before the OS starts any unfaked program. */
function rejectUnfakedLaunch() {
  if (children[fixtureLaunch]) return;
  throw Object.assign(new Error('Mock tests must fake external process launches'), {
    code: 'ERR_TEST_UNFAKED_PROCESS',
  });
}

if (!(fixtureLaunch in children)) {
  children[fixtureLaunch] = false;
  const spawn = children.ChildProcess.prototype.spawn;
  /** Intercept spawn, fork, exec and execFile at their common entry point. */
  children.ChildProcess.prototype.spawn = function (options) {
    rejectUnfakedLaunch();
    return spawn.call(this, options);
  };
  for (const name of ['spawnSync', 'execSync', 'execFileSync']) {
    const original = children[name];
    /** Apply the same rule to the synchronous APIs. */
    children[name] = function (...args) {
      rejectUnfakedLaunch();
      return original.apply(this, args);
    };
  }
  syncBuiltinESMExports();
}
