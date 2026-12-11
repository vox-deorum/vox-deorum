const children = process.getBuiltinModule('node:child_process');
export const fixtureLaunch = Symbol.for('vox-deorum.test.fixture-launch');

/** Allow one synchronous launch call made by a test fixture. */
export function launchMockFixture(launch) {
  const previous = children[fixtureLaunch];
  children[fixtureLaunch] = true;
  try {
    return launch();
  } finally {
    if (previous === undefined) delete children[fixtureLaunch];
    else children[fixtureLaunch] = previous;
  }
}
