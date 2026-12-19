import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import winston from 'winston';
import { packageRoot } from '../portable/layout.js';
import { buildGameData, gameplayFile, localizationFile, resolveGameDataInputs } from './build.js';
import { compareDatabases } from './compare.js';

const logger = winston.createLogger({ transports: [new winston.transports.Console()], format: winston.format.simple() });

/** Build into a fresh folder and optionally compare against the desktop cache. */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--compare')) throw new Error('Usage: npm run gamedata -w vox-agents -- --compare');
  const start = Date.now();
  const inputs = await resolveGameDataInputs();
  const temp = join(packageRoot, 'temp', 'gamedata-check');
  mkdirSync(temp, { recursive: true });
  const folder = mkdtempSync(join(temp, 'build-'));
  logger.info(`Game data: building for ${inputs.mods.map(mod => mod.name).join(', ')}`);
  logger.info(`Output: ${folder}`);
  const { errors } = await buildGameData(inputs, folder);
  logger.info(`Game data: built in ${((Date.now() - start) / 1000).toFixed(2)} s, ${errors} database file errors (log: ${join(folder, 'build.log')})`);
  if (!args.includes('--compare')) return;
  const cache = join(inputs.folders.userDir, 'cache');
  const differences = [
    ...compareDatabases(join(folder, gameplayFile), join(cache, gameplayFile), 'gameplay'),
    ...compareDatabases(join(folder, localizationFile), join(cache, localizationFile), 'localization')
  ];
  for (const diff of differences) logger[diff.accepted ? 'info' : 'error'](`${diff.table}: ${diff.reason}${diff.accepted ? ' (accepted)' : ''}`);
  if (differences.some(diff => !diff.accepted)) process.exitCode = 1;
  else logger.info('Game data matches desktop (apart from accepted differences).');
}

main().catch(error => {
  logger.error(String(error));
  process.exitCode = 1;
});
