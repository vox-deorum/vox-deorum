/** Run the player entry in this process, reporting its initialized listeners only to the parent check. */
import { bootstrap } from '../../vox-agents/bootstrap.mjs';
import { prepareBuild } from '../../vox-agents/launch-build.mjs';
import { resolve } from 'node:path';

const desktop = process.argv[2] === 'desktop';
if (desktop) {
  // Stand in for the player dashboard without opening a browser or using the desktop DLL pipe.
  await prepareBuild('index.js', false, false);
  process.chdir(resolve(import.meta.dirname, '../../vox-agents'));
  const { createInstance } = await import('../../vox-agents/dist/game/instance.js');
  Object.assign(process.env, createInstance(resolve('..'), false).env, { VD_LAUNCH_MODE: 'webui' });
  const { startWebServer } = await import('../../vox-agents/dist/web/server.js');
  await startWebServer();
} else {
  // Give the parent ownership evidence even if a service fails before discovery.
  await bootstrap(['strategist', '--headless', ...process.argv.slice(2)], dir => process.send({ dir }));
}
const services = await import('../../vox-agents/dist/agents/runtime/services.js');
const { processManager } = await import('../../vox-agents/dist/agents/runtime/process-manager.js');
/** Use the same shutdown as a dashboard request, including when the check disappears. */
function stop() {
  if (!processManager.isShuttingDown) void processManager.shutdown('http-shutdown');
}
process.on('disconnect', stop);
process.on('message', message => { if (message === 'stop') stop(); });
/** Refresh the parent after a service moves. */
function report() {
  if (process.connected) process.send({ dir: process.env.VD_INSTANCE_DIR, endpoints: services.launchEndpoints() });
}
if (desktop) await services.ensureSchemas();
else await services.ensureServices();
report();
services.serviceEvents.on('ready', report);
