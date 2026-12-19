/**
 * @module tests/helpers/export-contender
 *
 * A separate Vox Agents process that runs `exportLinuxPackage` against a prepared fixture, so
 * publication tests exercise independent exporters racing for one output folder.
 * Run with `node --import tsx export-contender.ts <repo> <gameDir> <userDir> <output> <commit> [fail]`.
 */

import { exportLinuxPackage } from '../../src/portable/export.js';

const [repo, gameDir, userDir, output, commit, mode] = process.argv.slice(2);
if (!repo || !gameDir || !userDir || !output || !commit) {
  process.stderr.write('usage: export-contender.ts <repo> <gameDir> <userDir> <output> <commit> [fail]\n');
  process.exit(2);
}
const readTracked = (_repo: string, path: string) => mode === 'fail' && path.endsWith('self-play.json')
  ? '{' : path.endsWith('.json') ? JSON.stringify({ tracked: path }) : `tracked ${path}\n`;
const problems = await exportLinuxPackage({ repo, gameDir, userDir }, output, readTracked, () => commit);
process.stdout.write(JSON.stringify(problems) + '\n');
if (problems.length) process.exit(1);
